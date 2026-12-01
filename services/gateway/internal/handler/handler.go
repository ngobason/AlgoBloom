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
	problemGenerateHandler http.Handler
}

// NewAPIHandler constructs an APIHandler with required auth dependencies.
func NewAPIHandler(users UserRepository, tokens *auth.TokenManager, refreshStore auth.RefreshStore) *APIHandler {
	return &APIHandler{
		users:        users,
		tokens:       tokens,
		refreshStore: refreshStore,
	}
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

	genHandler := h.problemGenerateHandler
	if genHandler == nil {
		genHandler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			WriteError(w, r, http.StatusNotImplemented, ErrCodeInternalError, "Problem generation endpoint is not wired yet.", nil)
		})
	}
	mux.Handle("POST /api/v1/problems/generate", requireAuth(requireTeacher(genHandler)))
}
