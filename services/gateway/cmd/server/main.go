package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	goredis "github.com/redis/go-redis/v9"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/auth"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/handler"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/service"
)

type healthResponse struct {
	Status  string `json:"status"`
	Service string `json:"service"`
	Time    string `json:"time"`
}

func main() {
	port := envOrDefault("PORT", "8000")
	databaseURL := os.Getenv("DATABASE_URL")
	if databaseURL == "" {
		log.Fatal("[gateway] DATABASE_URL is required")
	}

	jwtSecret := os.Getenv("JWT_SECRET")
	if jwtSecret == "" {
		log.Fatal("[gateway] JWT_SECRET is required")
	}

	accessTTL := time.Duration(envIntOrDefault("JWT_ACCESS_TTL_SECONDS", 3600)) * time.Second
	refreshTTL := time.Duration(envIntOrDefault("JWT_REFRESH_TTL_SECONDS", 604800)) * time.Second
	redisAddr := envOrDefault("REDIS_ADDR", "localhost:6379")
	redisPassword := os.Getenv("REDIS_PASSWORD")
	migrationsDir := envOrDefault("MIGRATIONS_DIR", "./migrations")
	autoMigrate := envBoolOrDefault("AUTO_MIGRATE", true)
	seedDB := envBoolOrDefault("SEED_DB", true)
	corsOrigins := envOrDefault("CORS_ALLOWED_ORIGINS", "*")

	startupCtx, startupCancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer startupCancel()

	pool, err := repo.NewPool(startupCtx, databaseURL)
	if err != nil {
		log.Fatalf("[gateway] postgres connection error: %v", err)
	}
	defer pool.Close()

	if autoMigrate {
		if err := repo.ApplyMigrations(startupCtx, pool, migrationsDir, seedDB); err != nil {
			log.Fatalf("[gateway] database migration error: %v", err)
		}
		log.Printf("[gateway] migrations applied from %s (seed=%v)", migrationsDir, seedDB)
	}

	redisClient := goredis.NewClient(&goredis.Options{
		Addr:     redisAddr,
		Password: redisPassword,
	})
	defer func() {
		if err := redisClient.Close(); err != nil {
			log.Printf("[gateway] redis close error: %v", err)
		}
	}()

	if err := redisClient.Ping(startupCtx).Err(); err != nil {
		log.Fatalf("[gateway] redis connection error: %v", err)
	}

	tokenManager, err := auth.NewTokenManager(jwtSecret, accessTTL, refreshTTL)
	if err != nil {
		log.Fatalf("[gateway] token manager configuration error: %v", err)
	}

	store := repo.NewStore(pool)
	orch := service.NewOrchestrator(store)
	refreshStore := auth.NewRedisRefreshStore(redisClient)
	apiHandler := handler.NewAPIHandler(store, tokenManager, refreshStore, orch)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", makeHealthHandler(store, redisClient))
	apiHandler.RegisterRoutes(mux)

	rootHandler := handler.RequestIDMiddleware(handler.CORSMiddleware(corsOrigins)(mux))

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           rootHandler,
		ReadHeaderTimeout: 5 * time.Second,
	}

	go func() {
		log.Printf("[gateway] listening on :%s", port)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("[gateway] server error: %v", err)
		}
	}()

	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)
	<-stop

	shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer shutdownCancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("[gateway] shutdown error: %v", err)
	}
}

func makeHealthHandler(store *repo.Store, redisClient *goredis.Client) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()

		if err := store.Ping(ctx); err != nil {
			handler.WriteError(w, r, http.StatusServiceUnavailable, handler.ErrCodeInternalError, "PostgreSQL health check failed.", nil)
			return
		}
		if err := redisClient.Ping(ctx).Err(); err != nil {
			handler.WriteError(w, r, http.StatusServiceUnavailable, handler.ErrCodeInternalError, "Redis health check failed.", nil)
			return
		}

		handler.WriteJSON(w, http.StatusOK, healthResponse{
			Status:  "ok",
			Service: "algobloom-gateway",
			Time:    time.Now().UTC().Format(time.RFC3339),
		})
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envIntOrDefault(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	parsed, err := strconv.Atoi(v)
	if err != nil || parsed <= 0 {
		log.Fatalf("[gateway] invalid positive integer for %s: %q", key, v)
	}
	return parsed
}

func envBoolOrDefault(key string, fallback bool) bool {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	parsed, err := strconv.ParseBool(v)
	if err != nil {
		log.Fatalf("[gateway] invalid boolean for %s: %q", key, v)
	}
	return parsed
}
