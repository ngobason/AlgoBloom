package auth_test

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/golang-jwt/jwt/v5"
	goredis "github.com/redis/go-redis/v9"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
)

func TestTokenManager_IssueAndVerify(t *testing.T) {
	tm, err := auth.NewTokenManager("test-secret-key", time.Hour, 7*24*time.Hour)
	if err != nil {
		t.Fatalf("NewTokenManager: %v", err)
	}

	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	tm.SetClock(func() time.Time { return now })

	pair, err := tm.IssueTokenPair("11111111-1111-4111-8111-111111111111", auth.RoleTeacher, "")
	if err != nil {
		t.Fatalf("IssueTokenPair: %v", err)
	}
	if pair.AccessToken == "" || pair.RefreshToken == "" || pair.RefreshJTI == "" || pair.FamilyID == "" {
		t.Fatalf("expected non-empty token pair fields, got %+v", pair)
	}
	if pair.ExpiresIn != 3600 {
		t.Fatalf("expected ExpiresIn 3600, got %d", pair.ExpiresIn)
	}

	accessClaims, err := tm.ParseAccessToken(pair.AccessToken)
	if err != nil {
		t.Fatalf("ParseAccessToken: %v", err)
	}
	if accessClaims.UserID != "11111111-1111-4111-8111-111111111111" || accessClaims.Role != auth.RoleTeacher {
		t.Fatalf("unexpected access claims: %+v", accessClaims)
	}
	if accessClaims.TokenType != auth.TokenTypeAccess {
		t.Fatalf("expected access token type, got %q", accessClaims.TokenType)
	}

	refreshClaims, err := tm.ParseRefreshToken(pair.RefreshToken)
	if err != nil {
		t.Fatalf("ParseRefreshToken: %v", err)
	}
	if refreshClaims.TokenID != pair.RefreshJTI || refreshClaims.FamilyID != pair.FamilyID {
		t.Fatalf("unexpected refresh claims: %+v", refreshClaims)
	}

	// Token type confusion must be rejected.
	if _, err := tm.ParseAccessToken(pair.RefreshToken); !errors.Is(err, auth.ErrWrongTokenType) {
		t.Fatalf("expected ErrWrongTokenType when passing refresh token as access, got %v", err)
	}
	if _, err := tm.ParseRefreshToken(pair.AccessToken); !errors.Is(err, auth.ErrWrongTokenType) {
		t.Fatalf("expected ErrWrongTokenType when passing access token as refresh, got %v", err)
	}

	// Wrong secret must be rejected.
	otherTM, _ := auth.NewTokenManager("other-secret-key", time.Hour, 7*24*time.Hour)
	otherTM.SetClock(func() time.Time { return now })
	if _, err := otherTM.ParseAccessToken(pair.AccessToken); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("expected ErrInvalidToken for wrong secret, got %v", err)
	}

	// Non-HS256 algorithm (e.g. HS512 or none) must be rejected.
	hs512Token := jwt.NewWithClaims(jwt.SigningMethodHS512, jwt.MapClaims{
		"sub":        "11111111-1111-4111-8111-111111111111",
		"role":       "TEACHER",
		"token_type": "access",
		"jti":        "jti-1",
		"exp":        now.Add(time.Hour).Unix(),
	})
	signedHS512, err := hs512Token.SignedString([]byte("test-secret-key"))
	if err != nil {
		t.Fatalf("sign HS512: %v", err)
	}
	if _, err := tm.ParseAccessToken(signedHS512); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("expected ErrInvalidToken for HS512 token, got %v", err)
	}

	noneToken := jwt.NewWithClaims(jwt.SigningMethodNone, jwt.MapClaims{
		"sub":        "11111111-1111-4111-8111-111111111111",
		"role":       "TEACHER",
		"token_type": "access",
		"jti":        "jti-2",
		"exp":        now.Add(time.Hour).Unix(),
	})
	signedNone, err := noneToken.SignedString(jwt.UnsafeAllowNoneSignatureType)
	if err != nil {
		t.Fatalf("sign alg=none: %v", err)
	}
	if _, err := tm.ParseAccessToken(signedNone); !errors.Is(err, auth.ErrInvalidToken) {
		t.Fatalf("expected ErrInvalidToken for alg=none token, got %v", err)
	}

	// Expired token must be rejected.
	tm.SetClock(func() time.Time { return now.Add(2 * time.Hour) })
	if _, err := tm.ParseAccessToken(pair.AccessToken); !errors.Is(err, auth.ErrExpiredToken) {
		t.Fatalf("expected ErrExpiredToken after TTL, got %v", err)
	}
}

func TestPasswordHashing(t *testing.T) {
	hash, err := auth.HashPassword("StrongPassword123!")
	if err != nil {
		t.Fatalf("HashPassword: %v", err)
	}
	if err := auth.VerifyPassword(hash, "StrongPassword123!"); err != nil {
		t.Fatalf("VerifyPassword valid failed: %v", err)
	}
	if err := auth.VerifyPassword(hash, "WrongPassword"); err == nil {
		t.Fatal("expected VerifyPassword to fail on wrong password")
	}

	tooLong := strings.Repeat("a", auth.MaxBcryptPasswordBytes+1)
	if _, err := auth.HashPassword(tooLong); !errors.Is(err, auth.ErrPasswordTooLong) {
		t.Fatalf("expected ErrPasswordTooLong, got %v", err)
	}
}

func TestRedisRefreshStore_RotationAndFamilyRevocation(t *testing.T) {
	mr := miniredis.RunT(t)
	client := goredis.NewClient(&goredis.Options{Addr: mr.Addr()})
	t.Cleanup(func() { _ = client.Close() })

	store := auth.NewRedisRefreshStore(client)
	ctx := context.Background()
	ttl := 604800 * time.Second

	rec1 := auth.RefreshRecord{
		UserID:   "11111111-1111-4111-8111-111111111112",
		Role:     auth.RoleStudent,
		FamilyID: "fam-1",
	}
	if err := store.Save(ctx, "jti-1", rec1, ttl); err != nil {
		t.Fatalf("Save jti-1: %v", err)
	}

	key := auth.RefreshKeyPrefix + "jti-1"
	if !mr.Exists(key) {
		t.Fatalf("expected key %q to exist in Redis", key)
	}
	if gotTTL := mr.TTL(key); gotTTL != ttl {
		t.Fatalf("expected TTL %v, got %v", ttl, gotTTL)
	}

	raw, err := mr.Get(key)
	if err != nil {
		t.Fatalf("miniredis Get: %v", err)
	}
	var stored auth.RefreshRecord
	if err := json.Unmarshal([]byte(raw), &stored); err != nil {
		t.Fatalf("unmarshal stored JSON: %v", err)
	}
	if stored != rec1 {
		t.Fatalf("expected stored record %+v, got %+v", rec1, stored)
	}

	// Consume atomically retrieves and deletes jti-1.
	consumed, err := store.Consume(ctx, "jti-1")
	if err != nil {
		t.Fatalf("Consume jti-1: %v", err)
	}
	if *consumed != rec1 {
		t.Fatalf("expected consumed %+v, got %+v", rec1, *consumed)
	}
	if mr.Exists(key) {
		t.Fatalf("expected key %q to be deleted after Consume", key)
	}

	// Second Consume on jti-1 fails.
	if _, err := store.Consume(ctx, "jti-1"); !errors.Is(err, auth.ErrRefreshTokenNotFound) {
		t.Fatalf("expected ErrRefreshTokenNotFound on second Consume, got %v", err)
	}

	// Save rotated child jti-2 under same family, then revoke family.
	if err := store.Save(ctx, "jti-2", rec1, ttl); err != nil {
		t.Fatalf("Save jti-2: %v", err)
	}
	if err := store.RevokeFamily(ctx, "fam-1"); err != nil {
		t.Fatalf("RevokeFamily: %v", err)
	}
	if mr.Exists(auth.RefreshKeyPrefix + "jti-2") {
		t.Fatal("expected rotated token jti-2 to be deleted by RevokeFamily")
	}
	if mr.Exists(auth.RefreshFamilyKeyPrefix + "fam-1") {
		t.Fatal("expected family key to be deleted by RevokeFamily")
	}

	// Save jti-3, rotate to jti-4, verify stale Revoke(jti-3) does NOT delete active jti-4 family pointer.
	if err := store.Save(ctx, "jti-3", rec1, ttl); err != nil {
		t.Fatalf("Save jti-3: %v", err)
	}
	if err := store.Save(ctx, "jti-4", rec1, ttl); err != nil {
		t.Fatalf("Save jti-4: %v", err)
	}
	if err := store.Revoke(ctx, "jti-3", "fam-1"); err != nil {
		t.Fatalf("Revoke stale jti-3: %v", err)
	}
	if !mr.Exists(auth.RefreshFamilyKeyPrefix + "fam-1") {
		t.Fatal("expected active family key to remain when revoking stale jti")
	}
	if err := store.Revoke(ctx, "jti-4", "fam-1"); err != nil {
		t.Fatalf("Revoke active jti-4: %v", err)
	}
	if mr.Exists(auth.RefreshKeyPrefix+"jti-4") || mr.Exists(auth.RefreshFamilyKeyPrefix+"fam-1") {
		t.Fatal("expected active token and family pointer to be deleted on Revoke")
	}
}
