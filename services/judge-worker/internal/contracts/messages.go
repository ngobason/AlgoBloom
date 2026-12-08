package contracts

import (
	"fmt"
	"path/filepath"
	"strings"
)

// Canonical Redis Streams and consumer group names locked in contracts/redis-schemas.json.
const (
	StreamVerifyJobs    = "verify_jobs"
	StreamVerifyResults = "verify_results"
	StreamJudgeJobs     = "judge_jobs"
	StreamJudgeResults  = "judge_results"

	GroupVerifyWorkers = "cg_verify_workers"
	GroupJudgeWorkers  = "cg_judge_workers"

	PayloadField = "payload"
)

// SubtaskTierPayload matches subtask_tiers[] items in verify_jobs / judge_jobs.
type SubtaskTierPayload struct {
	Tier        int `json:"tier"`
	MaxN        int `json:"max_n"`
	Points      int `json:"points"`
	TimeLimitMS int `json:"time_limit_ms"`
}

// VerifyJobMessage matches contracts/redis-schemas.json verify_jobs payload.
type VerifyJobMessage struct {
	JobID                string               `json:"job_id"`
	ProblemID            string               `json:"problem_id"`
	GeneratorCode        string               `json:"generator_code"`
	ReferenceSolutionCPP string               `json:"reference_solution_cpp"`
	TimeLimitMS          int                  `json:"time_limit_ms"`
	MemoryLimitMB        int                  `json:"memory_limit_mb"`
	SubtaskTiers         []SubtaskTierPayload `json:"subtask_tiers"`
	EnqueuedAt           string               `json:"enqueued_at"`
}

// SubtaskBenchmarkPayload matches verify_results.subtask_benchmarks[].
type SubtaskBenchmarkPayload struct {
	Tier      int    `json:"tier"`
	MaxN      int    `json:"max_n"`
	Status    string `json:"status"`
	TimeMS    int    `json:"time_ms"`
	MemoryKB  int    `json:"memory_kb"`
	TestCount int    `json:"test_count"`
}

// VerifyResultMessage matches contracts/redis-schemas.json verify_results payload.
type VerifyResultMessage struct {
	JobID             string                    `json:"job_id"`
	ProblemID         string                    `json:"problem_id"`
	Verified          bool                      `json:"verified"`
	StoragePath       string                    `json:"storage_path"`
	SubtaskBenchmarks []SubtaskBenchmarkPayload `json:"subtask_benchmarks"`
	ErrorCode         *string                   `json:"error_code"`
	ErrorMessage      *string                   `json:"error_message"`
	CompletedAt       string                    `json:"completed_at"`
}

// JudgeJobMessage matches contracts/redis-schemas.json judge_jobs payload.
type JudgeJobMessage struct {
	JobID         string               `json:"job_id"`
	SubmissionID  string               `json:"submission_id"`
	ProblemID     string               `json:"problem_id"`
	StoragePath   string               `json:"storage_path"`
	Language      string               `json:"language"`
	SourceCode    string               `json:"source_code"`
	TimeLimitMS   int                  `json:"time_limit_ms"`
	MemoryLimitMB int                  `json:"memory_limit_mb"`
	SubtaskTiers  []SubtaskTierPayload `json:"subtask_tiers"`
	EnqueuedAt    string               `json:"enqueued_at"`
}

// SubtaskTimingPayload matches judge_results.subtask_timings[].
type SubtaskTimingPayload struct {
	Tier        int    `json:"tier"`
	MaxN        int    `json:"max_n"`
	Status      string `json:"status"`
	TimeMS      int    `json:"time_ms"`
	MemoryKB    int    `json:"memory_kb"`
	PassedCases int    `json:"passed_cases"`
	TotalCases  int    `json:"total_cases"`
}

// JudgeResultMessage matches contracts/redis-schemas.json judge_results payload.
type JudgeResultMessage struct {
	JobID          string                 `json:"job_id"`
	SubmissionID   string                 `json:"submission_id"`
	ProblemID      string                 `json:"problem_id"`
	Status         string                 `json:"status"`
	Score          int                    `json:"score"`
	MaxTimeMS      int                    `json:"max_time_ms"`
	MaxMemoryKB    int                    `json:"max_memory_kb"`
	SubtaskTimings []SubtaskTimingPayload `json:"subtask_timings"`
	CompilerOutput *string                `json:"compiler_output"`
	CompletedAt    string                 `json:"completed_at"`
}

// ValidateProblemID rejects empty IDs or path-traversal attempts so filesystem joins stay jailed under problemsDir.
func ValidateProblemID(id string) error {
	trimmed := strings.TrimSpace(id)
	if trimmed == "" {
		return fmt.Errorf("problem_id must not be empty")
	}
	if trimmed != id || trimmed == "." || trimmed == ".." {
		return fmt.Errorf("invalid problem_id %q", id)
	}
	if strings.ContainsAny(id, `/\`) || filepath.Base(id) != id {
		return fmt.Errorf("problem_id %q must be a single path segment", id)
	}
	return nil
}

// Validate checks required invariants on a VerifyJobMessage before execution.
func (m VerifyJobMessage) Validate() error {
	if strings.TrimSpace(m.JobID) == "" {
		return fmt.Errorf("job_id is required")
	}
	if err := ValidateProblemID(m.ProblemID); err != nil {
		return err
	}
	if strings.TrimSpace(m.GeneratorCode) == "" {
		return fmt.Errorf("generator_code is required")
	}
	if strings.TrimSpace(m.ReferenceSolutionCPP) == "" {
		return fmt.Errorf("reference_solution_cpp is required")
	}
	if len(m.SubtaskTiers) == 0 {
		return fmt.Errorf("subtask_tiers must not be empty")
	}
	for _, t := range m.SubtaskTiers {
		if t.Tier <= 0 || t.MaxN <= 0 || t.Points <= 0 {
			return fmt.Errorf("invalid subtask tier %+v", t)
		}
	}
	return nil
}

// Validate checks required invariants on a JudgeJobMessage before execution.
func (m JudgeJobMessage) Validate() error {
	if strings.TrimSpace(m.JobID) == "" {
		return fmt.Errorf("job_id is required")
	}
	if strings.TrimSpace(m.SubmissionID) == "" {
		return fmt.Errorf("submission_id is required")
	}
	if err := ValidateProblemID(m.ProblemID); err != nil {
		return err
	}
	if strings.TrimSpace(m.SourceCode) == "" {
		return fmt.Errorf("source_code is required")
	}
	if strings.TrimSpace(m.Language) == "" {
		return fmt.Errorf("language is required")
	}
	return nil
}
