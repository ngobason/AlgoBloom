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

// Tag models a row in the tags table.
type Tag struct {
	ID       string `json:"id"`
	Slug     string `json:"slug"`
	Name     string `json:"name"`
	Category string `json:"category"`
}

// SampleCase models an entry in problems.sample_cases JSONB.
type SampleCase struct {
	Input       string  `json:"input"`
	Output      string  `json:"output"`
	Explanation *string `json:"explanation,omitempty"`
}

// SubtaskTier models an entry in problems.subtask_tiers JSONB.
type SubtaskTier struct {
	Tier        int `json:"tier"`
	MaxN        int `json:"max_n"`
	Points      int `json:"points"`
	TimeLimitMS int `json:"time_limit_ms"`
}

// ProblemSummary models public problem metadata for list responses.
type ProblemSummary struct {
	ID               string    `json:"id"`
	Slug             string    `json:"slug"`
	Title            string    `json:"title"`
	Difficulty       int       `json:"difficulty"`
	TimeLimitMS      int       `json:"time_limit_ms"`
	MemoryLimitMB    int       `json:"memory_limit_mb"`
	TargetComplexity string    `json:"target_complexity"`
	Status           string    `json:"status"`
	Tags             []Tag     `json:"tags"`
	CreatedAt        time.Time `json:"created_at"`
}

// ProblemDetail models public problem detail without internal generator/reference fields.
type ProblemDetail struct {
	ProblemSummary
	StatementMD    string        `json:"statement_md"`
	InputFormatMD  string        `json:"input_format_md"`
	OutputFormatMD string        `json:"output_format_md"`
	ConstraintsMD  string        `json:"constraints_md"`
	SampleCases    []SampleCase  `json:"sample_cases"`
	SubtaskTiers   []SubtaskTier `json:"subtask_tiers"`
	CreatedBy      string        `json:"created_by"`
	Version        int           `json:"-"`
	UpdatedAt      time.Time     `json:"updated_at"`
}

// ProblemListFilter controls filtering, sorting, and pagination on ListProblems.
type ProblemListFilter struct {
	Page       int
	Limit      int
	Tags       []string
	Difficulty *int
	Sort       string
}

// WeakTagAggregate holds raw SQL-aggregated counts per tag for a student.
type WeakTagAggregate struct {
	TagSlug      string
	TagName      string
	AttemptCount int
	ACCount      int
	TLECount     int
	WACount      int
}

// StudentDifficultyStats holds overall student submission statistics for difficulty recommendation.
type StudentDifficultyStats struct {
	TotalAttempts          int
	TotalAC                int
	AvgACDifficulty        *float64
	AvgAttemptedDifficulty *float64
}

// ListTags returns all tags, optionally filtered by category, ordered by slug.
func (s *Store) ListTags(ctx context.Context, category string) ([]Tag, error) {
	const query = `
		SELECT id::text, slug, name, category
		FROM tags
		WHERE ($1 = '' OR category = $1)
		ORDER BY slug ASC
	`

	rows, err := s.pool.Query(ctx, query, category)
	if err != nil {
		return nil, fmt.Errorf("list tags: %w", err)
	}
	defer rows.Close()

	tags := make([]Tag, 0)
	for rows.Next() {
		var t Tag
		if err := rows.Scan(&t.ID, &t.Slug, &t.Name, &t.Category); err != nil {
			return nil, fmt.Errorf("scan tag: %w", err)
		}
		tags = append(tags, t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate tags: %w", err)
	}
	return tags, nil
}

// ListProblems returns paginated PUBLISHED problems matching filter criteria along with total count.
func (s *Store) ListProblems(ctx context.Context, filter ProblemListFilter) ([]ProblemSummary, int, error) {
	whereParts := []string{"p.status = 'PUBLISHED'"}
	args := make([]any, 0, 4)

	if filter.Difficulty != nil {
		args = append(args, *filter.Difficulty)
		whereParts = append(whereParts, fmt.Sprintf("p.difficulty = $%d", len(args)))
	}

	uniqueTags := dedupeStrings(filter.Tags)
	if len(uniqueTags) > 0 {
		args = append(args, uniqueTags)
		tagParam := len(args)
		args = append(args, len(uniqueTags))
		countParam := len(args)
		whereParts = append(whereParts, fmt.Sprintf(
			`(SELECT COUNT(DISTINCT t.slug)
			  FROM problem_tags pt
			  JOIN tags t ON t.id = pt.tag_id
			  WHERE pt.problem_id = p.id AND t.slug = ANY($%d::text[])) = $%d`,
			tagParam, countParam,
		))
	}

	whereSQL := strings.Join(whereParts, " AND ")

	var totalItems int
	countQuery := fmt.Sprintf("SELECT COUNT(*) FROM problems p WHERE %s", whereSQL)
	if err := s.pool.QueryRow(ctx, countQuery, args...).Scan(&totalItems); err != nil {
		return nil, 0, fmt.Errorf("count problems: %w", err)
	}

	if totalItems == 0 {
		return []ProblemSummary{}, 0, nil
	}

	orderClause := problemOrderClause(filter.Sort)
	offset := (filter.Page - 1) * filter.Limit
	pageArgs := append(append([]any{}, args...), filter.Limit, offset)
	limitParam := len(pageArgs) - 1
	offsetParam := len(pageArgs)

	listQuery := fmt.Sprintf(`
		SELECT p.id::text, p.slug, p.title, p.difficulty, p.time_limit_ms, p.memory_limit_mb,
		       p.target_complexity, p.status, p.created_at
		FROM problems p
		WHERE %s
		ORDER BY %s
		LIMIT $%d OFFSET $%d
	`, whereSQL, orderClause, limitParam, offsetParam)

	rows, err := s.pool.Query(ctx, listQuery, pageArgs...)
	if err != nil {
		return nil, 0, fmt.Errorf("list problems: %w", err)
	}
	defer rows.Close()

	problems := make([]ProblemSummary, 0)
	problemIDs := make([]string, 0)
	for rows.Next() {
		var p ProblemSummary
		if err := rows.Scan(
			&p.ID, &p.Slug, &p.Title, &p.Difficulty, &p.TimeLimitMS,
			&p.MemoryLimitMB, &p.TargetComplexity, &p.Status, &p.CreatedAt,
		); err != nil {
			return nil, 0, fmt.Errorf("scan problem summary: %w", err)
		}
		p.Tags = []Tag{}
		problems = append(problems, p)
		problemIDs = append(problemIDs, p.ID)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate problem summaries: %w", err)
	}

	if len(problemIDs) > 0 {
		tagsByProblem, err := s.fetchTagsForProblems(ctx, problemIDs)
		if err != nil {
			return nil, 0, err
		}
		for i := range problems {
			if tags, ok := tagsByProblem[problems[i].ID]; ok {
				problems[i].Tags = tags
			}
		}
	}

	return problems, totalItems, nil
}

// GetProblemByID returns public problem details (excluding generator_code, reference_solution_cpp, storage_path).
func (s *Store) GetProblemByID(ctx context.Context, id string) (*ProblemDetail, error) {
	const query = `
		SELECT id::text, slug, title, statement_md, input_format_md, output_format_md, constraints_md,
		       difficulty, time_limit_ms, memory_limit_mb, target_complexity,
		       sample_cases, subtask_tiers, status, created_by::text, version, created_at, updated_at
		FROM problems
		WHERE id = $1
	`

	var (
		p            ProblemDetail
		samplesBytes []byte
		tiersBytes   []byte
	)
	err := s.pool.QueryRow(ctx, query, id).Scan(
		&p.ID, &p.Slug, &p.Title, &p.StatementMD, &p.InputFormatMD, &p.OutputFormatMD, &p.ConstraintsMD,
		&p.Difficulty, &p.TimeLimitMS, &p.MemoryLimitMB, &p.TargetComplexity,
		&samplesBytes, &tiersBytes, &p.Status, &p.CreatedBy, &p.Version, &p.CreatedAt, &p.UpdatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrNotFound
		}
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "22P02" {
			return nil, ErrNotFound
		}
		return nil, fmt.Errorf("get problem by id: %w", err)
	}

	p.SampleCases = []SampleCase{}
	if len(samplesBytes) > 0 {
		if err := json.Unmarshal(samplesBytes, &p.SampleCases); err != nil {
			return nil, fmt.Errorf("unmarshal sample_cases: %w", err)
		}
		if p.SampleCases == nil {
			p.SampleCases = []SampleCase{}
		}
	}

	p.SubtaskTiers = []SubtaskTier{}
	if len(tiersBytes) > 0 {
		if err := json.Unmarshal(tiersBytes, &p.SubtaskTiers); err != nil {
			return nil, fmt.Errorf("unmarshal subtask_tiers: %w", err)
		}
		if p.SubtaskTiers == nil {
			p.SubtaskTiers = []SubtaskTier{}
		}
	}

	tagsByProblem, err := s.fetchTagsForProblems(ctx, []string{p.ID})
	if err != nil {
		return nil, err
	}
	if tags, ok := tagsByProblem[p.ID]; ok {
		p.Tags = tags
	} else {
		p.Tags = []Tag{}
	}

	return &p, nil
}

// GetStudentWeaknessAggregates dynamically aggregates per-tag attempt outcomes and
// overall difficulty stats for a student without maintaining a separate projection table.
func (s *Store) GetStudentWeaknessAggregates(ctx context.Context, studentID string) ([]WeakTagAggregate, StudentDifficultyStats, error) {
	const tagStatsQuery = `
		SELECT
			t.slug,
			t.name,
			COUNT(s.id)::int AS attempt_count,
			COUNT(s.id) FILTER (WHERE s.status = 'AC')::int AS ac_count,
			COUNT(s.id) FILTER (WHERE s.status = 'TLE')::int AS tle_count,
			COUNT(s.id) FILTER (WHERE s.status = 'WA')::int AS wa_count
		FROM submissions s
		JOIN problems p ON p.id = s.problem_id
		JOIN problem_tags pt ON pt.problem_id = p.id
		JOIN tags t ON t.id = pt.tag_id
		WHERE s.student_id = $1
		  AND s.status NOT IN ('PENDING', 'RUNNING')
		GROUP BY t.id, t.slug, t.name
		ORDER BY (COUNT(s.id) FILTER (WHERE s.status = 'AC'))::float8 / NULLIF(COUNT(s.id), 0) ASC,
		         COUNT(s.id) DESC,
		         t.slug ASC
	`

	rows, err := s.pool.Query(ctx, tagStatsQuery, studentID)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "22P02" {
			return nil, StudentDifficultyStats{}, ErrNotFound
		}
		return nil, StudentDifficultyStats{}, fmt.Errorf("aggregate student weak tags: %w", err)
	}
	defer rows.Close()

	aggs := make([]WeakTagAggregate, 0)
	for rows.Next() {
		var agg WeakTagAggregate
		if err := rows.Scan(&agg.TagSlug, &agg.TagName, &agg.AttemptCount, &agg.ACCount, &agg.TLECount, &agg.WACount); err != nil {
			return nil, StudentDifficultyStats{}, fmt.Errorf("scan weak tag aggregate: %w", err)
		}
		aggs = append(aggs, agg)
	}
	if err := rows.Err(); err != nil {
		return nil, StudentDifficultyStats{}, fmt.Errorf("iterate weak tag aggregates: %w", err)
	}

	const diffStatsQuery = `
		SELECT
			COUNT(s.id)::int AS total_attempts,
			COUNT(s.id) FILTER (WHERE s.status = 'AC')::int AS total_ac,
			(AVG(p.difficulty) FILTER (WHERE s.status = 'AC'))::float8 AS avg_ac_difficulty,
			AVG(p.difficulty)::float8 AS avg_attempted_difficulty
		FROM submissions s
		JOIN problems p ON p.id = s.problem_id
		WHERE s.student_id = $1
		  AND s.status NOT IN ('PENDING', 'RUNNING')
	`

	var stats StudentDifficultyStats
	if err := s.pool.QueryRow(ctx, diffStatsQuery, studentID).Scan(
		&stats.TotalAttempts, &stats.TotalAC, &stats.AvgACDifficulty, &stats.AvgAttemptedDifficulty,
	); err != nil {
		return nil, StudentDifficultyStats{}, fmt.Errorf("aggregate student difficulty stats: %w", err)
	}

	return aggs, stats, nil
}

func (s *Store) fetchTagsForProblems(ctx context.Context, problemIDs []string) (map[string][]Tag, error) {
	const query = `
		SELECT pt.problem_id::text, t.id::text, t.slug, t.name, t.category
		FROM problem_tags pt
		JOIN tags t ON t.id = pt.tag_id
		WHERE pt.problem_id = ANY($1::uuid[])
		ORDER BY t.slug ASC
	`

	rows, err := s.pool.Query(ctx, query, problemIDs)
	if err != nil {
		return nil, fmt.Errorf("batch load problem tags: %w", err)
	}
	defer rows.Close()

	result := make(map[string][]Tag, len(problemIDs))
	for rows.Next() {
		var (
			problemID string
			t         Tag
		)
		if err := rows.Scan(&problemID, &t.ID, &t.Slug, &t.Name, &t.Category); err != nil {
			return nil, fmt.Errorf("scan problem tag: %w", err)
		}
		result[problemID] = append(result[problemID], t)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("iterate problem tags: %w", err)
	}
	return result, nil
}

func problemOrderClause(sortKey string) string {
	switch sortKey {
	case "created_at:asc":
		return "p.created_at ASC, p.id ASC"
	case "difficulty:asc":
		return "p.difficulty ASC, p.created_at DESC, p.id ASC"
	case "difficulty:desc":
		return "p.difficulty DESC, p.created_at DESC, p.id ASC"
	case "created_at:desc", "":
		return "p.created_at DESC, p.id ASC"
	default:
		return "p.created_at DESC, p.id ASC"
	}
}

func dedupeStrings(items []string) []string {
	if len(items) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		out = append(out, item)
	}
	return out
}
