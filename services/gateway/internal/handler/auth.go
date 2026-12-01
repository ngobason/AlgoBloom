package handler

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

// UserRepository defines the persistence operations required by auth handlers.
type UserRepository interface {
	CreateUser(ctx context.Context, params repo.CreateUserParams) (*repo.User, error)
	GetUserByEmail(ctx context.Context, email string) (*repo.User, error)
	GetUserByID(ctx context.Context, id string) (*repo.User, error)
}

type registerRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	FullName string `json:"full_name"`
	Role     string `json:"role"`
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

type refreshTokenRequest struct {
	RefreshToken string `json:"refresh_token"`
}

type userResponse struct {
	ID        string `json:"id"`
	Email     string `json:"email"`
	FullName  string `json:"full_name"`
	Role      string `json:"role"`
	CreatedAt string `json:"created_at"`
}

type authResponse struct {
	AccessToken  string       `json:"access_token"`
	RefreshToken string       `json:"refresh_token"`
	TokenType    string       `json:"token_type"`
	ExpiresIn    int          `json:"expires_in"`
	User         userResponse `json:"user"`
}

func toUserResponse(u *repo.User) userResponse {
	return userResponse{
		ID:        u.ID,
		Email:     u.Email,
		FullName:  u.FullName,
		Role:      u.Role,
		CreatedAt: u.CreatedAt.UTC().Format(time.RFC3339),
	}
}

func (h *APIHandler) handleRegister(w http.ResponseWriter, r *http.Request) {
	var req registerRequest
	if err := decodeJSON(w, r, &req, maxJSONBodyBytes); err != nil {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Malformed JSON payload.", nil)
		return
	}

	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	req.FullName = strings.TrimSpace(req.FullName)

	if details := validateRegisterRequest(req); len(details) > 0 {
		WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, "One or more fields failed validation.", details)
		return
	}

	hash, err := auth.HashPassword(req.Password)
	if err != nil {
		if errors.Is(err, auth.ErrPasswordTooLong) {
			WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, "One or more fields failed validation.", []ErrorDetail{
				{Field: "password", Reason: "must not exceed 72 bytes"},
			})
			return
		}
		log.Printf("[auth] hash password failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	user, err := h.users.CreateUser(r.Context(), repo.CreateUserParams{
		Email:        req.Email,
		PasswordHash: hash,
		FullName:     req.FullName,
		Role:         req.Role,
	})
	if err != nil {
		if errors.Is(err, repo.ErrEmailAlreadyExists) {
			WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, "One or more fields failed validation.", []ErrorDetail{
				{Field: "email", Reason: "email is already registered"},
			})
			return
		}
		log.Printf("[auth] create user failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	resp, err := h.issueAndPersistSession(r.Context(), user, "")
	if err != nil {
		log.Printf("[auth] issue registration session failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	WriteJSON(w, http.StatusCreated, resp)
}

func (h *APIHandler) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := decodeJSON(w, r, &req, maxJSONBodyBytes); err != nil {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Malformed JSON payload.", nil)
		return
	}

	req.Email = strings.ToLower(strings.TrimSpace(req.Email))

	if details := validateLoginRequest(req); len(details) > 0 {
		WriteError(w, r, http.StatusUnprocessableEntity, ErrCodeValidationError, "One or more fields failed validation.", details)
		return
	}

	user, err := h.users.GetUserByEmail(r.Context(), req.Email)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			auth.VerifyDummyPassword(req.Password)
			WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Invalid email or password.", nil)
			return
		}
		log.Printf("[auth] lookup user by email failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	if err := auth.VerifyPassword(user.PasswordHash, req.Password); err != nil {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Invalid email or password.", nil)
		return
	}

	resp, err := h.issueAndPersistSession(r.Context(), user, "")
	if err != nil {
		log.Printf("[auth] issue login session failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	WriteJSON(w, http.StatusOK, resp)
}

func (h *APIHandler) handleRefresh(w http.ResponseWriter, r *http.Request) {
	var req refreshTokenRequest
	if err := decodeJSON(w, r, &req, maxJSONBodyBytes); err != nil {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Malformed JSON payload.", nil)
		return
	}

	tokenStr := strings.TrimSpace(req.RefreshToken)
	if tokenStr == "" {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "refresh_token is required.", []ErrorDetail{
			{Field: "refresh_token", Reason: "must not be empty"},
		})
		return
	}

	claims, err := h.tokens.ParseRefreshToken(tokenStr)
	if err != nil {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Invalid or expired refresh token.", nil)
		return
	}

	rec, err := h.refreshStore.Consume(r.Context(), claims.TokenID)
	if err != nil {
		if errors.Is(err, auth.ErrRefreshTokenNotFound) {
			// Refresh token reuse or revocation detected: invalidate the entire token family.
			if revokeErr := h.refreshStore.RevokeFamily(r.Context(), claims.FamilyID); revokeErr != nil {
				log.Printf("[auth] revoke family %s after token reuse failed: %v", claims.FamilyID, revokeErr)
			}
			WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Refresh token is invalid or has already been used.", nil)
			return
		}
		log.Printf("[auth] consume refresh token failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	if rec.UserID != claims.UserID || rec.FamilyID != claims.FamilyID {
		_ = h.refreshStore.RevokeFamily(r.Context(), claims.FamilyID)
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Refresh token metadata mismatch.", nil)
		return
	}

	user, err := h.users.GetUserByID(r.Context(), rec.UserID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			_ = h.refreshStore.RevokeFamily(r.Context(), claims.FamilyID)
			WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authenticated user no longer exists.", nil)
			return
		}
		log.Printf("[auth] fetch user during refresh failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	resp, err := h.issueAndPersistSession(r.Context(), user, claims.FamilyID)
	if err != nil {
		log.Printf("[auth] rotate refresh session failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	WriteJSON(w, http.StatusOK, resp)
}

func (h *APIHandler) handleMe(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authentication required. Provide a valid Bearer JWT token.", nil)
		return
	}

	user, err := h.users.GetUserByID(r.Context(), claims.UserID)
	if err != nil {
		if errors.Is(err, repo.ErrNotFound) {
			WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Authenticated user no longer exists.", nil)
			return
		}
		log.Printf("[auth] get current user failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	WriteJSON(w, http.StatusOK, toUserResponse(user))
}

func (h *APIHandler) handleLogout(w http.ResponseWriter, r *http.Request) {
	var req refreshTokenRequest
	if err := decodeJSON(w, r, &req, maxJSONBodyBytes); err != nil {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "Malformed JSON payload.", nil)
		return
	}

	tokenStr := strings.TrimSpace(req.RefreshToken)
	if tokenStr == "" {
		WriteError(w, r, http.StatusBadRequest, ErrCodeBadRequest, "refresh_token is required.", []ErrorDetail{
			{Field: "refresh_token", Reason: "must not be empty"},
		})
		return
	}

	claims, err := h.tokens.ParseRefreshToken(tokenStr)
	if err != nil {
		WriteError(w, r, http.StatusUnauthorized, ErrCodeUnauthorized, "Invalid or expired refresh token.", nil)
		return
	}

	if err := h.refreshStore.Revoke(r.Context(), claims.TokenID, claims.FamilyID); err != nil {
		log.Printf("[auth] revoke refresh token on logout failed: %v", err)
		WriteError(w, r, http.StatusInternalServerError, ErrCodeInternalError, "An unexpected internal error occurred.", nil)
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

func (h *APIHandler) issueAndPersistSession(ctx context.Context, user *repo.User, familyID string) (authResponse, error) {
	pair, err := h.tokens.IssueTokenPair(user.ID, auth.Role(user.Role), familyID)
	if err != nil {
		return authResponse{}, err
	}

	record := auth.RefreshRecord{
		UserID:   user.ID,
		Role:     auth.Role(user.Role),
		FamilyID: pair.FamilyID,
	}
	if err := h.refreshStore.Save(ctx, pair.RefreshJTI, record, h.tokens.RefreshTTL()); err != nil {
		return authResponse{}, err
	}

	return authResponse{
		AccessToken:  pair.AccessToken,
		RefreshToken: pair.RefreshToken,
		TokenType:    "Bearer",
		ExpiresIn:    pair.ExpiresIn,
		User:         toUserResponse(user),
	}, nil
}

func validateEmail(email string) bool {
	if email == "" || strings.ContainsAny(email, " \t\r\n") {
		return false
	}
	addr, err := mail.ParseAddress(email)
	if err != nil || addr.Address != email {
		return false
	}
	at := strings.LastIndexByte(email, '@')
	if at <= 0 || at == len(email)-1 {
		return false
	}
	domain := email[at+1:]
	return strings.Contains(domain, ".") && !strings.HasPrefix(domain, ".") && !strings.HasSuffix(domain, ".")
}

func validateRegisterRequest(req registerRequest) []ErrorDetail {
	var details []ErrorDetail

	if !validateEmail(req.Email) {
		details = append(details, ErrorDetail{Field: "email", Reason: "must be a valid email address"})
	}

	pwLen := utf8.RuneCountInString(req.Password)
	if pwLen < 8 || pwLen > 128 {
		details = append(details, ErrorDetail{Field: "password", Reason: "must be between 8 and 128 characters"})
	} else if len(req.Password) > auth.MaxBcryptPasswordBytes {
		details = append(details, ErrorDetail{Field: "password", Reason: "must not exceed 72 bytes"})
	}

	nameLen := utf8.RuneCountInString(req.FullName)
	if nameLen < 2 || nameLen > 120 {
		details = append(details, ErrorDetail{Field: "full_name", Reason: "must be between 2 and 120 characters"})
	}

	if !auth.Role(req.Role).Valid() {
		details = append(details, ErrorDetail{Field: "role", Reason: "must be TEACHER or STUDENT"})
	}

	return details
}

func validateLoginRequest(req loginRequest) []ErrorDetail {
	var details []ErrorDetail

	if !validateEmail(req.Email) {
		details = append(details, ErrorDetail{Field: "email", Reason: "must be a valid email address"})
	}
	if len(req.Password) == 0 {
		details = append(details, ErrorDetail{Field: "password", Reason: "must not be empty"})
	}

	return details
}
