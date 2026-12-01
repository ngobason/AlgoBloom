package handler

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

// QueryService defines read/query operations exposed by the service layer.
type QueryService interface {
	ListTags(ctx context.Context, category string) ([]repo.Tag, error)
	GetStudentWeaknesses(ctx context.Context, viewerRole auth.Role, viewerID, studentID string) (*service.StudentWeakness, error)
	ListProblems(ctx context.Context, filter repo.ProblemListFilter) (*service.ProblemListResult, error)
	GetProblemByID(ctx context.Context, viewerRole auth.Role, problemID string) (*repo.ProblemDetail, string, error)
	ListSubmissions(ctx context.Context, viewerRole auth.Role, viewerID string, filter repo.SubmissionListFilter) (*service.SubmissionListResult, error)
	GetSubmissionByID(ctx context.Context, viewerRole auth.Role, viewerID, submissionID string) (*repo.SubmissionDetail, string, error)
}

type tagListResponse struct {
	Data  []repo.Tag `json:"data"`
	Total int        `json:"total"`
}

type studentWeaknessResponse struct {
	StudentID             string                `json:"student_id"`
	WeakTags              []service.WeakTagStat `json:"weak_tags"`
	RecommendedDifficulty int                   `json:"recommended_difficulty"`
	ComputedAt            string                `json:"computed_at"`
}

type problemSummaryResponse struct {
	ID               string     `json:"id"`
	Slug             string     `json:"slug"`
	Title            string     `json:"title"`
	Difficulty       int        `json:"difficulty"`
	TimeLimitMS      int        `json:"time_limit_ms"`
	MemoryLimitMB    int        `json:"memory_limit_mb"`
	TargetComplexity string     `json:"target_complexity"`
	Status           string     `json:"status"`
	Tags             []repo.Tag `json:"tags"`
	CreatedAt        string     `json:"created_at"`
}

type problemDetailResponse struct {
	problemSummaryResponse
	StatementMD    string             `json:"statement_md"`
	InputFormatMD  string             `json:"input_format_md"`
	OutputFormatMD string             `json:"output_format_md"`
	ConstraintsMD  string             `json:"constraints_md"`
	SampleCases    []repo.SampleCase  `json:"sample_cases"`
	SubtaskTiers   []repo.SubtaskTier `json:"subtask_tiers"`
	CreatedBy      string             `json:"created_by"`
	UpdatedAt      string             `json:"updated_at"`
}

type problemListResponse struct {
	Data       []problemSummaryResponse `json:"data"`
	Pagination service.PaginationMeta   `json:"pagination"`
}

type submissionSummaryResponse struct {
	ID          string  `json:"id"`
	ProblemID   string  `json:"problem_id"`
	StudentID   string  `json:"student_id"`
	Language    string  `json:"language"`
	Status      string  `json:"status"`
	Score       int     `json:"score"`
	MaxTimeMS   *int    `json:"max_time_ms"`
	MaxMemoryKB *int    `json:"max_memory_kb"`
	CreatedAt   string  `json:"created_at"`
	JudgedAt    *string `json:"judged_at"`
}

type submissionDetailResponse struct {
	submissionSummaryResponse
	SourceCode     string               `json:"source_code"`
	SubtaskTimings []repo.SubtaskTiming `json:"subtask_timings"`
	CompilerOutput *string              `json:"compiler_output"`
}

type submissionListResponse struct {
	Data       []submissionSummaryResponse `json:"data"`
	Pagination service.PaginationMeta      `json:"pagination"`
}

func (h *APIHandler) handleListTags(w http.ResponseWriter, r *http.Request) {
	category := strings.TrimSpace(r.URL.Query().Get("category"))
	if category != "" && !isValidTagCategory(category) {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid query parameter.", []ErrorDetail{
			{Field: "category", Reason: "must be ALGORITHM, DATA_STRUCTURE, or TECHNIQUE"},
		})
		return
	}

	tags, err := h.queries.ListTags(r.Context(), category)
	if err != nil {
		log.Printf("[query] list tags failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}
	if tags == nil {
		tags = []repo.Tag{}
	}

	WriteJSON(w, http.StatusOK, tagListResponse{
		Data:  tags,
		Total: len(tags),
	})
}

func (h *APIHandler) handleGetStudentWeaknesses(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	studentID, details := parseUUID(r.PathValue("studentId"), "studentId")
	if len(details) > 0 {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid path parameter.", details)
		return
	}

	weakness, err := h.queries.GetStudentWeaknesses(r.Context(), claims.Role, claims.UserID, studentID)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrForbidden):
			WriteError(w, r, http.StatusForbidden, ErrCodeForbidden, "Insufficient permissions to view this student's weakness profile.", nil)
		case errors.Is(err, service.ErrNotFound):
			WriteError(w, r, http.StatusNotFound, ErrCodeNotFound, "Student profile was not found.", nil)
		default:
			log.Printf("[query] get student weaknesses failed: %v", err)
			WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		}
		return
	}

	weakTags := weakness.WeakTags
	if weakTags == nil {
		weakTags = []service.WeakTagStat{}
	}

	WriteJSON(w, http.StatusOK, studentWeaknessResponse{
		StudentID:             weakness.StudentID,
		WeakTags:              weakTags,
		RecommendedDifficulty: weakness.RecommendedDifficulty,
		ComputedAt:            weakness.ComputedAt.UTC().Format(time.RFC3339),
	})
}

func (h *APIHandler) handleListProblems(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	var details []ErrorDetail

	page, limit, pageDetails := parsePagination(q.Get("page"), q.Get("limit"))
	details = append(details, pageDetails...)

	tags, tagDetails := parseTagSlugs(q.Get("tags"))
	details = append(details, tagDetails...)

	difficulty, diffDetails := parseDifficulty(q.Get("difficulty"))
	details = append(details, diffDetails...)

	sortKey, sortDetails := parseProblemSort(q.Get("sort"))
	details = append(details, sortDetails...)

	if len(details) > 0 {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid query parameter.", details)
		return
	}

	res, err := h.queries.ListProblems(r.Context(), repo.ProblemListFilter{
		Page:       page,
		Limit:      limit,
		Tags:       tags,
		Difficulty: difficulty,
		Sort:       sortKey,
	})
	if err != nil {
		log.Printf("[query] list problems failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	out := make([]problemSummaryResponse, 0, len(res.Data))
	for _, p := range res.Data {
		out = append(out, toProblemSummaryResponse(p))
	}

	WriteJSON(w, http.StatusOK, problemListResponse{
		Data:       out,
		Pagination: res.Pagination,
	})
}

func (h *APIHandler) handleGetProblemByID(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	problemID, details := parseUUID(r.PathValue("problemId"), "problemId")
	if len(details) > 0 {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid path parameter.", details)
		return
	}

	problem, etag, err := h.queries.GetProblemByID(r.Context(), claims.Role, problemID)
	if err != nil {
		if errors.Is(err, service.ErrNotFound) {
			WriteError(w, r, http.StatusNotFound, ErrCodeNotFound, "Problem was not found.", nil)
			return
		}
		log.Printf("[query] get problem by id failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=60, must-revalidate")
	if ETagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	WriteJSON(w, http.StatusOK, toProblemDetailResponse(problem))
}

func (h *APIHandler) handleListSubmissions(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	q := r.URL.Query()
	var details []ErrorDetail

	page, limit, pageDetails := parsePagination(q.Get("page"), q.Get("limit"))
	details = append(details, pageDetails...)

	var problemID string
	if rawProblemID := strings.TrimSpace(q.Get("problem_id")); rawProblemID != "" {
		var pDetails []ErrorDetail
		problemID, pDetails = parseUUID(rawProblemID, "problem_id")
		details = append(details, pDetails...)
	}

	status, statusDetails := parseSubmissionStatus(q.Get("status"))
	details = append(details, statusDetails...)

	sortKey, sortDetails := parseSubmissionSort(q.Get("sort"))
	details = append(details, sortDetails...)

	if len(details) > 0 {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid query parameter.", details)
		return
	}

	res, err := h.queries.ListSubmissions(r.Context(), claims.Role, claims.UserID, repo.SubmissionListFilter{
		Page:      page,
		Limit:     limit,
		ProblemID: problemID,
		Status:    status,
		Sort:      sortKey,
	})
	if err != nil {
		log.Printf("[query] list submissions failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	out := make([]submissionSummaryResponse, 0, len(res.Data))
	for _, sub := range res.Data {
		out = append(out, toSubmissionSummaryResponse(sub))
	}

	WriteJSON(w, http.StatusOK, submissionListResponse{
		Data:       out,
		Pagination: res.Pagination,
	})
}

func (h *APIHandler) handleGetSubmissionByID(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	submissionID, details := parseUUID(r.PathValue("submissionId"), "submissionId")
	if len(details) > 0 {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid path parameter.", details)
		return
	}

	// Ownership/RBAC is checked inside GetSubmissionByID before evaluating If-None-Match.
	sub, etag, err := h.queries.GetSubmissionByID(r.Context(), claims.Role, claims.UserID, submissionID)
	if err != nil {
		switch {
		case errors.Is(err, service.ErrForbidden):
			WriteError(w, r, http.StatusForbidden, ErrCodeForbidden, "Insufficient permissions to view this submission.", nil)
		case errors.Is(err, service.ErrNotFound):
			WriteError(w, r, http.StatusNotFound, ErrCodeNotFound, "Submission was not found.", nil)
		default:
			log.Printf("[query] get submission by id failed: %v", err)
			WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		}
		return
	}

	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", "private, max-age=30, must-revalidate")
	if ETagMatches(r.Header.Get("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}

	WriteJSON(w, http.StatusOK, toSubmissionDetailResponse(sub))
}

func toProblemSummaryResponse(p repo.ProblemSummary) problemSummaryResponse {
	tags := p.Tags
	if tags == nil {
		tags = []repo.Tag{}
	}
	return problemSummaryResponse{
		ID:               p.ID,
		Slug:             p.Slug,
		Title:            p.Title,
		Difficulty:       p.Difficulty,
		TimeLimitMS:      p.TimeLimitMS,
		MemoryLimitMB:    p.MemoryLimitMB,
		TargetComplexity: p.TargetComplexity,
		Status:           p.Status,
		Tags:             tags,
		CreatedAt:        p.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func toProblemDetailResponse(p *repo.ProblemDetail) problemDetailResponse {
	samples := p.SampleCases
	if samples == nil {
		samples = []repo.SampleCase{}
	}
	tiers := p.SubtaskTiers
	if tiers == nil {
		tiers = []repo.SubtaskTier{}
	}
	return problemDetailResponse{
		problemSummaryResponse: toProblemSummaryResponse(p.ProblemSummary),
		StatementMD:            p.StatementMD,
		InputFormatMD:          p.InputFormatMD,
		OutputFormatMD:         p.OutputFormatMD,
		ConstraintsMD:          p.ConstraintsMD,
		SampleCases:            samples,
		SubtaskTiers:           tiers,
		CreatedBy:              p.CreatedBy,
		UpdatedAt:              p.UpdatedAt.UTC().Format(time.RFC3339),
	}
}

func toSubmissionSummaryResponse(sub repo.SubmissionSummary) submissionSummaryResponse {
	var judgedAt *string
	if sub.JudgedAt != nil {
		formatted := sub.JudgedAt.UTC().Format(time.RFC3339)
		judgedAt = &formatted
	}
	return submissionSummaryResponse{
		ID:          sub.ID,
		ProblemID:   sub.ProblemID,
		StudentID:   sub.StudentID,
		Language:    sub.Language,
		Status:      sub.Status,
		Score:       sub.Score,
		MaxTimeMS:   sub.MaxTimeMS,
		MaxMemoryKB: sub.MaxMemoryKB,
		CreatedAt:   sub.CreatedAt.UTC().Format(time.RFC3339),
		JudgedAt:    judgedAt,
	}
}

func toSubmissionDetailResponse(sub *repo.SubmissionDetail) submissionDetailResponse {
	timings := sub.SubtaskTimings
	if timings == nil {
		timings = []repo.SubtaskTiming{}
	}
	return submissionDetailResponse{
		submissionSummaryResponse: toSubmissionSummaryResponse(sub.SubmissionSummary),
		SourceCode:                sub.SourceCode,
		SubtaskTimings:            timings,
		CompilerOutput:            sub.CompilerOutput,
	}
}

func isValidTagCategory(category string) bool {
	switch category {
	case "ALGORITHM", "DATA_STRUCTURE", "TECHNIQUE":
		return true
	default:
		return false
	}
}

func parseUUID(raw, field string) (string, []ErrorDetail) {
	trimmed := strings.TrimSpace(raw)
	if len(trimmed) != 36 {
		return "", []ErrorDetail{{Field: field, Reason: "must be a valid UUID"}}
	}
	parsed, err := uuid.Parse(trimmed)
	if err != nil {
		return "", []ErrorDetail{{Field: field, Reason: "must be a valid UUID"}}
	}
	return parsed.String(), nil
}

func parsePagination(rawPage, rawLimit string) (int, int, []ErrorDetail) {
	var details []ErrorDetail
	page := 1
	limit := 20

	if trimmed := strings.TrimSpace(rawPage); trimmed != "" {
		parsed, err := strconv.Atoi(trimmed)
		if err != nil || parsed < 1 {
			details = append(details, ErrorDetail{Field: "page", Reason: "must be an integer >= 1"})
		} else {
			page = parsed
		}
	}

	if trimmed := strings.TrimSpace(rawLimit); trimmed != "" {
		parsed, err := strconv.Atoi(trimmed)
		if err != nil || parsed < 1 || parsed > 100 {
			details = append(details, ErrorDetail{Field: "limit", Reason: "must be an integer between 1 and 100"})
		} else {
			limit = parsed
		}
	}

	return page, limit, details
}

func parseTagSlugs(raw string) ([]string, []ErrorDetail) {
	if raw == "" {
		return nil, nil
	}
	parts := strings.Split(raw, ",")
	slugs := make([]string, 0, len(parts))
	for _, part := range parts {
		trimmed := strings.TrimSpace(part)
		if trimmed == "" {
			return nil, []ErrorDetail{{Field: "tags", Reason: "must be a comma-separated list of non-empty tag slugs"}}
		}
		slugs = append(slugs, trimmed)
	}
	return slugs, nil
}

func parseDifficulty(raw string) (*int, []ErrorDetail) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, nil
	}
	parsed, err := strconv.Atoi(trimmed)
	if err != nil || parsed < 800 || parsed > 3500 {
		return nil, []ErrorDetail{{Field: "difficulty", Reason: "must be an integer between 800 and 3500"}}
	}
	return &parsed, nil
}

func parseProblemSort(raw string) (string, []ErrorDetail) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "created_at:desc", nil
	}
	switch trimmed {
	case "created_at:desc", "created_at:asc", "difficulty:asc", "difficulty:desc":
		return trimmed, nil
	default:
		return "", []ErrorDetail{{Field: "sort", Reason: "must be one of created_at:desc, created_at:asc, difficulty:asc, difficulty:desc"}}
	}
}

func parseSubmissionSort(raw string) (string, []ErrorDetail) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "created_at:desc", nil
	}
	switch trimmed {
	case "created_at:desc", "created_at:asc":
		return trimmed, nil
	default:
		return "", []ErrorDetail{{Field: "sort", Reason: "must be one of created_at:desc, created_at:asc"}}
	}
}

func parseSubmissionStatus(raw string) (string, []ErrorDetail) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	switch trimmed {
	case "PENDING", "RUNNING", "AC", "WA", "TLE", "MLE", "RE", "CE", "IE":
		return trimmed, nil
	default:
		return "", []ErrorDetail{{Field: "status", Reason: "must be a valid SubmissionStatus"}}
	}
}
