package redis_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	goredis "github.com/redis/go-redis/v9"

	gwredis "github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/redis"
)

func TestStreamBroker_PublishAndConsumeVerifyAndJudgeResults(t *testing.T) {
	mr := miniredis.RunT(t)
	client := goredis.NewClient(&goredis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })

	broker := gwredis.NewStreamBroker(client)
	ctx := context.Background()

	if err := broker.EnsureConsumerGroups(ctx); err != nil {
		t.Fatalf("EnsureConsumerGroups: %v", err)
	}
	// Idempotent second call must succeed.
	if err := broker.EnsureConsumerGroups(ctx); err != nil {
		t.Fatalf("EnsureConsumerGroups second call: %v", err)
	}

	// Publish verify_jobs and judge_jobs and verify `payload` field key.
	if _, err := broker.PublishVerifyJob(ctx, gwredis.VerifyJobMessage{
		JobID:                "55555555-5555-4555-8555-555555555501",
		ProblemID:            "33333333-3333-4333-8333-333333333301",
		GeneratorCode:        "print(1)",
		ReferenceSolutionCPP: "int main(){}",
		TimeLimitMS:          2000,
		MemoryLimitMB:        256,
		SubtaskTiers:         []gwredis.SubtaskTierPayload{{Tier: 1, MaxN: 100, Points: 100, TimeLimitMS: 2000}},
		EnqueuedAt:           "2026-12-01T15:00:00Z",
	}); err != nil {
		t.Fatalf("PublishVerifyJob: %v", err)
	}

	if _, err := broker.PublishJudgeJob(ctx, gwredis.JudgeJobMessage{
		JobID:         "55555555-5555-4555-8555-555555555502",
		SubmissionID:  "44444444-4444-4444-8444-444444444401",
		ProblemID:     "33333333-3333-4333-8333-333333333301",
		StoragePath:   "/data/problems/33333333-3333-4333-8333-333333333301",
		Language:      "cpp20",
		SourceCode:    "int main(){}",
		TimeLimitMS:   2000,
		MemoryLimitMB: 256,
		SubtaskTiers:  []gwredis.SubtaskTierPayload{{Tier: 1, MaxN: 100, Points: 100, TimeLimitMS: 2000}},
		EnqueuedAt:    "2026-12-01T15:00:00Z",
	}); err != nil {
		t.Fatalf("PublishJudgeJob: %v", err)
	}

	verifyEntries, err := client.XRange(ctx, gwredis.StreamVerifyJobs, "-", "+").Result()
	if err != nil || len(verifyEntries) != 1 {
		t.Fatalf("expected 1 verify_jobs entry, got len=%d err=%v", len(verifyEntries), err)
	}
	if _, ok := verifyEntries[0].Values[gwredis.PayloadField].(string); !ok {
		t.Fatalf("expected string payload field on verify_jobs, got %#v", verifyEntries[0].Values)
	}

	// Push results onto verify_results and judge_results and verify XREADGROUP + XACK.
	verifyResBytes, _ := json.Marshal(gwredis.VerifyResultMessage{
		JobID:       "55555555-5555-4555-8555-555555555501",
		ProblemID:   "33333333-3333-4333-8333-333333333301",
		Verified:    true,
		StoragePath: "/data/problems/33333333-3333-4333-8333-333333333301",
		SubtaskBenchmarks: []gwredis.SubtaskBenchmarkPayload{
			{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 2, MemoryKB: 3000, TestCount: 5},
		},
		CompletedAt: "2026-12-01T15:00:05Z",
	})
	if err := client.XAdd(ctx, &goredis.XAddArgs{
		Stream: gwredis.StreamVerifyResults,
		Values: map[string]any{gwredis.PayloadField: string(verifyResBytes)},
	}).Err(); err != nil {
		t.Fatalf("xadd verify_results: %v", err)
	}

	judgeResBytes, _ := json.Marshal(gwredis.JudgeResultMessage{
		JobID:        "55555555-5555-4555-8555-555555555502",
		SubmissionID: "44444444-4444-4444-8444-444444444401",
		ProblemID:    "33333333-3333-4333-8333-333333333301",
		Status:       "TLE",
		Score:        50,
		MaxTimeMS:    2001,
		MaxMemoryKB:  4096,
		SubtaskTimings: []gwredis.SubtaskTimingPayload{
			{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 5, TotalCases: 5},
		},
		CompletedAt: "2026-12-01T15:00:07Z",
	})
	if err := client.XAdd(ctx, &goredis.XAddArgs{
		Stream: gwredis.StreamJudgeResults,
		Values: map[string]any{gwredis.PayloadField: string(judgeResBytes)},
	}).Err(); err != nil {
		t.Fatalf("xadd judge_results: %v", err)
	}

	gotVerify := make(chan gwredis.VerifyResultMessage, 1)
	gotJudge := make(chan gwredis.JudgeResultMessage, 1)

	runCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()

	go broker.RunVerifyResultsConsumer(runCtx, "test-gw", func(_ context.Context, msg gwredis.VerifyResultMessage) error {
		gotVerify <- msg
		return nil
	})
	go broker.RunJudgeResultsConsumer(runCtx, "test-gw", func(_ context.Context, msg gwredis.JudgeResultMessage) error {
		gotJudge <- msg
		return nil
	})

	select {
	case v := <-gotVerify:
		if !v.Verified || v.JobID != "55555555-5555-4555-8555-555555555501" {
			t.Fatalf("unexpected verify result: %+v", v)
		}
	case <-runCtx.Done():
		t.Fatal("timed out waiting for verify_results consumer")
	}

	select {
	case j := <-gotJudge:
		if j.Status != "TLE" || j.SubmissionID != "44444444-4444-4444-8444-444444444401" {
			t.Fatalf("unexpected judge result: %+v", j)
		}
	case <-runCtx.Done():
		t.Fatal("timed out waiting for judge_results consumer")
	}

	// Allow XACK to complete and confirm PEL is empty.
	time.Sleep(50 * time.Millisecond)
	cancel()

	pendingVerify, err := client.XPending(ctx, gwredis.StreamVerifyResults, gwredis.GroupVerifyResults).Result()
	if err != nil || pendingVerify.Count != 0 {
		t.Fatalf("expected 0 pending verify_results after XACK, got count=%v err=%v", pendingVerify, err)
	}
	pendingJudge, err := client.XPending(ctx, gwredis.StreamJudgeResults, gwredis.GroupJudgeResults).Result()
	if err != nil || pendingJudge.Count != 0 {
		t.Fatalf("expected 0 pending judge_results after XACK, got count=%v err=%v", pendingJudge, err)
	}
}
