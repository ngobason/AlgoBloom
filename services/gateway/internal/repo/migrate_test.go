package repo_test

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

func TestListMigrationFiles(t *testing.T) {
	migrationsDir := filepath.Join("..", "..", "migrations")

	withSeed, err := repo.ListMigrationFiles(migrationsDir, true)
	if err != nil {
		t.Fatalf("ListMigrationFiles(applySeed=true): %v", err)
	}
	if len(withSeed) != 2 {
		t.Fatalf("expected 2 SQL files with seed, got %v", withSeed)
	}
	if filepath.Base(withSeed[0]) != "001_init.sql" || filepath.Base(withSeed[1]) != "002_seed.sql" {
		t.Fatalf("unexpected migration order: %v", withSeed)
	}

	withoutSeed, err := repo.ListMigrationFiles(migrationsDir, false)
	if err != nil {
		t.Fatalf("ListMigrationFiles(applySeed=false): %v", err)
	}
	if len(withoutSeed) != 1 || filepath.Base(withoutSeed[0]) != "001_init.sql" {
		t.Fatalf("expected only 001_init.sql when applySeed=false, got %v", withoutSeed)
	}
}

func TestMigrationsSchemaAndSeedHashes(t *testing.T) {
	initBytes, err := os.ReadFile(filepath.Join("..", "..", "migrations", "001_init.sql"))
	if err != nil {
		t.Fatalf("read 001_init.sql: %v", err)
	}
	initSQL := string(initBytes)
	if strings.Contains(strings.ToLower(initSQL), "refresh_tokens") {
		t.Fatal("001_init.sql must not create a refresh_tokens table (stored in Redis per design.md)")
	}
	if count := strings.Count(initSQL, "CREATE TABLE IF NOT EXISTS"); count != 7 {
		t.Fatalf("expected 7 CREATE TABLE IF NOT EXISTS statements in 001_init.sql, got %d", count)
	}

	seedBytes, err := os.ReadFile(filepath.Join("..", "..", "migrations", "002_seed.sql"))
	if err != nil {
		t.Fatalf("read 002_seed.sql: %v", err)
	}
	seedSQL := string(seedBytes)
	if strings.Contains(seedSQL, "REPLACE_WITH") {
		t.Fatal("002_seed.sql still contains placeholder password hashes")
	}

	bcryptPattern := regexp.MustCompile(`\$2[aby]\$10\$[./A-Za-z0-9]{53}`)
	hashes := bcryptPattern.FindAllString(seedSQL, -1)
	if len(hashes) != 2 {
		t.Fatalf("expected 2 valid bcrypt cost-10 hashes in 002_seed.sql, found %d", len(hashes))
	}
	for _, h := range hashes {
		cost, err := bcrypt.Cost([]byte(h))
		if err != nil {
			t.Fatalf("invalid bcrypt hash %q: %v", h, err)
		}
		if cost != 10 {
			t.Fatalf("expected bcrypt cost 10, got %d", cost)
		}
	}
}
