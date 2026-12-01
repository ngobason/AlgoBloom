package service_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

type stubReadStore struct {
	users       map[string]*repo.User
	tags        []repo.Tag
	weakAggs    []repo.WeakTagAggregate
	diffStats   repo.StudentDifficultyStats
	problems    map[string]*repo.ProblemDetail
	listProbs   []repo.ProblemSummary
	totalProbs  int
	submissions map[string]*repo.SubmissionDetail
	listSubs    []repo.SubmissionSummary
	totalSubs   int
	lastSubFilt repo.SubmissionListFilter
}

func (s *stubReadStore) GetUserByID(_ context.Context, id string) (*repo.User, error) {
	if u, ok := s.users[id]; ok {
		cp := *u
		return &cp, nil
	}
	return nil, repo.ErrNotFound
}

func (s *stubReadStore) ListTags(_ context.Context, category string) ([]repo.Tag, error) {
	if category == "" {
		return s.tags, nil
	}
	var out []repo.Tag
	for _, t := range s.tags {
		if t.Category == category {
			out = append(out, t)
		}
	}
	return out, nil
}

func (s *stubReadStore) GetStudentWeaknessAggregates(_ context.Context, _ string) ([]repo.WeakTagAggregate, repo.StudentDifficultyStats, error) {
	return s.weakAggs, s.diffStats, nil
}

func (s *stubReadStore) ListProblems(_ context.Context, _ repo.ProblemListFilter) ([]repo.ProblemSummary, int, error) {
	return s.listProbs, s.totalProbs, nil
}

func (s *stubReadStore) GetProblemByID(_ context.Context, id string) (*repo.ProblemDetail, error) {
	if p, ok := s.problems[id]; ok {
		cp := *p
		return &cp, nil
	}
	return nil, repo.ErrNotFound
}

func (s *stubReadStore) ListSubmissions(_ context.Context, filter repo.SubmissionListFilter) ([]repo.SubmissionSummary, int, error) {
	s.lastSubFilt = filter
	return s.listSubs, s.totalSubs, nil
}

func (s *stubReadStore) GetSubmissionByID(_ context.Context, id string) (*repo.SubmissionDetail, error) {
	if sub, ok := s.submissions[id]; ok {
		cp := *sub
		return &cp, nil
	}
	return nil, repo.ErrNotFound
}

func floatPtr(v float64) *float64 { return &v }

func TestGetStudentWeaknesses_ComputationAndRBAC(t *testing.T) {
	studentID := "11111111-1111-4111-8111-111111111112"
	otherStudentID := "11111111-1111-4111-8111-111111111199"
	teacherID := "11111111-1111-4111-8111-111111111111"

	store := &stubReadStore{
		users: map[string]*repo.User{
			studentID:      {ID: studentID, Role: "STUDENT"},
			otherStudentID: {ID: otherStudentID, Role: "STUDENT"},
			teacherID:      {ID: teacherID, Role: "TEACHER"},
		},
		weakAggs: []repo.WeakTagAggregate{
			{TagSlug: "binary-search", TagName: "Binary Search", AttemptCount: 5, ACCount: 2, TLECount: 2, WACount: 1},
			{TagSlug: "dp", TagName: "Dynamic Programming", AttemptCount: 8, ACCount: 2, TLECount: 4, WACount: 2},
		},
		diffStats: repo.StudentDifficultyStats{
			TotalAttempts:          10,
			TotalAC:                8,
			AvgACDifficulty:        floatPtr(1620),
			AvgAttemptedDifficulty: floatPtr(1550),
		},
	}

	orch := service.NewOrchestrator(store)
	fixedTime := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)
	orch.SetClock(func() time.Time { return fixedTime })

	// Other student -> ErrForbidden.
	if _, err := orch.GetStudentWeaknesses(context.Background(), auth.RoleStudent, otherStudentID, studentID); !errors.Is(err, service.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for other student, got %v", err)
	}

	// Teacher viewing teacher ID -> ErrNotFound (not a student).
	if _, err := orch.GetStudentWeaknesses(context.Background(), auth.RoleTeacher, teacherID, teacherID); !errors.Is(err, service.ErrNotFound) {
		t.Fatalf("expected ErrNotFound for non-student user, got %v", err)
	}

	// Student viewing self -> 200 equivalent.
	res, err := orch.GetStudentWeaknesses(context.Background(), auth.RoleStudent, studentID, studentID)
	if err != nil {
		t.Fatalf("GetStudentWeaknesses self: %v", err)
	}
	if res.ComputedAt != fixedTime {
		t.Fatalf("expected ComputedAt %v, got %v", fixedTime, res.ComputedAt)
	}
	if len(res.WeakTags) != 2 {
		t.Fatalf("expected 2 weak tags, got %d", len(res.WeakTags))
	}
	// Sorted weakest first: dp (0.25) before binary-search (0.4).
	if res.WeakTags[0].TagSlug != "dp" || res.WeakTags[0].MasteryScore != 0.25 {
		t.Fatalf("expected dp first with mastery 0.25, got %+v", res.WeakTags[0])
	}
	if res.WeakTags[1].TagSlug != "binary-search" || res.WeakTags[1].MasteryScore != 0.4 {
		t.Fatalf("expected binary-search second with mastery 0.4, got %+v", res.WeakTags[1])
	}
	// 8/10 AC rate >= 0.75 -> 1620 + 100 = 1720 -> rounds to 1700.
	if res.RecommendedDifficulty != 1700 {
		t.Fatalf("expected recommended_difficulty 1700, got %d", res.RecommendedDifficulty)
	}

	// Empty attempts -> default 1200 and non-nil empty WeakTags.
	store.weakAggs = nil
	store.diffStats = repo.StudentDifficultyStats{}
	emptyRes, err := orch.GetStudentWeaknesses(context.Background(), auth.RoleTeacher, teacherID, studentID)
	if err != nil {
		t.Fatalf("GetStudentWeaknesses empty: %v", err)
	}
	if emptyRes.WeakTags == nil || len(emptyRes.WeakTags) != 0 {
		t.Fatalf("expected non-nil empty WeakTags, got %#v", emptyRes.WeakTags)
	}
	if emptyRes.RecommendedDifficulty != 1200 {
		t.Fatalf("expected default difficulty 1200, got %d", emptyRes.RecommendedDifficulty)
	}

	// Low AC rate (< 0.35) near floor clamps to 800.
	store.diffStats = repo.StudentDifficultyStats{
		TotalAttempts:          10,
		TotalAC:                2,
		AvgAttemptedDifficulty: floatPtr(820),
	}
	lowRes, err := orch.GetStudentWeaknesses(context.Background(), auth.RoleTeacher, teacherID, studentID)
	if err != nil {
		t.Fatalf("GetStudentWeaknesses low clamp: %v", err)
	}
	if lowRes.RecommendedDifficulty != 800 {
		t.Fatalf("expected clamped difficulty 800, got %d", lowRes.RecommendedDifficulty)
	}

	// High AC rate near ceiling clamps to 3500.
	store.diffStats = repo.StudentDifficultyStats{
		TotalAttempts:   4,
		TotalAC:         4,
		AvgACDifficulty: floatPtr(3480),
	}
	highRes, err := orch.GetStudentWeaknesses(context.Background(), auth.RoleTeacher, teacherID, studentID)
	if err != nil {
		t.Fatalf("GetStudentWeaknesses high clamp: %v", err)
	}
	if highRes.RecommendedDifficulty != 3500 {
		t.Fatalf("expected clamped difficulty 3500, got %d", highRes.RecommendedDifficulty)
	}
}

func TestProblemVisibilityAndSubmissionScoping(t *testing.T) {
	draftID := "33333333-3333-4333-8333-333333333302"
	pubID := "33333333-3333-4333-8333-333333333301"
	subID := "44444444-4444-4444-8444-444444444401"
	ownerID := "11111111-1111-4111-8111-111111111112"
	otherID := "11111111-1111-4111-8111-111111111199"

	store := &stubReadStore{
		problems: map[string]*repo.ProblemDetail{
			draftID: {ProblemSummary: repo.ProblemSummary{ID: draftID, Status: "DRAFT"}, Version: 1},
			pubID:   {ProblemSummary: repo.ProblemSummary{ID: pubID, Status: "PUBLISHED"}, Version: 3},
		},
		submissions: map[string]*repo.SubmissionDetail{
			subID: {SubmissionSummary: repo.SubmissionSummary{ID: subID, StudentID: ownerID}, Version: 2},
		},
	}

	orch := service.NewOrchestrator(store)

	// Student cannot see DRAFT problem.
	if _, _, err := orch.GetProblemByID(context.Background(), auth.RoleStudent, draftID); !errors.Is(err, service.ErrNotFound) {
		t.Fatalf("expected ErrNotFound for student viewing DRAFT problem, got %v", err)
	}

	// Teacher can see DRAFT problem.
	prob, etag, err := orch.GetProblemByID(context.Background(), auth.RoleTeacher, draftID)
	if err != nil || prob.ID != draftID || etag != `W/"problem-33333333-3333-4333-8333-333333333302-v1"` {
		t.Fatalf("unexpected teacher GetProblemByID result: prob=%+v etag=%q err=%v", prob, etag, err)
	}

	// Student ListSubmissions enforces StudentID filter.
	if _, err := orch.ListSubmissions(context.Background(), auth.RoleStudent, ownerID, repo.SubmissionListFilter{Page: 1, Limit: 20}); err != nil {
		t.Fatalf("ListSubmissions: %v", err)
	}
	if store.lastSubFilt.StudentID != ownerID {
		t.Fatalf("expected StudentID %q enforced, got %q", ownerID, store.lastSubFilt.StudentID)
	}

	// Other student cannot read submission detail.
	if _, _, err := orch.GetSubmissionByID(context.Background(), auth.RoleStudent, otherID, subID); !errors.Is(err, service.ErrForbidden) {
		t.Fatalf("expected ErrForbidden for non-owner student, got %v", err)
	}

	// Teacher can read submission detail and gets weak ETag.
	sub, subETag, err := orch.GetSubmissionByID(context.Background(), auth.RoleTeacher, "11111111-1111-4111-8111-111111111111", subID)
	if err != nil || sub.ID != subID || subETag != `W/"submission-44444444-4444-4444-8444-444444444401-v2"` {
		t.Fatalf("unexpected GetSubmissionByID result: sub=%+v etag=%q err=%v", sub, subETag, err)
	}
}
