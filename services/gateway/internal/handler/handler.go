package handler

import (
	"net/http"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
)

// APIHandler holds HTTP handlers for `/api/v1/*` routes.
type APIHandler struct {
	users                  UserRepository
	tokens                 *auth.TokenManager
	refreshStore           auth.RefreshStore
	queries                QueryService
	orch                   OrchestrationService
	problemGenerateHandler http.Handler
}

// NewAPIHandler constructs an APIHandler with required auth and query dependencies.
func NewAPIHandler(users UserRepository, tokens *auth.TokenManager, refreshStore auth.RefreshStore, queries QueryService) *APIHandler {
	h := &APIHandler{
		users:        users,
		tokens:       tokens,
		refreshStore: refreshStore,
		queries:      queries,
	}
	if orch, ok := queries.(OrchestrationService); ok {
		h.orch = orch
	}
	return h
}

// SetOrchestrationService attaches async orchestration handlers explicitly.
func (h *APIHandler) SetOrchestrationService(orch OrchestrationService) {
	h.orch = orch
}

// SetProblemGenerateHandler registers the downstream handler for POST /api/v1/problems/generate.
func (h *APIHandler) SetProblemGenerateHandler(next http.Handler) {
	h.problemGenerateHandler = next
}

// RegisterRoutes mounts `/api/v1/*` routes onto the given ServeMux.
func (h *APIHandler) RegisterRoutes(mux *http.ServeMux) {
	requireAuth := auth.RequireAuth(h.tokens, authErrorAdapter)
	requireTeacher := auth.RequireRole(authErrorAdapter, auth.RoleTeacher)

	mux.HandleFunc("POST /api/v1/auth/register", h.handleRegister)
	mux.HandleFunc("POST /api/v1/auth/login", h.handleLogin)
	mux.HandleFunc("POST /api/v1/auth/refresh", h.handleRefresh)
	mux.HandleFunc("POST /api/v1/auth/logout", h.handleLogout)
	mux.Handle("GET /api/v1/auth/me", requireAuth(http.HandlerFunc(h.handleMe)))

	if h.queries != nil {
		mux.HandleFunc("GET /api/v1/tags", h.handleListTags)
		mux.Handle("GET /api/v1/students/{studentId}/weaknesses", requireAuth(http.HandlerFunc(h.handleGetStudentWeaknesses)))
		mux.Handle("GET /api/v1/problems", requireAuth(http.HandlerFunc(h.handleListProblems)))
		mux.Handle("GET /api/v1/problems/{problemId}", requireAuth(http.HandlerFunc(h.handleGetProblemByID)))
		mux.Handle("GET /api/v1/submissions", requireAuth(http.HandlerFunc(h.handleListSubmissions)))
		mux.Handle("GET /api/v1/submissions/{submissionId}", requireAuth(http.HandlerFunc(h.handleGetSubmissionByID)))
	}

	if h.orch != nil {
		mux.Handle("POST /api/v1/submissions", requireAuth(http.HandlerFunc(h.handleCreateSubmission)))
		mux.Handle("POST /api/v1/submissions/{submissionId}/analyze", requireAuth(http.HandlerFunc(h.handleAnalyzeSubmission)))
		mux.Handle("GET /api/v1/jobs/{jobId}", requireAuth(http.HandlerFunc(h.handleGetJobByID)))
	}

	genHandler := h.problemGenerateHandler
	if genHandler == nil && h.orch != nil {
		genHandler = http.HandlerFunc(h.handleGenerateProblem)
	}
	if genHandler == nil {
		genHandler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, r, http.StatusNotImplemented, ErrCodeInternalError, "Problem generation endpoint is not wired yet.", nil)
		})
	}
	mux.Handle("POST /api/v1/problems/generate", requireAuth(requireTeacher(genHandler)))
}
