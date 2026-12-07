import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createBigOAnalysis } from '../src/features/workspace/big-o-analysis.ts'
import { createWorkspaceApi } from '../src/features/workspace/api.ts'
import { createApiClient } from '../src/lib/api/client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'
import type { SubmissionDetail } from '../src/features/workspace/types.ts'
import { WorkspaceValidationError } from '../src/features/workspace/validation.ts'

const id = '44444444-4444-4444-8444-444444444401'
const problemId = '33333333-3333-4333-8333-333333333301'
const userId = '11111111-1111-4111-8111-111111111112'
const date = '2026-11-24T09:00:00Z'
const login = { access_token: 'unit-access', refresh_token: 'unit-refresh', token_type: 'Bearer', expires_in: 3600,
  user: { id: userId, role: 'STUDENT', email: 'student@example.test', full_name: 'Unit Student', created_at: date } }
const result = { submission_id: id, detected_complexity: 'O(N^2)', target_complexity: 'O(N log N)', bottleneck_summary: 'Nested loop.',
  socratic_hint: 'Which search can replace scanning?', guiding_questions: ['Why sorted?', 'Which binary search?'], cached: false }
function submission(status: SubmissionDetail['status'] = 'TLE'): SubmissionDetail {
  return { id, problem_id: problemId, student_id: userId, language: 'cpp20', source_code: 'int main() {}', created_at: date, status, score: 50,
    subtask_timings: [{ tier: 1, max_n: 100, status: 'AC', time_ms: 4, memory_kb: 3200, passed_cases: 1, total_cases: 1 }] }
}
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done }); return { promise, resolve } }
function setup(context: TestContext, fetch?: typeof globalThis.fetch, initial = submission()) {
  let selected: SubmissionDetail | undefined = initial
  let currentProblem = problemId
  const selectionListeners = new Set<() => void>()
  const draftListeners = new Set<() => void>()
  const store = createSessionStore('http://localhost:4010')
  store.setSession(login)
  const calls: { url: string; init?: RequestInit }[] = []
  const apiClient = createApiClient({ baseUrl: 'http://localhost:4010', getAccessToken: () => store.getSession()?.access_token, fetch: async (url, init) => {
    calls.push({ url: String(url), init }); return fetch ? fetch(url, init) : Response.json(result)
  } })
  const baseDraft = createEditorDraftStore(problemId)
  const draft = { getSnapshot: () => ({ ...baseDraft.getSnapshot(), problemId: currentProblem }), subscribe(listener: () => void) {
    draftListeners.add(listener); return () => { draftListeners.delete(listener) }
  } }
  const selection = { getSnapshot: () => selected, subscribe(listener: () => void) { selectionListeners.add(listener); return () => { selectionListeners.delete(listener) } } }
  const core = createBigOAnalysis({ auth: { store, apiClient }, draft, selection })
  context.after(() => core.dispose())
  return { core, calls, store, api: createWorkspaceApi(apiClient),
    select(value: SubmissionDetail | undefined) { selected = value; for (const listener of selectionListeners) listener() },
    problem() { currentProblem = '33333333-3333-4333-8333-333333333302'; for (const listener of draftListeners) listener() },
    listeners: () => selectionListeners.size + draftListeners.size,
  }
}

for (const status of ['AC', 'WA', 'TLE', 'MLE', 'RE'] as const) {
  test(`${status}: explicit request uses Gateway POST with no body/hash and preserves all fields`, async (context) => {
    const state = setup(context, undefined, submission(status))
    assert.equal(state.calls.length, 0)
    assert.equal(state.core.getBlockReason(), undefined)
    state.core.subscribe(() => {})
    const response = await state.core.analyze()
    assert.equal(response.phase, 'success')
    if (response.phase === 'success') assert.deepEqual(response.data, result)
    assert.equal(state.calls.length, 1)
    assert.equal(state.calls[0].url, `http://localhost:4010/api/v1/submissions/${id}/analyze`)
    assert.equal(state.calls[0].init?.method, 'POST')
    assert.equal(state.calls[0].init?.body, undefined)
    assert.equal(new Headers(state.calls[0].init?.headers).get('Authorization'), 'Bearer unit-access')
  })
}
for (const [status, reason] of [
  ['PENDING', 'not-final'], ['RUNNING', 'not-final'], ['CE', 'compile-error'], ['IE', 'internal-error'],
] as const) {
  test(`${status} blocks Analyze with zero HTTP requests`, async (context) => {
    const candidate = submission(status)
    if (status === 'CE' || status === 'IE') candidate.subtask_timings = []
    const state = setup(context, undefined, candidate)
    assert.equal(state.core.getBlockReason(), reason)
    const response = await state.core.analyze()
    assert.deepEqual(response, { phase: 'blocked', reason })
    assert.equal(state.calls.length, 0)
  })
}
for (const status of ['AC', 'WA', 'TLE', 'MLE', 'RE'] as const) {
  test(`${status} without timings blocks the direct Analyze action with zero POSTs`, async (context) => {
    const state = setup(context, undefined, { ...submission(status), subtask_timings: [] })
    assert.equal(state.core.getBlockReason(), 'missing-timings')
    assert.deepEqual(await state.core.analyze(), { phase: 'blocked', reason: 'missing-timings' })
    assert.equal(state.calls.length, 0)
  })
}
for (const [name, selection, reason] of [
  ['missing result', undefined, 'invalid-submission'],
  ['another problem', { ...submission(), problem_id: id }, 'invalid-submission'],
  ['another student', { ...submission(), student_id: id }, 'session'],
  ['invalid timing', { ...submission(), subtask_timings: [{ ...submission().subtask_timings[0], time_ms: -1 }] }, 'invalid-submission'],
] satisfies [string, SubmissionDetail | undefined, string][]) {
  test(`${name} blocks the direct Analyze action without POST`, async (context) => {
    const state = setup(context)
    state.select(selection)
    assert.equal(state.core.getBlockReason(), reason)
    assert.deepEqual(await state.core.analyze(), { phase: 'blocked', reason })
    assert.equal(state.calls.length, 0)
  })
}
for (const cached of [true, false]) {
  test(`cached=${cached} and guiding questions are preserved without client synthesis`, async (context) => {
    const state = setup(context, async () => Response.json({ ...result, cached }))
    const response = await state.core.analyze()
    assert.equal(response.phase, 'success')
    if (response.phase === 'success') assert.deepEqual(response.data, { ...result, cached })
  })
}
for (const cause of ['compile error', 'not judged yet', 'empirical data unavailable']) {
  test(`422 ${cause} preserves structured details and does not invent CE`, async (context) => {
    const error = { code: 'VALIDATION_ERROR', message: cause, details: [{ field: 'submission.status', reason: cause }], request_id: 'test-request' }
    const state = setup(context, async () => Response.json({ error }, { status: 422 }))
    const response = await state.core.analyze()
    assert.equal(response.phase, 'error')
    if (response.phase === 'error') { assert.equal(response.status, 422); assert.deepEqual(response.apiError, error) }
    assert.equal(state.calls.length, 1)
  })
}
for (const key of Object.keys(result)) {
  test(`missing ${key} rejects the analysis response`, async (context) => {
    const body: Record<string, unknown> = { ...result }; delete body[key]
    const state = setup(context, async () => Response.json(body))
    const response = await state.core.analyze()
    assert.equal(response.phase, 'error')
    if (response.phase === 'error') assert.equal(response.reason, 'invalid-response')
  })
}
for (const patch of [{ submission_id: problemId }, { guiding_questions: [null] }, { cached: 'true' }, { socratic_hint: null }]) {
  test(`invalid response ${JSON.stringify(patch)} is not a success`, async (context) => {
    const state = setup(context, async () => Response.json({ ...result, ...patch }))
    assert.equal((await state.core.analyze()).phase, 'error')
  })
}
for (const status of [202, 401, 403, 404, 429, 500, 503]) {
  test(`HTTP ${status} is surfaced without automatic analysis retry`, async (context) => {
    const state = setup(context, async () => Response.json(result, { status }))
    assert.equal((await state.core.analyze()).phase, 'error')
    assert.equal(state.calls.length, 1)
  })
}
test('invalid UUID never issues a request; network failure is not retried', async (context) => {
  const state = setup(context, async () => { throw new TypeError('Offline') })
  await assert.rejects(state.api.analyzeSubmission('invalid'), WorkspaceValidationError)
  assert.equal(state.calls.length, 0)
  assert.equal((await state.core.analyze()).phase, 'error')
  assert.equal(state.calls.length, 1)
})
for (const action of ['abort', 'problem', 'selection', 'logout', 'login', 'dispose'] as const) {
  test(`${action} cancels analysis and ignores a late result`, async (context) => {
    const pending = deferred<Response>()
    const state = setup(context, () => pending.promise)
    const controller = new AbortController()
    const work = state.core.analyze(controller.signal)
    assert.equal(state.core.getSnapshot().phase, 'loading')
    if (action === 'abort') controller.abort()
    if (action === 'problem') state.problem()
    if (action === 'selection') state.select({ ...submission(), id: '44444444-4444-4444-8444-444444444402' })
    if (action === 'logout') state.store.logout()
    if (action === 'login') state.store.setSession(login)
    if (action === 'dispose') state.core.dispose()
    assert.equal((await work).phase, 'cancelled')
    assert.equal(state.calls[0].init?.signal?.aborted, true)
    const last = state.core.getSnapshot()
    pending.resolve(Response.json(result)); await setImmediate()
    assert.equal(state.core.getSnapshot(), last)
    if (action === 'dispose') assert.equal(state.listeners(), 0)
  })
}
test('double click is blocked; token refresh in the same session keeps the request', async (context) => {
  const pending = deferred<Response>()
  const state = setup(context, () => pending.promise)
  const work = state.core.analyze()
  assert.equal(state.core.getBlockReason(), 'busy')
  assert.deepEqual(await state.core.analyze(), { phase: 'blocked', reason: 'busy' })
  state.store.updateTokens({ ...login, access_token: 'rotated-unit-access' }, state.store.getSession()!)
  assert.equal(state.calls[0].init?.signal?.aborted, false)
  pending.resolve(Response.json(result))
  assert.equal((await work).phase, 'success')
  assert.equal(state.calls.length, 1)
})
test('receiving a terminal result never triggers Analyze automatically', async (context) => {
  const state = setup(context, undefined, submission('PENDING'))
  state.select(submission('TLE'))
  await setImmediate()
  assert.equal(state.calls.length, 0)
})
test('old response cannot overwrite a newly selected Submission analysis', async (context) => {
  const old = deferred<Response>()
  const nextId = '44444444-4444-4444-8444-444444444402'
  const state = setup(context, async (url) => String(url).includes(nextId) ? Response.json({ ...result, submission_id: nextId }) : old.promise)
  const work = state.core.analyze()
  state.select({ ...submission(), id: nextId })
  assert.equal((await state.core.analyze()).phase, 'success')
  const last = state.core.getSnapshot()
  old.resolve(Response.json(result)); await work; await setImmediate()
  assert.equal(state.core.getSnapshot(), last)
})
