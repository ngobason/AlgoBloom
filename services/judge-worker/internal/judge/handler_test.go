package judge

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/runner"
)

type stubGrader struct {
	res runner.ParsedRun
	err error
}

func (s *stubGrader) Grade(_ context.Context, _ runner.GradeRequest) (runner.ParsedRun, error) {
	return s.res, s.err
}

func TestJudgeHandler_SuccessAndMissingTestdata(t *testing.T) {
	dir := t.TempDir()
	probID := "33333333-3333-4333-8333-333333333301"
	probDir := filepath.Join(dir, probID)
	if err := os.MkdirAll(probDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(probDir, "init.yml"), []byte("archive: data.zip\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	h := &Handler{
		ProblemsDir: dir,
		Grader: &stubGrader{
			res: runner.ParsedRun{
				Status:      "TLE",
				Score:       50,
				MaxTimeMS:   2001,
				MaxMemoryKB: 4096,
				SubtaskTimings: []contracts.SubtaskTimingPayload{
					{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 3, TotalCases: 3},
					{Tier: 2, MaxN: 1000, Status: "AC", TimeMS: 45, MemoryKB: 3400, PassedCases: 3, TotalCases: 3},
					{Tier: 3, MaxN: 10000, Status: "TLE", TimeMS: 2001, MemoryKB: 4096, PassedCases: 0, TotalCases: 3},
					{Tier: 4, MaxN: 100000, Status: "TLE", TimeMS: 2001, MemoryKB: 4096, PassedCases: 0, TotalCases: 3},
				},
			},
		},
		Now: func() time.Time { return time.Date(2026, 12, 3, 1, 5, 0, 0, time.UTC) },
	}

	job := contracts.JudgeJobMessage{
		JobID:        "55555555-5555-4555-8555-555555555502",
		SubmissionID: "44444444-4444-4444-8444-444444444401",
		ProblemID:    probID,
		Language:     "cpp20",
		SourceCode:   "int main(){}",
	}

	res := h.Handle(context.Background(), job)
	if res.Status != "TLE" || res.Score != 50 || len(res.SubtaskTimings) != 4 {
		t.Fatalf("unexpected judge result: %+v", res)
	}

	// Missing problem directory must return IE with nil CompilerOutput (never leak host paths).
	missingJob := job
	missingJob.ProblemID = "99999999-9999-4999-8999-999999999999"
	resMissing := h.Handle(context.Background(), missingJob)
	if resMissing.Status != "IE" || resMissing.Score != 0 || resMissing.CompilerOutput != nil {
		t.Fatalf("expected IE/0 with nil CompilerOutput for missing testdata, got %+v", resMissing)
	}
}
