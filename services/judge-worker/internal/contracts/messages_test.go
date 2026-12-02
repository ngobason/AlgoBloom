package contracts

import "testing"

func TestValidateProblemID(t *testing.T) {
	for _, valid := range []string{"33333333-3333-4333-8333-333333333301", "spike-lis"} {
		if err := ValidateProblemID(valid); err != nil {
			t.Fatalf("expected valid problem_id %q, got %v", valid, err)
		}
	}
	for _, invalid := range []string{"", "  ", ".", "..", "../etc", "a/b", `a\b`} {
		if err := ValidateProblemID(invalid); err == nil {
			t.Fatalf("expected invalid problem_id %q to fail", invalid)
		}
	}
}

func TestVerifyAndJudgeJobValidate(t *testing.T) {
	vj := VerifyJobMessage{
		JobID:                "job-1",
		ProblemID:            "prob-1",
		GeneratorCode:        "print(1)",
		ReferenceSolutionCPP: "int main(){}",
		SubtaskTiers:         []SubtaskTierPayload{{Tier: 1, MaxN: 100, Points: 100, TimeLimitMS: 2000}},
	}
	if err := vj.Validate(); err != nil {
		t.Fatalf("expected valid verify job, got %v", err)
	}
	vj.SubtaskTiers = nil
	if err := vj.Validate(); err == nil {
		t.Fatal("expected empty subtask_tiers to fail")
	}

	jj := JudgeJobMessage{
		JobID:        "job-2",
		SubmissionID: "sub-1",
		ProblemID:    "prob-1",
		Language:     "cpp20",
		SourceCode:   "int main(){}",
	}
	if err := jj.Validate(); err != nil {
		t.Fatalf("expected valid judge job, got %v", err)
	}
	jj.SourceCode = "   "
	if err := jj.Validate(); err == nil {
		t.Fatal("expected blank source_code to fail")
	}
}
