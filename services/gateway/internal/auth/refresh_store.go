package auth

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	goredis "github.com/redis/go-redis/v9"
)

const (
	RefreshKeyPrefix       = "auth:refresh:"
	RefreshFamilyKeyPrefix = "auth:refresh_family:"
)

// ErrRefreshTokenNotFound indicates the refresh token JTI is absent, expired, or already rotated/revoked.
var ErrRefreshTokenNotFound = errors.New("refresh token not found")

// RefreshRecord stores the server-side metadata under auth:refresh:<jti>.
type RefreshRecord struct {
	UserID   string `json:"user_id"`
	Role     Role   `json:"role"`
	FamilyID string `json:"family_id"`
}

// RefreshStore manages single-use refresh tokens and token-family revocation in Redis.
type RefreshStore interface {
	Save(ctx context.Context, jti string, record RefreshRecord, ttl time.Duration) error
	Consume(ctx context.Context, jti string) (*RefreshRecord, error)
	RevokeFamily(ctx context.Context, familyID string) error
	Revoke(ctx context.Context, jti, familyID string) error
}

// RedisRefreshStore stores refresh token rotation state in Redis Key-Value with TTL.
type RedisRefreshStore struct {
	client *goredis.Client
}

var revokeTokenScript = goredis.NewScript(`
redis.call("DEL", KEYS[1])
if redis.call("GET", KEYS[2]) == ARGV[1] then
	return redis.call("DEL", KEYS[2])
end
return 0
`)

// NewRedisRefreshStore constructs a Redis-backed RefreshStore.
func NewRedisRefreshStore(client *goredis.Client) *RedisRefreshStore {
	return &RedisRefreshStore{client: client}
}

// Save stores auth:refresh:<jti> and updates the active JTI for auth:refresh_family:<family_id>.
func (s *RedisRefreshStore) Save(ctx context.Context, jti string, record RefreshRecord, ttl time.Duration) error {
	if jti == "" || record.UserID == "" || record.FamilyID == "" || !record.Role.Valid() {
		return fmt.Errorf("invalid refresh token record")
	}
	if ttl <= 0 {
		return fmt.Errorf("refresh token TTL must be positive")
	}

	payload, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("marshal refresh record: %w", err)
	}

	pipe := s.client.TxPipeline()
	pipe.Set(ctx, RefreshKeyPrefix+jti, payload, ttl)
	pipe.Set(ctx, RefreshFamilyKeyPrefix+record.FamilyID, jti, ttl)
	if _, err := pipe.Exec(ctx); err != nil {
		return fmt.Errorf("save refresh token in redis: %w", err)
	}
	return nil
}

// Consume atomically reads and deletes auth:refresh:<jti> (GETDEL) to prevent concurrent replay.
func (s *RedisRefreshStore) Consume(ctx context.Context, jti string) (*RefreshRecord, error) {
	if jti == "" {
		return nil, ErrRefreshTokenNotFound
	}

	raw, err := s.client.GetDel(ctx, RefreshKeyPrefix+jti).Bytes()
	if err != nil {
		if errors.Is(err, goredis.Nil) {
			return nil, ErrRefreshTokenNotFound
		}
		return nil, fmt.Errorf("consume refresh token from redis: %w", err)
	}

	var rec RefreshRecord
	if err := json.Unmarshal(raw, &rec); err != nil {
		return nil, fmt.Errorf("unmarshal refresh record: %w", err)
	}
	return &rec, nil
}

// RevokeFamily deletes the active refresh token tracked for familyID along with the family pointer.
func (s *RedisRefreshStore) RevokeFamily(ctx context.Context, familyID string) error {
	if familyID == "" {
		return nil
	}

	activeJTI, err := s.client.GetDel(ctx, RefreshFamilyKeyPrefix+familyID).Result()
	if err != nil {
		if errors.Is(err, goredis.Nil) {
			return nil
		}
		return fmt.Errorf("revoke refresh family from redis: %w", err)
	}

	if activeJTI != "" {
		if err := s.client.Del(ctx, RefreshKeyPrefix+activeJTI).Err(); err != nil {
			return fmt.Errorf("delete active family refresh token: %w", err)
		}
	}
	return nil
}

// Revoke removes a single refresh token and clears the family pointer if it points to jti.
func (s *RedisRefreshStore) Revoke(ctx context.Context, jti, familyID string) error {
	if jti == "" {
		return nil
	}
	if familyID == "" {
		if err := s.client.Del(ctx, RefreshKeyPrefix+jti).Err(); err != nil {
			return fmt.Errorf("delete refresh token: %w", err)
		}
		return nil
	}

	if err := revokeTokenScript.Run(ctx, s.client, []string{
		RefreshKeyPrefix + jti,
		RefreshFamilyKeyPrefix + familyID,
	}, jti).Err(); err != nil && !errors.Is(err, goredis.Nil) {
		return fmt.Errorf("revoke refresh token in redis: %w", err)
	}
	return nil
}
