package handler_test

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	goredis "github.com/redis/go-redis/v9"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/handler"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

type memoryQueryStore struct {
	users       map[string]*repo.User
	tags        []repo.Tag
	problems    map[string]*repo.ProblemDetail
	submissions map[string]*repo.SubmissionDetail
}

func (m *memoryQueryStore) GetUserByID(_ context.Context, id string) (*repo.User, error) {
	u, ok := m.users[id]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *u
	return &cp, nil
}

func (m *memoryQueryStore) ListTags(_ context.Context, category string) ([]repo.Tag, error) {
	out := make([]repo.Tag, 0, len(m.tags))
	for _, t := range m.tags {
		if category == "" || t.Category == category {
			out = append(out, t)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Slug < out[j].Slug })
	return out, nil
}

func (m *memoryQueryStore) GetStudentWeaknessAggregates(_ context.Context, studentID string) ([]repo.WeakTagAggregate, repo.StudentDifficultyStats, error) {
	type counts struct {
		name  string
		total int
		ac    int
		tle   int
		wa    int
	}
	byTag := map[string]*counts{}
	var stats repo.StudentDifficultyStats
	var acDiffSum, allDiffSum float64

	for _, sub := range m.submissions {
		if sub.StudentID != studentID || sub.Status == "PENDING" || sub.Status == "RUNNING" {
			continue
		}
		prob, ok := m.problems[sub.ProblemID]
		if !ok {
			continue
		}
		stats.TotalAttempts++
		allDiffSum += float64(prob.Difficulty)
		if sub.Status == "AC" {
			stats.TotalAC++
			acDiffSum += float64(prob.Difficulty)
		}
		for _, t := range prob.Tags {
			c, exists := byTag[t.Slug]
			if !exists {
				c = &counts{name: t.Name}
				byTag[t.Slug] = c
			}
			c.total++
			switch sub.Status {
			case "AC":
				c.ac++
			case "TLE":
				c.tle++
			case "WA":
				c.wa++
			}
		}
	}

	if stats.TotalAttempts > 0 {
		avgAll := allDiffSum / float64(stats.TotalAttempts)
		stats.AvgAttemptedDifficulty = &avgAll
	}
	if stats.TotalAC > 0 {
		avgAC := acDiffSum / float64(stats.TotalAC)
		stats.AvgACDifficulty = &avgAC
	}

	aggs := make([]repo.WeakTagAggregate, 0, len(byTag))
	for slug, c := range byTag {
		aggs = append(aggs, repo.WeakTagAggregate{
			TagSlug:      slug,
			TagName:      c.name,
			AttemptCount: c.total,
			ACCount:      c.ac,
			TLECount:     c.tle,
			WACount:      c.wa,
		})
	}
	return aggs, stats, nil
}

func (m *memoryQueryStore) ListProblems(_ context.Context, filter repo.ProblemListFilter) ([]repo.ProblemSummary, int, error) {
	var filtered []repo.ProblemSummary
	for _, p := range m.problems {
		if p.Status != "PUBLISHED" {
			continue
		}
		if filter.Difficulty != nil && p.Difficulty != *filter.Difficulty {
			continue
		}
		if len(filter.Tags) > 0 && !hasAllTags(p.Tags, filter.Tags) {
			continue
		}
		filtered = append(filtered, p.ProblemSummary)
	}

	sort.Slice(filtered, func(i, j int) bool {
		switch filter.Sort {
		case "created_at:asc":
			if !filtered[i].CreatedAt.Equal(filtered[j].CreatedAt) {
				return filtered[i].CreatedAt.Before(filtered[j].CreatedAt)
			}
		case "difficulty:asc":
			if filtered[i].Difficulty != filtered[j].Difficulty {
				return filtered[i].Difficulty < filtered[j].Difficulty
			}
		case "difficulty:desc":
			if filtered[i].Difficulty != filtered[j].Difficulty {
				return filtered[i].Difficulty > filtered[j].Difficulty
			}
		default:
			if !filtered[i].CreatedAt.Equal(filtered[j].CreatedAt) {
				return filtered[i].CreatedAt.After(filtered[j].CreatedAt)
			}
		}
		return filtered[i].ID < filtered[j].ID
	})

	total := len(filtered)
	start := (filter.Page - 1) * filter.Limit
	if start >= total {
		return []repo.ProblemSummary{}, total, nil
	}
	end := start + filter.Limit
	if end > total {
		end = total
	}
	return filtered[start:end], total, nil
}

func (m *memoryQueryStore) GetProblemByID(_ context.Context, id string) (*repo.ProblemDetail, error) {
	p, ok := m.problems[id]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *p
	return &cp, nil
}

func (m *memoryQueryStore) ListSubmissions(_ context.Context, filter repo.SubmissionListFilter) ([]repo.SubmissionSummary, int, error) {
	var filtered []repo.SubmissionSummary
	for _, sub := range m.submissions {
		if filter.StudentID != "" && sub.StudentID != filter.StudentID {
			continue
		}
		if filter.ProblemID != "" && sub.ProblemID != filter.ProblemID {
			continue
		}
		if filter.Status != "" && sub.Status != filter.Status {
			continue
		}
		filtered = append(filtered, sub.SubmissionSummary)
	}

	sort.Slice(filtered, func(i, j int) bool {
		if filter.Sort == "created_at:asc" {
			if !filtered[i].CreatedAt.Equal(filtered[j].CreatedAt) {
				return filtered[i].CreatedAt.Before(filtered[j].CreatedAt)
			}
		} else {
			if !filtered[i].CreatedAt.Equal(filtered[j].CreatedAt) {
				return filtered[i].CreatedAt.After(filtered[j].CreatedAt)
			}
		}
		return filtered[i].ID < filtered[j].ID
	})

	total := len(filtered)
	start := (filter.Page - 1) * filter.Limit
	if start >= total {
		return []repo.SubmissionSummary{}, total, nil
	}
	end := start + filter.Limit
	if end > total {
		end = total
	}
	return filtered[start:end], total, nil
}

func (m *memoryQueryStore) GetSubmissionByID(_ context.Context, id string) (*repo.SubmissionDetail, error) {
	sub, ok := m.submissions[id]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *sub
	return &cp, nil
}

func hasAllTags(problemTags []repo.Tag, required []string) bool {
	present := make(map[string]struct{}, len(problemTags))
	for _, t := range problemTags {
		present[t.Slug] = struct{}{}
	}
	for _, req := range required {
		if _, ok := present[req]; !ok {
			return false
		}
	}
	return true
}

type queryTestEnv struct {
	router     http.Handler
	teacherJWT string
	studentJWT string
	otherJWT   string
	teacherID  string
	studentID  string
	otherID    string
	problem1ID string
	problem2ID string
	draftID    string
	sub1ID     string
	sub2ID     string
}

func newQueryTestEnv(t *testing.T) *queryTestEnv {
	t.Helper()

	mr := miniredis.RunT(t)
	redisClient := goredis.NewClient(&goredis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = redisClient.Close() })

	now := time.Date(2026, 12, 1, 14, 0, 0, 0, time.UTC)
	tokens, err := auth.NewTokenManager("test-query-secret", time.Hour, 604800*time.Second)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}
	tokens.SetClock(func() time.Time { return now })

	teacherID := "11111111-1111-4111-8111-111111111111"
	studentID := "11111111-1111-4111-8111-111111111112"
	otherID := "11111111-1111-4111-8111-111111111199"
	prob1ID := "33333333-3333-4333-8333-333333333301"
	prob2ID := "33333333-3333-4333-8333-333333333302"
	draftID := "33333333-3333-4333-8333-333333333303"
	sub1ID := "44444444-4444-4444-8444-444444444401"
	sub2ID := "44444444-4444-4444-8444-444444444402"
	sub3ID := "44444444-4444-4444-8444-444444444403"

	dpTag := repo.Tag{ID: "22222222-2222-4222-8222-222222222201", Slug: "dp", Name: "Dynamic Programming", Category: "ALGORITHM"}
	bsTag := repo.Tag{ID: "22222222-2222-4222-8222-222222222202", Slug: "binary-search", Name: "Binary Search", Category: "TECHNIQUE"}
	grTag := repo.Tag{ID: "22222222-2222-4222-8222-222222222203", Slug: "graphs", Name: "Graphs", Category: "ALGORITHM"}

	expl := "LIS is [2, 3, 7]."
	time1 := 2001
	mem1 := 4096
	time2 := 15
	mem2 := 3100
	compOut := ""
	judgedAt := now.Add(-10 * time.Minute)

	store := &memoryQueryStore{
		users: map[string]*repo.User{
			teacherID: {ID: teacherID, Email: "teacher@algobloom.edu.vn", FullName: "Tran Thi Lan", Role: "TEACHER"},
			studentID: {ID: studentID, Email: "student@algobloom.edu.vn", FullName: "Nguyen Van Minh", Role: "STUDENT"},
			otherID:   {ID: otherID, Email: "other@algobloom.edu.vn", FullName: "Le Thi B", Role: "STUDENT"},
		},
		tags: []repo.Tag{dpTag, bsTag, grTag},
		problems: map[string]*repo.ProblemDetail{
			prob1ID: {
				ProblemSummary: repo.ProblemSummary{
					ID: prob1ID, Slug: "longest-increasing-energy-chain", Title: "Longest Increasing Energy Chain",
					Difficulty: 1600, TimeLimitMS: 2000, MemoryLimitMB: 256, TargetComplexity: "O(N log N)",
					Status: "PUBLISHED", Tags: []repo.Tag{bsTag, dpTag}, CreatedAt: now.Add(-2 * time.Hour),
				},
				StatementMD: "Stmt 1", InputFormatMD: "In 1", OutputFormatMD: "Out 1", ConstraintsMD: "Con 1",
				SampleCases:  []repo.SampleCase{{Input: "6\n10 9 2 5 3 7", Output: "3", Explanation: &expl}},
				SubtaskTiers: []repo.SubtaskTier{{Tier: 1, MaxN: 100, Points: 25, TimeLimitMS: 2000}},
				CreatedBy:    teacherID, Version: 1, UpdatedAt: now.Add(-time.Hour),
			},
			prob2ID: {
				ProblemSummary: repo.ProblemSummary{
					ID: prob2ID, Slug: "shortest-reactor-path", Title: "Shortest Reactor Path",
					Difficulty: 1200, TimeLimitMS: 1000, MemoryLimitMB: 256, TargetComplexity: "O(V + E)",
					Status: "PUBLISHED", Tags: []repo.Tag{grTag}, CreatedAt: now.Add(-1 * time.Hour),
				},
				StatementMD: "Stmt 2", InputFormatMD: "In 2", OutputFormatMD: "Out 2", ConstraintsMD: "Con 2",
				SampleCases:  []repo.SampleCase{},
				SubtaskTiers: []repo.SubtaskTier{{Tier: 1, MaxN: 100, Points: 100, TimeLimitMS: 1000}},
				CreatedBy:    teacherID, Version: 2, UpdatedAt: now.Add(-30 * time.Minute),
			},
			draftID: {
				ProblemSummary: repo.ProblemSummary{
					ID: draftID, Slug: "draft-problem", Title: "Draft Problem",
					Difficulty: 1800, TimeLimitMS: 2000, MemoryLimitMB: 256, TargetComplexity: "O(N)",
					Status: "DRAFT", Tags: []repo.Tag{dpTag}, CreatedAt: now,
				},
				StatementMD: "Draft", InputFormatMD: "In", OutputFormatMD: "Out", ConstraintsMD: "Con",
				SampleCases: []repo.SampleCase{}, SubtaskTiers: []repo.SubtaskTier{},
				CreatedBy: teacherID, Version: 1, UpdatedAt: now,
			},
		},
		submissions: map[string]*repo.SubmissionDetail{
			sub1ID: {
				SubmissionSummary: repo.SubmissionSummary{
					ID: sub1ID, ProblemID: prob1ID, StudentID: studentID, Language: "cpp20",
					Status: "TLE", Score: 50, MaxTimeMS: &time1, MaxMemoryKB: &mem1,
					CreatedAt: now.Add(-20 * time.Minute), JudgedAt: &judgedAt,
				},
				SourceCode:     "int main(){}",
				SubtaskTimings: []repo.SubtaskTiming{{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 4, MemoryKB: 3200, PassedCases: 5, TotalCases: 5}},
				CompilerOutput: &compOut,
				Version:        2,
			},
			sub2ID: {
				SubmissionSummary: repo.SubmissionSummary{
					ID: sub2ID, ProblemID: prob2ID, StudentID: studentID, Language: "cpp20",
					Status: "AC", Score: 100, MaxTimeMS: &time2, MaxMemoryKB: &mem2,
					CreatedAt: now.Add(-15 * time.Minute), JudgedAt: &judgedAt,
				},
				SourceCode:     "int main(){return 0;}",
				SubtaskTimings: []repo.SubtaskTiming{{Tier: 1, MaxN: 100, Status: "AC", TimeMS: 15, MemoryKB: 3100, PassedCases: 5, TotalCases: 5}},
				CompilerOutput: &compOut,
				Version:        1,
			},
			sub3ID: {
				SubmissionSummary: repo.SubmissionSummary{
					ID: sub3ID, ProblemID: prob1ID, StudentID: otherID, Language: "python3",
					Status: "WA", Score: 0, CreatedAt: now.Add(-5 * time.Minute), JudgedAt: &judgedAt,
				},
				SourceCode:     "print(0)",
				SubtaskTimings: []repo.SubtaskTiming{},
				Version:        1,
			},
		},
	}

	orch := service.NewOrchestrator(store)
	orch.SetClock(func() time.Time { return now })

	users := newMemoryUserRepo()
	refreshStore := auth.NewRedisRefreshStore(redisClient)
	h := handler.NewAPIHandler(users, tokens, refreshStore, orch)
	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	teacherPair, _ := tokens.IssueTokenPair(teacherID, auth.RoleTeacher, "")
	studentPair, _ := tokens.IssueTokenPair(studentID, auth.RoleStudent, "")
	otherPair, _ := tokens.IssueTokenPair(otherID, auth.RoleStudent, "")

	return &queryTestEnv{
		router:     handler.RequestIDMiddleware(handler.CORSMiddleware("*")(mux)),
		teacherJWT: teacherPair.AccessToken,
		studentJWT: studentPair.AccessToken,
		otherJWT:   otherPair.AccessToken,
		teacherID:  teacherID,
		studentID:  studentID,
		otherID:    otherID,
		problem1ID: prob1ID,
		problem2ID: prob2ID,
		draftID:    draftID,
		sub1ID:     sub1ID,
		sub2ID:     sub2ID,
	}
}

func TestETagMatches(t *testing.T) {
	etag := `W/"problem-33333333-3333-4333-8333-333333333301-v1"`
	cases := []struct {
		header string
		want   bool
	}{
		{"", false},
		{"*", true},
		{etag, true},
		{`"problem-33333333-3333-4333-8333-333333333301-v1"`, true},
		{`"other-etag", ` + etag, true},
		{`W/"problem-33333333-3333-4333-8333-333333333301-v2"`, false},
		{`invalid-unquoted`, false},
	}
	for _, tc := range cases {
		if got := handler.ETagMatches(tc.header, etag); got != tc.want {
			t.Errorf("ETagMatches(%q, %q) = %v, want %v", tc.header, etag, got, tc.want)
		}
	}
}

func TestListTagsEndpoint(t *testing.T) {
	env := newQueryTestEnv(t)

	// Public endpoint succeeds without Authorization header.
	rec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/tags", nil, nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", rec.Code, rec.Body.String())
	}
	var all struct {
		Data  []repo.Tag `json:"data"`
		Total int        `json:"total"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &all); err != nil {
		t.Fatalf("unmarshal tags: %v", err)
	}
	if all.Total != 3 || len(all.Data) != 3 {
		t.Fatalf("expected 3 tags, got total=%d len=%d", all.Total, len(all.Data))
	}

	// Category filter.
	filtRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/tags?category=ALGORITHM", nil, nil)
	if filtRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", filtRec.Code)
	}
	var alg struct {
		Data  []repo.Tag `json:"data"`
		Total int        `json:"total"`
	}
	_ = json.Unmarshal(filtRec.Body.Bytes(), &alg)
	if alg.Total != 2 {
		t.Fatalf("expected 2 ALGORITHM tags, got %d", alg.Total)
	}

	// Invalid category -> 400 BAD_REQUEST.
	badRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/tags?category=INVALID", nil, nil)
	assertErrorEnvelope(t, badRec, http.StatusBadRequest, handler.ErrCodeBadRequest)
}

func TestGetStudentWeaknessesEndpoint(t *testing.T) {
	env := newQueryTestEnv(t)

	// Unauthenticated -> 401.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/students/"+env.studentID+"/weaknesses", nil, nil),
		http.StatusUnauthorized, handler.ErrCodeUnauthorized,
	)

	// Invalid UUID -> 400.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/students/not-a-uuid/weaknesses", nil, map[string]string{
			"Authorization": "Bearer " + env.teacherJWT,
		}),
		http.StatusBadRequest, handler.ErrCodeBadRequest,
	)

	// Other student -> 403 FORBIDDEN.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/students/"+env.studentID+"/weaknesses", nil, map[string]string{
			"Authorization": "Bearer " + env.otherJWT,
		}),
		http.StatusForbidden, handler.ErrCodeForbidden,
	)

	// Missing student -> 404 NOT_FOUND.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/students/11111111-1111-4111-8111-111111111999/weaknesses", nil, map[string]string{
			"Authorization": "Bearer " + env.teacherJWT,
		}),
		http.StatusNotFound, handler.ErrCodeNotFound,
	)

	// Self student -> 200 OK with aggregated weak_tags.
	selfRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/students/"+env.studentID+"/weaknesses", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if selfRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", selfRec.Code, selfRec.Body.String())
	}
	var got struct {
		StudentID             string                `json:"student_id"`
		WeakTags              []service.WeakTagStat `json:"weak_tags"`
		RecommendedDifficulty int                   `json:"recommended_difficulty"`
		ComputedAt            string                `json:"computed_at"`
	}
	if err := json.Unmarshal(selfRec.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal weakness: %v", err)
	}
	if got.StudentID != env.studentID || len(got.WeakTags) != 3 {
		t.Fatalf("unexpected weakness response: %+v", got)
	}
	// graphs has 1/1 AC (1.0), dp and binary-search have 0/1 AC (0.0).
	if got.WeakTags[2].TagSlug != "graphs" || got.WeakTags[2].MasteryScore != 1.0 {
		t.Fatalf("expected graphs mastery 1.0 last, got %+v", got.WeakTags[2])
	}

	// Teacher -> 200 OK.
	teacherRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/students/"+env.studentID+"/weaknesses", nil, map[string]string{
		"Authorization": "Bearer " + env.teacherJWT,
	})
	if teacherRec.Code != http.StatusOK {
		t.Fatalf("expected 200 for teacher, got %d", teacherRec.Code)
	}
}

func TestListProblemsAndDetailETagEndpoint(t *testing.T) {
	env := newQueryTestEnv(t)

	// Unauthenticated -> 401.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems", nil, nil),
		http.StatusUnauthorized, handler.ErrCodeUnauthorized,
	)

	// Pagination + sorting (published only: 2 problems total, page 2 limit 1 sorted difficulty:asc -> prob1 1600).
	listRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems?page=2&limit=1&sort=difficulty:asc", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if listRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", listRec.Code, listRec.Body.String())
	}
	var listBody struct {
		Data       []repo.ProblemSummary  `json:"data"`
		Pagination service.PaginationMeta `json:"pagination"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("unmarshal problem list: %v", err)
	}
	if listBody.Pagination.TotalItems != 2 || listBody.Pagination.TotalPages != 2 || len(listBody.Data) != 1 {
		t.Fatalf("unexpected pagination result: %+v", listBody)
	}
	if listBody.Data[0].ID != env.problem1ID {
		t.Fatalf("expected problem1 on page 2 difficulty:asc, got %s", listBody.Data[0].ID)
	}

	// Filter by multi-tags & difficulty.
	filtRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems?tags=dp,binary-search&difficulty=1600", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if filtRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", filtRec.Code)
	}
	var filtBody struct {
		Data       []repo.ProblemSummary  `json:"data"`
		Pagination service.PaginationMeta `json:"pagination"`
	}
	_ = json.Unmarshal(filtRec.Body.Bytes(), &filtBody)
	if filtBody.Pagination.TotalItems != 1 || filtBody.Data[0].ID != env.problem1ID {
		t.Fatalf("unexpected filtered problems: %+v", filtBody)
	}

	// Invalid query params -> 400 BAD_REQUEST.
	badQuery := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems?page=0&limit=101&difficulty=700&sort=bad", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	badEnv := assertErrorEnvelope(t, badQuery, http.StatusBadRequest, handler.ErrCodeBadRequest)
	if len(badEnv.Error.Details) != 4 {
		t.Fatalf("expected 4 query validation details, got %+v", badEnv.Error.Details)
	}

	// GET /api/v1/problems/{problemId} -> 200 + ETag + no internal secrets.
	detailRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems/"+env.problem1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if detailRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", detailRec.Code, detailRec.Body.String())
	}
	wantETag := `W/"problem-` + env.problem1ID + `-v1"`
	if got := detailRec.Header().Get("ETag"); got != wantETag {
		t.Fatalf("expected ETag %q, got %q", wantETag, got)
	}
	if detailRec.Header().Get("Cache-Control") != "private, max-age=60, must-revalidate" {
		t.Fatalf("unexpected Cache-Control: %q", detailRec.Header().Get("Cache-Control"))
	}
	rawDetail := detailRec.Body.String()
	for _, forbidden := range []string{"generator_code", "reference_solution_cpp", "storage_path"} {
		if strings.Contains(rawDetail, forbidden) {
			t.Fatalf("problem detail leaked internal field %q: %s", forbidden, rawDetail)
		}
	}

	// Conditional GET with matching If-None-Match -> 304 Not Modified with empty body.
	notModRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems/"+env.problem1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
		"If-None-Match": wantETag,
	})
	if notModRec.Code != http.StatusNotModified {
		t.Fatalf("expected 304 Not Modified, got %d", notModRec.Code)
	}
	if notModRec.Body.Len() != 0 {
		t.Fatalf("expected empty 304 body, got %q", notModRec.Body.String())
	}
	if notModRec.Header().Get("ETag") != wantETag {
		t.Fatalf("expected ETag %q on 304 response, got %q", wantETag, notModRec.Header().Get("ETag"))
	}

	// Mismatched If-None-Match -> 200 OK.
	staleRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems/"+env.problem1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
		"If-None-Match": `W/"problem-` + env.problem1ID + `-v99"`,
	})
	if staleRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on stale ETag, got %d", staleRec.Code)
	}

	// Student requesting DRAFT problem -> 404.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/problems/"+env.draftID, nil, map[string]string{
			"Authorization": "Bearer " + env.studentJWT,
		}),
		http.StatusNotFound, handler.ErrCodeNotFound,
	)
}

func TestListSubmissionsAndDetailETagEndpoint(t *testing.T) {
	env := newQueryTestEnv(t)

	// Student list is scoped to own submissions (2 instead of 3).
	stuListRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions", nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if stuListRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", stuListRec.Code, stuListRec.Body.String())
	}
	var stuList struct {
		Data       []repo.SubmissionSummary `json:"data"`
		Pagination service.PaginationMeta   `json:"pagination"`
	}
	_ = json.Unmarshal(stuListRec.Body.Bytes(), &stuList)
	if stuList.Pagination.TotalItems != 2 {
		t.Fatalf("expected 2 own submissions for student, got %d", stuList.Pagination.TotalItems)
	}

	// Teacher list filtered by problem_id & status=TLE.
	teachFiltRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions?problem_id="+env.problem1ID+"&status=TLE", nil, map[string]string{
		"Authorization": "Bearer " + env.teacherJWT,
	})
	if teachFiltRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d", teachFiltRec.Code)
	}
	var teachFilt struct {
		Data       []repo.SubmissionSummary `json:"data"`
		Pagination service.PaginationMeta   `json:"pagination"`
	}
	_ = json.Unmarshal(teachFiltRec.Body.Bytes(), &teachFilt)
	if teachFilt.Pagination.TotalItems != 1 || teachFilt.Data[0].ID != env.sub1ID {
		t.Fatalf("expected sub1ID for TLE filter, got %+v", teachFilt)
	}

	// Invalid status/problem_id -> 400 BAD_REQUEST.
	assertErrorEnvelope(t,
		doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions?problem_id=bad&status=BOGUS", nil, map[string]string{
			"Authorization": "Bearer " + env.studentJWT,
		}),
		http.StatusBadRequest, handler.ErrCodeBadRequest,
	)

	// Owner gets submission detail + subtask_timings[] + ETag, no source_code_sha256.
	subRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions/"+env.sub1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
	})
	if subRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", subRec.Code, subRec.Body.String())
	}
	wantSubETag := `W/"submission-` + env.sub1ID + `-v2"`
	if subRec.Header().Get("ETag") != wantSubETag {
		t.Fatalf("expected ETag %q, got %q", wantSubETag, subRec.Header().Get("ETag"))
	}
	if strings.Contains(subRec.Body.String(), "source_code_sha256") {
		t.Fatalf("submission detail leaked source_code_sha256: %s", subRec.Body.String())
	}

	// Owner conditional GET -> 304 Not Modified.
	sub304 := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions/"+env.sub1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.studentJWT,
		"If-None-Match": wantSubETag,
	})
	if sub304.Code != http.StatusNotModified || sub304.Body.Len() != 0 {
		t.Fatalf("expected 304 empty body, got %d len=%d", sub304.Code, sub304.Body.Len())
	}

	// Other student with valid ETag MUST get 403 FORBIDDEN (ownership before ETag).
	other403 := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions/"+env.sub1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.otherJWT,
		"If-None-Match": wantSubETag,
	})
	assertErrorEnvelope(t, other403, http.StatusForbidden, handler.ErrCodeForbidden)

	// Teacher can view student's submission detail.
	teachDetail := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/submissions/"+env.sub1ID, nil, map[string]string{
		"Authorization": "Bearer " + env.teacherJWT,
	})
	if teachDetail.Code != http.StatusOK {
		t.Fatalf("expected 200 for teacher, got %d", teachDetail.Code)
	}
}
