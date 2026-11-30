import type { createAuthSession } from '../auth/auth-client.ts'
import { ApiError } from '../../lib/api/errors.ts'
import { createWorkspaceApi } from './api.ts'
import type { CodeSnapshot, EditorDraftStore } from './editor-draft.ts'
import { createClientFormatter } from './formatter/client-formatter.ts'
import { createClientSyntaxGate } from './syntax-gate/index.ts'
import type { SyntaxDiagnostic } from './syntax-gate/types.ts'
import type { AcceptedSubmissionResponse, CreateSubmissionRequest } from './types.ts'
import { isAcceptedSubmissionResponse, isCreateSubmissionRequest, WorkspaceValidationError } from './validation.ts'

type ValidationStage = 'original' | 'formatted'
export type SubmitBlockedReason = 'invalid-input' | 'syntax-error' | 'syntax-unavailable' |
  'snapshot-changed' | 'session-changed' | 'unauthenticated' | 'cancelled' | 'busy' | 'disposed'

export type SubmitState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'validating'; readonly snapshot: CodeSnapshot; readonly stage: ValidationStage }
  | { readonly phase: 'formatting' | 'submitting'; readonly snapshot: CodeSnapshot }
  | { readonly phase: 'accepted'; readonly snapshot: CodeSnapshot; readonly submission: AcceptedSubmissionResponse }
  | { readonly phase: 'blocked'; readonly snapshot: CodeSnapshot; readonly reason: SubmitBlockedReason;
      readonly stage?: ValidationStage; readonly diagnostics?: readonly SyntaxDiagnostic[]; readonly outcomeUnknown?: boolean }
  | { readonly phase: 'error'; readonly snapshot: CodeSnapshot; readonly reason: 'formatter' | 'api';
      readonly message: string; readonly status?: number; readonly outcomeUnknown?: boolean }

export type SubmitOutcome = Extract<SubmitState, { phase: 'accepted' | 'blocked' | 'error' }>

interface Attempt {
  snapshot: CodeSnapshot
  sessionKey: string
  controller: AbortController
  cancelled?: SubmitBlockedReason
  stage: ValidationStage
  postStarted: boolean
}

/** Stop waiting even if an injected implementation ignores cancellation. */
function abortable<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    operation.then(
      (result) => { signal.removeEventListener('abort', abort); resolve(result) },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error) },
    )
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
  })
}

function sameSnapshot(left: CodeSnapshot, right: CodeSnapshot) {
  return left.problemId === right.problemId && left.language === right.language &&
    left.sourceCode === right.sourceCode && left.contentVersion === right.contentVersion
}

/** One owner per Workspace. Factories MUST return fresh, pipeline-owned services,
 * never the editor's registry/plugin. No editor mutations, API retries or polling.
 * Inject the same auth context used by the Workspace API/session subscriptions.
 */
export function createSubmitPipeline(options: {
  auth: Pick<ReturnType<typeof createAuthSession>, 'apiClient' | 'store'>
  draft: Pick<EditorDraftStore, 'getSnapshot' | 'subscribe'>
  createSyntaxGate?: () => Pick<ReturnType<typeof createClientSyntaxGate>, 'check' | 'dispose'>
  createFormatter?: () => Pick<ReturnType<typeof createClientFormatter>, 'format' | 'dispose'>
  syntaxCheckTimeoutMs?: number
}) {
  const timeoutMs = options.syntaxCheckTimeoutMs ?? 10000
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('Syntax check timeout must be positive and finite.')
  const { draft, auth } = options
  const api = createWorkspaceApi(auth.apiClient)
  const gate = (options.createSyntaxGate ?? createClientSyntaxGate)()
  const formatter = (options.createFormatter ?? createClientFormatter)()
  const listeners = new Set<() => void>()
  let state: SubmitState = { phase: 'idle' }
  let active: Attempt | undefined
  let disposed = false

  function sessionKey() {
    const session = auth.store.getSession()
    return `${auth.store.getGeneration()}:${session?.user.id ?? ''}:${session?.user.role ?? ''}`
  }
  let observedSession = sessionKey()
  function publish(next: SubmitState) { state = next; for (const listener of listeners) listener() }
  function blocked(attempt: Attempt, reason: SubmitBlockedReason): Extract<SubmitOutcome, { phase: 'blocked' }> {
    return { phase: 'blocked', snapshot: attempt.snapshot, reason, stage: attempt.stage, outcomeUnknown: attempt.postStarted }
  }
  function cancelAttempt(attempt: Attempt, reason: SubmitBlockedReason) {
    if (attempt.cancelled) return
    attempt.cancelled = reason
    // Clear ownership before notifying subscribers; a new explicit attempt may
    // start while this one still unwinds. Its result must never be overwritten.
    if (active === attempt) { active = undefined; publish(blocked(attempt, reason)) }
    attempt.controller.abort()
  }
  function ensureCurrent(attempt: Attempt) {
    if (!attempt.cancelled && sessionKey() !== attempt.sessionKey) cancelAttempt(attempt, 'session-changed')
    if (!attempt.cancelled && !sameSnapshot(draft.getSnapshot(), attempt.snapshot)) cancelAttempt(attempt, 'snapshot-changed')
    if (disposed && !attempt.cancelled) cancelAttempt(attempt, 'disposed')
    attempt.controller.signal.throwIfAborted()
  }
  function finish(attempt: Attempt, outcome: SubmitOutcome): SubmitOutcome {
    if (active === attempt && !disposed) { active = undefined; publish(outcome) }
    return outcome
  }
  function transition(attempt: Attempt, next: SubmitState) {
    ensureCurrent(attempt)
    if (active === attempt) publish(next)
    // A subscriber may edit the draft/logout synchronously during notification.
    ensureCurrent(attempt)
  }

  async function syntax(attempt: Attempt, sourceCode: string): Promise<SubmitOutcome | undefined> {
    const timer = setTimeout(() => cancelAttempt(attempt, 'syntax-unavailable'), timeoutMs)
    try {
      ensureCurrent(attempt)
      const result = await abortable(gate.check({
        language: attempt.snapshot.language, sourceCode, contentVersion: attempt.snapshot.contentVersion,
        signal: attempt.controller.signal,
      }), attempt.controller.signal)
      ensureCurrent(attempt)
      if (result.status !== 'completed' || result.language !== attempt.snapshot.language || result.contentVersion !== attempt.snapshot.contentVersion) {
        return blocked(attempt, 'syntax-unavailable')
      }
      const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === 'error')
      if (errors.length) return { ...blocked(attempt, 'syntax-error'), diagnostics: errors }
    } catch {
      return blocked(attempt, attempt.cancelled ?? 'syntax-unavailable')
    } finally { clearTimeout(timer) }
  }

  const unsubscribeDraft = draft.subscribe(() => {
    if (active) cancelAttempt(active, 'snapshot-changed')
    else publish({ phase: 'idle' })
  })
  const unsubscribeSession = auth.store.subscribe(() => {
    const current = sessionKey()
    if (current === observedSession) return // Access/refresh token rotation is the same login.
    observedSession = current
    if (active) cancelAttempt(active, 'session-changed')
    else publish({ phase: 'idle' })
  })

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    async submit(snapshot: CodeSnapshot = draft.getSnapshot(), signal?: AbortSignal): Promise<SubmitOutcome> {
      const captured = Object.freeze({ problemId: snapshot.problemId, language: snapshot.language,
        sourceCode: snapshot.sourceCode, contentVersion: snapshot.contentVersion })
      if (disposed || active) return { phase: 'blocked', snapshot: captured, reason: disposed ? 'disposed' : 'busy' }
      const attempt: Attempt = { snapshot: captured, sessionKey: sessionKey(), controller: new AbortController(),
        stage: 'original', postStarted: false }
      active = attempt
      const abort = () => cancelAttempt(attempt, 'cancelled')
      signal?.addEventListener('abort', abort, { once: true })
      let operation: 'syntax' | 'formatter' | 'api' = 'syntax'
      try {
        if (signal?.aborted) abort()
        ensureCurrent(attempt)
        transition(attempt, { phase: 'validating', snapshot: captured, stage: 'original' })
        const payload: CreateSubmissionRequest = { problem_id: captured.problemId, language: captured.language, source_code: captured.sourceCode }
        if (!isCreateSubmissionRequest(payload) || !Number.isSafeInteger(captured.contentVersion) || captured.contentVersion < 0) {
          return finish(attempt, blocked(attempt, 'invalid-input'))
        }
        if (auth.store.getSession()?.user.role !== 'STUDENT') return finish(attempt, blocked(attempt, 'unauthenticated'))
        const initialError = await syntax(attempt, captured.sourceCode)
        if (initialError) return finish(attempt, initialError)

        transition(attempt, { phase: 'formatting', snapshot: captured })
        operation = 'formatter'
        const formatted = await abortable(formatter.format({ language: captured.language, sourceCode: captured.sourceCode,
          signal: attempt.controller.signal }), attempt.controller.signal)
        ensureCurrent(attempt)
        payload.source_code = formatted
        attempt.stage = 'formatted'
        transition(attempt, { phase: 'validating', snapshot: captured, stage: 'formatted' })
        if (!isCreateSubmissionRequest(payload)) return finish(attempt, blocked(attempt, 'invalid-input'))
        operation = 'syntax'
        const formattedError = await syntax(attempt, formatted)
        if (formattedError) return finish(attempt, formattedError)

        transition(attempt, { phase: 'submitting', snapshot: captured })
        operation = 'api'
        attempt.postStarted = true
        // Workspace API requires HTTP 202 and validates the response. Never
        // retry here: connection loss after POST leaves acceptance unknown.
        const submission = await abortable(api.createSubmission(payload, attempt.controller.signal), attempt.controller.signal)
        ensureCurrent(attempt)
        if (!isAcceptedSubmissionResponse(submission)) throw new WorkspaceValidationError('Invalid accepted submission.')
        return finish(attempt, { phase: 'accepted', snapshot: captured, submission })
      } catch (error) {
        if (attempt.cancelled) return finish(attempt, blocked(attempt, attempt.cancelled))
        if (operation === 'syntax') return finish(attempt, blocked(attempt, 'syntax-unavailable'))
        return finish(attempt, { phase: 'error', snapshot: captured, reason: operation,
          message: operation === 'formatter' ? 'Không thể định dạng mã nguồn.' : 'Không thể xác nhận bài nộp đã được tiếp nhận.',
          status: error instanceof ApiError ? error.status : undefined,
          outcomeUnknown: attempt.postStarted && (!(error instanceof ApiError) || error.status >= 500) })
      } finally {
        signal?.removeEventListener('abort', abort)
      }
    },
    cancel() { if (active) cancelAttempt(active, 'cancelled') },
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribeDraft()
      unsubscribeSession()
      if (active) cancelAttempt(active, 'disposed')
      state = { phase: 'idle' }
      listeners.clear()
      try { gate.dispose() } finally { formatter.dispose() }
    },
  }
}
