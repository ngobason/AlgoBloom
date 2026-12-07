package runner

import (
	"strings"
	"testing"

	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
)

func default4Tiers() []contracts.SubtaskTierPayload {
	return []contracts.SubtaskTierPayload{
		{Tier: 1, MaxN: 100, Points: 20, TimeLimitMS: 2000},
		{Tier: 2, MaxN: 1000, Points: 20, TimeLimitMS: 2000},
		{Tier: 3, MaxN: 10000, Points: 30, TimeLimitMS: 2000},
		{Tier: 4, MaxN: 100000, Points: 30, TimeLimitMS: 2000},
	}
}

func TestMapLanguageToDMOJ(t *testing.T) {
	tests := []struct {
		in      string
		want    string
		wantExt string
		wantErr bool
	}{
		{"cpp14", "CPP14", ".cpp", false},
		{"cpp17", "CPP17", ".cpp", false},
		{"cpp20", "CPP20", ".cpp", false},
		{"python3", "PY3", ".py", false},
		{"rust", "", "", true},
	}
	for _, tc := range tests {
		got, ext, err := MapLanguageToDMOJ(tc.in)
		if (err != nil) != tc.wantErr {
			t.Fatalf("MapLanguageToDMOJ(%q) err=%v wantErr=%v", tc.in, err, tc.wantErr)
		}
		if got != tc.want || ext != tc.wantExt {
			t.Fatalf("MapLanguageToDMOJ(%q) = (%q, %q), want (%q, %q)", tc.in, got, ext, tc.want, tc.wantExt)
		}
	}
}

func TestBuildInitYAML(t *testing.T) {
	raw, err := BuildInitYAML(default4Tiers(), 2)
	if err != nil {
		t.Fatalf("BuildInitYAML: %v", err)
	}
	s := string(raw)
	for _, needle := range []string{"archive: data.zip", "1.1.in", "1.2.out", "4.2.out", "points: 20", "points: 30"} {
		if !strings.Contains(s, needle) {
			t.Fatalf("expected %q in init.yml:\n%s", needle, s)
		}
	}
}

func TestParseDMOJOutput_ACAndTLE(t *testing.T) {
	rawTLE := `
dmoj> Start grading prob-1/2 in CPP14...
Batch #1
  Test case  1 AC [0.004s (0.005s) | 3200kb]
  Test case  2 AC [0.005s (0.006s) | 3240kb]
Batch #2
  Test case  3 AC [0.048s (0.050s) | 3456kb]
  Test case  4 AC [0.042s (0.044s) | 3400kb]
Batch #3
  Test case  5 TLE [2.001s (2.003s) | 4096kb] {RTE, WA}
  Test case  6 ---
Batch #4
  Test case  7 TLE [2.002s (2.004s) | 4096kb] {RTE, WA}
  Test case  8 ---
Done grading prob-1/2.
`
	res := ParseDMOJOutput(rawTLE, default4Tiers())
	if res.Status != "TLE" {
		t.Fatalf("expected TLE, got %s", res.Status)
	}
	if res.Score != 40 {
		t.Fatalf("expected score 40 (tiers 1+2 = 20+20), got %d", res.Score)
	}
	if res.MaxTimeMS != 2002 || res.MaxMemoryKB != 4096 {
		t.Fatalf("unexpected max stats: time=%d mem=%d", res.MaxTimeMS, res.MaxMemoryKB)
	}
	if len(res.SubtaskTimings) != 4 {
		t.Fatalf("expected 4 subtask timings, got %d", len(res.SubtaskTimings))
	}
	if res.SubtaskTimings[0].PassedCases != 2 || res.SubtaskTimings[0].TotalCases != 2 || res.SubtaskTimings[0].Status != "AC" {
		t.Fatalf("unexpected tier 1 timing: %+v", res.SubtaskTimings[0])
	}
	if res.SubtaskTimings[2].PassedCases != 0 || res.SubtaskTimings[2].TotalCases != 2 || res.SubtaskTimings[2].Status != "TLE" {
		t.Fatalf("unexpected tier 3 timing: %+v", res.SubtaskTimings[2])
	}
}

func TestParseDMOJOutput_CE(t *testing.T) {
	rawCE := `
dmoj> Start grading spike-lis/3 in CPP14...
Failed compiling submission!
spike-lis.cpp: In function 'int main()':
spike-lis.cpp:1:14: error: 'broken_syntax' was not declared in this scope
 int main() { broken_syntax }
              ^
Done grading spike-lis/3.
`
	res := ParseDMOJOutput(rawCE, default4Tiers())
	if res.Status != "CE" || res.Score != 0 {
		t.Fatalf("expected CE/0, got %s/%d", res.Status, res.Score)
	}
	if len(res.SubtaskTimings) != 0 {
		t.Fatalf("expected empty timings for CE, got %d", len(res.SubtaskTimings))
	}
	if !strings.Contains(res.CompilerOutput, "broken_syntax") {
		t.Fatalf("expected compiler diagnostic, got %q", res.CompilerOutput)
	}
}

func TestParseDMOJOutput_RTEMappedToRE(t *testing.T) {
	rawRE := `
Batch #1
  Test case  1 AC [0.002s (0.003s) | 2500kb]
Batch #2
  Test case  2 RTE [0.005s (0.006s) | 2600kb]
`
	res := ParseDMOJOutput(rawRE, default4Tiers()[:2])
	if res.Status != "RE" || res.Score != 20 {
		t.Fatalf("expected RE/20, got %s/%d", res.Status, res.Score)
	}
	if res.SubtaskTimings[1].Status != "RE" {
		t.Fatalf("expected tier 2 RE, got %s", res.SubtaskTimings[1].Status)
	}
}

func TestParseDMOJOutput_ModernFormatAndSkip(t *testing.T) {
	rawModern := `
Start grading prob-1/5 in CPP20...
Batch #1
  Test case  1 AC [0.002s (0.003s wall) | 3412kb | 2 switches (0 involuntary)]
Batch #2
  Test case  2 TLE [1.001s (1.004s wall) | 3500kb | 14 switches (2 involuntary)]
  Test case  3 --
Done grading prob-1/5.
`
	res := ParseDMOJOutput(rawModern, default4Tiers()[:2])
	if res.Status != "TLE" || res.Score != 20 {
		t.Fatalf("expected TLE/20, got %s/%d", res.Status, res.Score)
	}
	if res.SubtaskTimings[1].TotalCases != 2 {
		t.Fatalf("expected 2 cases in batch 2 (with -- skip), got %d", res.SubtaskTimings[1].TotalCases)
	}
}

func TestParseDMOJOutput_TruncatedRunFailsClosedToIE(t *testing.T) {
	rawTruncated := `
Start grading prob-1/6 in CPP20...
Batch #1
  Test case  1 AC [0.002s (0.003s wall) | 3412kb | 2 switches (0 involuntary)]
`
	res := ParseDMOJOutput(rawTruncated, default4Tiers())
	if res.Status != "IE" || res.Score != 0 {
		t.Fatalf("expected truncated run to fail closed to IE/0, got %s/%d", res.Status, res.Score)
	}
}
