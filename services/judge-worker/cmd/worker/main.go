package main

import (
	"context"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	goredis "github.com/redis/go-redis/v9"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/broker"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/contracts"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/judge"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/runner"
	"github.com/thep1ckaxe91/AlgoBloom/services/judge-worker/internal/verify"
)

// WorkerMode defines whether this container mounts /data/problems as :rw (verify) or :ro (judge).
// SECURITY INVARIANT: Judge workers MUST NEVER receive PostgreSQL credentials or network access to DB.
func main() {
	mode := strings.ToLower(envOrDefault("WORKER_MODE", "judge"))
	redisAddr := envOrDefault("REDIS_ADDR", "localhost:6379")
	redisPassword := os.Getenv("REDIS_PASSWORD")
	problemsDir := envOrDefault("PROBLEMS_DIR", "/data/problems")
	judgeConfig := envOrDefault("DMOJ_JUDGE_CONFIG", "/etc/algobloom/judge.yml")
	casesPerTier := envIntOrDefault("VERIFY_CASES_PER_TIER", 3)

	hostname, _ := os.Hostname()
	if hostname == "" {
		hostname = "worker-1"
	}
	consumerName := envOrDefault("REDIS_CONSUMER_NAME", mode+"-"+hostname)

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	redisClient := goredis.NewClient(&goredis.Options{
		Addr:     redisAddr,
		Password: redisPassword,
	})
	defer func() {
		if err := redisClient.Close(); err != nil {
			log.Printf("[judge-worker] redis close error: %v", err)
		}
	}()

	pingCtx, pingCancel := context.WithTimeout(ctx, 20*time.Second)
	defer pingCancel()
	if err := waitForRedis(pingCtx, redisClient); err != nil {
		log.Fatalf("[judge-worker] redis connection failed (%s): %v", redisAddr, err)
	}

	grader := runner.NewDMOJExecutor(judgeConfig)
	log.Printf("[judge-worker] started mode=%s consumer=%s redis=%s problems_dir=%s",
		mode, consumerName, redisAddr, problemsDir)

	switch mode {
	case "verify":
		handler := verify.NewHandler(problemsDir, casesPerTier, grader)
		err := broker.RunLoop(
			ctx,
			redisClient,
			contracts.StreamVerifyJobs,
			contracts.GroupVerifyWorkers,
			consumerName,
			contracts.StreamVerifyResults,
			func(runCtx context.Context, msg contracts.VerifyJobMessage) contracts.VerifyResultMessage {
				log.Printf("[verify-worker] processing job=%s problem=%s tiers=%d", msg.JobID, msg.ProblemID, len(msg.SubtaskTiers))
				res := handler.Handle(runCtx, msg)
				log.Printf("[verify-worker] completed job=%s problem=%s verified=%v", res.JobID, res.ProblemID, res.Verified)
				return res
			},
		)
		if err != nil {
			log.Fatalf("[verify-worker] fatal error: %v", err)
		}

	case "judge":
		handler := judge.NewHandler(problemsDir, grader)
		err := broker.RunLoop(
			ctx,
			redisClient,
			contracts.StreamJudgeJobs,
			contracts.GroupJudgeWorkers,
			consumerName,
			contracts.StreamJudgeResults,
			func(runCtx context.Context, msg contracts.JudgeJobMessage) contracts.JudgeResultMessage {
				log.Printf("[judge-worker] grading job=%s sub=%s problem=%s lang=%s", msg.JobID, msg.SubmissionID, msg.ProblemID, msg.Language)
				res := handler.Handle(runCtx, msg)
				log.Printf("[judge-worker] completed job=%s sub=%s status=%s score=%d max_ms=%d", res.JobID, res.SubmissionID, res.Status, res.Score, res.MaxTimeMS)
				return res
			},
		)
		if err != nil {
			log.Fatalf("[judge-worker] fatal error: %v", err)
		}

	default:
		log.Fatalf("[judge-worker] unsupported WORKER_MODE=%q (must be \"verify\" or \"judge\")", mode)
	}

	log.Printf("[judge-worker] shut down cleanly (mode=%s)", mode)
}

func waitForRedis(ctx context.Context, client *goredis.Client) error {
	var lastErr error
	for {
		if err := client.Ping(ctx).Err(); err == nil {
			return nil
		} else {
			lastErr = err
		}
		select {
		case <-ctx.Done():
			return lastErr
		case <-time.After(500 * time.Millisecond):
		}
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envIntOrDefault(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(v)
	if err != nil || parsed <= 0 {
		log.Fatalf("[judge-worker] invalid positive integer for %s: %q", key, v)
	}
	return parsed
}
