package runner

import (
	"bytes"
	"context"
	"fmt"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
	"gopkg.in/yaml.v3"
)

const (
	maxCompilerOutputBytes = 8192
	defaultTimeLimitMS     = 2000
	defaultMemoryLimitMB   = 256
)

var (
	batchHeaderRe = regexp.MustCompile(`^Batch\s+#(\d+)`)
	testCaseRe    = regexp.MustCompile(`^\s*Test case\s+\d+\s+([A-Z]+)\s+\[([0-9]+(?:\.[0-9]+)?)s\s*\(([0-9]+(?:\.[0-9]+)?)s(?:\s+wall)?\)\s*\|\s*(\d+)kb(?:\s*\|[^\]]*)?\]`)
	testSkipRe    = regexp.MustCompile(`^\s*Test case\s+\d+\s+(?:--+|SC|SK)(?:\s|$)`)
)

// GradeRequest defines inputs for executing one submission inside dmoj-cli + cptbox.
type GradeRequest struct {
	ProblemID     string
	Language      string
	SourceCode    string
	TimeLimitMS   int
	MemoryLimitMB int
	SubtaskTiers  []contracts.SubtaskTierPayload
}

// ParsedRun captures deterministic grading results parsed from dmoj-cli output.
type ParsedRun struct {
	Status         string
	Score          int
	MaxTimeMS      int
	MaxMemoryKB    int
	SubtaskTimings []contracts.SubtaskTimingPayload
	CompilerOutput string
	RawOutput      string
}

// Grader runs untrusted source code against a prepared problem directory inside cptbox.
type Grader interface {
	Grade(ctx context.Context, req GradeRequest) (ParsedRun, error)
}

// MapLanguageToDMOJ maps AlgoBloom API language identifiers to modern DMOJ/judge-server executor IDs.
func MapLanguageToDMOJ(lang string) (dmojLang string, ext string, err error) {
	switch strings.ToLower(strings.TrimSpace(lang)) {
	case "cpp14":
		return "CPP14", ".cpp", nil
	case "cpp17":
		return "CPP17", ".cpp", nil
	case "cpp20":
		return "CPP20", ".cpp", nil
	case "python3":
		return "PY3", ".py", nil
	default:
		return "", "", fmt.Errorf("unsupported language %q", lang)
	}
}

type dmojCaseRef struct {
	In  string `yaml:"in"`
	Out string `yaml:"out"`
}

type dmojBatch struct {
	Batched []dmojCaseRef `yaml:"batched"`
	Points  int           `yaml:"points"`
}

type dmojInitConfig struct {
	Archive   string      `yaml:"archive"`
	TestCases []dmojBatch `yaml:"test_cases"`
}

// BuildInitYAML produces a deterministic DMOJ init.yml with one batch per subtask tier.
func BuildInitYAML(tiers []contracts.SubtaskTierPayload, casesPerTier int) ([]byte, error) {
	if len(tiers) == 0 {
		return nil, fmt.Errorf("tiers must not be empty")
	}
	if casesPerTier <= 0 {
		return nil, fmt.Errorf("casesPerTier must be positive")
	}

	sorted := make([]contracts.SubtaskTierPayload, len(tiers))
	copy(sorted, tiers)
	sort.Slice(sorted, func(i, j int) bool { return sorted[i].Tier < sorted[j].Tier })

	cfg := dmojInitConfig{
		Archive:   "data.zip",
		TestCases: make([]dmojBatch, 0, len(sorted)),
	}
	for _, tier := range sorted {
		cases := make([]dmojCaseRef, 0, casesPerTier)
		for k := 1; k <= casesPerTier; k++ {
			cases = append(cases, dmojCaseRef{
				In:  fmt.Sprintf("%d.%d.in", tier.Tier, k),
				Out: fmt.Sprintf("%d.%d.out", tier.Tier, k),
			})
		}
		cfg.TestCases = append(cfg.TestCases, dmojBatch{
			Batched: cases,
			Points:  tier.Points,
		})
	}
	return yaml.Marshal(&cfg)
}

// ParseDMOJOutput deterministically parses `dmoj-cli --no-ansi` stdout into contract verdicts and per-tier timings.
func ParseDMOJOutput(raw string, tiers []contracts.SubtaskTierPayload) ParsedRun {
	res := ParsedRun{
		Status:         "IE",
		SubtaskTimings: []contracts.SubtaskTimingPayload{},
		RawOutput:      raw,
	}

	lines := strings.Split(strings.ReplaceAll(raw, "\r\n", "\n"), "\n")

	// 1. Detect Compile Error (CE) fast-path and extract compiler diagnostics.
	for i, line := range lines {
		if strings.Contains(line, "Failed compiling submission!") {
			var diag []string
			for j := i + 1; j < len(lines); j++ {
				if strings.HasPrefix(strings.TrimSpace(lines[j]), "Done grading ") {
					break
				}
				diag = append(diag, lines[j])
			}
			comp := strings.TrimSpace(strings.Join(diag, "\n"))
			if len(comp) > maxCompilerOutputBytes {
				comp = comp[:maxCompilerOutputBytes]
			}
			res.Status = "CE"
			res.Score = 0
			res.CompilerOutput = comp
			return res
		}
	}

	// Build sorted tier metadata map indexed by 1-based batch number.
	sortedTiers := make([]contracts.SubtaskTierPayload, len(tiers))
	copy(sortedTiers, tiers)
	sort.Slice(sortedTiers, func(i, j int) bool { return sortedTiers[i].Tier < sortedTiers[j].Tier })

	type batchAcc struct {
		tier        int
		maxN        int
		points      int
		status      string
		timeMS      int
		memoryKB    int
		passedCases int
		totalCases  int
		seen        bool
	}

	batches := make(map[int]*batchAcc, len(sortedTiers))
	for idx, t := range sortedTiers {
		batchNum := idx + 1
		batches[batchNum] = &batchAcc{
			tier:   t.Tier,
			maxN:   t.MaxN,
			points: t.Points,
			status: "AC",
		}
	}

	currentBatch := 0
	for _, rawLine := range lines {
		trimmed := strings.TrimSpace(rawLine)
		if m := batchHeaderRe.FindStringSubmatch(trimmed); m != nil {
			num, err := strconv.Atoi(m[1])
			if err == nil && num > 0 {
				currentBatch = num
				if _, exists := batches[num]; !exists {
					batches[num] = &batchAcc{tier: num, status: "AC"}
				}
				batches[num].seen = true
			}
			continue
		}

		if currentBatch == 0 {
			continue
		}

		if m := testCaseRe.FindStringSubmatch(rawLine); m != nil {
			acc := batches[currentBatch]
			acc.seen = true
			acc.totalCases++

			st := normalizeDMOJStatus(m[1])
			if st == "AC" {
				acc.passedCases++
			} else {
				acc.status = worseStatus(acc.status, st)
			}

			execSec, _ := strconv.ParseFloat(m[2], 64)
			execMS := int(math.Round(execSec * 1000))
			if execMS > acc.timeMS {
				acc.timeMS = execMS
			}
			memKB, _ := strconv.Atoi(m[4])
			if memKB > acc.memoryKB {
				acc.memoryKB = memKB
			}
			continue
		}

		if testSkipRe.MatchString(rawLine) {
			acc := batches[currentBatch]
			acc.seen = true
			acc.totalCases++
			if acc.status == "AC" {
				acc.status = "IE"
			}
		}
	}

	// Collect ordered batch numbers.
	keys := make([]int, 0, len(batches))
	for k, acc := range batches {
		if acc.seen && acc.totalCases > 0 {
			keys = append(keys, k)
		}
	}
	sort.Ints(keys)

	if len(keys) == 0 {
		res.Status = "IE"
		res.CompilerOutput = "no test case verdicts parsed from dmoj-cli output"
		return res
	}

	overallStatus := "AC"
	totalScore := 0
	maxTimeMS := 0
	maxMemoryKB := 0
	timings := make([]contracts.SubtaskTimingPayload, 0, len(keys))

	for _, k := range keys {
		acc := batches[k]
		if acc.status == "AC" && acc.passedCases == acc.totalCases {
			totalScore += acc.points
		} else if acc.status == "AC" {
			acc.status = "WA"
		}
		overallStatus = worseStatus(overallStatus, acc.status)
		if acc.timeMS > maxTimeMS {
			maxTimeMS = acc.timeMS
		}
		if acc.memoryKB > maxMemoryKB {
			maxMemoryKB = acc.memoryKB
		}
		timings = append(timings, contracts.SubtaskTimingPayload{
			Tier:        acc.tier,
			MaxN:        acc.maxN,
			Status:      acc.status,
			TimeMS:      acc.timeMS,
			MemoryKB:    acc.memoryKB,
			PassedCases: acc.passedCases,
			TotalCases:  acc.totalCases,
		})
	}

	// Fail closed if dmoj-cli terminated early before grading all configured subtask tiers.
	if len(sortedTiers) > 0 && len(keys) < len(sortedTiers) {
		res.Status = "IE"
		res.Score = 0
		res.MaxTimeMS = maxTimeMS
		res.MaxMemoryKB = maxMemoryKB
		res.SubtaskTimings = timings
		res.CompilerOutput = fmt.Sprintf("incomplete judge output: parsed %d of %d subtask tiers", len(keys), len(sortedTiers))
		return res
	}

	if totalScore > 100 {
		totalScore = 100
	}

	res.Status = overallStatus
	res.Score = totalScore
	res.MaxTimeMS = maxTimeMS
	res.MaxMemoryKB = maxMemoryKB
	res.SubtaskTimings = timings
	return res
}

func normalizeDMOJStatus(raw string) string {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "AC":
		return "AC"
	case "WA", "OLE":
		return "WA"
	case "TLE":
		return "TLE"
	case "MLE":
		return "MLE"
	case "RTE", "IR", "RE":
		return "RE"
	case "CE":
		return "CE"
	default:
		return "IE"
	}
}

func statusSeverity(s string) int {
	switch s {
	case "AC":
		return 0
	case "WA":
		return 1
	case "TLE":
		return 2
	case "MLE":
		return 3
	case "RE":
		return 4
	case "IE":
		return 5
	case "CE":
		return 6
	default:
		return 5
	}
}

func worseStatus(a, b string) string {
	if statusSeverity(b) > statusSeverity(a) {
		return b
	}
	return a
}

// DMOJExecutor invokes the container's `dmoj-cli` binary backed by cptbox.
type DMOJExecutor struct {
	CLIBinary  string
	ConfigPath string
	Executors  string
}

// NewDMOJExecutor builds a DMOJExecutor pointing to dmoj-cli and the mounted judge.yml config.
func NewDMOJExecutor(configPath string) *DMOJExecutor {
	if strings.TrimSpace(configPath) == "" {
		configPath = "/etc/algobloom/judge.yml"
	}
	return &DMOJExecutor{
		CLIBinary:  "dmoj-cli",
		ConfigPath: configPath,
		Executors:  "CPP14,CPP17,CPP20,PY3",
	}
}

// Grade writes source code to an isolated temp directory and grades it via dmoj-cli inside cptbox.
func (e *DMOJExecutor) Grade(ctx context.Context, req GradeRequest) (ParsedRun, error) {
	if err := contracts.ValidateProblemID(req.ProblemID); err != nil {
		return ParsedRun{}, err
	}
	dmojLang, ext, err := MapLanguageToDMOJ(req.Language)
	if err != nil {
		return ParsedRun{}, err
	}

	tlMS := req.TimeLimitMS
	if tlMS <= 0 {
		tlMS = defaultTimeLimitMS
	}
	mlMB := req.MemoryLimitMB
	if mlMB <= 0 {
		mlMB = defaultMemoryLimitMB
	}

	tmpDir, err := os.MkdirTemp("", "algobloom-grade-*")
	if err != nil {
		return ParsedRun{}, fmt.Errorf("create temp grade dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	srcPath := filepath.Join(tmpDir, "solution"+ext)
	if err := os.WriteFile(srcPath, []byte(req.SourceCode), 0o600); err != nil {
		return ParsedRun{}, fmt.Errorf("write temp source file: %w", err)
	}

	tlSec := fmt.Sprintf("%.3f", float64(tlMS)/1000.0)
	mlKB := mlMB * 1024

	// Generous outer timeout: compile budget + worst-case per-tier wall budget.
	tiersCount := len(req.SubtaskTiers)
	if tiersCount < 4 {
		tiersCount = 4
	}
	outerBudget := time.Duration(tlMS*tiersCount*6)*time.Millisecond + 25*time.Second
	runCtx, cancel := context.WithTimeout(ctx, outerBudget)
	defer cancel()

	cmd := exec.CommandContext(runCtx, e.CLIBinary, "-c", e.ConfigPath, "--no-ansi", "-e", e.Executors)
	stdinScript := fmt.Sprintf("submit %s %s %s -tl %s -ml %d\nquit\n", req.ProblemID, dmojLang, srcPath, tlSec, mlKB)
	cmd.Stdin = strings.NewReader(stdinScript)

	var combined bytes.Buffer
	cmd.Stdout = &combined
	cmd.Stderr = &combined

	runErr := cmd.Run()
	raw := combined.String()
	parsed := ParseDMOJOutput(raw, req.SubtaskTiers)

	if runErr != nil && parsed.Status != "CE" && (parsed.Status == "IE" || !strings.Contains(raw, "Done grading ")) {
		return parsed, fmt.Errorf("dmoj-cli execution failed: %w (output: %s)", runErr, truncateStr(raw, 512))
	}
	return parsed, nil
}

func truncateStr(s string, maxLen int) string {
	if len(s) <= maxLen {
		return s
	}
	return s[:maxLen] + "..."
}
