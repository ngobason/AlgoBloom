import type { AcceptedJobResponse, Job as SharedJob, Tag } from '../studio/types.ts'
import type { SyntaxGateLanguage } from './syntax-gate/types.ts'

export type { JobStatus, Tag } from '../studio/types.ts'
export type Language = SyntaxGateLanguage
export interface BigOAnalysisResponse {
  submission_id: string
  detected_complexity: string
  target_complexity: string
  bottleneck_summary: string
  socratic_hint: string
  guiding_questions: string[]
  cached: boolean
}
export type ProblemStatus = 'DRAFT' | 'VERIFYING' | 'PUBLISHED' | 'FAILED'
export type SubmissionStatus = 'PENDING' | 'RUNNING' | 'AC' | 'WA' | 'TLE' | 'MLE' | 'RE' | 'CE' | 'IE'

export interface SampleCase {
  input: string
  output: string
  explanation?: string
}

export interface SubtaskTier {
  tier: number
  max_n: 100 | 1000 | 10000 | 100000
  points: number
  time_limit_ms: number
}

export interface ProblemSummary {
  id: string
  slug: string
  title: string
  difficulty: number
  time_limit_ms: number
  memory_limit_mb: number
  target_complexity: string
  status: ProblemStatus
  tags: Tag[]
  created_at: string
}

export interface ProblemDetail extends ProblemSummary {
  statement_md: string
  input_format_md: string
  output_format_md: string
  constraints_md: string
  sample_cases: SampleCase[]
  subtask_tiers: SubtaskTier[]
  created_by: string
  updated_at: string
}

export interface CreateSubmissionRequest {
  problem_id: string
  language: Language
  source_code: string
}

export interface AcceptedSubmissionResponse extends AcceptedJobResponse {
  type: 'SUBMISSION_JUDGE'
  submission_id: string
}

export interface SubtaskTiming {
  tier: number
  max_n: number
  status: SubmissionStatus
  time_ms: number
  memory_kb: number
  passed_cases: number
  total_cases: number
}

export interface SubmissionSummary {
  id: string
  problem_id: string
  student_id: string
  language: Language
  status: SubmissionStatus
  score: number
  max_time_ms?: number | null
  max_memory_kb?: number | null
  created_at: string
  judged_at?: string | null
}

export interface SubmissionDetail extends SubmissionSummary {
  source_code: string
  subtask_timings: SubtaskTiming[]
  compiler_output?: string | null
}

/** The shared Contract Job, narrowed to this feature's judging operation. */
export interface Job extends SharedJob {
  type: 'SUBMISSION_JUDGE'
}

/** No cache here: a 304 deliberately has no replacement resource body. */
export type ConditionalResponse<T> =
  | { status: 200; headers: Headers; data: T }
  | { status: 304; headers: Headers; data: undefined }

export interface ConditionalGetOptions {
  ifNoneMatch?: string
}
