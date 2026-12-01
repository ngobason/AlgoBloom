import type { createAuthSession } from '../auth/auth-client.ts'
import { ApiError, ApiProtocolError } from '../../lib/api/errors.ts'
import { createWorkspaceApi } from './api.ts'
import { createWorkspaceResourceCache, ResourceCacheError } from './resource-cache.ts'
import type { EditorDraftStore } from './editor-draft.ts'
import type { AcceptedSubmissionResponse, Job, SubmissionDetail } from './types.ts'
import { isAcceptedSubmissionResponse, isSubmissionDetail, isSubmissionJob, isUuid, WorkspaceValidationError } from './validation.ts'

type Stage = 'job' | 'submission'
type CancelReason = 'manual' | 'aborted' | 'session-changed' | 'problem-changed' | 'disposed'
export interface SubmissionTrackingState {
  readonly phase: 'idle' | 'polling' | 'fetching-result' | 'completed' | 'failed' | 'error' | 'timeout' | 'cancelled'
  readonly accepted?: Readonly<AcceptedSubmissionResponse>
  readonly problemId?: string
  readonly job?: Job
  readonly submission?: SubmissionDetail
  readonly attempts: number
  readonly retries: number
  readonly message?: string
  readonly httpStatus?: number
  readonly retryInMs?: number
  readonly reason?: CancelReason | 'duration' | 'request-timeout' | 'request-limit' | 'invalid-input' | 'invalid-response' | 'http' | 'network' | 'unexpected'
}

export interface SubmissionPollingOptions {
  intervalMs?: number
  maxDurationMs?: number
  maxAttempts?: number
  requestTimeoutMs?: number
  maxRetries?: number
  maxRetryDelayMs?: number
  now?: () => number
  /** Returns a cancellation function; inject a fake clock in tests. */
  schedule?: (callback: () => void, delayMs: number) => () => void
}

interface TrackingRun {
  cache: Pick<ReturnType<typeof createWorkspaceResourceCache>, 'getSubmission' | 'dispose'>
  accepted: AcceptedSubmissionResponse
  problemId: string
  userId: string
  sessionKey: string
  deadline: number
  attempts: number
  retries: number
  request?: AbortController
  cancelNext?: () => void
  cancelDeadline?: () => void
  cancelRequestDeadline?: () => void
  unsubscribe: (() => void)[]
}

/** Read-only, serial tracker. UI handoff (not wired here): when SubmitState is
 * accepted, call start({ accepted: state.submission, problemId: state.snapshot.problemId }).
 * Never follows poll_url, POSTs, edits Submit state or infers verdicts from Jobs.
 * Scope one tracker to a Workspace/auth context and dispose it when that owner ends.
 */
export function createSubmissionTracker(options: SubmissionPollingOptions & {
  auth: Pick<ReturnType<typeof createAuthSession>, 'apiClient' | 'store' | 'baseUrl'>
  draft: Pick<EditorDraftStore, 'getSnapshot' | 'subscribe'>
  api?: Pick<ReturnType<typeof createWorkspaceApi>, 'getJob' | 'getSubmission'>
  /** Factory creates a run-owned cache; the tracker always disposes it. */
  createCache?: (options: Parameters<typeof createWorkspaceResourceCache>[0]) => TrackingRun['cache']
}) {
  const interval = options.intervalMs ?? 2000
  const duration = options.maxDurationMs ?? 120000
  const limit = options.maxAttempts ?? 60
  const requestTimeout = options.requestTimeoutMs ?? 10000
  const retries = options.maxRetries ?? 3
  const retryCap = options.maxRetryDelayMs ?? 30000
  if (![interval, duration, limit, requestTimeout, retryCap].every((value) => Number.isSafeInteger(value) && value > 0) ||
      !Number.isSafeInteger(retries) || retries < 0) throw new RangeError('Invalid submission polling limits.')
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? ((callback, delay) => { const timer = setTimeout(callback, delay); return () => clearTimeout(timer) })
  const { auth, draft } = options
  const api = options.api ?? createWorkspaceApi(auth.apiClient)
  const listeners = new Set<() => void>()
  let state: SubmissionTrackingState = { phase: 'idle', attempts: 0, retries: 0 }
  let active: TrackingRun | undefined
  let disposed = false

  function sessionKey() {
    const session = auth.store.getSession()
    return `${auth.store.getGeneration()}:${session?.user.id ?? ''}:${session?.user.role ?? ''}`
  }
  function publish(next: SubmissionTrackingState) { state = next; for (const listener of listeners) listener() }
  function cleanup(run: TrackingRun) {
    if (active === run) active = undefined
    run.cancelNext?.()
    run.cancelDeadline?.()
    run.cancelRequestDeadline?.()
    for (const unsubscribe of run.unsubscribe.splice(0)) unsubscribe()
    run.request?.abort()
    run.request = undefined
    run.cache.dispose()
  }
  function finish(run: TrackingRun, next: Partial<SubmissionTrackingState> & Pick<SubmissionTrackingState, 'phase'>) {
    if (active !== run) return
    const previous = state
    cleanup(run)
    // An abort listener can synchronously start a newer run during cleanup.
    if (active || state !== previous) return
    publish({ ...state, retryInMs: undefined, ...next })
  }
  function cancel(run: TrackingRun, reason: CancelReason) {
    finish(run, { phase: 'cancelled', reason, message: 'Đã ngừng theo dõi. Tác vụ có thể vẫn đang xử lý trên máy chủ.',
      ...(reason === 'session-changed' ? { accepted: undefined, job: undefined, submission: undefined } : {}) })
  }
  function current(run: TrackingRun): boolean {
    if (active !== run || disposed) return false
    if (sessionKey() !== run.sessionKey) { cancel(run, 'session-changed'); return false }
    if (draft.getSnapshot().problemId.toLowerCase() !== run.problemId.toLowerCase()) { cancel(run, 'problem-changed'); return false }
    if (now() >= run.deadline) { finish(run, { phase: 'timeout', reason: 'duration', message: 'Đã hết thời gian theo dõi; chưa kết luận tác vụ thất bại.' }); return false }
    return true
  }

  async function read(run: TrackingRun, stage: Stage): Promise<void> {
    if (!current(run) || run.request) return
    if (run.attempts >= limit) {
      finish(run, { phase: 'timeout', reason: 'request-limit', message: 'Đã đạt giới hạn số lần theo dõi; chưa kết luận tác vụ thất bại.' }); return
    }
    const request = new AbortController()
    run.request = request
    run.attempts++
    let nextStage = stage
    let delay: number | undefined
    publish({ ...state, phase: stage === 'job' ? 'polling' : 'fetching-result', attempts: run.attempts, retryInMs: undefined, message: undefined, httpStatus: undefined })
    if (!current(run)) return
    run.cancelRequestDeadline = schedule(() => {
      if (active === run && run.request === request) finish(run, { phase: 'timeout', reason: 'request-timeout', message: 'Yêu cầu đọc dữ liệu đã hết thời gian chờ. Chưa xác định được kết quả tác vụ.' })
    }, requestTimeout)
    try {
      if (stage === 'job') {
        const job = await api.getJob(run.accepted.job_id, request.signal)
        if (!current(run)) return
        if (!isSubmissionJob(job) || job.id.toLowerCase() !== run.accepted.job_id.toLowerCase() ||
            (job.resource_type != null && job.resource_type !== 'SUBMISSION') ||
            (job.resource_id != null && job.resource_id.toLowerCase() !== run.accepted.submission_id.toLowerCase())) {
          throw new WorkspaceValidationError('Job does not match this SUBMISSION_JUDGE tracking context.')
        }
        publish({ ...state, job: structuredClone(job) })
        if (!current(run)) return
        if (job.status === 'FAILED') {
          finish(run, { phase: 'failed', message: 'Tác vụ chấm bài báo thất bại.' }); return
        }
        // resource_* is optional/nullable. The accepted submission_id remains
        // authoritative when these optional fields are absent.
        nextStage = job.status === 'COMPLETED' ? 'submission' : 'job'
        delay = job.status === 'COMPLETED' ? 0 : interval
      } else {
        const response = await run.cache.getSubmission(run.accepted.submission_id, request.signal)
        if (!current(run)) return
        // The resource cache resolves 304 only with a validated, scoped body.
        if ((response.status !== 200 && response.status !== 304) || !isSubmissionDetail(response.data) ||
            response.data.id.toLowerCase() !== run.accepted.submission_id.toLowerCase() ||
            response.data.problem_id.toLowerCase() !== run.problemId.toLowerCase() ||
            response.data.student_id.toLowerCase() !== run.userId.toLowerCase()) {
          throw new WorkspaceValidationError('Expected a matching SubmissionDetail from HTTP 200 or a resolved HTTP 304.')
        }
        const submission = structuredClone(response.data)
        if (submission.status !== 'PENDING' && submission.status !== 'RUNNING') {
          finish(run, { phase: 'completed', submission }); return
        }
        // A valid but not-yet-final Submission is not a completed judge result.
        publish({ ...state, submission })
        delay = interval
      }
    } catch (error) {
      if (!current(run)) return
      const transient = error instanceof TypeError || (error instanceof ApiError && (error.status === 429 || (error.status >= 500 && error.status <= 599)))
      if (transient && run.retries < retries) {
        run.retries++
        delay = Math.min(interval * 2 ** (run.retries - 1), retryCap)
        publish({ ...state, retries: run.retries, retryInMs: delay, httpStatus: error instanceof ApiError ? error.status : undefined,
          message: 'Tạm thời không đọc được dữ liệu. Sẽ thử đọc lại trong giới hạn theo dõi.' })
      } else {
        finish(run, { phase: 'error', httpStatus: error instanceof ApiError ? error.status : undefined,
          reason: error instanceof WorkspaceValidationError || error instanceof ApiProtocolError || error instanceof ResourceCacheError ? 'invalid-response'
            : error instanceof ApiError ? 'http' : error instanceof TypeError ? 'network' : 'unexpected',
          message: 'Không thể tiếp tục đọc kết quả. Chưa kết luận tác vụ thất bại.' })
        return
      }
    } finally {
      // A superseded read must not clear the newer run's request/timers.
      if (run.request === request) {
        run.cancelRequestDeadline?.()
        run.cancelRequestDeadline = undefined
        run.request = undefined
      }
    }
    if (!current(run) || delay === undefined) return
    if (delay === 0) void read(run, nextStage)
    else run.cancelNext = schedule(() => { run.cancelNext = undefined; void read(run, nextStage) }, delay)
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    start(input: { accepted: AcceptedSubmissionResponse; problemId: string; signal?: AbortSignal }): boolean {
      if (disposed) return false
      const session = auth.store.getSession()
      if (!isAcceptedSubmissionResponse(input.accepted) || !isUuid(input.problemId) ||
          input.problemId.toLowerCase() !== draft.getSnapshot().problemId.toLowerCase() || session?.user.role !== 'STUDENT') {
        if (!active) publish({ phase: 'error', attempts: 0, retries: 0, reason: 'invalid-input', message: 'Không thể theo dõi: thông tin tiếp nhận, đề bài hoặc phiên đăng nhập chưa hợp lệ.' })
        return false
      }
      if (active && active.accepted.job_id.toLowerCase() === input.accepted.job_id.toLowerCase() &&
          active.accepted.submission_id.toLowerCase() === input.accepted.submission_id.toLowerCase() &&
          active.problemId.toLowerCase() === input.problemId.toLowerCase() && active.sessionKey === sessionKey()) return false
      if (active) {
        const previous = state
        cleanup(active)
        if (disposed || active || state !== previous) return false
      }
      const cache = (options.createCache ?? createWorkspaceResourceCache)({ baseUrl: auth.baseUrl, store: auth.store,
        api: { getProblem: createWorkspaceApi(auth.apiClient).getProblem, getSubmission: api.getSubmission } })
      const run: TrackingRun = { cache, accepted: Object.freeze({ ...input.accepted }), problemId: input.problemId, userId: session.user.id,
        sessionKey: sessionKey(), deadline: now() + duration, attempts: 0, retries: 0, unsubscribe: [] }
      active = run
      state = { phase: 'polling', accepted: run.accepted, problemId: run.problemId, attempts: 0, retries: 0 }
      const checkContext = () => { current(run) }
      run.unsubscribe.push(auth.store.subscribe(checkContext), draft.subscribe(checkContext))
      const abort = () => cancel(run, 'aborted')
      input.signal?.addEventListener('abort', abort, { once: true })
      run.unsubscribe.push(() => input.signal?.removeEventListener('abort', abort))
      run.cancelDeadline = schedule(() => finish(run, { phase: 'timeout', reason: 'duration', message: 'Đã hết thời gian theo dõi; chưa kết luận tác vụ thất bại.' }), duration)
      if (input.signal?.aborted) abort()
      else void read(run, 'job')
      return true
    },
    cancel() { if (active) cancel(active, 'manual') },
    dispose() {
      if (disposed) return
      disposed = true
      if (active) cancel(active, 'disposed')
      listeners.clear()
    },
  }
}
