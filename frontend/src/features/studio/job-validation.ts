import { isStudentId as isUuid } from './form.ts'
import type { AcceptedJobResponse, Job, JobStatus } from './types.ts'

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value))
const status = (value: unknown): value is JobStatus => ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED'].includes(String(value)) && typeof value === 'string'

export function isAcceptedGeneration(value: unknown): value is AcceptedJobResponse {
  return record(value) && typeof value.job_id === 'string' && isUuid(value.job_id) &&
    value.type === 'PROBLEM_GENERATE' && status(value.status) &&
    typeof value.poll_url === 'string' && value.poll_url.trim().length > 0
}

export function isGenerationJob(value: unknown, expectedId: string): value is Job {
  if (!record(value) || typeof value.id !== 'string' || value.id.toLowerCase() !== expectedId.toLowerCase() ||
    value.type !== 'PROBLEM_GENERATE' || !status(value.status) || !date(value.created_at) || !date(value.updated_at)) return false
  if (value.resource_type != null && (typeof value.resource_type !== 'string' || !['PROBLEM', 'SUBMISSION'].includes(value.resource_type))) return false
  if (value.resource_id != null && (typeof value.resource_id !== 'string' || !isUuid(value.resource_id))) return false
  if (value.result != null && !record(value.result)) return false
  if (value.completed_at != null && !date(value.completed_at)) return false
  if (value.error_code != null && typeof value.error_code !== 'string') return false
  if (value.error_message != null && typeof value.error_message !== 'string') return false
  return true
}
