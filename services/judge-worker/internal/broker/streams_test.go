package broker_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	goredis "github.com/redis/go-redis/v9"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/broker"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
)

func TestRunLoop_ConsumesPublishesAndAcks(t *testing.T) {
	mr := miniredis.RunT(t)
	client := goredis.NewClient(&goredis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })

	ctx := context.Background()
	jobPayload, _ := json.Marshal(contracts.JudgeJobMessage{
		JobID:        "55555555-5555-4555-8555-555555555502",
		SubmissionID: "44444444-4444-4444-8444-444444444401",
		ProblemID:    "33333333-3333-4333-8333-333333333301",
		Language:     "cpp20",
		SourceCode:   "int main(){}",
	})

	if err := client.XAdd(ctx, &goredis.XAddArgs{
		Stream: contracts.StreamJudgeJobs,
		Values: map[string]any{contracts.PayloadField: string(jobPayload)},
	}).Err(); err != nil {
		t.Fatalf("xadd judge_jobs: %v", err)
	}
	// Also inject a malformed poison entry to verify it gets ACKed instead of blocking the queue.
	if err := client.XAdd(ctx, &goredis.XAddArgs{
		Stream: contracts.StreamJudgeJobs,
		Values: map[string]any{contracts.PayloadField: "{bad json"},
	}).Err(); err != nil {
		t.Fatalf("xadd poison: %v", err)
	}

	runCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = broker.RunLoop(
			runCtx,
			client,
			contracts.StreamJudgeJobs,
			contracts.GroupJudgeWorkers,
			"test-judge-1",
			contracts.StreamJudgeResults,
			func(_ context.Context, msg contracts.JudgeJobMessage) contracts.JudgeResultMessage {
				return contracts.JudgeResultMessage{
					JobID:        msg.JobID,
					SubmissionID: msg.SubmissionID,
					ProblemID:    msg.ProblemID,
					Status:       "AC",
					Score:        100,
					CompletedAt:  "2026-12-03T01:10:00Z",
				}
			},
		)
	}()

	// Poll until judge_results receives the published message.
	deadline := time.Now().Add(1500 * time.Millisecond)
	var entries []goredis.XMessage
	for time.Now().Before(deadline) {
		var err error
		entries, err = client.XRange(ctx, contracts.StreamJudgeResults, "-", "+").Result()
		if err == nil && len(entries) == 1 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	time.Sleep(50 * time.Millisecond)
	cancel()
	<-done

	if len(entries) != 1 {
		t.Fatalf("expected 1 judge_results entry, got %d", len(entries))
	}
	var got contracts.JudgeResultMessage
	if err := json.Unmarshal([]byte(entries[0].Values[contracts.PayloadField].(string)), &got); err != nil {
		t.Fatalf("unmarshal judge_results: %v", err)
	}
	if got.Status != "AC" || got.Score != 100 || got.JobID != "55555555-5555-4555-8555-555555555502" {
		t.Fatalf("unexpected judge_results payload: %+v", got)
	}

	pending, err := client.XPending(ctx, contracts.StreamJudgeJobs, contracts.GroupJudgeWorkers).Result()
	if err != nil || pending.Count != 0 {
		t.Fatalf("expected 0 pending entries in PEL after XACK, got pending=%+v err=%v", pending, err)
	}
}
