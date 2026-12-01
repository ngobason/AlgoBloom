package auth

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
)

type claimsContextKey struct{}

// ErrorFunc writes an OpenAPI-compliant error response when auth/RBAC rejects a request.
type ErrorFunc func(w http.ResponseWriter, r *http.Request, status int, code, message string)

// WithClaims stores authenticated JWT claims on the request context.
func WithClaims(ctx context.Context, claims *Claims) context.Context {
	return context.WithValue(ctx, claimsContextKey{}, claims)
}

// ClaimsFromContext retrieves authenticated JWT claims from the request context.
func ClaimsFromContext(ctx context.Context) (*Claims, bool) {
	claims, ok := ctx.Value(claimsContextKey{}).(*Claims)
	if !ok || claims == nil {
		return nil, false
	}
	return claims, true
}

// RequireAuth verifies the Bearer JWT access token and attaches Claims to the request context.
func RequireAuth(tokens *TokenManager, onError ErrorFunc) func(http.Handler) http.Handler {
	writeErr := resolveErrorFunc(onError)

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if tokens == nil {
				writeErr(w, r, http.StatusInternalServerError, "INTERNAL_ERROR", "Authentication service is not configured.")
				return
			}

			tokenStr, ok := extractBearerToken(r.Header.Get("Authorization"))
			if !ok {
				writeErr(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required. Provide a valid Bearer JWT token.")
				return
			}

			claims, err := tokens.ParseAccessToken(tokenStr)
			if err != nil {
				writeErr(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required. Provide a valid Bearer JWT token.")
				return
			}

			next.ServeHTTP(w, r.WithContext(WithClaims(r.Context(), claims)))
		})
	}
}

// RequireRole enforces RBAC so only callers with one of the allowed roles may proceed.
func RequireRole(onError ErrorFunc, allowed ...Role) func(http.Handler) http.Handler {
	writeErr := resolveErrorFunc(onError)
	allowedSet := make(map[Role]struct{}, len(allowed))
	for _, role := range allowed {
		allowedSet[role] = struct{}{}
	}

	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			claims, ok := ClaimsFromContext(r.Context())
			if !ok {
				writeErr(w, r, http.StatusUnauthorized, "UNAUTHORIZED", "Authentication required. Provide a valid Bearer JWT token.")
				return
			}

			if _, permitted := allowedSet[claims.Role]; !permitted {
				writeErr(w, r, http.StatusForbidden, "FORBIDDEN", "Insufficient permissions to access this resource.")
				return
			}

			next.ServeHTTP(w, r)
		})
	}
}

func extractBearerToken(header string) (string, bool) {
	if header == "" {
		return "", false
	}
	parts := strings.SplitN(strings.TrimSpace(header), " ", 2)
	if len(parts) != 2 || !strings.EqualFold(parts[0], "Bearer") {
		return "", false
	}
	token := strings.TrimSpace(parts[1])
	if token == "" {
		return "", false
	}
	return token, true
}

func resolveErrorFunc(onError ErrorFunc) ErrorFunc {
	if onError != nil {
		return onError
	}
	return defaultAuthError
}

func defaultAuthError(w http.ResponseWriter, _ *http.Request, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error": map[string]any{
			"code":       code,
			"message":    message,
			"details":    []any{},
			"request_id": "",
		},
	})
}
