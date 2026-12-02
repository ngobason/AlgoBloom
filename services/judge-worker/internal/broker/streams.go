package broker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	goredis "github.com/redis/go-redis/v9"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
)

// StreamWorker consumes job messages from a Redis Stream consumer group,
// invokes a typed processor, publishes the result to the output stream, and XACKs only after publish succeeds.
type StreamWorker struct {
	client *goredis.Client
}

// NewStreamWorker wraps a go-redis client for Redis Streams consumption & publishing.
func NewStreamWorker(client *goredis.Client) *StreamWorker {
	return &StreamWorker{client: client}
}

// EnsureConsumerGroup creates the consumer group (and stream via MKSTREAM) idempotently.
func (w *StreamWorker) EnsureConsumerGroup(ctx context.Context, stream, group string) error {
	err := w.client.XGroupCreateMkStream(ctx, stream, group, "0").Err()
	if err != nil && !isBusyGroupErr(err) {
		return fmt.Errorf("create consumer group %s on %s: %w", group, stream, err)
	}
	return nil
}

// RunLoop drains any pending PEL entries for this consumer, then blocks on XREADGROUP until ctx is cancelled.
// Publish to resultStream ALWAYS precedes XACK on jobStream to guarantee at-least-once result delivery.
func RunLoop[Req any, Res any](
	ctx context.Context,
	client *goredis.Client,
	jobStream string,
	group string,
	consumer string,
	resultStream string,
	process func(context.Context, Req) Res,
) error {
	if client == nil {
		return fmt.Errorf("redis client is nil")
	}
	if strings.TrimSpace(consumer) == "" {
		consumer = "worker-1"
	}

	if err := (&StreamWorker{client: client}).EnsureConsumerGroup(ctx, jobStream, group); err != nil {
		return err
	}

	// Drain any previously unacked entries left in PEL before blocking on new arrivals.
	drainPEL(ctx, client, jobStream, group, consumer, resultStream, process)

	for {
		if ctx.Err() != nil {
			return nil
		}

		streams, err := client.XReadGroup(ctx, &goredis.XReadGroupArgs{
			Group:    group,
			Consumer: consumer,
			Streams:  []string{jobStream, ">"},
			Count:    1, // One job at a time per worker so cptbox CPU timings stay deterministic.
			Block:    1 * time.Second,
		}).Result()
		if err != nil {
			if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
				return nil
			}
			if errors.Is(err, goredis.Nil) {
				continue
			}
			log.Printf("[broker] xreadgroup %s error: %v", jobStream, err)
			sleepWithContext(ctx, 500*time.Millisecond)
			continue
		}

		processBatches(ctx, client, jobStream, group, resultStream, streams, process)
	}
}

func drainPEL[Req any, Res any](
	ctx context.Context,
	client *goredis.Client,
	jobStream string,
	group string,
	consumer string,
	resultStream string,
	process func(context.Context, Req) Res,
) {
	for {
		if ctx.Err() != nil {
			return
		}
		streams, err := client.XReadGroup(ctx, &goredis.XReadGroupArgs{
			Group:    group,
			Consumer: consumer,
			Streams:  []string{jobStream, "0-0"},
			Count:    1,
			Block:    -1,
		}).Result()
		if err != nil {
			if !errors.Is(err, goredis.Nil) && ctx.Err() == nil {
				log.Printf("[broker] drain PEL %s error: %v", jobStream, err)
			}
			return
		}
		if len(streams) == 0 || len(streams[0].Messages) == 0 {
			return
		}
		if !processBatches(ctx, client, jobStream, group, resultStream, streams, process) {
			return
		}
	}
}

func processBatches[Req any, Res any](
	ctx context.Context,
	client *goredis.Client,
	jobStream string,
	group string,
	resultStream string,
	batches []goredis.XStream,
	process func(context.Context, Req) Res,
) bool {
	allAcked := true
	for _, batch := range batches {
		for _, entry := range batch.Messages {
			if ctx.Err() != nil {
				return false
			}
			raw, ok := entry.Values[contracts.PayloadField].(string)
			if !ok {
				log.Printf("[broker] stream %s entry %s missing string payload; ACKing poison entry", jobStream, entry.ID)
				_ = client.XAck(ctx, jobStream, group, entry.ID).Err()
				continue
			}

			var req Req
			if err := json.Unmarshal([]byte(raw), &req); err != nil {
				log.Printf("[broker] stream %s entry %s invalid JSON (%v); ACKing poison entry", jobStream, entry.ID, err)
				_ = client.XAck(ctx, jobStream, group, entry.ID).Err()
				continue
			}

			// Execute job using non-cancelling tail context for publish/ACK once processing finishes.
			res := process(ctx, req)
			encoded, err := json.Marshal(res)
			if err != nil {
				log.Printf("[broker] marshal result for %s entry %s failed: %v", jobStream, entry.ID, err)
				allAcked = false
				continue
			}

			pubCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			pubErr := client.XAdd(pubCtx, &goredis.XAddArgs{
				Stream: resultStream,
				Values: map[string]any{contracts.PayloadField: string(encoded)},
			}).Err()
			if pubErr != nil {
				cancel()
				log.Printf("[broker] xadd %s failed for entry %s (leaving in PEL): %v", resultStream, entry.ID, pubErr)
				allAcked = false
				sleepWithContext(ctx, 250*time.Millisecond)
				continue
			}

			if ackErr := client.XAck(pubCtx, jobStream, group, entry.ID).Err(); ackErr != nil {
				log.Printf("[broker] xack %s entry %s failed: %v", jobStream, entry.ID, ackErr)
				allAcked = false
			}
			cancel()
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
