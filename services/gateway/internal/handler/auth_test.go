package handler_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/google/uuid"
	goredis "github.com/redis/go-redis/v9"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/handler"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

type memoryUserRepo struct {
	mu      sync.RWMutex
	byID    map[string]*repo.User
	byEmail map[string]*repo.User
}

func newMemoryUserRepo() *memoryUserRepo {
	return &memoryUserRepo{
		byID:    make(map[string]*repo.User),
		byEmail: make(map[string]*repo.User),
	}
}

func (m *memoryUserRepo) CreateUser(_ context.Context, params repo.CreateUserParams) (*repo.User, error) {
	m.mu.Lock()
	defer m.mu.Unlock()

	email := strings.ToLower(strings.TrimSpace(params.Email))
	if _, exists := m.byEmail[email]; exists {
		return nil, repo.ErrEmailAlreadyExists
	}

	now := time.Now().UTC()
	u := &repo.User{
		ID:           uuid.NewString(),
		Email:        email,
		PasswordHash: params.PasswordHash,
		FullName:     params.FullName,
		Role:         params.Role,
		CreatedAt:    now,
		UpdatedAt:    now,
	}
	m.byID[u.ID] = u
	m.byEmail[email] = u
	cp := *u
	return &cp, nil
}

func (m *memoryUserRepo) GetUserByEmail(_ context.Context, email string) (*repo.User, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	u, ok := m.byEmail[strings.ToLower(strings.TrimSpace(email))]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *u
	return &cp, nil
}

func (m *memoryUserRepo) GetUserByID(_ context.Context, id string) (*repo.User, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()

	u, ok := m.byID[id]
	if !ok {
		return nil, repo.ErrNotFound
	}
	cp := *u
	return &cp, nil
}

type testEnv struct {
	router       http.Handler
	users        *memoryUserRepo
	tokens       *auth.TokenManager
	mr           *miniredis.Miniredis
	refreshStore *auth.RedisRefreshStore
	now          time.Time
}

func newTestEnv(t *testing.T, problemHandler http.Handler) *testEnv {
	t.Helper()

	mr := miniredis.RunT(t)
	redisClient := goredis.NewClient(&goredis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = redisClient.Close() })

	now := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	tokens, err := auth.NewTokenManager("test-gateway-secret", time.Hour, 604800*time.Second)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}
	tokens.SetClock(func() time.Time { return now })

	users := newMemoryUserRepo()
	refreshStore := auth.NewRedisRefreshStore(redisClient)
	h := handler.NewAPIHandler(users, tokens, refreshStore, nil)
	if problemHandler != nil {
		h.SetProblemGenerateHandler(problemHandler)
	}

	mux := http.NewServeMux()
	h.RegisterRoutes(mux)

	return &testEnv{
		router:       handler.RequestIDMiddleware(handler.CORSMiddleware("*")(mux)),
		users:        users,
		tokens:       tokens,
		mr:           mr,
		refreshStore: refreshStore,
		now:          now,
	}
}

func doJSONRequest(t *testing.T, router http.Handler, method, target string, body any, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()

	var reader *bytes.Reader
	switch v := body.(type) {
	case nil:
		reader = bytes.NewReader(nil)
	case string:
		reader = bytes.NewReader([]byte(v))
	default:
		encoded, err := json.Marshal(v)
		if err != nil {
			t.Fatalf("marshal body: %v", err)
		}
		reader = bytes.NewReader(encoded)
	}

	req := httptest.NewRequest(method, target, reader)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}

	rec := httptest.NewRecorder()
	router.ServeHTTP(rec, req)
	return rec
}

func assertErrorEnvelope(t *testing.T, rec *httptest.ResponseRecorder, wantStatus int, wantCode string) handler.ErrorResponse {
	t.Helper()

	if rec.Code != wantStatus {
		t.Fatalf("expected HTTP %d, got %d; body=%s", wantStatus, rec.Code, rec.Body.String())
	}

	var raw map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &raw); err != nil {
		t.Fatalf("unmarshal raw error JSON: %v; body=%s", err, rec.Body.String())
	}
	errMap, ok := raw["error"].(map[string]any)
	if !ok {
		t.Fatalf("missing error object in %s", rec.Body.String())
	}
	if _, ok := errMap["details"].([]any); !ok {
		t.Fatalf("expected error.details to be a non-null JSON array, got %#v in %s", errMap["details"], rec.Body.String())
	}

	var env handler.ErrorResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatalf("unmarshal ErrorResponse: %v", err)
	}
	if env.Error.Code != wantCode {
		t.Fatalf("expected error code %q, got %q", wantCode, env.Error.Code)
	}
	if env.Error.Message == "" {
		t.Fatal("expected non-empty error.message")
	}
	if env.Error.RequestID == "" {
		t.Fatal("expected non-empty error.request_id")
	}
	if gotHeader := rec.Header().Get("X-Request-ID"); gotHeader != env.Error.RequestID {
		t.Fatalf("expected X-Request-ID %q to match error.request_id %q", gotHeader, env.Error.RequestID)
	}
	return env
}

type authPayload struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	TokenType    string `json:"token_type"`
	ExpiresIn    int    `json:"expires_in"`
	User         struct {
		ID        string `json:"id"`
		Email     string `json:"email"`
		FullName  string `json:"full_name"`
		Role      string `json:"role"`
		CreatedAt string `json:"created_at"`
	} `json:"user"`
}

func TestRegisterAndDuplicateEmail(t *testing.T) {
	env := newTestEnv(t, nil)

	rec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email":     "Student.Minh@algobloom.edu.vn",
		"password":  "StrongPassword123!",
		"full_name": "Nguyen Van Minh",
		"role":      "STUDENT",
	}, nil)
	if rec.Code != http.StatusCreated {
		t.Fatalf("expected 201, got %d: %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "password_hash") {
		t.Fatalf("response must never expose password_hash: %s", rec.Body.String())
	}

	var got authPayload
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("decode auth response: %v", err)
	}
	if got.TokenType != "Bearer" || got.ExpiresIn != 3600 {
		t.Fatalf("unexpected token metadata: %+v", got)
	}
	if got.User.Email != "student.minh@algobloom.edu.vn" || got.User.Role != "STUDENT" {
		t.Fatalf("unexpected user payload: %+v", got.User)
	}

	// Verify Redis key auth:refresh:<jti> exists with TTL 604800s.
	claims, err := env.tokens.ParseRefreshToken(got.RefreshToken)
	if err != nil {
		t.Fatalf("ParseRefreshToken: %v", err)
	}
	redisKey := auth.RefreshKeyPrefix + claims.TokenID
	if !env.mr.Exists(redisKey) {
		t.Fatalf("expected Redis key %q to exist", redisKey)
	}
	if ttl := env.mr.TTL(redisKey); ttl != 604800*time.Second {
		t.Fatalf("expected Redis TTL 604800s, got %v", ttl)
	}

	// Duplicate email (case-insensitive) -> 422 VALIDATION_ERROR.
	dupRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email":     "student.minh@algobloom.edu.vn",
		"password":  "StrongPassword123!",
		"full_name": "Nguyen Van Minh",
		"role":      "STUDENT",
	}, nil)
	errEnv := assertErrorEnvelope(t, dupRec, http.StatusUnprocessableEntity, handler.ErrCodeValidationError)
	if len(errEnv.Error.Details) != 1 || errEnv.Error.Details[0].Field != "email" {
		t.Fatalf("expected email validation detail, got %+v", errEnv.Error.Details)
	}
}

func TestRegisterValidationAndBadRequests(t *testing.T) {
	env := newTestEnv(t, nil)

	// Malformed JSON -> 400 BAD_REQUEST.
	badRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", "{not-json", nil)
	assertErrorEnvelope(t, badRec, http.StatusBadRequest, handler.ErrCodeBadRequest)

	// Invalid fields -> 422 VALIDATION_ERROR.
	valRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email":     "not-an-email",
		"password":  "short",
		"full_name": "A",
		"role":      "ADMIN",
	}, nil)
	valEnv := assertErrorEnvelope(t, valRec, http.StatusUnprocessableEntity, handler.ErrCodeValidationError)
	if len(valEnv.Error.Details) != 4 {
		t.Fatalf("expected 4 validation errors, got %+v", valEnv.Error.Details)
	}

	// Password > 72 bytes -> 422 VALIDATION_ERROR (never silent truncation or 500).
	longPWRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email":     "valid@algobloom.edu.vn",
		"password":  strings.Repeat("x", 80),
		"full_name": "Valid User",
		"role":      "STUDENT",
	}, nil)
	longEnv := assertErrorEnvelope(t, longPWRec, http.StatusUnprocessableEntity, handler.ErrCodeValidationError)
	if len(longEnv.Error.Details) != 1 || longEnv.Error.Details[0].Field != "password" {
		t.Fatalf("expected password length detail, got %+v", longEnv.Error.Details)
	}
}

func TestLoginAndMe(t *testing.T) {
	env := newTestEnv(t, nil)

	// Seed teacher directly via repo using real bcrypt hash.
	hash, err := auth.HashPassword("StrongPassword123!")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	teacher, err := env.users.CreateUser(context.Background(), repo.CreateUserParams{
		Email:        "teacher.lan@algobloom.edu.vn",
		PasswordHash: hash,
		FullName:     "Tran Thi Lan",
		Role:         string(auth.RoleTeacher),
	})
	if err != nil {
		t.Fatalf("CreateUser: %v", err)
	}

	// Wrong password -> 401.
	wrongPW := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"email":    "teacher.lan@algobloom.edu.vn",
		"password": "WrongPassword!",
	}, nil)
	assertErrorEnvelope(t, wrongPW, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// Unknown email -> 401.
	unknown := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"email":    "nobody@algobloom.edu.vn",
		"password": "StrongPassword123!",
	}, nil)
	assertErrorEnvelope(t, unknown, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// Valid login -> 200.
	loginRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"email":    "TEACHER.LAN@algobloom.edu.vn",
		"password": "StrongPassword123!",
	}, map[string]string{"X-Request-ID": "req-custom-login-1"})
	if loginRec.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", loginRec.Code, loginRec.Body.String())
	}
	if loginRec.Header().Get("X-Request-ID") != "req-custom-login-1" {
		t.Fatalf("expected X-Request-ID propagation, got %q", loginRec.Header().Get("X-Request-ID"))
	}

	var loginBody authPayload
	if err := json.Unmarshal(loginRec.Body.Bytes(), &loginBody); err != nil {
		t.Fatalf("unmarshal login response: %v", err)
	}

	// /auth/me without header -> 401.
	unauthMe := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/auth/me", nil, nil)
	assertErrorEnvelope(t, unauthMe, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// /auth/me with refresh token -> 401 (token type confusion blocked).
	refreshAsAccess := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/auth/me", nil, map[string]string{
		"Authorization": "Bearer " + loginBody.RefreshToken,
	})
	assertErrorEnvelope(t, refreshAsAccess, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// /auth/me with valid access token -> 200.
	meRec := doJSONRequest(t, env.router, http.MethodGet, "/api/v1/auth/me", nil, map[string]string{
		"Authorization": "Bearer " + loginBody.AccessToken,
	})
	if meRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /auth/me, got %d: %s", meRec.Code, meRec.Body.String())
	}
	var meUser struct {
		ID       string `json:"id"`
		Email    string `json:"email"`
		FullName string `json:"full_name"`
		Role     string `json:"role"`
	}
	if err := json.Unmarshal(meRec.Body.Bytes(), &meUser); err != nil {
		t.Fatalf("unmarshal /auth/me: %v", err)
	}
	if meUser.ID != teacher.ID || meUser.Role != "TEACHER" {
		t.Fatalf("unexpected /auth/me user: %+v", meUser)
	}
}

func TestRefreshTokenRotationReuseAndLogout(t *testing.T) {
	env := newTestEnv(t, nil)

	regRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email":     "student.rotate@algobloom.edu.vn",
		"password":  "StrongPassword123!",
		"full_name": "Rotate Student",
		"role":      "STUDENT",
	}, nil)
	if regRec.Code != http.StatusCreated {
		t.Fatalf("register failed: %d %s", regRec.Code, regRec.Body.String())
	}

	var first authPayload
	if err := json.Unmarshal(regRec.Body.Bytes(), &first); err != nil {
		t.Fatalf("unmarshal register: %v", err)
	}
	firstClaims, _ := env.tokens.ParseRefreshToken(first.RefreshToken)

	// Access token rejected on /auth/refresh.
	accessOnRefresh := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
		"refresh_token": first.AccessToken,
	}, nil)
	assertErrorEnvelope(t, accessOnRefresh, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// Empty refresh_token -> 400 BAD_REQUEST.
	emptyRefresh := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
		"refresh_token": "",
	}, nil)
	assertErrorEnvelope(t, emptyRefresh, http.StatusBadRequest, handler.ErrCodeBadRequest)

	// Rotate first -> second.
	rotRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
		"refresh_token": first.RefreshToken,
	}, nil)
	if rotRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on refresh, got %d: %s", rotRec.Code, rotRec.Body.String())
	}
	var second authPayload
	if err := json.Unmarshal(rotRec.Body.Bytes(), &second); err != nil {
		t.Fatalf("unmarshal rotated: %v", err)
	}
	secondClaims, _ := env.tokens.ParseRefreshToken(second.RefreshToken)

	if secondClaims.TokenID == firstClaims.TokenID {
		t.Fatal("expected rotated refresh token to have a new JTI")
	}
	if secondClaims.FamilyID != firstClaims.FamilyID {
		t.Fatalf("expected rotated refresh token to preserve family_id %q, got %q", firstClaims.FamilyID, secondClaims.FamilyID)
	}
	if env.mr.Exists(auth.RefreshKeyPrefix + firstClaims.TokenID) {
		t.Fatal("expected old refresh token key to be deleted from Redis")
	}
	if !env.mr.Exists(auth.RefreshKeyPrefix + secondClaims.TokenID) {
		t.Fatal("expected new refresh token key to exist in Redis")
	}

	// Replay old refresh token -> 401 AND revokes the rotated family (including second)!
	replayRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
		"refresh_token": first.RefreshToken,
	}, nil)
	assertErrorEnvelope(t, replayRec, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	if env.mr.Exists(auth.RefreshKeyPrefix + secondClaims.TokenID) {
		t.Fatal("expected family revocation to delete active rotated token")
	}
	revokedChildRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
		"refresh_token": second.RefreshToken,
	}, nil)
	assertErrorEnvelope(t, revokedChildRec, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// Login again and test logout -> 204, then refresh -> 401.
	loginRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/login", map[string]any{
		"email":    "student.rotate@algobloom.edu.vn",
		"password": "StrongPassword123!",
	}, nil)
	var third authPayload
	_ = json.Unmarshal(loginRec.Body.Bytes(), &third)

	logoutRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/logout", map[string]any{
		"refresh_token": third.RefreshToken,
	}, nil)
	if logoutRec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on logout, got %d: %s", logoutRec.Code, logoutRec.Body.String())
	}

	afterLogout := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
		"refresh_token": third.RefreshToken,
	}, nil)
	assertErrorEnvelope(t, afterLogout, http.StatusUnauthorized, handler.ErrCodeUnauthorized)
}

func TestConcurrentRefreshRotationRace(t *testing.T) {
	env := newTestEnv(t, nil)

	regRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/register", map[string]any{
		"email":     "race@algobloom.edu.vn",
		"password":  "StrongPassword123!",
		"full_name": "Race Tester",
		"role":      "STUDENT",
	}, nil)
	var reg authPayload
	_ = json.Unmarshal(regRec.Body.Bytes(), &reg)

	const workers = 2
	results := make(chan int, workers)
	start := make(chan struct{})
	var wg sync.WaitGroup

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			rec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/auth/refresh", map[string]any{
				"refresh_token": reg.RefreshToken,
			}, nil)
			results <- rec.Code
		}()
	}

	close(start)
	wg.Wait()
	close(results)

	okCount := 0
	unauthCount := 0
	for code := range results {
		switch code {
		case http.StatusOK:
			okCount++
		case http.StatusUnauthorized:
			unauthCount++
		default:
			t.Fatalf("unexpected concurrent refresh status code: %d", code)
		}
	}

	if okCount != 1 || unauthCount != 1 {
		t.Fatalf("expected exactly one 200 and one 401 under concurrent refresh, got 200=%d 401=%d", okCount, unauthCount)
	}
}

func TestRBACProblemsGenerate(t *testing.T) {
	stubCalled := false
	stub := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		stubCalled = true
		claims, ok := auth.ClaimsFromContext(r.Context())
		if !ok || claims.Role != auth.RoleTeacher {
			t.Fatalf("expected TEACHER claims in context, got %+v (ok=%v)", claims, ok)
		}
		handler.WriteJSON(w, http.StatusAccepted, map[string]any{
			"job_id":   "55555555-5555-4555-8555-555555555501",
			"type":     "PROBLEM_GENERATE",
			"status":   "PENDING",
			"poll_url": "/api/v1/jobs/55555555-5555-4555-8555-555555555501",
		})
	})
	env := newTestEnv(t, stub)

	studentPair, err := env.tokens.IssueTokenPair("11111111-1111-4111-8111-111111111112", auth.RoleStudent, "")
	if err != nil {
		t.Fatalf("issue student pair: %v", err)
	}
	teacherPair, err := env.tokens.IssueTokenPair("11111111-1111-4111-8111-111111111111", auth.RoleTeacher, "")
	if err != nil {
		t.Fatalf("issue teacher pair: %v", err)
	}

	body := map[string]any{"tags": []string{"dp"}, "difficulty": 1600}

	// Missing JWT -> 401 UNAUTHORIZED.
	missingRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", body, nil)
	assertErrorEnvelope(t, missingRec, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// Invalid JWT -> 401 UNAUTHORIZED.
	invalidRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", body, map[string]string{
		"Authorization": "Bearer invalid.jwt.token",
	})
	assertErrorEnvelope(t, invalidRec, http.StatusUnauthorized, handler.ErrCodeUnauthorized)

	// STUDENT JWT -> 403 FORBIDDEN.
	studentRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", body, map[string]string{
		"Authorization": "Bearer " + studentPair.AccessToken,
	})
	assertErrorEnvelope(t, studentRec, http.StatusForbidden, handler.ErrCodeForbidden)
	if stubCalled {
		t.Fatal("downstream handler must not run for STUDENT role")
	}

	// TEACHER JWT -> passes RBAC middleware and reaches downstream handler.
	teacherRec := doJSONRequest(t, env.router, http.MethodPost, "/api/v1/problems/generate", body, map[string]string{
		"Authorization": "Bearer " + teacherPair.AccessToken,
	})
	if teacherRec.Code != http.StatusAccepted || !stubCalled {
		t.Fatalf("expected 202 and downstream handler execution for TEACHER, got %d (called=%v)", teacherRec.Code, stubCalled)
	}
}
