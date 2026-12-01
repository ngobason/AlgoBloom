package service

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/thep1ckaxe91/AlgoBloom/services/gateway/internal/repo"
)

// AIStudentWeaknessContext matches generate-problem.request.schema.json student_weakness_context.
type AIStudentWeaknessContext struct {
	WeakTags              []string `json:"weak_tags"`
	RecommendedDifficulty int      `json:"recommended_difficulty"`
}

// AIGenerateProblemRequest matches services/ai-service/schemas/generate-problem.request.schema.json.
type AIGenerateProblemRequest struct {
	Tags                   []string                  `json:"tags"`
	Difficulty             int                       `json:"difficulty"`
	TimeLimitMS            int                       `json:"time_limit_ms"`
	MemoryLimitMB          int                       `json:"memory_limit_mb"`
	StudentWeaknessContext *AIStudentWeaknessContext `json:"student_weakness_context,omitempty"`
}

// AIGenerateProblemResponse matches services/ai-service/schemas/generate-problem.response.schema.json.
type AIGenerateProblemResponse struct {
	Slug                 string             `json:"slug"`
	Title                string             `json:"title"`
	StatementMD          string             `json:"statement_md"`
	InputFormatMD        string             `json:"input_format_md"`
	OutputFormatMD       string             `json:"output_format_md"`
	ConstraintsMD        string             `json:"constraints_md"`
	TargetComplexity     string             `json:"target_complexity"`
	SampleCases          []repo.SampleCase  `json:"sample_cases"`
	SubtaskTiers         []repo.SubtaskTier `json:"subtask_tiers"`
	GeneratorCode        string             `json:"generator_code"`
	ReferenceSolutionCPP string             `json:"reference_solution_cpp"`
	ModelVersion         string             `json:"model_version"`
}

// AISubtaskTimingInput matches analyze-complexity.request.schema.json subtask_timings[].
type AISubtaskTimingInput struct {
	Tier     int    `json:"tier"`
	MaxN     int    `json:"max_n"`
	Status   string `json:"status"`
	TimeMS   int    `json:"time_ms"`
	MemoryKB int    `json:"memory_kb"`
}

// AIAnalyzeComplexityRequest matches services/ai-service/schemas/analyze-complexity.request.schema.json.
type AIAnalyzeComplexityRequest struct {
	ProblemTitle     string                 `json:"problem_title"`
	TargetComplexity string                 `json:"target_complexity"`
	Language         string                 `json:"language"`
	SourceCode       string                 `json:"source_code"`
	Verdict          string                 `json:"verdict"`
	SubtaskTimings   []AISubtaskTimingInput `json:"subtask_timings"`
}

// AIAnalyzeComplexityResponse matches services/ai-service/schemas/analyze-complexity.response.schema.json.
type AIAnalyzeComplexityResponse struct {
	DetectedComplexity string   `json:"detected_complexity"`
	TargetComplexity   string   `json:"target_complexity"`
	BottleneckSummary  string   `json:"bottleneck_summary"`
	SocraticHint       string   `json:"socratic_hint"`
	GuidingQuestions   []string `json:"guiding_questions"`
	ModelVersion       string   `json:"model_version"`
}

// AIClient defines internal HTTP calls to services/ai-service.
type AIClient interface {
	GenerateProblem(ctx context.Context, req AIGenerateProblemRequest) (*AIGenerateProblemResponse, error)
	AnalyzeComplexity(ctx context.Context, req AIAnalyzeComplexityRequest) (*AIAnalyzeComplexityResponse, error)
}

// HTTPAIClient communicates with the internal AI Pedagogical Service using X-Internal-API-Key.
type HTTPAIClient struct {
	baseURL    string
	apiKey     string
	httpClient *http.Client
}

// NewHTTPAIClient constructs an internal AI service client.
func NewHTTPAIClient(baseURL, apiKey string, timeout time.Duration) *HTTPAIClient {
	if timeout <= 0 {
		timeout = 30 * time.Second
	}
	return &HTTPAIClient{
		baseURL: strings.TrimRight(strings.TrimSpace(baseURL), "/"),
		apiKey:  apiKey,
		httpClient: &http.Client{
			Timeout: timeout,
		},
	}
}

// GenerateProblem invokes POST /internal/ai/generate-problem.
func (c *HTTPAIClient) GenerateProblem(ctx context.Context, req AIGenerateProblemRequest) (*AIGenerateProblemResponse, error) {
	var out AIGenerateProblemResponse
	if err := c.postJSON(ctx, "/internal/ai/generate-problem", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

// AnalyzeComplexity invokes POST /internal/ai/analyze-complexity.
func (c *HTTPAIClient) AnalyzeComplexity(ctx context.Context, req AIAnalyzeComplexityRequest) (*AIAnalyzeComplexityResponse, error) {
	var out AIAnalyzeComplexityResponse
	if err := c.postJSON(ctx, "/internal/ai/analyze-complexity", req, &out); err != nil {
		return nil, err
	}
	return &out, nil
}

func (c *HTTPAIClient) postJSON(ctx context.Context, path string, reqBody, respBody any) error {
	if c.baseURL == "" {
		return fmt.Errorf("ai service URL is not configured")
	}

	encoded, err := json.Marshal(reqBody)
	if err != nil {
		return fmt.Errorf("marshal internal AI request: %w", err)
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(encoded))
	if err != nil {
		return fmt.Errorf("build internal AI request: %w", err)
	}
	httpReq.Header.Set("Content-Type", "application/json")
	httpReq.Header.Set("Accept", "application/json")
	if c.apiKey != "" {
		httpReq.Header.Set("X-Internal-API-Key", c.apiKey)
	}

	resp, err := c.httpClient.Do(httpReq)
	if err != nil {
		return fmt.Errorf("call internal AI service %s: %w", path, err)
	}
	defer resp.Body.Close()

	rawBody, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("read internal AI response: %w", err)
	}

	if resp.StatusCode == http.StatusTooManyRequests {
		retryAfter := 15
		if hdr := strings.TrimSpace(resp.Header.Get("Retry-After")); hdr != "" {
			if parsed, convErr := strconv.Atoi(hdr); convErr == nil && parsed > 0 {
				retryAfter = parsed
			}
		}
		return &RateLimitError{
			RetryAfterSeconds: retryAfter,
			Message:           "Upstream AI quota or request rate limit exceeded. Retry after backoff.",
		}
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("internal AI service %s returned HTTP %d: %s", path, resp.StatusCode, strings.TrimSpace(string(rawBody)))
	}

	if err := json.Unmarshal(rawBody, respBody); err != nil {
		return fmt.Errorf("decode internal AI response from %s: %w", path, err)
	}
	return nil
}
