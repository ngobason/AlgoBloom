package redis

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	goredis "github.com/redis/go-redis/v9"
)

// Stream names and consumer groups locked in contracts/redis-schemas.json.
const (
	StreamVerifyJobs    = "verify_jobs"
	StreamVerifyResults = "verify_results"
	StreamJudgeJobs     = "judge_jobs"
	StreamJudgeResults  = "judge_results"

	GroupVerifyResults = "cg_gateway_verify_results"
	GroupJudgeResults  = "cg_gateway_judge_results"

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

// StreamBroker wraps Redis Streams XADD / XREADGROUP / XACK operations for Core Gateway.
type StreamBroker struct {
	client *goredis.Client
}

// NewStreamBroker creates a StreamBroker backed by go-redis.
func NewStreamBroker(client *goredis.Client) *StreamBroker {
	return &StreamBroker{client: client}
}

// EnsureConsumerGroups creates Gateway consumer groups (with MKSTREAM) idempotently.
func (b *StreamBroker) EnsureConsumerGroups(ctx context.Context) error {
	groups := []struct {
		stream string
		group  string
	}{
		{StreamVerifyResults, GroupVerifyResults},
		{StreamJudgeResults, GroupJudgeResults},
	}

	for _, g := range groups {
		err := b.client.XGroupCreateMkStream(ctx, g.stream, g.group, "0").Err()
		if err != nil && !isBusyGroupErr(err) {
			return fmt.Errorf("create consumer group %s on %s: %w", g.group, g.stream, err)
		}
	}
	return nil
}

// PublishVerifyJob publishes a VerifyJobMessage under field key `payload` to `verify_jobs`.
func (b *StreamBroker) PublishVerifyJob(ctx context.Context, msg VerifyJobMessage) (string, error) {
	return b.publish(ctx, StreamVerifyJobs, msg)
}

// PublishJudgeJob publishes a JudgeJobMessage under field key `payload` to `judge_jobs`.
func (b *StreamBroker) PublishJudgeJob(ctx context.Context, msg JudgeJobMessage) (string, error) {
	return b.publish(ctx, StreamJudgeJobs, msg)
}

func (b *StreamBroker) publish(ctx context.Context, stream string, msg any) (string, error) {
	encoded, err := json.Marshal(msg)
	if err != nil {
		return "", fmt.Errorf("marshal %s payload: %w", stream, err)
	}
	id, err := b.client.XAdd(ctx, &goredis.XAddArgs{
		Stream: stream,
		Values: map[string]any{PayloadField: string(encoded)},
	}).Result()
	if err != nil {
		return "", fmt.Errorf("xadd %s: %w", stream, err)
	}
	return id, nil
}

// RunVerifyResultsConsumer blocks on `verify_results` until ctx is cancelled.
func (b *StreamBroker) RunVerifyResultsConsumer(
	ctx context.Context,
	consumerName string,
	handle func(context.Context, VerifyResultMessage) error,
) {
	consumeStream(ctx, b.client, StreamVerifyResults, GroupVerifyResults, consumerName, handle)
}

// RunJudgeResultsConsumer blocks on `judge_results` until ctx is cancelled.
func (b *StreamBroker) RunJudgeResultsConsumer(
	ctx context.Context,
	consumerName string,
	handle func(context.Context, JudgeResultMessage) error,
) {
	consumeStream(ctx, b.client, StreamJudgeResults, GroupJudgeResults, consumerName, handle)
}

func consumeStream[T any](
	ctx context.Context,
	client *goredis.Client,
	stream string,
	group string,
	consumer string,
	handle func(context.Context, T) error,
) {
	if consumer == "" {
		consumer = "gateway-1"
	}

	// Drain any pending entries left in PEL before blocking for new arrivals.
	drainPending(ctx, client, stream, group, consumer, handle)

	for {
		if ctx.Err() != nil {
			return
		}

		streams, err := client.XReadGroup(ctx, &goredis.XReadGroupArgs{
			Group:    group,
			Consumer: consumer,
			Streams:  []string{stream, ">"},
			Count:    16,
			Block:    1 * time.Second,
		}).Result()
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
				return
			}
			if errors.Is(err, goredis.Nil) {
				continue
			}
			log.Printf("[redis] xreadgroup %s error: %v", stream, err)
			sleepWithContext(ctx, 500*time.Millisecond)
			continue
		}

		processStreamBatch(ctx, client, stream, group, streams, handle)
	}
}

func drainPending[T any](
	ctx context.Context,
	client *goredis.Client,
	stream string,
	group string,
	consumer string,
	handle func(context.Context, T) error,
) {
	for {
		if ctx.Err() != nil {
			return
		}
		streams, err := client.XReadGroup(ctx, &goredis.XReadGroupArgs{
			Group:    group,
			Consumer: consumer,
			Streams:  []string{stream, "0-0"},
			Count:    16,
			Block:    -1,
		}).Result()
		if err != nil {
			if !errors.Is(err, goredis.Nil) && ctx.Err() == nil {
				log.Printf("[redis] drain PEL %s error: %v", stream, err)
			}
			return
		}
		if len(streams) == 0 || len(streams[0].Messages) == 0 {
			return
		}
		if !processStreamBatch(ctx, client, stream, group, streams, handle) {
			return
		}
	}
}

func processStreamBatch[T any](
	ctx context.Context,
	client *goredis.Client,
	stream string,
	group string,
	batches []goredis.XStream,
	handle func(context.Context, T) error,
) bool {
	allAcked := true
	for _, batch := range batches {
		for _, entry := range batch.Messages {
			if ctx.Err() != nil {
				return false
			}
			raw, ok := entry.Values[PayloadField].(string)
			if !ok {
				log.Printf("[redis] stream %s entry %s missing string payload; ACKing poison entry", stream, entry.ID)
				_ = client.XAck(ctx, stream, group, entry.ID).Err()
				continue
			}

			var msg T
			if err := json.Unmarshal([]byte(raw), &msg); err != nil {
				log.Printf("[redis] stream %s entry %s invalid JSON (%v); ACKing poison entry", stream, entry.ID, err)
				_ = client.XAck(ctx, stream, group, entry.ID).Err()
				continue
			}

			if err := handle(ctx, msg); err != nil {
				log.Printf("[redis] handle %s entry %s failed (leaving in PEL): %v", stream, entry.ID, err)
				allAcked = false
				sleepWithContext(ctx, 250*time.Millisecond)
				continue
			}

			if err := client.XAck(ctx, stream, group, entry.ID).Err(); err != nil {
				log.Printf("[redis] xack %s entry %s failed: %v", stream, entry.ID, err)
				allAcked = false
			}
		}
	}
	return allAcked
}

func isBusyGroupErr(err error) bool {
	return err != nil && strings.Contains(err.Error(), "BUSYGROUP")
}

func sleepWithContext(ctx context.Context, d time.Duration) {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
	case <-timer.C:
	}
}
