import type { createApiClient } from '../../lib/api/client.ts'
import { ApiError } from '../../lib/api/errors.ts'
import { isStudentId } from './form.ts'
import type { AcceptedJobResponse, GenerateProblemRequest, Job, StudentWeakness, Tag, TagListResponse, WeakTagStat } from './types.ts'
import { isAcceptedGeneration, isGenerationJob } from './job-validation.ts'

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const text = (value: unknown): value is string => typeof value === 'string' && value.length > 0
const count = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0
function isTag(value: unknown): value is Tag {
  return record(value) && text(value.id) && isStudentId(value.id) && text(value.slug) && text(value.name) &&
    typeof value.category === 'string' && ['ALGORITHM', 'DATA_STRUCTURE', 'TECHNIQUE'].includes(value.category)
}
function isWeakTag(value: unknown): value is WeakTagStat {
  return record(value) && text(value.tag_slug) && text(value.tag_name) &&
    [value.attempt_count, value.ac_count, value.tle_count, value.wa_count].every(count) &&
    typeof value.mastery_score === 'number' && value.mastery_score >= 0 && value.mastery_score <= 1
}
function invalid(): never { throw new Error('Invalid Studio API response.') }

/** Public Gateway API only; polling lifecycle is owned by generation.ts. */
export function createStudioApi(client: ReturnType<typeof createApiClient>) {
  return {
    async generateProblem(request: GenerateProblemRequest, signal?: AbortSignal): Promise<AcceptedJobResponse> {
      // Explicit whitelist: never serialize UI-only fields or a stale prepared form.
      const json: GenerateProblemRequest = { tags: [...request.tags], difficulty: request.difficulty }
      if (request.target_student_id !== undefined) json.target_student_id = request.target_student_id
      if (request.time_limit_ms !== undefined) json.time_limit_ms = request.time_limit_ms
      if (request.memory_limit_mb !== undefined) json.memory_limit_mb = request.memory_limit_mb
      const response = await client.request<unknown>('/problems/generate', { method: 'POST', json, signal })
      if (response.status !== 202 || !isAcceptedGeneration(response.data)) return invalid()
      return response.data
    },
    async getJob(jobId: string, signal?: AbortSignal): Promise<Job> {
      if (!isStudentId(jobId)) return invalid()
      // Do not follow an arbitrary poll_url supplied by a server response.
      const response = await client.request<unknown>(`/jobs/${jobId}`, { signal })
      if (response.status !== 200 || !isGenerationJob(response.data, jobId)) return invalid()
      return response.data
    },
    async getTags(signal?: AbortSignal): Promise<TagListResponse> {
      const { data } = await client.request<unknown>('/tags', { signal })
      if (!record(data) || !Array.isArray(data.data) || !data.data.every(isTag) || !count(data.total)) return invalid()
      return { data: data.data, total: data.total }
    },
    async getStudentWeaknesses(studentId: string, signal?: AbortSignal): Promise<StudentWeakness> {
      if (!isStudentId(studentId)) throw new Error('Invalid student UUID.')
      const { data } = await client.request<unknown>(`/students/${studentId}/weaknesses`, { signal })
      if (!record(data) || typeof data.student_id !== 'string' || data.student_id.toLowerCase() !== studentId.toLowerCase() ||
        !Array.isArray(data.weak_tags) || !data.weak_tags.every(isWeakTag) ||
        typeof data.recommended_difficulty !== 'number' || !Number.isInteger(data.recommended_difficulty) ||
        data.recommended_difficulty < 800 || data.recommended_difficulty > 3500 ||
        !text(data.computed_at) || !Number.isFinite(Date.parse(data.computed_at))) return invalid()
      return data as unknown as StudentWeakness
    },
  }
}

export function studioErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403) return 'Bạn không có quyền xem dữ liệu này.'
    if (error.status === 404) return 'Không tìm thấy hồ sơ học sinh.'
    if (error.status === 401) return 'Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.'
    if (error.status === 429) return 'Có quá nhiều yêu cầu. Vui lòng thử lại sau.'
  }
  return 'Không tải được dữ liệu hợp lệ. Vui lòng thử lại.'
}
