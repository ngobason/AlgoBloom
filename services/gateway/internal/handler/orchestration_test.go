package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/google/uuid"
	goredis "github.com/redis/go-redis/v9"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/handler"
	gwredis "github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/redis"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

type memoryOrchStore struct {
	*memoryQueryStore
	mu              sync.RWMutex
	internalProbs   map[string]*repo.ProblemForJudging
	submissionHash  map[string]string
	jobs            map[string]*repo.Job
	aiCache         map[string]repo.AICacheEntry
	aiCacheInsertOp atomic.Int32
}

func newMemoryOrchStore(base *memoryQueryStore) *memoryOrchStore {
	internalProbs := make(map[string]*repo.ProblemForJudging, len(base.problems))
	for id, p := range base.problems {
		internalProbs[id] = &repo.ProblemForJudging{
			ID:               p.ID,
			Title:            p.Title,
			TargetComplexity: p.TargetComplexity,
			TimeLimitMS:      p.TimeLimitMS,
			MemoryLimitMB:    p.MemoryLimitMB,
			StoragePath:      "/data/problems/" + id,
			Status:           p.Status,
			SubtaskTiers:     p.SubtaskTiers,
		}
	}
	return &memoryOrchStore{
		memoryQueryStore: base,
		internalProbs:    internalProbs,
		submissionHash:   make(map[string]string),
		jobs:             make(map[string]*repo.Job),
		aiCache:          make(map[string]repo.AICacheEntry),
	}
}

func (m *memoryOrchStore) ResolveTagsBySlugs(_ context.Context, slugs []string) ([]repo.Tag, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	want := make(map[string]struct{}, len(slugs))
	for _, s := range slugs {
		want[s] = struct{}{}
	}
	var out []repo.Tag
	for _, t := range m.tags {
		if _, ok := want[t.Slug]; ok {
			out = append(out, t)
		}
	}
	return out, nil
}

func (m *memoryOrchStore) CreateGeneratedProblemAndJob(_ context.Context, params repo.CreateGeneratedProblemParams) (string, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	problemID := uuid.NewString()
	jobID := uuid.NewString()
	now := time.Now().UTC()

	var resolvedTags []repo.Tag
	for _, tid := range params.TagIDs {
		for _, t := range m.tags {
			if t.ID == tid {
				resolvedTags = append(resolvedTags, t)
			}
		}
	}

	m.problems[problemID] = &repo.ProblemDetail{
		ProblemSummary: repo.ProblemSummary{
			ID: problemID, Slug: params.Slug, Title: params.Title,
			Difficulty: params.Difficulty, TimeLimitMS: params.TimeLimitMS,
			MemoryLimitMB: params.MemoryLimitMB, TargetComplexity: params.TargetComplexity,
			Status: "VERIFYING", Tags: resolvedTags, CreatedAt: now,
		},
		StatementMD: params.StatementMD, InputFormatMD: params.InputFormatMD,
		OutputFormatMD: params.OutputFormatMD, ConstraintsMD: params.ConstraintsMD,
		SampleCases: params.SampleCases, SubtaskTiers: params.SubtaskTiers,
		CreatedBy: params.CreatedBy, Version: 1, UpdatedAt: now,
	}
	m.internalProbs[problemID] = &repo.ProblemForJudging{
		ID: problemID, Title: params.Title, TargetComplexity: params.TargetComplexity,
		TimeLimitMS: params.TimeLimitMS, MemoryLimitMB: params.MemoryLimitMB,
		StoragePath: "/data/problems/" + problemID, Status: "VERIFYING",
		SubtaskTiers: params.SubtaskTiers,
	}
	resType := "PROBLEM"
	resID := problemID
	m.jobs[jobID] = &repo.Job{
		ID: jobID, Type: "PROBLEM_GENERATE", Status: "PENDING", RequestedBy: params.CreatedBy,
		ResourceType: &resType, ResourceID: &resID, CreatedAt: now, UpdatedAt: now,
	}
	return problemID, jobID, nil
}

func (m *memoryOrchStore) GetProblemForJudging(_ context.Context, problemID string) (*repo.ProblemForJudging, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	p, ok := m.internalProbs[problemID]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *p
	return &cp, nil
}

func (m *memoryOrchStore) CreateSubmissionAndJob(_ context.Context, params repo.CreateSubmissionAndJobParams) (string, string, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	subID := uuid.NewString()
	jobID := uuid.NewString()
	now := time.Now().UTC()

	m.submissions[subID] = &repo.SubmissionDetail{
		SubmissionSummary: repo.SubmissionSummary{
			ID: subID, ProblemID: params.ProblemID, StudentID: params.StudentID,
			Language: params.Language, Status: "PENDING", Score: 0, CreatedAt: now,
		},
		SourceCode: params.SourceCode, SubtaskTimings: []repo.SubtaskTiming{}, Version: 1,
	}
	m.submissionHash[subID] = params.SourceCodeSHA256

	resType := "SUBMISSION"
	resID := subID
	m.jobs[jobID] = &repo.Job{
		ID: jobID, Type: "SUBMISSION_JUDGE", Status: "PENDING", RequestedBy: params.StudentID,
		ResourceType: &resType, ResourceID: &resID, CreatedAt: now, UpdatedAt: now,
	}
	return subID, jobID, nil
}

func (m *memoryOrchStore) GetJobByID(_ context.Context, jobID string) (*repo.Job, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	j, ok := m.jobs[jobID]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *j
	return &cp, nil
}

func (m *memoryOrchStore) MarkJobFailed(_ context.Context, jobID, errorCode, errorMessage string) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	if j, ok := m.jobs[jobID]; ok {
		now := time.Now().UTC()
		j.Status = "FAILED"
		j.ErrorCode = &errorCode
		j.ErrorMessage = &errorMessage
		j.UpdatedAt = now
		j.CompletedAt = &now
	}
	return nil
}

func (m *memoryOrchStore) ApplyVerifyResult(_ context.Context, params repo.ApplyVerifyResultParams) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	j, ok := m.jobs[params.JobID]
	if !ok || j.Status == "COMPLETED" || j.Status == "FAILED" {
		return nil
	}
	status := "FAILED"
	jobStatus := "FAILED"
	if params.Verified {
		status = "PUBLISHED"
		jobStatus = "COMPLETED"
	}
	if p, exists := m.problems[params.ProblemID]; exists {
		p.Status = status
		p.Version++
		p.UpdatedAt = params.CompletedAt
	}
	if ip, exists := m.internalProbs[params.ProblemID]; exists {
		ip.Status = status
		if params.StoragePath != "" {
			ip.StoragePath = params.StoragePath
		}
	}
	j.Status = jobStatus
	j.Result = params.Result
	j.ErrorCode = params.ErrorCode
	j.ErrorMessage = params.ErrorMessage
	j.UpdatedAt = params.CompletedAt
	j.CompletedAt = &params.CompletedAt
	return nil
}

func (m *memoryOrchStore) ApplyJudgeResult(_ context.Context, params repo.ApplyJudgeResultParams) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	j, ok := m.jobs[params.JobID]
	if !ok || j.Status == "COMPLETED" || j.Status == "FAILED" {
		return nil
	}
	if sub, exists := m.submissions[params.SubmissionID]; exists {
		sub.Status = params.Status
		sub.Score = params.Score
		maxT := params.MaxTimeMS
		maxM := params.MaxMemoryKB
		sub.MaxTimeMS = &maxT
		sub.MaxMemoryKB = &maxM
		sub.SubtaskTimings = params.SubtaskTimings
		sub.CompilerOutput = params.CompilerOutput
		sub.Version++
		judgedAt := params.CompletedAt
		sub.JudgedAt = &judgedAt
	}
	j.Status = "COMPLETED"
	j.Result = params.Result
	j.UpdatedAt = params.CompletedAt
	j.CompletedAt = &params.CompletedAt
	return nil
}

func (m *memoryOrchStore) GetSubmissionForAnalysis(_ context.Context, submissionID string) (*repo.SubmissionForAnalysis, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	sub, ok := m.submissions[submissionID]
	if !ok {
		return nil, repo.ErrNotFound
	}
	return &repo.SubmissionForAnalysis{
		SubmissionDetail: *sub,
		SourceCodeSHA256: m.submissionHash[submissionID],
	}, nil
}

func (m *memoryOrchStore) GetAICache(_ context.Context, problemID, sha256Hex string) (*repo.AICacheEntry, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	entry, ok := m.aiCache[problemID+":"+sha256Hex]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := entry
	return &cp, nil
}

func (m *memoryOrchStore) InsertAICache(_ context.Context, entry repo.AICacheEntry) error {
	m.mu.Lock()
	defer m.mu.Unlock()

	m.aiCacheInsertOp.Add(1)
	key := entry.ProblemID + ":" + entry.SourceCodeSHA256
	if _, exists := m.aiCache[key]; !exists {
		m.aiCache[key] = entry
	}
	return nil
}

type orchTestEnv struct {
	*queryTestEnv
	store          *memoryOrchStore
	redisClient    *goredis.Client
	orch           *service.Orchestrator
	aiGenerateCnt  atomic.Int32
	aiAnalyzeCnt   atomic.Int32
	aiDelay        time.Duration
	aiReturn429    atomic.Bool
	lastInternalAK atomic.Value
}

func newOrchTestEnv(t *testing.T, aiDelay time.Duration) *orchTestEnv {
	t.Helper()

	qEnv := newQueryTestEnv(t)

	mr := miniredis.RunT(t)
	redisClient := goredis.NewClient(&goredis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = redisClient.Close() })
	broker := gwredis.NewStreamBroker(redisClient)
	if err := broker.EnsureConsumerGroups(context.Background()); err != nil {
		t.Fatalf("EnsureConsumerGroups: %v", err)
	}

	now := time.Date(2026, 12, 1, 15, 0, 0, 0, time.UTC)
	tokens, _ := auth.NewTokenManager("test-orch-secret", time.Hour, 604800*time.Second)
	tokens.SetClock(func() time.Time { return now })

	dpTag := repo.Tag{ID: "22222222-2222-4222-8222-222222222201", Slug: "dp", Name: "Dynamic Programming", Category: "ALGORITHM"}
	bsTag := repo.Tag{ID: "22222222-2222-4222-8222-222222222202", Slug: "binary-search", Name: "Binary Search", Category: "TECHNIQUE"}

	baseStore := &memoryQueryStore{
		users: map[string]*repo.User{
			qEnv.teacherID: {ID: qEnv.teacherID, Email: "teacher@algobloom.edu.vn", FullName: "Tran Thi Lan", Role: "TEACHER"},
			qEnv.studentID: {ID: qEnv.studentID, Email: "student@algobloom.edu.vn", FullName: "Nguyen Van Minh", Role: "STUDENT"},
			qEnv.otherID:   {ID: qEnv.otherID, Email: "other@algobloom.edu.vn", FullName: "Le Thi B", Role: "STUDENT"},
		},
		tags: []repo.Tag{dpTag, bsTag},
		problems: map[string]*repo.ProblemDetail{
			qEnv.problem1ID: {
				ProblemSummary: repo.ProblemSummary{
					ID: qEnv.problem1ID, Slug: "longest-increasing-energy-chain", Title: "Longest Increasing Energy Chain",
					Difficulty: 1600, TimeLimitMS: 2000, MemoryLimitMB: 256, TargetComplexity: "O(N log N)",
					Status: "PUBLISHED", Tags: []repo.Tag{dpTag, bsTag}, CreatedAt: now,
				},
				StatementMD: "Stmt", InputFormatMD: "In", OutputFormatMD: "Out", ConstraintsMD: "Con",
				SampleCases: []repo.SampleCase{{Input: "1\n1", Output: "1"}},
				SubtaskTiers: []repo.SubtaskTier{
					{Tier: 1, MaxN: 100, Points: 25, TimeLimitMS: 2000},
					{Tier: 2, MaxN: 1000, Points: 25, TimeLimitMS: 2000},
					{Tier: 3, MaxN: 10000, Points: 25, TimeLimitMS: 2000},
					{Tier: 4, MaxN: 100000, Points: 25, TimeLimitMS: 2000},
				},
				CreatedBy: qEnv.teacherID, Version: 1, UpdatedAt: now,
			},
		},
		submissions: make(map[string]*repo.SubmissionDetail),
	}
	orchStore := newMemoryOrchStore(baseStore)

	env := &orchTestEnv{
		queryTestEnv: qEnv,
		store:        orchStore,
		redisClient:  redisClient,
		aiDelay:      aiDelay,
	}

	aiServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		env.lastInternalAK.Store(r.Header.Get("X-Internal-API-Key"))
		if r.Header.Get("X-Internal-API-Key") != "test-internal-key" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		if env.aiReturn429.Load() {
			w.Header().Set("Retry-After", "12")
			w.WriteHeader(http.StatusTooManyRequests)
			return
		}
		if env.aiDelay > 0 {
			time.Sleep(env.aiDelay)
		}

		switch r.URL.Path {
		case "/internal/ai/generate-problem":
			env.aiGenerateCnt.Add(1)
			handler.WriteJSON(w, http.StatusOK, service.AIGenerateProblemResponse{
				Slug:             "generated-dp-problem",
				Title:            "Generated DP Problem",
				StatementMD:      "Long enough problem statement for schema validation.",
				InputFormatMD:    "First line N",
				OutputFormatMD:   "Single int",
				ConstraintsMD:    "1 <= N <= 10^5",
				TargetComplexity: "O(N log N)",
				SampleCases:      []repo.SampleCase{{Input: "1\n1", Output: "1"}},
				SubtaskTiers: []repo.SubtaskTier{
					{Tier: 1, MaxN: 100, Points: 25, TimeLimitMS: 2000},
					{Tier: 2, MaxN: 1000, Points: 25, TimeLimitMS: 2000},
					{Tier: 3, MaxN: 10000, Points: 25, TimeLimitMS: 2000},
					{Tier: 4, MaxN: 100000, Points: 25, TimeLimitMS: 2000},
				},
				GeneratorCode:        "import sys\nprint(sys.argv[1])\n",
				ReferenceSolutionCPP: "#include <iostream>\nint main(){return 0;}\n",
				ModelVersion:         "gemini-3.8-flash",
			})
		case "/internal/ai/analyze-complexity":
			env.aiAnalyzeCnt.Add(1)
			handler.WriteJSON(w, http.StatusOK, service.AIAnalyzeComplexityResponse{
				DetectedComplexity: "O(N^2)",
				TargetComplexity:   "O(N log N)",
				BottleneckSummary:  "Nested loop over i and j causes quadratic growth at N=10,000.",
				SocraticHint:       "Maintain minimum ending tails so binary search can locate the position in O(log N).",
				GuidingQuestions:   []string{"Why is tails monotonic?", "Which binary search enforces strict increase?"},
				ModelVersion:       "gemini-3.8-flash",
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(aiServer.Close)

	aiClient := service.NewHTTPAIClient(aiServer.URL, "test-internal-key", 5*time.Second)
	orch := service.NewOrchestrator(orchStore).WithOrchestration(orchStore, broker, aiClient)
	orch.SetClock(func() time.Time { return now })
	env.orch = orch

	h := handler.NewAPIHandler(newMemoryUserRepo(), tokens, auth.NewRedisRefreshStore(redisClient), orch)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	teacherPair, _ := tokens.IssueTokenPair(qEnv.teacherID, auth.RoleTeacher, "")
	studentPair, _ := tokens.IssueTokenPair(qEnv.studentID, auth.RoleStudent, "")
	otherPair, _ := tokens.IssueTokenPair(qEnv.otherID, auth.RoleStudent, "")

	env.router = handler.RequestIDMiddleware(handler.CORSMiddleware("*")(mux))
	env.teacherJWT = teacherPair.AccessToken
	env.studentJWT = studentPair.AccessToken
	env.otherJWT = otherPair.AccessToken
	return env
}

func TestGenerateProblemAndVerifyResultConsumer(t *testing.T) {
	env := newOrchTestEnv(t, 0)

	// Invalid difficulty -> 422 VALIDATION_ERROR.
	badRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", map[string]any{
		"tags":       []string{"dp"},
		"difficulty": 9999,
	}, map[string]string{"Authorization": "Bearer " + env.teacherJWT})
	assertErrorEnvelope(t, badRec, http.StatusUnprocessableEntity, handler.ErrCodeValidationError)

	// Rate limit 429 propagation from AI Service.
	env.aiReturn429.Store(true)
	rateRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", map[string]any{
		"tags":       []string{"dp"},
		"difficulty": 1600,
	}, map[string]string{"Authorization": "Bearer " + env.teacherJWT})
	assertErrorEnvelope(t, rateRec, http.StatusTooManyRequests, handler.ErrCodeRateLimited)
	env.aiReturn429.Store(false)

	// Happy path TEACHER -> 202 Accepted + XADD verify_jobs + X-Internal-API-Key verified.
	rec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", map[string]any{
		"tags":            []string{"dp", "binary-search"},
		"difficulty":      1600,
		"time_limit_ms":   2000,
		"memory_limit_mb": 256,
	}, map[string]string{"Authorization": "Bearer " + env.teacherJWT})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("expected 202, got %d: %s", rec.Code, rec.Body.String())
	}
	if env.lastInternalAK.Load() != "test-internal-key" {
		t.Fatalf("expected X-Internal-API-Key header, got %v", env.lastInternalAK.Load())
	}

	var accepted service.AcceptedJobResult
	if err := json.Unmarshal(rec.Body.Bytes(), &accepted); err != nil {
		t.Fatalf("unmarshal 202: %v", err)
	}
	if accepted.Type != "PROBLEM_GENERATE" || accepted.Status != "PENDING" {
		t.Fatalf("unexpected accepted payload: %+v", accepted)
	}

	// Confirm verify_jobs Redis stream entry.
	entries, err := env.redisClient.XRange(context.Background(), gwredis.StreamVerifyJobs, "-", "+").Result()
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected 1 verify_jobs stream entry, got len=%d err=%v", len(entries), err)
	}
	var verifyJob gwredis.VerifyJobMessage
	_ = json.Unmarshal([]byte(entries[0].Values[gwredis.PayloadField].(string)), &verifyJob)
	if verifyJob.JobID != accepted.JobID {
		t.Fatalf("verify_jobs job_id mismatch: %s vs %s", verifyJob.JobID, accepted.JobID)
	}

	// Simulate verify_results processed by consumer -> problem PUBLISHED + job COMPLETED.
	if err := env.orch.HandleVerifyResult(context.Background(), gwredis.VerifyResultMessage{
		JobID:       accepted.JobID,
		ProblemID:   verifyJob.ProblemID,
		Verified:    true,
		StoragePath: "/data/problems/" + verifyJob.ProblemID,
		SubtaskBenchmarks: []gwredis.SubtaskBenchmarkPayload{
			{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 2, MemoryKB: 3000, TestCount: 5},
		},
		CompletedAt: "2026-12-01T15:01:00Z",
	}); err != nil {
		t.Fatalf("HandleVerifyResult: %v", err)
	}

	jobRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/jobs/"+accepted.JobID, nil, map[string]string{
		"Authorization": "Bearer " + env.teacherJWT,
	})
	if jobRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /jobs/{id}, got %d", jobRec.Code)
	}
	var jobBody struct {
		Status       string  `json:"status"`
		ResourceType *string `json:"resource_type"`
		ResourceID   *string `json:"resource_id"`
	}
	_ = json.Unmarshal(jobRec.Body.Bytes(), &jobBody)
	if jobBody.Status != "COMPLETED" || jobBody.ResourceID == nil || *jobBody.ResourceID != verifyJob.ProblemID {
		t.Fatalf("unexpected job state after verify_results: %+v", jobBody)
	}

	// Other student cannot poll teacher's job -> 403.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/jobs/"+accepted.JobID, nil, map[string]string{
			"Authorization": "Bearer " + env.studentJWT,
		}),
		http.StatusForbidden, handler.ErrCodeForbidden,
	)
}

func TestAnalyze_CanonicalCacheHit_Singleflight_AndCEGate(t *testing.T) {
	// Configure 80ms AI delay so concurrent requests visibly overlap inside singleflight.
	env := newOrchTestEnv(t, 80*time.Millisecond)

	// 1) CE Gate: Submission with status == CE must return 422 VALIDATION_ERROR and 0 AI calls.
	ceSubID := uuid.NewString()
	env.store.submissions[ceSubID] = &repo.SubmissionDetail{
		SubmissionSummary: repo.SubmissionSummary{
			ID: ceSubID, ProblemID: env.problem1ID, StudentID: env.studentID,
			Language: "cpp20", Status: "CE", Score: 0, CreatedAt: time.Now().UTC(),
		},
		SourceCode: "int main() { broken", SubtaskTimings: []repo.SubtaskTiming{}, Version: 1,
	}
	ceRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions/"+ceSubID+"/analyze", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	assertErrorEnvelope(t, ceRec, http.StatusUnprocessableEntity, handler.ErrCodeValidationError)
	if env.aiAnalyzeCnt.Load() != 0 {
		t.Fatalf("CE gate failed: AI analyze called %d times", env.aiAnalyzeCnt.Load())
	}

	// 2) Submit code A via POST /api/v1/submissions -> 202 + server computes canonical sha256.
	codeA := "#include <bits/stdc++.h>\nusing namespace std;\nint main(){int n;cin >> n;for(int i=0;i<n;i++)for(int j=0;j<i;j++);return 0;}"
	subARec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions", map[string]any{
		"problem_id":  env.problem1ID,
		"language":    "cpp20",
		"source_code": codeA,
	}, map[string]string{"Authorization": "Bearer " + env.studentJWT})
	if subARec.Code != http.StatusAccepted {
		t.Fatalf("submit A failed: %d %s", subARec.Code, subARec.Body.String())
	}
	var accA service.AcceptedSubmissionResult
	_ = json.Unmarshal(subARec.Body.Bytes(), &accA)

	// Unjudged (PENDING) submission -> 422 VALIDATION_ERROR.
	pendRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions/"+accA.SubmissionID+"/analyze", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	assertErrorEnvelope(t, pendRec, http.StatusUnprocessableEntity, handler.ErrCodeValidationError)

	// Judge submission A as TLE via judge_results consumer handler.
	if err := env.orch.HandleJudgeResult(context.Background(), gwredis.JudgeResultMessage{
		JobID: accA.JobID, SubmissionID: accA.SubmissionID, ProblemID: env.problem1ID,
		Status: "TLE", Score: 50, MaxTimeMS: 2001, MaxMemoryKB: 4096,
		SubtaskTimings: []gwredis.SubtaskTimingPayload{
			{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 5, TotalCases: 5},
			{Tier: 2, MaxN: 1000, Status: "TLE", TimeMS: 2001, MemoryKB: 4096, PassedCases: 0, TotalCases: 5},
		},
		CompletedAt: "2026-12-01T15:02:00Z",
	}); err != nil {
		t.Fatalf("HandleJudgeResult A: %v", err)
	}

	// 3) Concurrent singleflight test: 2 parallel /analyze requests on Submission A -> AI called ONCE.
	const concurrentTabs = 2
	results := make(chan service.BigOAnalysisResult, concurrentTabs)
	statuses := make(chan int, concurrentTabs)
	start := make(chan struct{})
	var wg sync.WaitGroup
	for i := 0; i < concurrentTabs; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			rec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions/"+accA.SubmissionID+"/analyze", nil, map[string]string{
				"Authorization": "Bearer " + env.studentJWT,
			})
			statuses <- rec.Code
			if rec.Code == http.StatusOK {
				var res service.BigOAnalysisResult
				_ = json.Unmarshal(rec.Body.Bytes(), &res)
				results <- res
			}
		}()
	}
	close(start)
	wg.Wait()
	close(statuses)
	close(results)

	for code := range statuses {
		if code != http.StatusOK {
			t.Fatalf("expected 200 on concurrent /analyze, got %d", code)
		}
	}
	if env.aiAnalyzeCnt.Load() != 1 {
		t.Fatalf("expected singleflight to call AI analyze EXACTLY 1 time for 2 concurrent requests, got %d", env.aiAnalyzeCnt.Load())
	}
	for res := range results {
		if res.DetectedComplexity != "O(N^2)" || res.Cached {
			t.Fatalf("unexpected concurrent /analyze result: %+v", res)
		}
	}

	// 4) Canonical hash cache hit test:
	// Submit Code B with added spaces, tabs, blank lines, // and /* */ comments.
	codeB := `  #include <bits/stdc++.h> // added comment
using namespace std;

/* block comment trying to bypass ai_cache */
int main( ) {
    int n ; // another comment
    cin >> n ;
    for ( int i=0 ; i<n ; i++ )
        for ( int j=0 ; j<i ; j++ ) ;
    return 0 ;
}
`
	subBRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions", map[string]any{
		"problem_id":  env.problem1ID,
		"language":    "cpp20",
		"source_code": codeB,
	}, map[string]string{"Authorization": "Bearer " + env.studentJWT})
	if subBRec.Code != http.StatusAccepted {
		t.Fatalf("submit B failed: %d", subBRec.Code)
	}
	var accB service.AcceptedSubmissionResult
	_ = json.Unmarshal(subBRec.Body.Bytes(), &accB)

	if env.store.submissionHash[accA.SubmissionID] != env.store.submissionHash[accB.SubmissionID] {
		t.Fatalf("expected identical canonical sha256 for A and B: %s vs %s",
			env.store.submissionHash[accA.SubmissionID], env.store.submissionHash[accB.SubmissionID])
	}

	_ = env.orch.HandleJudgeResult(context.Background(), gwredis.JudgeResultMessage{
		JobID: accB.JobID, SubmissionID: accB.SubmissionID, ProblemID: env.problem1ID,
		Status: "TLE", Score: 50, MaxTimeMS: 2001, MaxMemoryKB: 4096,
		SubtaskTimings: []gwredis.SubtaskTimingPayload{
			{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 5, TotalCases: 5},
		},
		CompletedAt: "2026-12-01T15:03:00Z",
	})

	analyzeB := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions/"+accB.SubmissionID+"/analyze", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if analyzeB.Code != http.StatusOK {
		t.Fatalf("expected 200 on analyze B, got %d: %s", analyzeB.Code, analyzeB.Body.String())
	}
	var resB service.BigOAnalysisResult
	_ = json.Unmarshal(analyzeB.Body.Bytes(), &resB)
	if !resB.Cached {
		t.Fatalf("expected cached=true on Submission B (same canonical sha256), got %+v", resB)
	}
	if env.aiAnalyzeCnt.Load() != 1 {
		t.Fatalf("expected AI analyze count to stay 1 after canonical cache hit, got %d", env.aiAnalyzeCnt.Load())
	}

	// Other student cannot analyze someone else's submission -> 403 FORBIDDEN.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodPost, "/api/v1/submissions/"+accA.SubmissionID+"/analyze", nil, map[string]string{
			"Authorization": "Bearer " + env.otherJWT,
		}),
		http.StatusForbidden, handler.ErrCodeForbidden,
	)
}
