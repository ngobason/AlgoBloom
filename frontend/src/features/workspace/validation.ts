import type { AcceptedSubmissionResponse, CreateSubmissionRequest, Job, Language, ProblemDetail, ProblemSummary, SampleCase, SubmissionDetail, SubmissionStatus, SubtaskTier, SubtaskTiming, Tag } from './types.ts'
import type { JobStatus } from './types.ts'

type RecordValue = Record<string, unknown>
import type { BigOAnalysisResponse } from './types.ts'
const record = (value: unknown): value is RecordValue => typeof value === 'object' && value !== null && !Array.isArray(value)
const text = (value: unknown): value is string => typeof value === 'string'
const integer = (value: unknown, min = -Infinity, max = Infinity): value is number => typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
const optional = (value: unknown, valid: (value: unknown) => boolean) => value === undefined || valid(value)
const nullable = (valid: (value: unknown) => boolean) => (value: unknown) => value === null || valid(value)
const array = <T>(value: unknown, valid: (value: unknown) => value is T): value is T[] => Array.isArray(value) && value.every(valid)

export class WorkspaceValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceValidationError'
  }
}

export function isBigOAnalysisResponse(value: unknown): value is BigOAnalysisResponse {
  return record(value) && isUuid(value.submission_id) && text(value.detected_complexity) && text(value.target_complexity) &&
    text(value.bottleneck_summary) && text(value.socratic_hint) && array(value.guiding_questions, text) && typeof value.cached === 'boolean'
}

export const isUuid = (value: unknown): value is string => text(value) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
export const isLanguage = (value: unknown): value is Language => text(value) && ['cpp17', 'cpp20', 'python3'].includes(value)
export const isSubmissionStatus = (value: unknown): value is SubmissionStatus => text(value) && ['PENDING', 'RUNNING', 'AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'IE'].includes(value)
const jobStatus = (value: unknown): value is JobStatus => text(value) && ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'].includes(value)

export const MAX_SOURCE_CODE_LENGTH = 65536

// OpenAPI length counts Unicode code points, not UTF-16 code units or bytes.
export function getSourceCodeLength(sourceCode: string): number {
  return Array.from(sourceCode).length
}

function dateTime(value: unknown): value is string {
  if (!text(value) || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) return false
  const year = Number(value.slice(0, 4))
  const month = Number(value.slice(5, 7))
  const day = Number(value.slice(8, 10))
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  return month >= 1 && month <= 12 && day >= 1 && day <= days[month - 1] && Number(value.slice(11, 13)) < 24
}

function isTag(value: unknown): value is Tag {
  return record(value) && isUuid(value.id) && text(value.slug) && text(value.name) &&
    text(value.category) && ['ALGORITHM', 'DATA_STRUCTURE', 'TECHNIQUE'].includes(value.category)
}

export function isSampleCase(value: unknown): value is SampleCase {
  return record(value) && text(value.input) && text(value.output) && optional(value.explanation, text)
}

export function isSubtaskTier(value: unknown): value is SubtaskTier {
  return record(value) && integer(value.tier, 1, 4) && integer(value.max_n) &&
    [100, 1000, 10000, 100000].includes(value.max_n) && integer(value.points, 1, 100) && integer(value.time_limit_ms, 500)
}

export function isProblemSummary(value: unknown): value is ProblemSummary {
  return record(value) && isUuid(value.id) && text(value.slug) && text(value.title) &&
    integer(value.difficulty, 800, 3500) && integer(value.time_limit_ms) && integer(value.memory_limit_mb) &&
    text(value.target_complexity) && text(value.status) && ['DRAFT', 'VERIFYING', 'PUBLISHED', 'FAILED'].includes(value.status) &&
    array(value.tags, isTag) && dateTime(value.created_at)
}

export function isProblemDetail(value: unknown): value is ProblemDetail {
  return isProblemSummary(value) && record(value) &&
    text(value.statement_md) && text(value.input_format_md) && text(value.output_format_md) && text(value.constraints_md) &&
    array(value.sample_cases, isSampleCase) && array(value.subtask_tiers, isSubtaskTier) &&
    isUuid(value.created_by) && dateTime(value.updated_at)
}

export function isCreateSubmissionRequest(value: unknown): value is CreateSubmissionRequest {
  if (!record(value) || !isUuid(value.problem_id) || !isLanguage(value.language) || !text(value.source_code)) return false
  const length = getSourceCodeLength(value.source_code)
  return length >= 1 && length <= MAX_SOURCE_CODE_LENGTH
}

export function isAcceptedSubmissionResponse(value: unknown): value is AcceptedSubmissionResponse {
  return record(value) && isUuid(value.job_id) && isUuid(value.submission_id) &&
    value.type === 'SUBMISSION_JUDGE' && jobStatus(value.status) && text(value.poll_url)
}

export function isSubtaskTiming(value: unknown): value is SubtaskTiming {
  return record(value) && integer(value.tier, 1, 4) && integer(value.max_n) && isSubmissionStatus(value.status) &&
    integer(value.time_ms, 0) && integer(value.memory_kb, 0) && integer(value.passed_cases, 0) && integer(value.total_cases, 1)
}

export function isSubmissionDetail(value: unknown): value is SubmissionDetail {
  return record(value) && isUuid(value.id) && isUuid(value.problem_id) && isUuid(value.student_id) &&
    isLanguage(value.language) && isSubmissionStatus(value.status) && integer(value.score, 0, 100) && dateTime(value.created_at) &&
    optional(value.max_time_ms, nullable(integer)) && optional(value.max_memory_kb, nullable(integer)) &&
    optional(value.judged_at, nullable(dateTime)) && text(value.source_code) &&
    array(value.subtask_timings, isSubtaskTiming) && optional(value.compiler_output, nullable(text))
}

export function isSubmissionJob(value: unknown): value is Job {
  return record(value) && isUuid(value.id) && value.type === 'SUBMISSION_JUDGE' && jobStatus(value.status) &&
    dateTime(value.created_at) && dateTime(value.updated_at) &&
    optional(value.resource_type, nullable((type) => type === 'PROBLEM' || type === 'SUBMISSION')) &&
    optional(value.resource_id, nullable(isUuid)) && optional(value.result, nullable(record)) &&
    optional(value.error_code, nullable(text)) && optional(value.error_message, nullable(text)) &&
    optional(value.completed_at, nullable(dateTime))
}
