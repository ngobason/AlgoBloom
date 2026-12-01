package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

// PaginationMeta matches contracts/openapi.yaml PaginationMeta.
type PaginationMeta struct {
	Page       int `json:"page"`
	Limit      int `json:"limit"`
	TotalItems int `json:"total_items"`
	TotalPages int `json:"total_pages"`
}

// WeakTagStat matches contracts/openapi.yaml WeakTagStat.
type WeakTagStat struct {
	TagSlug      string  `json:"tag_slug"`
	TagName      string  `json:"tag_name"`
	AttemptCount int     `json:"attempt_count"`
	ACCount      int     `json:"ac_count"`
	TLECount     int     `json:"tle_count"`
	WACount      int     `json:"wa_count"`
	MasteryScore float64 `json:"mastery_score"`
}

// StudentWeakness matches contracts/openapi.yaml StudentWeakness.
type StudentWeakness struct {
	StudentID             string        `json:"student_id"`
	WeakTags              []WeakTagStat `json:"weak_tags"`
	RecommendedDifficulty int           `json:"recommended_difficulty"`
	ComputedAt            time.Time     `json:"computed_at"`
}

// ProblemListResult wraps paginated problem summaries.
type ProblemListResult struct {
	Data       []repo.ProblemSummary
	Pagination PaginationMeta
}

// SubmissionListResult wraps paginated submission summaries.
type SubmissionListResult struct {
	Data       []repo.SubmissionSummary
	Pagination PaginationMeta
}

// FormatProblemETag builds the weak ETag W/"problem-<id>-v<version>".
func FormatProblemETag(id string, version int) string {
	return fmt.Sprintf(`W/"problem-%s-v%d"`, id, version)
}

// FormatSubmissionETag builds the weak ETag W/"submission-<id>-v<version>".
func FormatSubmissionETag(id string, version int) string {
	return fmt.Sprintf(`W/"submission-%s-v%d"`, id, version)
}

// ListTags returns the structured tag catalog, optionally filtered by category.
func (o *Orchestrator) ListTags(ctx context.Context, category string) ([]repo.Tag, error) {
	tags, err := o.store.ListTags(ctx, category)
	if err != nil {
		return nil, err
	}
	if tags == nil {
		tags = []repo.Tag{}
	}
	return tags, nil
}

// GetStudentWeaknesses dynamically computes a student's weakness projection from judged submissions.
func (o *Orchestrator) GetStudentWeaknesses(ctx context.Context, viewerRole auth.Role, viewerID, studentID string) (*StudentWeakness, error) {
	if viewerRole != auth.RoleTeacher && !strings.EqualFold(viewerID, studentID) {
		return nil, ErrForbidden
	}

	target, err := o.store.GetUserByID(ctx, studentID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if target.Role != string(auth.RoleStudent) {
		return nil, ErrNotFound
	}

	aggs, stats, err := o.store.GetStudentWeaknessAggregates(ctx, target.ID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, ErrNotFound
		}
		return nil, err
	}

	weakTags := make([]WeakTagStat, 0, len(aggs))
	for _, agg := range aggs {
		mastery := 0.0
		if agg.AttemptCount > 0 {
			mastery = math.Round((float64(agg.ACCount)/float64(agg.AttemptCount))*10000) / 10000
			if mastery < 0 {
				mastery = 0
			} else if mastery > 1 {
				mastery = 1
			}
		}
		weakTags = append(weakTags, WeakTagStat{
			TagSlug:      agg.TagSlug,
			TagName:      agg.TagName,
			AttemptCount: agg.AttemptCount,
			ACCount:      agg.ACCount,
			TLECount:     agg.TLECount,
			WACount:      agg.WACount,
			MasteryScore: mastery,
		})
	}

	sort.Slice(weakTags, func(i, j int) bool {
		if weakTags[i].MasteryScore != weakTags[j].MasteryScore {
			return weakTags[i].MasteryScore < weakTags[j].MasteryScore
		}
		if weakTags[i].AttemptCount != weakTags[j].AttemptCount {
			return weakTags[i].AttemptCount > weakTags[j].AttemptCount
		}
		return weakTags[i].TagSlug < weakTags[j].TagSlug
	})

	return &StudentWeakness{
		StudentID:             target.ID,
		WeakTags:              weakTags,
		RecommendedDifficulty: computeRecommendedDifficulty(stats),
		ComputedAt:            o.now().UTC(),
	}, nil
}

// ListProblems returns paginated PUBLISHED problems.
func (o *Orchestrator) ListProblems(ctx context.Context, filter repo.ProblemListFilter) (*ProblemListResult, error) {
	items, total, err := o.store.ListProblems(ctx, filter)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []repo.ProblemSummary{}
	}
	return &ProblemListResult{
		Data:       items,
		Pagination: buildPagination(filter.Page, filter.Limit, total),
	}, nil
}

// GetProblemByID returns public problem detail and its weak ETag.
func (o *Orchestrator) GetProblemByID(ctx context.Context, viewerRole auth.Role, problemID string) (*repo.ProblemDetail, string, error) {
	problem, err := o.store.GetProblemByID(ctx, problemID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, "", ErrNotFound
		}
		return nil, "", err
	}
	if viewerRole != auth.RoleTeacher && problem.Status != "PUBLISHED" {
		return nil, "", ErrNotFound
	}
	return problem, FormatProblemETag(problem.ID, problem.Version), nil
}

// ListSubmissions returns paginated submissions scoped by RBAC role.
func (o *Orchestrator) ListSubmissions(ctx context.Context, viewerRole auth.Role, viewerID string, filter repo.SubmissionListFilter) (*SubmissionListResult, error) {
	if viewerRole == auth.RoleStudent {
		filter.StudentID = viewerID
	}
	items, total, err := o.store.ListSubmissions(ctx, filter)
	if err != nil {
		return nil, err
	}
	if items == nil {
		items = []repo.SubmissionSummary{}
	}
	return &SubmissionListResult{
		Data:       items,
		Pagination: buildPagination(filter.Page, filter.Limit, total),
	}, nil
}

// GetSubmissionByID returns submission detail and its weak ETag after verifying ownership/RBAC.
func (o *Orchestrator) GetSubmissionByID(ctx context.Context, viewerRole auth.Role, viewerID, submissionID string) (*repo.SubmissionDetail, string, error) {
	sub, err := o.store.GetSubmissionByID(ctx, submissionID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			return nil, "", ErrNotFound
		}
		return nil, "", err
	}
	if viewerRole != auth.RoleTeacher && !strings.EqualFold(sub.StudentID, viewerID) {
		return nil, "", ErrForbidden
	}
	return sub, FormatSubmissionETag(sub.ID, sub.Version), nil
}

func buildPagination(page, limit, totalItems int) PaginationMeta {
	totalPages := 0
	if totalItems > 0 && limit > 0 {
		totalPages = (totalItems + limit - 1) / limit
	}
	return PaginationMeta{
		Page:       page,
		Limit:      limit,
		TotalItems: totalItems,
		TotalPages: totalPages,
	}
}

func computeRecommendedDifficulty(stats repo.StudentDifficultyStats) int {
	if stats.TotalAttempts <= 0 {
		return 1200
	}

	base := 1200.0
	if stats.AvgACDifficulty != nil {
		base = *stats.AvgACDifficulty
	} else if stats.AvgAttemptedDifficulty != nil {
		base = *stats.AvgAttemptedDifficulty
	}

	acRate := float64(stats.TotalAC) / float64(stats.TotalAttempts)
	if acRate >= 0.75 {
		base += 100
	} else if acRate < 0.35 {
		base -= 100
	}

	rounded := int(math.Round(base/100.0)) * 100
	if rounded < 800 {
		return 800
	}
	if rounded > 3500 {
		return 3500
	}
	return rounded
}
