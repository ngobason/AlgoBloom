import type { createApiClient } from '../../lib/api/client.ts'
import type { BigOAnalysisResponse } from './types.ts'
import { isBigOAnalysisResponse } from './validation.ts'
import type { AcceptedSubmissionResponse, ConditionalGetOptions, ConditionalResponse, CreateSubmissionRequest, Job, ProblemDetail, SubmissionDetail } from './types.ts'
import { isAcceptedSubmissionResponse, isCreateSubmissionRequest, isProblemDetail, isSubmissionDetail, isSubmissionJob, isUuid, WorkspaceValidationError } from './validation.ts'

/** Inject authSession.apiClient; Auth/refresh/HTTP errors stay in the shared client. */
export function createWorkspaceApi(client: ReturnType<typeof createApiClient>) {
  function requireUuid(value: string, field: string) {
    if (!isUuid(value)) throw new WorkspaceValidationError(`Invalid ${field}: expected a UUID.`)
  }

  async function getDetail<T extends { id: string }>(
    endpoint: string, id: string, valid: (value: unknown) => value is T,
    schema: string, signal?: AbortSignal, options: ConditionalGetOptions = {},
  ): Promise<ConditionalResponse<T>> {
    requireUuid(id, `${schema} ID`)
    signal?.throwIfAborted()
    const response = await client.request<unknown>(`${endpoint}/${id}`, {
      signal,
      headers: options.ifNoneMatch === undefined ? undefined : { 'If-None-Match': options.ifNoneMatch },
    })
    if (response.status === 304) return { status: 304, headers: response.headers, data: undefined }
    if (response.status !== 200 || !valid(response.data) || response.data.id.toLowerCase() !== id.toLowerCase()) {
      throw new WorkspaceValidationError(`Expected HTTP 200 with a matching ${schema}, or HTTP 304.`)
    }
    return { status: 200, headers: response.headers, data: response.data }
  }

  return {
    async analyzeSubmission(submissionId: string, signal?: AbortSignal): Promise<BigOAnalysisResponse> {
      requireUuid(submissionId, 'submissionId')
      signal?.throwIfAborted()
      // Contract defines no request body. Hashing/cache/AI orchestration is server-owned.
      const response = await client.request<unknown>(`/submissions/${submissionId}/analyze`, { method: 'POST', signal })
      signal?.throwIfAborted()
      if (response.status !== 200 || !isBigOAnalysisResponse(response.data) || response.data.submission_id.toLowerCase() !== submissionId.toLowerCase()) {
        throw new WorkspaceValidationError('Expected HTTP 200 with matching BigOAnalysisResponse.')
      }
      return response.data
    },
    getProblem: (problemId: string, signal?: AbortSignal, options?: ConditionalGetOptions) =>
      getDetail<ProblemDetail>('/problems', problemId, isProblemDetail, 'ProblemDetail', signal, options),

    async createSubmission(payload: CreateSubmissionRequest, signal?: AbortSignal): Promise<AcceptedSubmissionResponse> {
      if (!isCreateSubmissionRequest(payload)) throw new WorkspaceValidationError('Invalid CreateSubmissionRequest: check problem_id, language and source_code (1–65536 characters).')
      signal?.throwIfAborted()
      // Whitelist Contract fields; never send hashes, UI state or internal metadata.
      const json: CreateSubmissionRequest = { problem_id: payload.problem_id, language: payload.language, source_code: payload.source_code }
      const response = await client.request<unknown>('/submissions', { method: 'POST', json, signal })
      if (response.status !== 202 || !isAcceptedSubmissionResponse(response.data)) {
        throw new WorkspaceValidationError('Expected HTTP 202 with AcceptedSubmissionResponse for SUBMISSION_JUDGE.')
      }
      return response.data
    },

    getSubmission: (submissionId: string, signal?: AbortSignal, options?: ConditionalGetOptions) =>
      getDetail<SubmissionDetail>('/submissions', submissionId, isSubmissionDetail, 'SubmissionDetail', signal, options),

    async getJob(jobId: string, signal?: AbortSignal): Promise<Job> {
      requireUuid(jobId, 'jobId')
      signal?.throwIfAborted()
      // Identity comes from the validated job_id, never an arbitrary poll_url.
      const response = await client.request<unknown>(`/jobs/${jobId}`, { signal })
      if (response.status !== 200 || !isSubmissionJob(response.data) || response.data.id.toLowerCase() !== jobId.toLowerCase()) {
        throw new WorkspaceValidationError('Expected HTTP 200 with a matching SUBMISSION_JUDGE Job.')
      }
      return response.data
    },
  }
}
