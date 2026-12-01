package auth

import (
	"errors"
	"fmt"

	"golang.org/x/crypto/bcrypt"
)

// MaxBcryptPasswordBytes is the hard 72-byte input ceiling of bcrypt.
const MaxBcryptPasswordBytes = 72

// ErrPasswordTooLong indicates the password exceeds bcrypt's 72-byte limit.
var ErrPasswordTooLong = errors.New("password exceeds 72 bytes")

// Precomputed valid cost-10 bcrypt hash used to equalize timing on unknown-email logins.
const dummyBcryptHash = "$2a$10$YcLSdsxspjg8OJIV2VGqnutvSTx5WgPz1Lf4Ya0IYlBaX1PiN0SJW"

// HashPassword hashes a plaintext password using bcrypt cost 10.
// Returns ErrPasswordTooLong if len(password) > 72 bytes instead of silently truncating.
func HashPassword(password string) (string, error) {
	if len(password) > MaxBcryptPasswordBytes {
		return "", ErrPasswordTooLong
	}
	hashed, err := bcrypt.GenerateFromPassword([]byte(password), bcrypt.DefaultCost)
	if err != nil {
		return "", fmt.Errorf("hash password: %w", err)
	}
	return string(hashed), nil
}

// VerifyPassword compares a bcrypt hash against a plaintext password.
func VerifyPassword(hash, password string) error {
	return bcrypt.CompareHashAndPassword([]byte(hash), []byte(password))
}

// VerifyDummyPassword performs a constant-cost bcrypt comparison to mitigate
// user-enumeration timing side-channels when an email is not registered.
func VerifyDummyPassword(password string) {
	_ = bcrypt.CompareHashAndPassword([]byte(dummyBcryptHash), []byte(password))
}
