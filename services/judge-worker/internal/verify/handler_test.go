package verify

import (
	"archive/zip"
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/runner"
)

type fakeBuilder struct {
	compileErr error
	genErr     error
	runErr     error
}

func (f *fakeBuilder) GenerateInput(_ context.Context, _ string, maxN int, seed int) ([]byte, error) {
	if f.genErr != nil {
		return nil, f.genErr
	}
	return []byte(fmt.Sprintf("%d %d\n", maxN, seed)), nil
}

func (f *fakeBuilder) CompileReference(_ context.Context, _, binPath string) error {
	if f.compileErr != nil {
		return f.compileErr
	}
	return os.WriteFile(binPath, []byte("fake-bin"), 0o700)
}

func (f *fakeBuilder) RunReference(_ context.Context, _ string, input []byte, _ time.Duration) ([]byte, error) {
	if f.runErr != nil {
		return nil, f.runErr
	}
	return input, nil
}

type fakeGrader struct {
	result runner.ParsedRun
	err    error
	called bool
}

func (g *fakeGrader) Grade(_ context.Context, _ runner.GradeRequest) (runner.ParsedRun, error) {
	g.called = true
	return g.result, g.err
}

func sampleVerifyJob() contracts.VerifyJobMessage {
	return contracts.VerifyJobMessage{
		JobID:                "55555555-5555-4555-8555-555555555501",
		ProblemID:            "33333333-3333-4333-8333-333333333301",
		GeneratorCode:        "print(1)",
		ReferenceSolutionCPP: "int main(){return 0;}",
		TimeLimitMS:          2000,
		MemoryLimitMB:        256,
		SubtaskTiers: []contracts.SubtaskTierPayload{
			{Tier: 1, MaxN: 100, Points: 25, TimeLimitMS: 2000},
			{Tier: 2, MaxN: 1000, Points: 25, TimeLimitMS: 2000},
			{Tier: 3, MaxN: 10000, Points: 25, TimeLimitMS: 2000},
			{Tier: 4, MaxN: 100000, Points: 25, TimeLimitMS: 2000},
		},
	}
}

func TestVerifyHandler_SuccessWritesInitAndZip(t *testing.T) {
	dir := t.TempDir()
	grader := &fakeGrader{
		result: runner.ParsedRun{
			Status: "AC",
			Score:  100,
			SubtaskTimings: []contracts.SubtaskTimingPayload{
				{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 2, MemoryKB: 3100, PassedCases: 2, TotalCases: 2},
				{Tier: 2, MaxN: 1000, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 2, TotalCases: 2},
				{Tier: 3, MaxN: 10000, Status: "AC", TimeMS: 12, MemoryKB: 3600, PassedCases: 2, TotalCases: 2},
				{Tier: 4, MaxN: 100000, Status: "AC", TimeMS: 45, MemoryKB: 5120, PassedCases: 2, TotalCases: 2},
			},
		},
	}
	h := &Handler{
		ProblemsDir:  dir,
		CasesPerTier: 2,
		Builder:      &fakeBuilder{},
		Grader:       grader,
		Now:          func() time.Time { return time.Date(2026, 12, 3, 1, 0, 0, 0, time.UTC) },
	}

	res := h.Handle(context.Background(), sampleVerifyJob())
	if !res.Verified || res.ErrorCode != nil || len(res.SubtaskBenchmarks) != 4 {
		t.Fatalf("expected verified=true with 4 benchmarks, got %+v", res)
	}
	if !grader.called {
		t.Fatal("expected cptbox grader to be invoked")
	}

	// Confirm init.yml and data.zip exist with 8 inputs + 8 outputs = 16 entries.
	probDir := filepath.Join(dir, "33333333-3333-4333-8333-333333333301")
	if _, err := os.Stat(filepath.Join(probDir, "init.yml")); err != nil {
		t.Fatalf("missing init.yml: %v", err)
	}
	zr, err := zip.OpenReader(filepath.Join(probDir, "data.zip"))
	if err != nil {
		t.Fatalf("open data.zip: %v", err)
	}
	defer zr.Close()
	if len(zr.File) != 16 {
		t.Fatalf("expected 16 files in data.zip, got %d", len(zr.File))
	}
}

func TestVerifyHandler_ReferenceTLEClearsDirAndFails(t *testing.T) {
	dir := t.TempDir()
	h := &Handler{
		ProblemsDir:  dir,
		CasesPerTier: 2,
		Builder:      &fakeBuilder{},
		Grader: &fakeGrader{
			result: runner.ParsedRun{
				Status: "TLE",
				Score:  50,
				SubtaskTimings: []contracts.SubtaskTimingPayload{
					{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 2, MemoryKB: 3100, PassedCases: 2, TotalCases: 2},
					{Tier: 2, MaxN: 1000, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 2, TotalCases: 2},
					{Tier: 3, MaxN: 10000, Status: "TLE", TimeMS: 2001, MemoryKB: 4000, PassedCases: 0, TotalCases: 2},
					{Tier: 4, MaxN: 100000, Status: "TLE", TimeMS: 2001, MemoryKB: 4000, PassedCases: 0, TotalCases: 2},
				},
			},
		},
		Now: time.Now,
	}

	res := h.Handle(context.Background(), sampleVerifyJob())
	if res.Verified || res.ErrorCode == nil || *res.ErrorCode != "REFERENCE_VERIFICATION_FAILED" {
		t.Fatalf("expected REFERENCE_VERIFICATION_FAILED, got %+v", res)
	}
	// Broken problem directory must be removed after failed verification.
	if _, err := os.Stat(filepath.Join(dir, "33333333-3333-4333-8333-333333333301")); !os.IsNotExist(err) {
		t.Fatalf("expected broken problem dir to be cleaned up, stat err=%v", err)
	}
}

func TestVerifyHandler_RejectsPathTraversalAndGeneratorError(t *testing.T) {
	dir := t.TempDir()
	h := &Handler{
		ProblemsDir:  dir,
		CasesPerTier: 1,
		Builder:      &fakeBuilder{genErr: errors.New("syntax error")},
		Grader:       &fakeGrader{},
	}

	bad := sampleVerifyJob()
	bad.ProblemID = "../escape"
	res := h.Handle(context.Background(), bad)
	if res.Verified || res.ErrorCode == nil || *res.ErrorCode != "INVALID_VERIFY_JOB" {
		t.Fatalf("expected INVALID_VERIFY_JOB for path traversal, got %+v", res)
	}

	res2 := h.Handle(context.Background(), sampleVerifyJob())
	if res2.Verified || res2.ErrorCode == nil || *res2.ErrorCode != "GENERATOR_FAILED" {
		t.Fatalf("expected GENERATOR_FAILED, got %+v", res2)
	}
}
