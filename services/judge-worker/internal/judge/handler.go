package judge

import (
	"context"
	"fmt"
	"log"
	"os"
	"path/filepath"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/runner"
)

// Handler executes Issue #10: grades student submissions against /data/problems:ro via cptbox.
type Handler struct {
	ProblemsDir string
	Grader      runner.Grader
	Now         func() time.Time
}

// NewHandler constructs a Judge Handler backed by a cptbox Grader.
func NewHandler(problemsDir string, grader runner.Grader) *Handler {
	return &Handler{
		ProblemsDir: problemsDir,
		Grader:      grader,
		Now:         time.Now,
	}
}

// Handle executes one JudgeJobMessage and always returns a valid JudgeResultMessage
// (falling back to status="IE" on infrastructure errors so submissions never hang PENDING).
func (h *Handler) Handle(ctx context.Context, job contracts.JudgeJobMessage) contracts.JudgeResultMessage {
	nowFn := h.Now
	if nowFn == nil {
		nowFn = time.Now
	}

	// Security boundary: log internal IE diagnostics privately; never expose container paths to students.
	ieResult := func(internalMsg string) contracts.JudgeResultMessage {
		log.Printf("[judge-worker] IE job=%s sub=%s problem=%s: %s", job.JobID, job.SubmissionID, job.ProblemID, internalMsg)
		return contracts.JudgeResultMessage{
			JobID:          job.JobID,
			SubmissionID:   job.SubmissionID,
			ProblemID:      job.ProblemID,
			Status:         "IE",
			Score:          0,
			MaxTimeMS:      0,
			MaxMemoryKB:    0,
			SubtaskTimings: []contracts.SubtaskTimingPayload{},
			CompilerOutput: nil,
			CompletedAt:    nowFn().UTC().Format(time.RFC3339),
		}
	}

	if err := job.Validate(); err != nil {
		return ieResult(fmt.Sprintf("invalid judge job: %v", err))
	}
	if h.Grader == nil {
		return ieResult("judge grader is not configured")
	}

	// Verify read-only problem testdata exists on disk before launching dmoj-cli.
	initPath := filepath.Join(h.ProblemsDir, job.ProblemID, "init.yml")
	if _, err := os.Stat(initPath); err != nil {
		return ieResult(fmt.Sprintf("problem testdata missing at %s: %v", initPath, err))
	}

	parsed, err := h.Grader.Grade(ctx, runner.GradeRequest{
		ProblemID:     job.ProblemID,
		Language:      job.Language,
		SourceCode:    job.SourceCode,
		TimeLimitMS:   job.TimeLimitMS,
		MemoryLimitMB: job.MemoryLimitMB,
		SubtaskTiers:  job.SubtaskTiers,
	})
	if err != nil {
		return ieResult(fmt.Sprintf("sandbox execution error: %v", err))
	}

	timings := parsed.SubtaskTimings
	if timings == nil {
		timings = []contracts.SubtaskTimingPayload{}
	}
	if parsed.Status == "IE" {
		reason := parsed.CompilerOutput
		if reason == "" {
			reason = "judge runner returned IE"
		}
		return ieResult(reason)
	}

	var compPtr *string
	if parsed.Status == "CE" && parsed.CompilerOutput != "" {
		comp := parsed.CompilerOutput
		compPtr = &comp
	}

	return contracts.JudgeResultMessage{
		JobID:          job.JobID,
		SubmissionID:   job.SubmissionID,
		ProblemID:      job.ProblemID,
		Status:         parsed.Status,
		Score:          parsed.Score,
		MaxTimeMS:      parsed.MaxTimeMS,
		MaxMemoryKB:    parsed.MaxMemoryKB,
		SubtaskTimings: timings,
		CompilerOutput: compPtr,
		CompletedAt:    nowFn().UTC().Format(time.RFC3339),
	}
}
