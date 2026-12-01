package repo

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// SubtaskTiming models an entry in submissions.subtask_timings JSONB.
type SubtaskTiming struct {
	Tier        int    `json:"tier"`
	MaxN        int    `json:"max_n"`
	Status      string `json:"status"`
	TimeMS      int    `json:"time_ms"`
	MemoryKB    int    `json:"memory_kb"`
	PassedCases int    `json:"passed_cases"`
	TotalCases  int    `json:"total_cases"`
}

// SubmissionSummary models submission metadata for paginated list responses.
type SubmissionSummary struct {
	ID          string     `json:"id"`
	ProblemID   string     `json:"problem_id"`
	StudentID   string     `json:"student_id"`
	Language    string     `json:"language"`
	Status      string     `json:"status"`
	Score       int        `json:"score"`
	MaxTimeMS   *int       `json:"max_time_ms"`
	MaxMemoryKB *int       `json:"max_memory_kb"`
	CreatedAt   time.Time  `json:"created_at"`
	JudgedAt    *time.Time `json:"judged_at"`
}

// SubmissionDetail models full submission detail (excluding internal source_code_sha256).
type SubmissionDetail struct {
	SubmissionSummary
	SourceCode     string          `json:"source_code"`
	SubtaskTimings []SubtaskTiming `json:"subtask_timings"`
	CompilerOutput *string         `json:"compiler_output"`
	Version        int             `json:"-"`
}

// SubmissionListFilter controls filtering, scoping, sorting, and pagination on ListSubmissions.
type SubmissionListFilter struct {
	Page      int
	Limit     int
	StudentID string
	ProblemID string
	Status    string
	Sort      string
}

// ListSubmissions returns paginated submissions matching filter criteria along with total count.
func (s *Store) ListSubmissions(ctx context.Context, filter SubmissionListFilter) ([]SubmissionSummary, int, error) {
	whereParts := make([]string, 0, 3)
	args := make([]any, 0, 3)

	if filter.StudentID != "" {
		args = append(args, filter.StudentID)
		whereParts = append(whereParts, fmt.Sprintf("student_id = $%d", len(args)))
	}
	if filter.ProblemID != "" {
		args = append(args, filter.ProblemID)
		whereParts = append(whereParts, fmt.Sprintf("problem_id = $%d", len(args)))
	}
	if filter.Status != "" {
		args = append(args, filter.Status)
		whereParts = append(whereParts, fmt.Sprintf("status = $%d", len(args)))
	}

	whereSQL := "TRUE"
	if len(whereParts) > 0 {
		whereSQL = strings.Join(whereParts, " AND ")
	}

	var totalItems int
	countQuery := fmt.Sprintf("SELECT COUNT(*) FROM submissions WHERE %s", whereSQL)
	if err := s.pool.QueryRow(ctx, countQuery, args...).Scan(&totalItems); err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "22P02" {
			return []SubmissionSummary{}, 0, nil
		}
		return nil, 0, fmt.Errorf("count submissions: %w", err)
	}

	if totalItems == 0 {
		return []SubmissionSummary{}, 0, nil
	}

	orderClause := submissionOrderClause(filter.Sort)
	offset := (filter.Page - 1) * filter.Limit
	pageArgs := append(append([]any{}, args...), filter.Limit, offset)
	limitParam := len(pageArgs) - 1
	offsetParam := len(pageArgs)

	listQuery := fmt.Sprintf(`
		SELECT id::text, problem_id::text, student_id::text, language, status, score,
		       max_time_ms, max_memory_kb, created_at, judged_at
		FROM submissions
		WHERE %s
		ORDER BY %s
		LIMIT $%d OFFSET $%d
	`, whereSQL, orderClause, limitParam, offsetParam)

	rows, err := s.pool.Query(ctx, listQuery, pageArgs...)
	if err != nil {
		return nil, 0, fmt.Errorf("list submissions: %w", err)
	}
	defer rows.Close()

	submissions := make([]SubmissionSummary, 0)
	for rows.Next() {
		var sub SubmissionSummary
		if err := rows.Scan(
			&sub.ID, &sub.ProblemID, &sub.StudentID, &sub.Language, &sub.Status, &sub.Score,
			&sub.MaxTimeMS, &sub.MaxMemoryKB, &sub.CreatedAt, &sub.JudgedAt,
		); err != nil {
			return nil, 0, fmt.Errorf("scan submission summary: %w", err)
		}
		submissions = append(submissions, sub)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate submission summaries: %w", err)
	}

	return submissions, totalItems, nil
}

// GetSubmissionByID returns submission details without internal source_code_sha256.
func (s *Store) GetSubmissionByID(ctx context.Context, id string) (*SubmissionDetail, error) {
	const query = `
		SELECT id::text, problem_id::text, student_id::text, language, source_code,
		       status, score, max_time_ms, max_memory_kb, subtask_timings,
		       compiler_output, version, created_at, judged_at
		FROM submissions
		WHERE id = $1
	`

	var (
		sub          SubmissionDetail
		timingsBytes []byte
	)
	err := s.pool.QueryRow(ctx, query, id).Scan(
		&sub.ID, &sub.ProblemID, &sub.StudentID, &sub.Language, &sub.SourceCode,
		&sub.Status, &sub.Score, &sub.MaxTimeMS, &sub.MaxMemoryKB, &timingsBytes,
		&sub.CompilerOutput, &sub.Version, &sub.CreatedAt, &sub.JudgedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "22P02" {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get submission by id: %w", err)
	}

	sub.SubtaskTimings = []SubtaskTiming{}
	if len(timingsBytes) > 0 {
		if err := json.Unmarshal(timingsBytes, &sub.SubtaskTimings); err != nil {
			return nil, fmt.Errorf("unmarshal subtask_timings: %w", err)
		}
		if sub.SubtaskTimings == nil {
			sub.SubtaskTimings = []SubtaskTiming{}
		}
	}

	return &sub, nil
}

func submissionOrderClause(sortKey string) string {
	switch sortKey {
	case "created_at:asc":
		return "created_at ASC, id ASC"
	case "created_at:desc", "":
		return "created_at DESC, id ASC"
	default:
		return "created_at DESC, id ASC"
	}
}
