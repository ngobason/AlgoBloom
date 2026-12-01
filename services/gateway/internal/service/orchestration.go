package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	gwredis "github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/redis"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

// GenerateProblemInput defines validated input for POST /api/v1/problems/generate.
type GenerateProblemInput struct {
	Tags            []string
	Difficulty      int
	TargetStudentID *string
	TimeLimitMS     int
	MemoryLimitMB   int
}

// AcceptedJobResult matches OpenAPI AcceptedJobResponse.
type AcceptedJobResult struct {
	JobID   string `json:"job_id"`
	Type    string `json:"type"`
	Status  string `json:"status"`
	PollURL string `json:"poll_url"`
}

// CreateSubmissionInput defines validated input for POST /api/v1/submissions.
type CreateSubmissionInput struct {
	ProblemID  string
	Language   string
	SourceCode string
}

// AcceptedSubmissionResult matches OpenAPI AcceptedSubmissionResponse.
type AcceptedSubmissionResult struct {
	AcceptedJobResult
	SubmissionID string `json:"submission_id"`
}

// BigOAnalysisResult matches OpenAPI BigOAnalysisResponse.
type BigOAnalysisResult struct {
	SubmissionID       string   `json:"submission_id"`
	DetectedComplexity string   `json:"detected_complexity"`
	TargetComplexity   string   `json:"target_complexity"`
	BottleneckSummary  string   `json:"bottleneck_summary"`
	SocraticHint       string   `json:"socratic_hint"`
	GuidingQuestions   []string `json:"guiding_questions"`
	Cached             bool     `json:"cached"`
}

// GenerateProblem calls internal AI Service, persists a VERIFYING problem + PENDING job,
// and dispatches `verify_jobs` onto Redis Streams.
func (o *Orchestrator) GenerateProblem(ctx context.Context, teacherID string, input GenerateProblemInput) (*AcceptedJobResult, error) {
	if o.orchStore == nil || o.broker == nil || o.aiClient == nil {
		return nil, fmt.Errorf("problem generation dependencies are not configured")
	}

	uniqueSlugs := dedupeSlugs(input.Tags)
	resolvedTags, err := o.orchStore.ResolveTagsBySlugs(ctx, uniqueSlugs)
	if err != nil {
		return nil, err
	}
	if len(resolvedTags) != len(uniqueSlugs) {
		return nil, &ValidationError{
			Message: "One or more fields failed validation.",
			Issues:  []ValidationIssue{{Field: "tags", Reason: "one or more tag slugs do not exist"}},
		}
	}

	var weaknessCtx *AIStudentWeaknessContext
	if input.TargetStudentID != nil && *input.TargetStudentID != "" {
		weakness, err := o.GetStudentWeaknesses(ctx, auth.RoleTeacher, teacherID, *input.TargetStudentID)
		if err != nil {
			if errors.Is(err, ErrNotFound) {
				return nil, &ValidationError{
					Message: "One or more fields failed validation.",
					Issues:  []ValidationIssue{{Field: "target_student_id", Reason: "target student does not exist"}},
				}
			}
			return nil, err
		}
		weakSlugs := make([]string, 0, len(weakness.WeakTags))
		for _, wt := range weakness.WeakTags {
			weakSlugs = append(weakSlugs, wt.TagSlug)
		}
		weaknessCtx = &AIStudentWeaknessContext{
			WeakTags:              weakSlugs,
			RecommendedDifficulty: weakness.RecommendedDifficulty,
		}
	}

	generated, err := o.aiClient.GenerateProblem(ctx, AIGenerateProblemRequest{
		Tags:                   uniqueSlugs,
		Difficulty:             input.Difficulty,
		TimeLimitMS:            input.TimeLimitMS,
		MemoryLimitMB:          input.MemoryLimitMB,
		StudentWeaknessContext: weaknessCtx,
	})
	if err != nil {
		return nil, err
	}

	tagIDs := make([]string, 0, len(resolvedTags))
	for _, t := range resolvedTags {
		tagIDs = append(tagIDs, t.ID)
	}

	problemID, jobID, err := o.orchStore.CreateGeneratedProblemAndJob(ctx, repo.CreateGeneratedProblemParams{
		Slug:                 generated.Slug,
		Title:                generated.Title,
		StatementMD:          generated.StatementMD,
		InputFormatMD:        generated.InputFormatMD,
		OutputFormatMD:       generated.OutputFormatMD,
		ConstraintsMD:        generated.ConstraintsMD,
		Difficulty:           input.Difficulty,
		TimeLimitMS:          input.TimeLimitMS,
		MemoryLimitMB:        input.MemoryLimitMB,
		TargetComplexity:     generated.TargetComplexity,
		SampleCases:          generated.SampleCases,
		SubtaskTiers:         generated.SubtaskTiers,
		GeneratorCode:        generated.GeneratorCode,
		ReferenceSolutionCPP: generated.ReferenceSolutionCPP,
		CreatedBy:            teacherID,
		TagIDs:               tagIDs,
		JobPayload: map[string]any{
			"tags":              uniqueSlugs,
			"difficulty":        input.Difficulty,
			"target_student_id": input.TargetStudentID,
			"time_limit_ms":     input.TimeLimitMS,
			"memory_limit_mb":   input.MemoryLimitMB,
		},
	})
	if err != nil {
		return nil, err
	}

	tiers := make([]gwredis.SubtaskTierPayload, 0, len(generated.SubtaskTiers))
	for _, tier := range generated.SubtaskTiers {
		tiers = append(tiers, gwredis.SubtaskTierPayload{
			Tier:        tier.Tier,
			MaxN:        tier.MaxN,
			Points:      tier.Points,
			TimeLimitMS: tier.TimeLimitMS,
		})
	}

	if _, err := o.broker.PublishVerifyJob(ctx, gwredis.VerifyJobMessage{
		JobID:                jobID,
		ProblemID:            problemID,
		GeneratorCode:        generated.GeneratorCode,
		ReferenceSolutionCPP: generated.ReferenceSolutionCPP,
		TimeLimitMS:          input.TimeLimitMS,
		MemoryLimitMB:        input.MemoryLimitMB,
		SubtaskTiers:         tiers,
		EnqueuedAt:           o.now().UTC().Format(time.RFC3339),
	}); err != nil {
		_ = o.orchStore.MarkJobFailed(context.Background(), jobID, "BROKER_ENQUEUE_FAILED", err.Error())
		return nil, fmt.Errorf("publish verify_jobs: %w", err)
	}

	return &AcceptedJobResult{
		JobID:   jobID,
		Type:    "PROBLEM_GENERATE",
		Status:  "PENDING",
		PollURL: "/api/v1/jobs/" + jobID,
	}, nil
}

// CreateSubmission canonicalizes source code on the server, computes SHA-256,
// persists submission + PENDING job, and enqueues `judge_jobs`.
func (o *Orchestrator) CreateSubmission(ctx context.Context, studentID string, viewerRole auth.Role, input CreateSubmissionInput) (*AcceptedSubmissionResult, error) {
	if o.orchStore == nil || o.broker == nil {
		return nil, fmt.Errorf("submission orchestration dependencies are not configured")
	}

	problem, err := o.orchStore.GetProblemForJudging(ctx, input.ProblemID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if problem.Status != "PUBLISHED" {
		if viewerRole != auth.RoleTeacher {
			return nil, ErrNotFound
		}
		return nil, &ValidationError{
			Message: "Problem is not published for judging yet.",
			Issues:  []ValidationIssue{{Field: "problem_id", Reason: "problem must be PUBLISHED"}},
		}
	}

	// ADR-05: Always canonicalize and compute SHA-256 server-side.
	sha256Hex := CanonicalSHA256(input.Language, input.SourceCode)

	submissionID, jobID, err := o.orchStore.CreateSubmissionAndJob(ctx, repo.CreateSubmissionAndJobParams{
		ProblemID:        problem.ID,
		StudentID:        studentID,
		Language:         input.Language,
		SourceCode:       input.SourceCode,
		SourceCodeSHA256: sha256Hex,
		JobPayload: map[string]any{
			"problem_id": problem.ID,
			"language":   input.Language,
		},
	})
	if err != nil {
		return nil, err
	}

	tiers := make([]gwredis.SubtaskTierPayload, 0, len(problem.SubtaskTiers))
	for _, tier := range problem.SubtaskTiers {
		tiers = append(tiers, gwredis.SubtaskTierPayload{
			Tier:        tier.Tier,
			MaxN:        tier.MaxN,
			Points:      tier.Points,
			TimeLimitMS: tier.TimeLimitMS,
		})
	}

	if _, err := o.broker.PublishJudgeJob(ctx, gwredis.JudgeJobMessage{
		JobID:         jobID,
		SubmissionID:  submissionID,
		ProblemID:     problem.ID,
		StoragePath:   problem.StoragePath,
		Language:      input.Language,
		SourceCode:    input.SourceCode,
		TimeLimitMS:   problem.TimeLimitMS,
		MemoryLimitMB: problem.MemoryLimitMB,
		SubtaskTiers:  tiers,
		EnqueuedAt:    o.now().UTC().Format(time.RFC3339),
	}); err != nil {
		_ = o.orchStore.MarkJobFailed(context.Background(), jobID, "BROKER_ENQUEUE_FAILED", err.Error())
		return nil, fmt.Errorf("publish judge_jobs: %w", err)
	}

	return &AcceptedSubmissionResult{
		AcceptedJobResult: AcceptedJobResult{
			JobID:   jobID,
			Type:    "SUBMISSION_JUDGE",
			Status:  "PENDING",
			PollURL: "/api/v1/jobs/" + jobID,
		},
		SubmissionID: submissionID,
	}, nil
}

// GetJobByID retrieves async job status after enforcing owner or TEACHER access.
func (o *Orchestrator) GetJobByID(ctx context.Context, viewerRole auth.Role, viewerID, jobID string) (*repo.Job, error) {
	if o.orchStore == nil {
		return nil, fmt.Errorf("job store is not configured")
	}

	job, err := o.orchStore.GetJobByID(ctx, jobID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if viewerRole != auth.RoleTeacher && !strings.EqualFold(job.RequestedBy, viewerID) {
		return nil, ErrForbidden
	}
	return job, nil
}

// HandleVerifyResult persists a verify_results message from Redis Streams to PostgreSQL.
func (o *Orchestrator) HandleVerifyResult(ctx context.Context, msg gwredis.VerifyResultMessage) error {
	if o.orchStore == nil {
		return fmt.Errorf("orchestration store is not configured")
	}

	completedAt := parseCompletedAt(msg.CompletedAt, o.now())
	resultMap := map[string]any{
		"verified":           msg.Verified,
		"tiers_passed":       countPassedBenchmarks(msg.SubtaskBenchmarks),
		"subtask_benchmarks": msg.SubtaskBenchmarks,
	}
	return o.orchStore.ApplyVerifyResult(ctx, repo.ApplyVerifyResultParams{
		JobID:        msg.JobID,
		ProblemID:    msg.ProblemID,
		Verified:     msg.Verified,
		StoragePath:  msg.StoragePath,
		Result:       resultMap,
		ErrorCode:    msg.ErrorCode,
		ErrorMessage: msg.ErrorMessage,
		CompletedAt:  completedAt,
	})
}

// HandleJudgeResult persists a judge_results message from Redis Streams to PostgreSQL.
func (o *Orchestrator) HandleJudgeResult(ctx context.Context, msg gwredis.JudgeResultMessage) error {
	if o.orchStore == nil {
		return fmt.Errorf("orchestration store is not configured")
	}

	completedAt := parseCompletedAt(msg.CompletedAt, o.now())
	timings := make([]repo.SubtaskTiming, 0, len(msg.SubtaskTimings))
	for _, t := range msg.SubtaskTimings {
		timings = append(timings, repo.SubtaskTiming{
			Tier:        t.Tier,
			MaxN:        t.MaxN,
			Status:      t.Status,
			TimeMS:      t.TimeMS,
			MemoryKB:    t.MemoryKB,
			PassedCases: t.PassedCases,
			TotalCases:  t.TotalCases,
		})
	}

	resultMap := map[string]any{
		"submission_id": msg.SubmissionID,
		"status":        msg.Status,
		"score":         msg.Score,
		"max_time_ms":   msg.MaxTimeMS,
		"max_memory_kb": msg.MaxMemoryKB,
	}
	return o.orchStore.ApplyJudgeResult(ctx, repo.ApplyJudgeResultParams{
		JobID:          msg.JobID,
		SubmissionID:   msg.SubmissionID,
		Status:         msg.Status,
		Score:          msg.Score,
		MaxTimeMS:      msg.MaxTimeMS,
		MaxMemoryKB:    msg.MaxMemoryKB,
		SubtaskTimings: timings,
		CompilerOutput: msg.CompilerOutput,
		Result:         resultMap,
		CompletedAt:    completedAt,
	})
}

// AnalyzeSubmission performs on-demand Big-O analysis guarded by:
// 1) Ownership check, 2) CE/unjudged 422 gate, 3) Canonical SHA-256 ai_cache lookup,
// and 4) singleflight in-flight deduplication + idempotent cache insert (ADR-05).
func (o *Orchestrator) AnalyzeSubmission(ctx context.Context, viewerRole auth.Role, viewerID, submissionID string) (*BigOAnalysisResult, error) {
	if o.orchStore == nil || o.aiClient == nil {
		return nil, fmt.Errorf("analysis dependencies are not configured")
	}

	sub, err := o.orchStore.GetSubmissionForAnalysis(ctx, submissionID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if viewerRole != auth.RoleTeacher && !strings.EqualFold(sub.StudentID, viewerID) {
		return nil, ErrForbidden
	}

	// Layer 2: CE & unjudged gate (422 VALIDATION_ERROR).
	switch sub.Status {
	case "CE":
		return nil, &ValidationError{
			Message: "Cannot analyze complexity for a submission with Compile Error (CE).",
			Issues:  []ValidationIssue{{Field: "status", Reason: "submission has status CE; fix compilation errors before requesting Big-O analysis"}},
		}
	case "PENDING", "RUNNING":
		return nil, &ValidationError{
			Message: "Submission is still being judged.",
			Issues:  []ValidationIssue{{Field: "status", Reason: "submission judging has not completed yet"}},
		}
	case "IE":
		return nil, &ValidationError{
			Message: "Cannot analyze complexity for an Internal Error (IE) submission.",
			Issues:  []ValidationIssue{{Field: "status", Reason: "submission ended with internal judge error (IE)"}},
		}
	}
	if len(sub.SubtaskTimings) == 0 {
		return nil, &ValidationError{
			Message: "Cannot analyze complexity without empirical subtask timings.",
			Issues:  []ValidationIssue{{Field: "subtask_timings", Reason: "subtask_timings must not be empty"}},
		}
	}

	// Layer 3: Server-canonicalized SHA-256 lookup.
	sha256Hex := strings.TrimSpace(sub.SourceCodeSHA256)
	if len(sha256Hex) != 64 {
		sha256Hex = CanonicalSHA256(sub.Language, sub.SourceCode)
	}

	if cachedEntry, err := o.orchStore.GetAICache(ctx, sub.ProblemID, sha256Hex); err == nil {
		return cacheEntryToResult(sub.ID, cachedEntry, true), nil
	} else if !errors.Is(err, repo.ErrNotFound) {
		return nil, err
	}

	// Layer 4: singleflight deduplication per (problem_id, canonical_sha256).
	sfKey := "analyze:" + sub.ProblemID + ":" + sha256Hex
	val, err, _ := o.analyzeGroup.Do(sfKey, func() (any, error) {
		// Detached context prevents a single client aborting the shared AI call for peer tabs.
		workCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()

		if cachedEntry, err := o.orchStore.GetAICache(workCtx, sub.ProblemID, sha256Hex); err == nil {
			return &aiAnalysisOutcome{entry: cachedEntry, cached: true}, nil
		} else if !errors.Is(err, repo.ErrNotFound) {
			return nil, err
		}

		problem, err := o.orchStore.GetProblemForJudging(workCtx, sub.ProblemID)
		if err != nil {
			return nil, err
		}

		timingsInput := make([]AISubtaskTimingInput, 0, len(sub.SubtaskTimings))
		for _, t := range sub.SubtaskTimings {
			timingsInput = append(timingsInput, AISubtaskTimingInput{
				Tier:     t.Tier,
				MaxN:     t.MaxN,
				Status:   t.Status,
				TimeMS:   t.TimeMS,
				MemoryKB: t.MemoryKB,
			})
		}

		aiResp, err := o.aiClient.AnalyzeComplexity(workCtx, AIAnalyzeComplexityRequest{
			ProblemTitle:     problem.Title,
			TargetComplexity: problem.TargetComplexity,
			Language:         sub.Language,
			SourceCode:       sub.SourceCode,
			Verdict:          sub.Status,
			SubtaskTimings:   timingsInput,
		})
		if err != nil {
			return nil, err
		}

		questions := aiResp.GuidingQuestions
		if questions == nil {
			questions = []string{}
		}
		targetComplexity := aiResp.TargetComplexity
		if targetComplexity == "" {
			targetComplexity = problem.TargetComplexity
		}

		newEntry := repo.AICacheEntry{
			ProblemID:          sub.ProblemID,
			SourceCodeSHA256:   sha256Hex,
			Language:           sub.Language,
			DetectedComplexity: aiResp.DetectedComplexity,
			TargetComplexity:   targetComplexity,
			BottleneckSummary:  aiResp.BottleneckSummary,
			SocraticHint:       aiResp.SocraticHint,
			GuidingQuestions:   questions,
			ModelVersion:       aiResp.ModelVersion,
		}
		if err := o.orchStore.InsertAICache(workCtx, newEntry); err != nil {
			return nil, err
		}
		return &aiAnalysisOutcome{entry: &newEntry, cached: false}, nil
	})
	if err != nil {
		return nil, err
	}

	outcome := val.(*aiAnalysisOutcome)
	return cacheEntryToResult(sub.ID, outcome.entry, outcome.cached), nil
}

type aiAnalysisOutcome struct {
	entry  *repo.AICacheEntry
	cached bool
}

func cacheEntryToResult(submissionID string, entry *repo.AICacheEntry, cached bool) *BigOAnalysisResult {
	questions := entry.GuidingQuestions
	if questions == nil {
		questions = []string{}
	}
	return &BigOAnalysisResult{
		SubmissionID:       submissionID,
		DetectedComplexity: entry.DetectedComplexity,
		TargetComplexity:   entry.TargetComplexity,
		BottleneckSummary:  entry.BottleneckSummary,
		SocraticHint:       entry.SocraticHint,
		GuidingQuestions:   questions,
		Cached:             cached,
	}
}

func dedupeSlugs(slugs []string) []string {
	seen := make(map[string]struct{}, len(slugs))
	out := make([]string, 0, len(slugs))
	for _, raw := range slugs {
		s := strings.TrimSpace(raw)
		if s == "" {
			continue
		}
		if _, ok := seen[s]; ok {
			continue
		}
		seen[s] = struct{}{}
		out = append(out, s)
	}
	return out
}

func parseCompletedAt(raw string, fallback time.Time) time.Time {
	if raw != "" {
		if parsed, err := time.Parse(time.RFC3339, raw); err == nil {
			return parsed.UTC()
		}
	}
	return fallback.UTC()
}

func countPassedBenchmarks(benchmarks []gwredis.SubtaskBenchmarkPayload) int {
	passed := 0
	for _, b := range benchmarks {
		if b.Status == "AC" {
			passed++
		}
	}
	return passed
}
