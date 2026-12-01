package auth

import (
	"errors"
	"fmt"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/google/uuid"
)

// Role represents RBAC roles enforced by the Core Gateway.
type Role string

const (
	RoleTeacher Role = "TEACHER"
	RoleStudent Role = "STUDENT"
)

// Valid reports whether r is a supported RBAC role.
func (r Role) Valid() bool {
	return r == RoleTeacher || r == RoleStudent
}

// TokenType distinguishes access and refresh JWTs to prevent token-type confusion.
type TokenType string

const (
	TokenTypeAccess  TokenType = "access"
	TokenTypeRefresh TokenType = "refresh"
)

var (
	ErrInvalidToken   = errors.New("invalid token")
	ErrExpiredToken   = errors.New("token expired")
	ErrWrongTokenType = errors.New("wrong token type")
)

// Claims represents the decoded JWT subject, role, and token metadata.
type Claims struct {
	UserID    string
	Role      Role
	TokenType TokenType
	TokenID   string
	FamilyID  string
	ExpiresAt time.Time
}

// TokenPair holds a newly issued access/refresh token pair and metadata.
type TokenPair struct {
	AccessToken  string
	RefreshToken string
	RefreshJTI   string
	FamilyID     string
	ExpiresIn    int
}

type jwtClaims struct {
	Role      string    `json:"role"`
	TokenType TokenType `json:"token_type"`
	FamilyID  string    `json:"fid,omitempty"`
	jwt.RegisteredClaims
}

// TokenManager issues and verifies HS256 JWT access and refresh tokens.
type TokenManager struct {
	secret     []byte
	accessTTL  time.Duration
	refreshTTL time.Duration
	now        func() time.Time
}

// NewTokenManager constructs a TokenManager with HS256 signing and explicit TTLs.
func NewTokenManager(secret string, accessTTL, refreshTTL time.Duration) (*TokenManager, error) {
	if secret == "" {
		return nil, fmt.Errorf("jwt secret is required")
	}
	if accessTTL <= 0 {
		return nil, fmt.Errorf("access token TTL must be positive")
	}
	if refreshTTL <= 0 {
		return nil, fmt.Errorf("refresh token TTL must be positive")
	}
	return &TokenManager{
		secret:     []byte(secret),
		accessTTL:  accessTTL,
		refreshTTL: refreshTTL,
		now:        time.Now,
	}, nil
}

// SetClock overrides the wall clock (intended for deterministic unit tests).
func (m *TokenManager) SetClock(fn func() time.Time) {
	if fn != nil {
		m.now = fn
	}
}

// AccessTTLSeconds returns the configured access token lifetime in whole seconds.
func (m *TokenManager) AccessTTLSeconds() int {
	return int(m.accessTTL.Seconds())
}

// RefreshTTL returns the configured refresh token lifetime.
func (m *TokenManager) RefreshTTL() time.Duration {
	return m.refreshTTL
}

// IssueTokenPair signs a new access token and refresh token for the user.
// If familyID is empty, a new token family UUID is generated.
func (m *TokenManager) IssueTokenPair(userID string, role Role, familyID string) (TokenPair, error) {
	if userID == "" {
		return TokenPair{}, fmt.Errorf("user ID is required")
	}
	if !role.Valid() {
		return TokenPair{}, fmt.Errorf("invalid role %q", role)
	}
	if familyID == "" {
		familyID = uuid.NewString()
	}

	now := m.now().UTC()
	accessJTI := uuid.NewString()
	refreshJTI := uuid.NewString()

	accessToken, err := m.signToken(jwtClaims{
		Role:      string(role),
		TokenType: TokenTypeAccess,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID,
			ID:        accessJTI,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.accessTTL)),
		},
	})
	if err != nil {
		return TokenPair{}, fmt.Errorf("sign access token: %w", err)
	}

	refreshToken, err := m.signToken(jwtClaims{
		Role:      string(role),
		TokenType: TokenTypeRefresh,
		FamilyID:  familyID,
		RegisteredClaims: jwt.RegisteredClaims{
			Subject:   userID,
			ID:        refreshJTI,
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(m.refreshTTL)),
		},
	})
	if err != nil {
		return TokenPair{}, fmt.Errorf("sign refresh token: %w", err)
	}

	return TokenPair{
		AccessToken:  accessToken,
		RefreshToken: refreshToken,
		RefreshJTI:   refreshJTI,
		FamilyID:     familyID,
		ExpiresIn:    m.AccessTTLSeconds(),
	}, nil
}

// ParseAccessToken verifies an HS256 JWT and requires token_type == "access".
func (m *TokenManager) ParseAccessToken(tokenString string) (*Claims, error) {
	return m.parseToken(tokenString, TokenTypeAccess)
}

// ParseRefreshToken verifies an HS256 JWT and requires token_type == "refresh".
func (m *TokenManager) ParseRefreshToken(tokenString string) (*Claims, error) {
	return m.parseToken(tokenString, TokenTypeRefresh)
}

func (m *TokenManager) signToken(claims jwtClaims) (string, error) {
	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(m.secret)
}

func (m *TokenManager) parseToken(tokenString string, expectedType TokenType) (*Claims, error) {
	if tokenString == "" {
		return nil, ErrInvalidToken
	}

	parsed, err := jwt.ParseWithClaims(
		tokenString,
		&jwtClaims{},
		func(_ *jwt.Token) (any, error) {
			return m.secret, nil
		},
		jwt.WithValidMethods([]string{jwt.SigningMethodHS256.Alg()}),
		jwt.WithTimeFunc(m.now),
		jwt.WithExpirationRequired(),
	)
	if err != nil {
		if errors.Is(err, jwt.ErrTokenExpired) {
			return nil, ErrExpiredToken
		}
		return nil, ErrInvalidToken
	}

	raw, ok := parsed.Claims.(*jwtClaims)
	if !ok || !parsed.Valid {
		return nil, ErrInvalidToken
	}
	if raw.TokenType != expectedType {
		return nil, ErrWrongTokenType
	}

	role := Role(raw.Role)
	if raw.Subject == "" || !role.Valid() || raw.ID == "" {
		return nil, ErrInvalidToken
	}
	if expectedType == TokenTypeRefresh && raw.FamilyID == "" {
		return nil, ErrInvalidToken
	}

	var expiresAt time.Time
	if raw.ExpiresAt != nil {
		expiresAt = raw.ExpiresAt.Time
	}

	return &Claims{
		UserID:    raw.Subject,
		Role:      role,
		TokenType: raw.TokenType,
		TokenID:   raw.ID,
		FamilyID:  raw.FamilyID,
		ExpiresAt: expiresAt,
	}, nil
}
