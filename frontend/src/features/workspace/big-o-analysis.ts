import type { AuthService } from '../auth/use-session.ts'
import { ApiError } from '../../lib/api/errors.ts'
import type { ErrorBody } from '../../lib/api/types.ts'
import { createWorkspaceApi } from './api.ts'
import type { EditorDraftStore } from './editor-draft.ts'
import type { BigOAnalysisResponse, SubmissionDetail } from './types.ts'
import { isSubmissionDetail, isBigOAnalysisResponse, WorkspaceValidationError } from './validation.ts'

export type BigOAnalysisState =
  | { phase: 'idle' }
  | { phase: 'loading'; submissionId: string }
  | { phase: 'success'; submissionId: string; data: BigOAnalysisResponse }
  | { phase: 'blocked'; reason: 'busy' | 'invalid-submission' | 'not-final' | 'compile-error' | 'session' | 'disposed' }
  | { phase: 'cancelled' }
  | { phase: 'error'; status?: number; apiError?: ErrorBody; reason: 'api' | 'invalid-response'; message: string }

/** Selection supplies stable, immutable Submission snapshots, never Job verdicts. Constructing,
 * subscribing, changing selection or receiving COMPLETED never calls Analyze.
 * Only an explicit analyze() does. Owner disposes this core with the Workspace.
 */
export function createBigOAnalysis(options: {
  auth: Pick<AuthService, 'apiClient' | 'store'>
  draft: Pick<EditorDraftStore, 'getSnapshot' | 'subscribe'>
  selection: { getSnapshot(): SubmissionDetail | undefined; subscribe(listener: () => void): () => void }
}) {
  const { auth, draft, selection } = options
  const api = createWorkspaceApi(auth.apiClient)
  const listeners = new Set<() => void>()
  let state: BigOAnalysisState = { phase: 'idle' }
  let active: AbortController | undefined
  let disposed = false
  const context = () => `${auth.store.getGeneration()}:${auth.store.getSession()?.user.id}:${auth.store.getSession()?.user.role}:${draft.getSnapshot().problemId}`
  let scope = context()
  let selected = selection.getSnapshot()
  function publish(next: BigOAnalysisState) { state = next; for (const listener of listeners) listener() }
  function cancel() {
    const previous = active
    active = undefined
    publish({ phase: 'cancelled' })
    previous?.abort()
  }
  function changed() {
    const nextScope = context()
    const nextSelection = selection.getSnapshot()
    if (scope === nextScope && selected === nextSelection) return
    scope = nextScope
    selected = nextSelection
    cancel()
  }
  const unsubscribers = [auth.store.subscribe(changed), draft.subscribe(changed), selection.subscribe(changed)]
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async analyze(signal?: AbortSignal): Promise<BigOAnalysisState> {
      if (disposed) return { phase: 'blocked', reason: 'disposed' }
      if (active) return { phase: 'blocked', reason: 'busy' }
      const submission = selection.getSnapshot()
      const block = (reason: Extract<BigOAnalysisState, { phase: 'blocked' }>['reason']) => {
        const result: BigOAnalysisState = { phase: 'blocked', reason }; publish(result); return result
      }
      if (!isSubmissionDetail(submission) || submission.problem_id.toLowerCase() !== draft.getSnapshot().problemId.toLowerCase()) return block('invalid-submission')
      const session = auth.store.getSession()
      if (session?.user.role !== 'STUDENT' || submission.student_id.toLowerCase() !== session.user.id.toLowerCase()) return block('session')
      if (submission.status === 'PENDING' || submission.status === 'RUNNING') return block('not-final')
      if (submission.status === 'CE') return block('compile-error')
      const request = new AbortController()
      active = request
      scope = context(); selected = submission
      const expectedScope = scope
      const current = () => !disposed && active === request && !request.signal.aborted && context() === expectedScope && selection.getSnapshot() === submission
      const abort = () => { if (active === request) cancel() }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        if (signal?.aborted) abort()
        if (!current()) return { phase: 'cancelled' }
        publish({ phase: 'loading', submissionId: submission.id })
        if (!current()) return { phase: 'cancelled' }
        // Race cancellation even when a fetch mock/implementation ignores signal.
        const data = await new Promise<BigOAnalysisResponse>((resolve, reject) => {
          const stop = () => { request.signal.removeEventListener('abort', stop); reject(request.signal.reason) }
          request.signal.addEventListener('abort', stop, { once: true })
          api.analyzeSubmission(submission.id, request.signal).then(resolve, reject).finally(() => request.signal.removeEventListener('abort', stop))
        })
        if (!current()) return { phase: 'cancelled' }
        if (!isBigOAnalysisResponse(data)) throw new WorkspaceValidationError('Invalid analysis response.')
        active = undefined
        const result: BigOAnalysisState = { phase: 'success', submissionId: submission.id, data: structuredClone(data) }
        publish(result); return result
      } catch (error) {
        if (!current()) return { phase: 'cancelled' }
        active = undefined
        // 422 has multiple causes. Preserve the Contract envelope/details, never
        // infer CE from an HTTP status or from free-text error messages.
        const result: BigOAnalysisState = { phase: 'error', status: error instanceof ApiError ? error.status : undefined,
          apiError: error instanceof ApiError && error.error ? structuredClone(error.error) : undefined,
          reason: error instanceof WorkspaceValidationError ? 'invalid-response' : 'api', message: 'Không thể phân tích bài nộp. Vui lòng kiểm tra kết quả và yêu cầu phân tích lại khi phù hợp.' }
        publish(result); return result
      } finally { signal?.removeEventListener('abort', abort) }
    },
    cancel,
    dispose() {
      if (disposed) return
      disposed = true
      for (const unsubscribe of unsubscribers) unsubscribe()
      cancel()
      listeners.clear()
    },
  }
}
