package handler

import (
	"context"
	"errors"
	"log"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

// OrchestrationService defines async generation, judging, job polling, and Big-O analysis operations.
type OrchestrationService interface {
	GenerateProblem(ctx context.Context, teacherID string, input service.GenerateProblemInput) (*service.AcceptedJobResult, error)
	CreateSubmission(ctx context.Context, studentID string, viewerRole auth.Role, input service.CreateSubmissionInput) (*service.AcceptedSubmissionResult, error)
	GetJobByID(ctx context.Context, viewerRole auth.Role, viewerID, jobID string) (*repo.Job, error)
	AnalyzeSubmission(ctx context.Context, viewerRole auth.Role, viewerID, submissionID string) (*service.BigOAnalysisResult, error)
}

type generateProblemRequest struct {
	Tags            []string `json:"tags"`
	Difficulty      *int     `json:"difficulty"`
	TargetStudentID *string  `json:"target_student_id"`
	TimeLimitMS     *int     `json:"time_limit_ms"`
	MemoryLimitMB   *int     `json:"memory_limit_mb"`
}

type createSubmissionRequest struct {
	ProblemID  string `json:"problem_id"`
	Language   string `json:"language"`
	SourceCode string `json:"source_code"`
}

type jobResponse struct {
	ID           string         `json:"id"`
	Type         string         `json:"type"`
	Status       string         `json:"status"`
	ResourceType *string        `json:"resource_type"`
	ResourceID   *string        `json:"resource_id"`
	Result       map[string]any `json:"result"`
	ErrorCode    *string        `json:"error_code"`
	ErrorMessage *string        `json:"error_message"`
	CreatedAt    string         `json:"created_at"`
	UpdatedAt    string         `json:"updated_at"`
	CompletedAt  *string        `json:"completed_at"`
}

func (h *APIHandler) handleGenerateProblem(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	var req generateProblemRequest
	if err := decodeJSON(w, r, &req, maxJSONBodyBytes); err != nil {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Malformed JSON payload.", nil)
		return
	}

	input, details := validateGenerateProblemRequest(req)
	if len(details) > 0 {
		WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, "One or more fields failed validation.", details)
		return
	}

	accepted, err := h.orch.GenerateProblem(r.Context(), claims.UserID, input)
	if err != nil {
		h.writeOrchestrationError(w, r, "generate problem", err)
		return
	}

	WriteJSON(w, http.StatusAccepted, accepted)
}

func (h *APIHandler) handleCreateSubmission(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	var req createSubmissionRequest
	if err := decodeJSON(w, r, &req, maxJSONBodyBytes); err != nil {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Malformed JSON payload.", nil)
		return
	}

	input, details := validateCreateSubmissionRequest(req)
	if len(details) > 0 {
		WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, "One or more fields failed validation.", details)
		return
	}

	accepted, err := h.orch.CreateSubmission(r.Context(), claims.UserID, claims.Role, input)
	if err != nil {
		h.writeOrchestrationError(w, r, "create submission", err)
		return
	}

	WriteJSON(w, http.StatusAccepted, accepted)
}

func (h *APIHandler) handleGetJobByID(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	jobID, details := parseUUID(r.PathValue("jobId"), "jobId")
	if len(details) > 0 {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Invalid path parameter.", details)
		return
	}

	job, err := h.orch.GetJobByID(r.Context(), claims.Role, claims.UserID, jobID)
	if err != nil {
		h.writeOrchestrationError(w, r, "get job", err)
		return
	}

	WriteJSON(w, http.StatusOK, toJobResponse(job))
}

func (h *APIHandler) handleAnalyzeSubmission(w http.ResponseWriter, r *http.Request) {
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

	analysis, err := h.orch.AnalyzeSubmission(r.Context(), claims.Role, claims.UserID, submissionID)
	if err != nil {
		h.writeOrchestrationError(w, r, "analyze submission", err)
		return
	}

	WriteJSON(w, http.StatusOK, analysis)
}

func (h *APIHandler) writeOrchestrationError(w http.ResponseWriter, r *http.Request, op string, err error) {
	var valErr *service.ValidationError
	if errors.As(err, &valErr) {
		details := make([]ErrorDetail, 0, len(valErr.Issues))
		for _, issue := range valErr.Issues {
			details = append(details, ErrorDetail{Field: issue.Field, Reason: issue.Reason})
		}
		WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, valErr.Error(), details)
		return
	}

	var rateErr *service.RateLimitError
	if errors.As(err, &rateErr) {
		retryAfter := rateErr.RetryAfterSeconds
		if retryAfter <= 0 {
			retryAfter = 15
		}
		w.Header().Set("Retry-After", strconv.Itoa(retryAfter))
		WriteError(w, r, http.StatusTooManyRequests, ErrCodeRateLimited, rateErr.Error(), []ErrorDetail{
			{Field: "retry_after_seconds", Reason: strconv.Itoa(retryAfter)},
		})
		return
	}

	switch {
	case errors.Is(err, service.ErrForbidden):
		WriteError(w, r, http.StatusForbidden, ErrCodeForbidden, "Insufficient permissions to access this resource.", nil)
	case errors.Is(err, service.ErrNotFound):
		WriteError(w, r, http.StatusNotFound, ErrCodeNotFound, "Requested resource was not found.", nil)
	default:
		log.Printf("[orchestration] %s failed: %v", op, err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
	}
}

func toJobResponse(job *repo.Job) jobResponse {
	var completedAt *string
	if job.CompletedAt != nil {
		formatted := job.CompletedAt.UTC().Format(time.RFC3339)
		completedAt = &formatted
	}
	return jobResponse{
		ID:           job.ID,
		Type:         job.Type,
		Status:       job.Status,
		ResourceType: job.ResourceType,
		ResourceID:   job.ResourceID,
		Result:       job.Result,
		ErrorCode:    job.ErrorCode,
		ErrorMessage: job.ErrorMessage,
		CreatedAt:    job.CreatedAt.UTC().Format(time.RFC3339),
		UpdatedAt:    job.UpdatedAt.UTC().Format(time.RFC3339),
		CompletedAt:  completedAt,
	}
}

func validateGenerateProblemRequest(req generateProblemRequest) (service.GenerateProblemInput, []ErrorDetail) {
	var details []ErrorDetail

	cleanedTags := make([]string, 0, len(req.Tags))
	for _, t := range req.Tags {
		if trimmed := strings.TrimSpace(t); trimmed != "" {
			cleanedTags = append(cleanedTags, trimmed)
		}
	}
	if len(req.Tags) < 1 || len(req.Tags) > 4 || len(cleanedTags) != len(req.Tags) {
		details = append(details, ErrorDetail{Field: "tags", Reason: "must contain between 1 and 4 non-empty tag slugs"})
	}

	difficulty := 0
	if req.Difficulty == nil {
		details = append(details, ErrorDetail{Field: "difficulty", Reason: "is required"})
	} else if *req.Difficulty < 800 || *req.Difficulty > 3500 {
		details = append(details, ErrorDetail{Field: "difficulty", Reason: "must be between 800 and 3500"})
	} else {
		difficulty = *req.Difficulty
	}

	var targetStudentID *string
	if req.TargetStudentID != nil && strings.TrimSpace(*req.TargetStudentID) != "" {
		parsed, uuidDetails := parseUUID(*req.TargetStudentID, "target_student_id")
		if len(uuidDetails) > 0 {
			details = append(details, uuidDetails...)
		} else {
			targetStudentID = &parsed
		}
	}

	timeLimitMS := 2000
	if req.TimeLimitMS != nil {
		if *req.TimeLimitMS < 500 || *req.TimeLimitMS > 10000 {
			details = append(details, ErrorDetail{Field: "time_limit_ms", Reason: "must be between 500 and 10000"})
		} else {
			timeLimitMS = *req.TimeLimitMS
		}
	}

	memoryLimitMB := 256
	if req.MemoryLimitMB != nil {
		if *req.MemoryLimitMB < 64 || *req.MemoryLimitMB > 1024 {
			details = append(details, ErrorDetail{Field: "memory_limit_mb", Reason: "must be between 64 and 1024"})
		} else {
			memoryLimitMB = *req.MemoryLimitMB
		}
	}

	return service.GenerateProblemInput{
		Tags:            cleanedTags,
		Difficulty:      difficulty,
		TargetStudentID: targetStudentID,
		TimeLimitMS:     timeLimitMS,
		MemoryLimitMB:   memoryLimitMB,
	}, details
}

func validateCreateSubmissionRequest(req createSubmissionRequest) (service.CreateSubmissionInput, []ErrorDetail) {
	var details []ErrorDetail

	problemID, uuidDetails := parseUUID(req.ProblemID, "problem_id")
	details = append(details, uuidDetails...)

	lang := strings.TrimSpace(req.Language)
	switch lang {
	case "cpp17", "cpp20", "python3":
	default:
		details = append(details, ErrorDetail{Field: "language", Reason: "must be cpp17, cpp20, or python3"})
	}

	codeLen := utf8.RuneCountInString(req.SourceCode)
	if codeLen < 1 || codeLen > 65536 {
		details = append(details, ErrorDetail{Field: "source_code", Reason: "must be between 1 and 65536 characters"})
	}

	return service.CreateSubmissionInput{
		ProblemID:  problemID,
		Language:   lang,
		SourceCode: req.SourceCode,
	}, details
}
