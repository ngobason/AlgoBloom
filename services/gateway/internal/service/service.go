package service

import (
	"context"
	"errors"
	"time"

	"golang.org/x/sync/singleflight"

	gwredis "github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/redis"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

var (
	ErrNotFound    = errors.New("resource not found")
	ErrForbidden   = errors.New("forbidden")
	ErrValidation  = errors.New("validation error")
	ErrRateLimited = errors.New("rate limited")
)

// ValidationIssue represents a field-level validation failure mapped to 422 VALIDATION_ERROR.
type ValidationIssue struct {
	Field  string
	Reason string
}

// ValidationError carries structured field errors wrapping ErrValidation.
type ValidationError struct {
	Message string
	Issues  []ValidationIssue
}

func (e *ValidationError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return ErrValidation.Error()
}

func (e *ValidationError) Unwrap() error {
	return ErrValidation
}

// RateLimitError carries Retry-After metadata wrapping ErrRateLimited.
type RateLimitError struct {
	RetryAfterSeconds int
	Message           string
}

func (e *RateLimitError) Error() string {
	if e.Message != "" {
		return e.Message
	}
	return ErrRateLimited.Error()
}

func (e *RateLimitError) Unwrap() error {
	return ErrRateLimited
}

// ReadStore defines the repository queries required by Orchestrator read paths.
type ReadStore interface {
	GetUserByID(ctx context.Context, id string) (*repo.User, error)
	ListTags(ctx context.Context, category string) ([]repo.Tag, error)
	GetStudentWeaknessAggregates(ctx context.Context, studentID string) ([]repo.WeakTagAggregate, repo.StudentDifficultyStats, error)
	ListProblems(ctx context.Context, filter repo.ProblemListFilter) ([]repo.ProblemSummary, int, error)
	GetProblemByID(ctx context.Context, id string) (*repo.ProblemDetail, error)
	ListSubmissions(ctx context.Context, filter repo.SubmissionListFilter) ([]repo.SubmissionSummary, int, error)
	GetSubmissionByID(ctx context.Context, id string) (*repo.SubmissionDetail, error)
}

// OrchestrationStore defines write, job, and ai_cache persistence methods.
type OrchestrationStore interface {
	ResolveTagsBySlugs(ctx context.Context, slugs []string) ([]repo.Tag, error)
	CreateGeneratedProblemAndJob(ctx context.Context, params repo.CreateGeneratedProblemParams) (problemID, jobID string, err error)
	GetProblemForJudging(ctx context.Context, problemID string) (*repo.ProblemForJudging, error)
	CreateSubmissionAndJob(ctx context.Context, params repo.CreateSubmissionAndJobParams) (submissionID, jobID string, err error)
	GetJobByID(ctx context.Context, jobID string) (*repo.Job, error)
	MarkJobFailed(ctx context.Context, jobID, errorCode, errorMessage string) error
	ApplyVerifyResult(ctx context.Context, params repo.ApplyVerifyResultParams) error
	ApplyJudgeResult(ctx context.Context, params repo.ApplyJudgeResultParams) error
	GetSubmissionForAnalysis(ctx context.Context, submissionID string) (*repo.SubmissionForAnalysis, error)
	GetAICache(ctx context.Context, problemID, sha256Hex string) (*repo.AICacheEntry, error)
	InsertAICache(ctx context.Context, entry repo.AICacheEntry) error
}

// JobPublisher enqueues async verification and judging tasks onto Redis Streams.
type JobPublisher interface {
	PublishVerifyJob(ctx context.Context, msg gwredis.VerifyJobMessage) (string, error)
	PublishJudgeJob(ctx context.Context, msg gwredis.JudgeJobMessage) (string, error)
}

// Orchestrator coordinates PostgreSQL state, internal AI Service calls (X-Internal-API-Key),
// and Redis Streams job dispatch (`verify_jobs`, `judge_jobs`).
type Orchestrator struct {
	store        ReadStore
	orchStore    OrchestrationStore
	broker       JobPublisher
	aiClient     AIClient
	analyzeGroup singleflight.Group
	now          func() time.Time
}

// NewOrchestrator creates an Orchestrator backed by ReadStore.
func NewOrchestrator(store ReadStore) *Orchestrator {
	return &Orchestrator{
		store: store,
		now:   time.Now,
	}
}

// WithOrchestration attaches write/job persistence, Redis Streams broker, and AI client.
func (o *Orchestrator) WithOrchestration(orchStore OrchestrationStore, broker JobPublisher, aiClient AIClient) *Orchestrator {
	o.orchStore = orchStore
	o.broker = broker
	o.aiClient = aiClient
	return o
}

// SetClock overrides the wall clock (intended for deterministic unit tests).
func (o *Orchestrator) SetClock(fn func() time.Time) {
	if fn != nil {
		o.now = fn
	}
}
