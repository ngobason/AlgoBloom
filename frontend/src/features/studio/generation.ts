import { ApiError } from '../../lib/api/errors.ts'
import { isUuid } from '../workspace/validation.ts'
import type { createStudioApi } from './api.ts'
import type { AcceptedJobResponse, GenerateProblemRequest, Job } from './types.ts'

export interface GenerationState {
  phase: 'idle' | 'submitting' | 'tracking' | 'completed' | 'failed' | 'stopped' | 'error'
  accepted?: AcceptedJobResponse
  job?: Job
  message?: string
}

export function getVerifiedProblemId(state: GenerationState): string | undefined {
  const job = state.job
  if (state.phase === 'completed' && job?.status === 'COMPLETED' && job.type === 'PROBLEM_GENERATE' &&
    job.resource_type === 'PROBLEM' && isUuid(job.resource_id) && job.result?.verified === true) {
    return job.resource_id
  }
}

export function canResumeGeneration(state: GenerationState): state is GenerationState & { accepted: AcceptedJobResponse } {
  const status = state.job?.status ?? state.accepted?.status
  return state.phase === 'stopped' && state.accepted?.type === 'PROBLEM_GENERATE' &&
    isUuid(state.accepted.job_id) && (status === 'PENDING' || status === 'RUNNING')
}

export interface PollingOptions {
  intervalMs?: number
  maxDurationMs?: number
  maxAttempts?: number
  now?: () => number
  /** Returns a cancellation function. Injectable for deterministic unit tests. */
  schedule?: (callback: () => void, delayMs: number) => () => void
}

export function generationErrorMessage(error: unknown, operation: 'generate' | 'poll'): string {
  if (error instanceof ApiError) {
    if (error.status === 400 || error.status === 422) return 'Cấu hình chưa hợp lệ. Vui lòng kiểm tra các trường trước khi gửi lại.'
    if (error.status === 401) return 'Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.'
    if (error.status === 403) return 'Bạn không có quyền tạo đề hoặc xem job này.'
    if (error.status === 404) return 'Không tìm thấy job để theo dõi.'
    if (error.status === 429) return 'Có quá nhiều yêu cầu. Vui lòng chờ rồi thử lại.'
    if (error.status >= 500) return 'Dịch vụ gặp lỗi. Chưa xác định được kết quả xử lý.'
  }
  if (operation === 'generate') return 'Không xác nhận được yêu cầu tạo đề. Kiểm tra kết nối; yêu cầu có thể đã tới máy chủ. Không tự động gửi lại.'
  return 'Không đọc được trạng thái job hợp lệ. Đã ngừng theo dõi; chưa kết luận job thất bại.'
}

/** Serial polling; one active generation, one request at a time, no synthetic states. */
export function createGenerationTracker(
  api: Pick<ReturnType<typeof createStudioApi>, 'generateProblem' | 'getJob'>,
  options: PollingOptions = {},
) {
  const interval = options.intervalMs ?? 2000
  const duration = options.maxDurationMs ?? 120000
  const limit = options.maxAttempts ?? 60
  if (![interval, duration, limit].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error('Invalid polling limits.')
  const now = options.now ?? Date.now
  const schedule = options.schedule ?? ((callback, delay) => {
    const timer = setTimeout(callback, delay)
    return () => clearTimeout(timer)
  })
  let state: GenerationState = { phase: 'idle' }
  const listeners = new Set<() => void>()
  let controller: AbortController | undefined
  let cancelNext: (() => void) | undefined
  let cancelDeadline: (() => void) | undefined

  function publish(next: GenerationState) { state = next; for (const listener of listeners) listener() }
  function cancelWork() {
    controller?.abort()
    controller = undefined
    cancelNext?.(); cancelNext = undefined
    cancelDeadline?.(); cancelDeadline = undefined
  }
  function beginWork(): AbortSignal {
    cancelWork()
    controller = new AbortController()
    return controller.signal
  }
  function finish(next: GenerationState) { cancelWork(); publish(next) }
  function stop(message = 'Đã ngừng theo dõi theo yêu cầu. Job có thể vẫn đang xử lý trên máy chủ.') {
    if (state.phase === 'tracking') finish({ ...state, phase: 'stopped', message })
  }

  async function track(accepted: AcceptedJobResponse, signal: AbortSignal, previousJob?: Job): Promise<void> {
    const isCurrent = () => !signal.aborted
    publish({ phase: 'tracking', accepted, job: previousJob })
    if (!isCurrent()) return
    const started = now()
    let attempts = 0
    const timedOut = () => stop(`Đã hết giới hạn theo dõi (tối đa ${limit} lượt hoặc ${duration / 1000} giây). Job có thể vẫn đang xử lý; đây không phải trạng thái FAILED.`)
    cancelDeadline = schedule(() => { if (isCurrent()) timedOut() }, duration)

    async function poll(): Promise<void> {
      if (!isCurrent()) return
      if (now() - started >= duration || attempts >= limit) { timedOut(); return }
      attempts++
      try {
        const job = await api.getJob(accepted.job_id, signal)
        if (!isCurrent()) return
        if (now() - started >= duration) { timedOut(); return }
        const next = { accepted, job }
        if (job.status === 'FAILED') {
          finish({ ...next, phase: 'failed', message: 'Job báo không thể hoàn tất yêu cầu tạo đề.' })
        } else if (job.status === 'COMPLETED') {
          if (job.resource_type !== 'PROBLEM' || !job.resource_id) {
            finish({ ...next, phase: 'error', message: 'Job đã COMPLETED nhưng thiếu tài nguyên PROBLEM hợp lệ. Đã dừng theo dõi.' })
          } else finish({ ...next, phase: 'completed' })
        } else {
          publish({ ...next, phase: 'tracking' })
          if (attempts >= limit) timedOut()
          else if (isCurrent()) cancelNext = schedule(() => { void poll() }, interval)
        }
      } catch (error) {
        if (!isCurrent()) return
        const message = generationErrorMessage(error, 'poll')
        if (error instanceof TypeError) {
          stop('Mất kết nối. Đã ngừng theo dõi; chưa kết luận job thất bại.')
        } else if (error instanceof ApiError && (error.status === 429 || (error.status >= 500 && error.status < 600))) {
          stop(`Đã ngừng theo dõi. ${message}`)
        } else {
          finish({ ...state, phase: 'error', message })
        }
      }
    }
    // First detail read is immediate; subsequent reads are spaced after completion.
    await poll()
  }

  async function start(request: GenerateProblemRequest): Promise<void> {
    // The phase changes before awaiting the POST, so repeated clicks share one attempt.
    if (state.phase === 'submitting') return
    const signal = beginWork()
    publish({ phase: 'submitting' })
    if (signal.aborted) return
    let accepted: AcceptedJobResponse
    try { accepted = await api.generateProblem(request, signal) } catch (error) {
      if (!signal.aborted) finish({ phase: 'error', message: generationErrorMessage(error, 'generate') })
      return
    }
    if (!signal.aborted) await track(accepted, signal)
  }

  async function resume(): Promise<void> {
    if (!canResumeGeneration(state)) return
    const { accepted, job } = state
    await track(accepted, beginWork(), job)
  }

  return {
    start, stop, resume,
    dispose: cancelWork,
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
}
