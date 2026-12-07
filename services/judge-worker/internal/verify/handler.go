package verify

import (
	"archive/zip"
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/runner"
)

const (
	defaultCasesPerTier = 3
	maxOutputBytes      = 32 << 20 // 32 MiB cap per generated test file
)

// TestCaseBuilder abstracts executing generator.py + compiling/running reference.cpp
// so verify orchestration can be unit-tested deterministically without real g++/python3.
type TestCaseBuilder interface {
	GenerateInput(ctx context.Context, generatorPath string, maxN int, seed int) ([]byte, error)
	CompileReference(ctx context.Context, srcPath, binPath string) error
	RunReference(ctx context.Context, binPath string, input []byte, timeLimit time.Duration) ([]byte, error)
}

// Handler executes Issue #9: self-verifies AI-generated problems across 4 tiers on /data/problems:rw.
type Handler struct {
	ProblemsDir  string
	CasesPerTier int
	Builder      TestCaseBuilder
	Grader       runner.Grader
	Now          func() time.Time
}

// NewHandler constructs a production Verify Handler backed by python3, g++14, and dmoj-cli (cptbox).
func NewHandler(problemsDir string, casesPerTier int, grader runner.Grader) *Handler {
	if casesPerTier <= 0 {
		casesPerTier = defaultCasesPerTier
	}
	return &Handler{
		ProblemsDir:  problemsDir,
		CasesPerTier: casesPerTier,
		Builder:      NewLocalTestCaseBuilder(),
		Grader:       grader,
		Now:          time.Now,
	}
}

// Handle generates 4-tier testcases into /data/problems/<problem_id>, writes init.yml + data.zip,
// runs reference_solution_cpp inside cptbox via dmoj-cli, and returns a VerifyResultMessage.
func (h *Handler) Handle(ctx context.Context, job contracts.VerifyJobMessage) contracts.VerifyResultMessage {
	nowFn := h.Now
	if nowFn == nil {
		nowFn = time.Now
	}
	storagePath := filepath.Join(h.ProblemsDir, job.ProblemID)

	failResult := func(code, msg string, benchmarks []contracts.SubtaskBenchmarkPayload) contracts.VerifyResultMessage {
		if benchmarks == nil {
			benchmarks = []contracts.SubtaskBenchmarkPayload{}
		}
		c := code
		m := msg
		return contracts.VerifyResultMessage{
			JobID:             job.JobID,
			ProblemID:         job.ProblemID,
			Verified:          false,
			StoragePath:       storagePath,
			SubtaskBenchmarks: benchmarks,
			ErrorCode:         &c,
			ErrorMessage:      &m,
			CompletedAt:       nowFn().UTC().Format(time.RFC3339),
		}
	}

	if err := job.Validate(); err != nil {
		return failResult("INVALID_VERIFY_JOB", err.Error(), nil)
	}
	if h.Builder == nil || h.Grader == nil {
		return failResult("WORKER_MISCONFIGURED", "verify builder or grader is nil", nil)
	}

	casesPerTier := h.CasesPerTier
	if casesPerTier <= 0 {
		casesPerTier = defaultCasesPerTier
	}

	workDir, err := os.MkdirTemp("", "algobloom-verify-*")
	if err != nil {
		return failResult("WORKER_IO_ERROR", fmt.Sprintf("create work dir: %v", err), nil)
	}
	defer os.RemoveAll(workDir)

	genPath := filepath.Join(workDir, "generator.py")
	refSrcPath := filepath.Join(workDir, "reference.cpp")
	refBinPath := filepath.Join(workDir, "reference_bin")

	if err := os.WriteFile(genPath, []byte(job.GeneratorCode), 0o600); err != nil {
		return failResult("WORKER_IO_ERROR", fmt.Sprintf("write generator.py: %v", err), nil)
	}
	if err := os.WriteFile(refSrcPath, []byte(job.ReferenceSolutionCPP), 0o600); err != nil {
		return failResult("WORKER_IO_ERROR", fmt.Sprintf("write reference.cpp: %v", err), nil)
	}

	// 1. Compile reference solution once to generate expected .out files.
	if err := h.Builder.CompileReference(ctx, refSrcPath, refBinPath); err != nil {
		return failResult("REFERENCE_COMPILE_ERROR", err.Error(), nil)
	}

	sortedTiers := make([]contracts.SubtaskTierPayload, len(job.SubtaskTiers))
	copy(sortedTiers, job.SubtaskTiers)
	sort.Slice(sortedTiers, func(i, j int) bool { return sortedTiers[i].Tier < sortedTiers[j].Tier })

	// 2. Generate inputs and expected outputs for every tier and pack into data.zip.
	var zipBuf bytes.Buffer
	zw := zip.NewWriter(&zipBuf)

	for _, tier := range sortedTiers {
		tl := time.Duration(tier.TimeLimitMS) * time.Millisecond
		if tl <= 0 {
			tl = time.Duration(job.TimeLimitMS) * time.Millisecond
		}
		if tl <= 0 {
			tl = 2 * time.Second
		}
		// Allow generous margin when producing reference outputs; strict TL is enforced by cptbox below.
		refBudget := tl*3 + 2*time.Second

		for k := 1; k <= casesPerTier; k++ {
			seed := tier.Tier*1000 + k
			inBytes, err := h.Builder.GenerateInput(ctx, genPath, tier.MaxN, seed)
			if err != nil {
				_ = zw.Close()
				return failResult("GENERATOR_FAILED", fmt.Sprintf("tier %d case %d: %v", tier.Tier, k, err), nil)
			}
			if len(bytes.TrimSpace(inBytes)) == 0 {
				_ = zw.Close()
				return failResult("GENERATOR_EMPTY_OUTPUT", fmt.Sprintf("tier %d case %d produced empty input", tier.Tier, k), nil)
			}

			outBytes, err := h.Builder.RunReference(ctx, refBinPath, inBytes, refBudget)
			if err != nil {
				_ = zw.Close()
				return failResult("REFERENCE_RUNTIME_ERROR", fmt.Sprintf("tier %d case %d: %v", tier.Tier, k, err), nil)
			}
			if len(bytes.TrimSpace(outBytes)) == 0 {
				_ = zw.Close()
				return failResult("REFERENCE_EMPTY_OUTPUT", fmt.Sprintf("tier %d case %d produced empty output", tier.Tier, k), nil)
			}

			if err := writeZipEntry(zw, fmt.Sprintf("%d.%d.in", tier.Tier, k), inBytes); err != nil {
				_ = zw.Close()
				return failResult("ZIP_WRITE_ERROR", err.Error(), nil)
			}
			if err := writeZipEntry(zw, fmt.Sprintf("%d.%d.out", tier.Tier, k), outBytes); err != nil {
				_ = zw.Close()
				return failResult("ZIP_WRITE_ERROR", err.Error(), nil)
			}
		}
	}

	if err := zw.Close(); err != nil {
		return failResult("ZIP_CLOSE_ERROR", err.Error(), nil)
	}

	initYAML, err := runner.BuildInitYAML(sortedTiers, casesPerTier)
	if err != nil {
		return failResult("INIT_YAML_ERROR", err.Error(), nil)
	}

	// 3. Stage problem directory cleanly on /data/problems:rw before running cptbox verification.
	if err := writeProblemDir(h.ProblemsDir, job.ProblemID, initYAML, zipBuf.Bytes()); err != nil {
		return failResult("STORAGE_WRITE_ERROR", err.Error(), nil)
	}

	// 4. Self-verify reference_solution_cpp inside cptbox via dmoj-cli across all tiers.
	parsed, gradeErr := h.Grader.Grade(ctx, runner.GradeRequest{
		ProblemID:     job.ProblemID,
		Language:      "cpp20",
		SourceCode:    job.ReferenceSolutionCPP,
		TimeLimitMS:   job.TimeLimitMS,
		MemoryLimitMB: job.MemoryLimitMB,
		SubtaskTiers:  sortedTiers,
	})

	benchmarks := make([]contracts.SubtaskBenchmarkPayload, 0, len(parsed.SubtaskTimings))
	for _, t := range parsed.SubtaskTimings {
		benchmarks = append(benchmarks, contracts.SubtaskBenchmarkPayload{
			Tier:      t.Tier,
			MaxN:      t.MaxN,
			Status:    t.Status,
			TimeMS:    t.TimeMS,
			MemoryKB:  t.MemoryKB,
			TestCount: t.TotalCases,
		})
	}

	if gradeErr != nil {
		_ = os.RemoveAll(storagePath)
		return failResult("VERIFY_GRADER_ERROR", gradeErr.Error(), benchmarks)
	}
	if parsed.Status != "AC" || len(benchmarks) != len(sortedTiers) {
		_ = os.RemoveAll(storagePath)
		msg := fmt.Sprintf("reference solution failed self-verification (status=%s, score=%d, verified_tiers=%d/%d)",
			parsed.Status, parsed.Score, len(benchmarks), len(sortedTiers))
		if parsed.CompilerOutput != "" {
			msg += ": " + parsed.CompilerOutput
		}
		return failResult("REFERENCE_VERIFICATION_FAILED", msg, benchmarks)
	}

	return contracts.VerifyResultMessage{
		JobID:             job.JobID,
		ProblemID:         job.ProblemID,
		Verified:          true,
		StoragePath:       storagePath,
		SubtaskBenchmarks: benchmarks,
		ErrorCode:         nil,
		ErrorMessage:      nil,
		CompletedAt:       nowFn().UTC().Format(time.RFC3339),
	}
}

func writeZipEntry(zw *zip.Writer, name string, data []byte) error {
	w, err := zw.Create(name)
	if err != nil {
		return fmt.Errorf("create zip entry %s: %w", name, err)
	}
	if _, err := w.Write(data); err != nil {
		return fmt.Errorf("write zip entry %s: %w", name, err)
	}
	return nil
}

func writeProblemDir(problemsDir, problemID string, initYAML, zipBytes []byte) error {
	if err := os.MkdirAll(problemsDir, 0o755); err != nil {
		return fmt.Errorf("mkdir problems dir: %w", err)
	}
	targetDir := filepath.Join(problemsDir, problemID)
	stageDir, err := os.MkdirTemp(problemsDir, ".stage-"+problemID+"-*")
	if err != nil {
		return fmt.Errorf("create stage dir: %w", err)
	}
	cleanupStage := true
	defer func() {
		if cleanupStage {
			_ = os.RemoveAll(stageDir)
		}
	}()

	if err := os.Chmod(stageDir, 0o755); err != nil {
		return fmt.Errorf("chmod stage dir: %w", err)
	}
	if err := os.WriteFile(filepath.Join(stageDir, "init.yml"), initYAML, 0o644); err != nil {
		return fmt.Errorf("write init.yml: %w", err)
	}
	if err := os.WriteFile(filepath.Join(stageDir, "data.zip"), zipBytes, 0o644); err != nil {
		return fmt.Errorf("write data.zip: %w", err)
	}

	if err := os.RemoveAll(targetDir); err != nil {
		return fmt.Errorf("clear existing problem dir: %w", err)
	}
	if err := os.Rename(stageDir, targetDir); err != nil {
		return fmt.Errorf("promote staged problem dir: %w", err)
	}
	cleanupStage = false
	return nil
}

// LocalTestCaseBuilder executes python3 and g++ directly inside the verify worker container.
type LocalTestCaseBuilder struct {
	PythonBin string
	GPPBin    string
}

// NewLocalTestCaseBuilder constructs a LocalTestCaseBuilder using standard container paths.
func NewLocalTestCaseBuilder() *LocalTestCaseBuilder {
	return &LocalTestCaseBuilder{
		PythonBin: "python3",
		GPPBin:    "g++",
	}
}

func (b *LocalTestCaseBuilder) GenerateInput(ctx context.Context, generatorPath string, maxN int, seed int) ([]byte, error) {
	runCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()

	cmd := exec.CommandContext(runCtx, b.PythonBin, generatorPath, strconv.Itoa(maxN), strconv.Itoa(seed))
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &limitedBuffer{buf: &stdout, max: maxOutputBytes}
	cmd.Stderr = &limitedBuffer{buf: &stderr, max: 8192}

	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("python3 generator exited with %v: %s", err, strings.TrimSpace(stderr.String()))
	}
	return stdout.Bytes(), nil
}

func (b *LocalTestCaseBuilder) CompileReference(ctx context.Context, srcPath, binPath string) error {
	runCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()

	cmd := exec.CommandContext(runCtx, b.GPPBin, "-O2", "-std=c++20", srcPath, "-o", binPath)
	var stderr bytes.Buffer
	cmd.Stderr = &limitedBuffer{buf: &stderr, max: 8192}
	if err := cmd.Run(); err != nil {
		return fmt.Errorf("g++ compile failed (%v): %s", err, strings.TrimSpace(stderr.String()))
	}
	return nil
}

func (b *LocalTestCaseBuilder) RunReference(ctx context.Context, binPath string, input []byte, timeLimit time.Duration) ([]byte, error) {
	runCtx, cancel := context.WithTimeout(ctx, timeLimit)
	defer cancel()

	cmd := exec.CommandContext(runCtx, binPath)
	cmd.Stdin = bytes.NewReader(input)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &limitedBuffer{buf: &stdout, max: maxOutputBytes}
	cmd.Stderr = &limitedBuffer{buf: &stderr, max: 8192}

	if err := cmd.Run(); err != nil {
		return nil, fmt.Errorf("reference binary failed (%v): %s", err, strings.TrimSpace(stderr.String()))
	}
	return stdout.Bytes(), nil
}

type limitedBuffer struct {
	buf *bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	remaining := l.max - l.buf.Len()
	if remaining <= 0 {
		return 0, fmt.Errorf("output exceeded %d bytes", l.max)
	}
	if len(p) > remaining {
		_, _ = l.buf.Write(p[:remaining])
		return remaining, fmt.Errorf("output exceeded %d bytes", l.max)
	}
	return l.buf.Write(p)
}
