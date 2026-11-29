export interface Tag {
  id: string
  slug: string
  name: string
  category: 'ALGORITHM' | 'DATA_STRUCTURE' | 'TECHNIQUE'
}
export interface TagListResponse { data: Tag[]; total: number }
export interface WeakTagStat {
  tag_slug: string
  tag_name: string
  attempt_count: number
  ac_count: number
  tle_count: number
  wa_count: number
  mastery_score: number
}
export interface StudentWeakness {
  student_id: string
  weak_tags: WeakTagStat[]
  recommended_difficulty: number
  computed_at: string
}
export interface GenerateProblemRequest {
  tags: string[]
  difficulty: number
  target_student_id?: string | null
  time_limit_ms?: number
  memory_limit_mb?: number
}
export type LoadState<T> = { status: 'idle' | 'loading' } | { status: 'success'; data: T } | { status: 'error'; message: string }

export type JobStatus = 'PENDING' | 'RUNNING' | 'COMPLETED' | 'FAILED'
export type JobType = 'PROBLEM_GENERATE' | 'SUBMISSION_JUDGE'
export interface AcceptedJobResponse {
  job_id: string
  type: JobType
  status: JobStatus
  poll_url: string
}
export interface Job {
  id: string
  type: JobType
  status: JobStatus
  created_at: string
  updated_at: string
  resource_type?: 'PROBLEM' | 'SUBMISSION' | null
  resource_id?: string | null
  result?: Record<string, unknown> | null
  error_code?: string | null
  error_message?: string | null
  completed_at?: string | null
}
