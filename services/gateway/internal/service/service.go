package service

import (
	"context"
	"errors"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

var (
	ErrNotFound  = errors.New("resource not found")
	ErrForbidden = errors.New("forbidden")
)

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

// Orchestrator coordinates PostgreSQL state, internal AI Service calls (X-Internal-API-Key),
// and Redis Streams job dispatch (`verify_jobs`, `judge_jobs`).
type Orchestrator struct {
	store ReadStore
	now   func() time.Time
}

// NewOrchestrator creates an Orchestrator backed by ReadStore.
func NewOrchestrator(store ReadStore) *Orchestrator {
	return &Orchestrator{
		store: store,
		now:   time.Now,
	}
}

// SetClock overrides the wall clock (intended for deterministic unit tests).
func (o *Orchestrator) SetClock(fn func() time.Time) {
	if fn != nil {
		o.now = fn
	}
}
