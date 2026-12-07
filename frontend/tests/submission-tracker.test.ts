import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createSubmissionTracker } from '../src/features/workspace/submission-tracker.ts'
import type { SubmissionPollingOptions } from '../src/features/workspace/submission-tracker.ts'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'
import { createWorkspaceApi } from '../src/features/workspace/api.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import { ApiError } from '../src/lib/api/errors.ts'
import type { AcceptedSubmissionResponse, ConditionalResponse, Job, JobStatus, SubmissionDetail } from '../src/features/workspace/types.ts'

const problemId = '33333333-3333-4333-8333-333333333301'
const nextProblemId = '33333333-3333-4333-8333-333333333302'
const jobId = '55555555-5555-4555-8555-555555555502'
const nextJobId = '55555555-5555-4555-8555-555555555503'
const submissionId = '44444444-4444-4444-8444-444444444401'
const nextSubmissionId = '44444444-4444-4444-8444-444444444402'
const userId = '11111111-1111-4111-8111-111111111112'
const date = '2026-11-24T09:00:00Z'
const accepted: AcceptedSubmissionResponse = { job_id: jobId, submission_id: submissionId, type: 'SUBMISSION_JUDGE', status: 'PENDING', poll_url: `/api/v1/jobs/${jobId}` }
const nextAccepted: AcceptedSubmissionResponse = { ...accepted, job_id: nextJobId, submission_id: nextSubmissionId }
const login: AuthResponse = { access_token: 'unit-tracker-access', refresh_token: 'unit-tracker-refresh', token_type: 'Bearer', expires_in: 3600,
  user: { id: userId, role: 'STUDENT', email: 'student@example.test', full_name: 'Unit Student', created_at: date } }
function job(status: JobStatus = 'COMPLETED', id = jobId): Job {
  return { id, type: 'SUBMISSION_JUDGE', status, created_at: date, updated_at: date }
}
function submission(id = submissionId): SubmissionDetail {
  return { id, problem_id: problemId, student_id: userId, language: 'cpp20', status: 'TLE', score: 50, source_code: 'int main() {}',
    created_at: date, judged_at: date, max_time_ms: 2001, max_memory_kb: 4096, compiler_output: '', subtask_timings: [
      { tier: 1, max_n: 100, status: 'AC', time_ms: 4, memory_kb: 3200, passed_cases: 5, total_cases: 5 },
      { tier: 2, max_n: 1000, status: 'AC', time_ms: 48, memory_kb: 3456, passed_cases: 5, total_cases: 5 },
      { tier: 3, max_n: 10000, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0, total_cases: 5 },
      { tier: 4, max_n: 100000, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0, total_cases: 5 },
    ] }
}
function detail(data = submission()): ConditionalResponse<SubmissionDetail> { return { status: 200, headers: new Headers(), data } }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
function fakeClock() {
  let time = 0
  let sequence = 0
  const tasks = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => time,
    schedule(callback: () => void, delay: number) {
      const id = ++sequence
      tasks.set(id, { at: time + delay, callback })
      return () => { tasks.delete(id) }
    },
    count: () => tasks.size,
    async advance(ms: number) {
      const target = time + ms
      while (true) {
        const next = [...tasks.entries()].filter(([, value]) => value.at <= target).sort((left, right) => left[1].at - right[1].at)[0]
        if (!next) break
        time = next[1].at
        tasks.delete(next[0])
        next[1].callback()
        await setImmediate()
      }
      time = target
      await setImmediate()
    },
  }
}
type Api = Pick<ReturnType<typeof createWorkspaceApi>, 'getJob' | 'getSubmission'>
function setup(context: TestContext, handlers: Partial<Api> = {}, limits: SubmissionPollingOptions = {}) {
  const clock = fakeClock()
  const calls: { stage: 'job' | 'submission'; id: string; signal?: AbortSignal }[] = []
  const store = createSessionStore('http://localhost:4010')
  store.setSession(login)
  let sessionListeners = 0
  const watchedStore = { ...store, subscribe(listener: () => void) {
    sessionListeners++
    const unsubscribe = store.subscribe(listener)
    return () => { sessionListeners--; unsubscribe() }
  } }
  const auth = createAuthSession({ baseUrl: 'http://localhost:4010', store: watchedStore, fetch: async () => { throw new Error('Unexpected network: use the mock Workspace API') } })
  const actualDraft = createEditorDraftStore(problemId)
  let currentProblem = problemId
  const draftListeners = new Set<() => void>()
  const draft = { getSnapshot: () => ({ ...actualDraft.getSnapshot(), problemId: currentProblem }), subscribe(listener: () => void) {
    draftListeners.add(listener)
    const unsubscribe = actualDraft.subscribe(listener)
    return () => { draftListeners.delete(listener); unsubscribe() }
  } }
  let inFlight = 0
  let maxInFlight = 0
  const api: Api = {
    async getJob(id, signal) {
      calls.push({ stage: 'job', id, signal }); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
      try { return handlers.getJob ? await handlers.getJob(id, signal) : job('COMPLETED', id) } finally { inFlight-- }
    },
    async getSubmission(id, signal, options) {
      calls.push({ stage: 'submission', id, signal }); inFlight++; maxInFlight = Math.max(maxInFlight, inFlight)
      try { return handlers.getSubmission ? await handlers.getSubmission(id, signal, options) : detail(submission(id)) } finally { inFlight-- }
    },
  }
  const tracker = createSubmissionTracker({ auth, draft, api, now: clock.now, schedule: clock.schedule, ...limits })
  context.after(() => tracker.dispose())
  return { tracker, clock, calls, auth, api, draft, store,
    listeners: () => sessionListeners + draftListeners.size,
    maxInFlight: () => maxInFlight,
    edit: (source: string) => actualDraft.setSourceCode(source),
    language: () => actualDraft.selectLanguage('python3'),
    problem(id: string) { currentProblem = id; for (const listener of draftListeners) listener() },
    start: (input = accepted, signal?: AbortSignal) => tracker.start({ accepted: input, problemId: currentProblem, signal }),
  }
}
function httpError(status: number) { return new ApiError(new Response(null, { status }), {}) }

/** Exercise the real Auth -> API -> resource-cache path, not resolved cache mocks. */
function etagSetup(context: TestContext, respond: (read: number, signal?: AbortSignal | null) => Response | Promise<Response>,
  limits: SubmissionPollingOptions = {}, baseUrl = 'http://localhost:4010') {
  const clock = fakeClock()
  const store = createSessionStore(baseUrl)
  store.setSession(login)
  const editor = createEditorDraftStore(problemId)
  let selectedProblem = problemId
  const draftListeners = new Set<() => void>()
  const draft = { getSnapshot: () => ({ ...editor.getSnapshot(), problemId: selectedProblem }),
    subscribe(listener: () => void) { draftListeners.add(listener); return () => { draftListeners.delete(listener) } } }
  const requests: { path: string; method: string; etag: string | null; signal?: AbortSignal | null }[] = []
  let reads = 0
  const auth = createAuthSession({ baseUrl, store, fetch: async (url, init) => {
    assert.equal(new URL(String(url)).origin, baseUrl)
    const path = new URL(String(url)).pathname
    requests.push({ path, method: init?.method ?? 'GET', etag: new Headers(init?.headers).get('If-None-Match'), signal: init?.signal })
    assert.equal(init?.method ?? 'GET', 'GET', 'Tracking must never POST Submission or Analyze')
    if (path.includes('/jobs/')) {
      assert.equal(new Headers(init?.headers).has('If-None-Match'), false)
      return Response.json(job())
    }
    return respond(++reads, init?.signal)
  } })
  const tracker = createSubmissionTracker({ auth, draft, now: clock.now, schedule: clock.schedule, ...limits })
  context.after(() => tracker.dispose())
  return { tracker, clock, store, draft, requests, start: () => tracker.start({ accepted, problemId }),
    changeProblem() { selectedProblem = nextProblemId; for (const listener of draftListeners) listener() },
    resultRequests: () => requests.filter(({ path }) => path.includes('/submissions/')) }
}

test('real HTTP conditional GET: weak ETag -> cached PENDING 304 -> new strong ETag -> cached RUNNING 304 -> terminal result', async (context) => {
  const final = submission()
  const state = etagSetup(context, (read) => {
    if (read === 2 || read === 4) return new Response(null, { status: 304 })
    return Response.json(read === 5 ? final : { ...final, status: read === 1 ? 'PENDING' : 'RUNNING' },
      { headers: { ETag: read === 1 ? 'W/"pending-v1"' : '"running-v2"' } })
  })
  state.start(); await setImmediate()
  assert.equal(state.tracker.getSnapshot().submission?.status, 'PENDING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().phase, 'fetching-result')
  assert.equal(state.tracker.getSnapshot().submission?.status, 'PENDING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().submission?.status, 'RUNNING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().submission?.status, 'RUNNING')
  await state.clock.advance(2000)
  assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, 'W/"pending-v1"', 'W/"pending-v1"', '"running-v2"', '"running-v2"'])
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.deepEqual(state.tracker.getSnapshot().submission, final)
  assert.equal(state.clock.count(), 0)
  const count = state.requests.length
  await state.clock.advance(120000)
  assert.equal(state.requests.length, count)
})

test('cacheless HTTP 304 falls back once to an unconditional GET and accepts a valid body', async (context) => {
  const state = etagSetup(context, (read) => read === 1 ? new Response(null, { status: 304 }) : Response.json(submission()))
  state.start(); await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, null])
})

test('without ETag, repeated result reads stay unconditional', async (context) => {
  const state = etagSetup(context, (read) => Response.json({ ...submission(), status: read === 3 ? 'TLE' : 'RUNNING' }))
  state.start(); await setImmediate()
  await state.clock.advance(4000)
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, null, null])
})

test('a 200 without ETag replaces a previously cached ETag', async (context) => {
  const state = etagSetup(context, (read) => Response.json({ ...submission(), status: read === 3 ? 'AC' : 'PENDING' },
    read === 1 ? { headers: { ETag: '"old"' } } : undefined))
  state.start(); await setImmediate()
  await state.clock.advance(4000)
  assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, '"old"', null])
  assert.equal(state.tracker.getSnapshot().submission?.status, 'AC')
})

test('token rotation in the same session retains the conditional Submission body', async (context) => {
  const state = etagSetup(context, (read) => read === 2 ? new Response(null, { status: 304 })
    : Response.json({ ...submission(), status: 'RUNNING' }, { headers: { ETag: 'W/"same-session"' } }))
  state.start(); await setImmediate()
  state.store.updateTokens({ ...login, access_token: 'rotated-etag-access' }, state.store.getSession()!)
  await state.clock.advance(2000)
  assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, 'W/"same-session"'])
  assert.equal(state.tracker.getSnapshot().submission?.status, 'RUNNING')
})

test('cached reads retain ETag through a bounded transient retry, without overlapping GETs', async (context) => {
  const state = etagSetup(context, (read) => read === 2 ? new Response(null, { status: 503 })
    : read === 3 ? new Response(null, { status: 304 })
      : Response.json({ ...submission(), status: read === 1 ? 'PENDING' : 'TLE' }, { headers: { ETag: '"retry-cache"' } }))
  state.start(); await setImmediate()
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().retries, 1)
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().submission?.status, 'PENDING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, '"retry-cache"', '"retry-cache"', '"retry-cache"'])
})

test('repeated cached 304 responses obey the polling request limit', async (context) => {
  const state = etagSetup(context, (read) => read === 1
    ? Response.json({ ...submission(), status: 'RUNNING' }, { headers: { ETag: '"unchanged"' } })
    : new Response(null, { status: 304 }), { maxAttempts: 4 })
  state.start(); await setImmediate()
  await state.clock.advance(6000)
  assert.equal(state.tracker.getSnapshot().phase, 'timeout')
  assert.equal(state.tracker.getSnapshot().reason, 'request-limit')
  assert.equal(state.resultRequests().length, 3)
  assert.equal(state.clock.count(), 0)
})

test('different Gateway origins never share cached Submission ETags', async (context) => {
  const first = etagSetup(context, () => Response.json({ ...submission(), status: 'PENDING' }, { headers: { ETag: '"mock-private"' } }))
  first.start(); await setImmediate()
  const second = etagSetup(context, () => Response.json(submission()), {}, 'http://localhost:8000')
  second.start(); await setImmediate()
  assert.equal(second.resultRequests()[0].etag, null)
  assert.equal(second.tracker.getSnapshot().phase, 'completed')
})

for (const change of ['logout', 'new-session', 'different-user'] as const) {
  test(`cached Submission is not reused after ${change}`, async (context) => {
    const state = etagSetup(context, () => Response.json({ ...submission(), status: 'PENDING', student_id: state.store.getSession()!.user.id },
      { headers: { ETag: '"private"' } }))
    state.start(); await setImmediate()
    if (change === 'logout') state.store.logout()
    else state.store.setSession({ ...login, user: { ...login.user, id: change === 'different-user' ? '11111111-1111-4111-8111-111111111113' : userId } })
    assert.equal(state.tracker.getSnapshot().phase, 'cancelled')
    assert.equal(state.tracker.getSnapshot().submission, undefined)
    if (change === 'logout') state.store.setSession(login)
    state.start(); await setImmediate()
    assert.deepEqual(state.resultRequests().map(({ etag }) => etag), [null, null])
  })
}

for (const action of ['problem', 'dispose', 'logout', 'timeout'] as const) {
  test(`cached read in flight: ${action} aborts and ignores a late response`, async (context) => {
    const pending = deferred<Response>()
    const state = etagSetup(context, (read) => read === 1
      ? Response.json({ ...submission(), status: 'RUNNING' }, { headers: { ETag: '"in-flight"' } }) : pending.promise)
    state.start(); await setImmediate()
    await state.clock.advance(2000)
    assert.equal(state.resultRequests()[1].etag, '"in-flight"')
    if (action === 'problem') state.changeProblem()
    else if (action === 'dispose') state.tracker.dispose()
    else if (action === 'logout') state.store.logout()
    else await state.clock.advance(10000)
    assert.equal(state.resultRequests()[1].signal?.aborted, true)
    const snapshot = state.tracker.getSnapshot()
    pending.resolve(Response.json(submission())); await setImmediate()
    assert.equal(state.tracker.getSnapshot(), snapshot)
    assert.equal(state.clock.count(), 0)
  })
}

test('serial PENDING -> RUNNING -> COMPLETED fetches result only after Job completes and cleans resources', async (context) => {
  let reads = 0
  const state = setup(context, { getJob: async () => job((['PENDING', 'RUNNING', 'COMPLETED'] as const)[reads++]) })
  assert.equal(state.tracker.getSnapshot().phase, 'idle')
  state.start()
  await setImmediate()
  assert.equal(state.calls.length, 1)
  assert.equal(state.tracker.getSnapshot().job?.status, 'PENDING')
  await state.clock.advance(1999)
  assert.equal(state.calls.length, 1)
  await state.clock.advance(1)
  assert.equal(state.tracker.getSnapshot().job?.status, 'RUNNING')
  assert.equal(state.calls.some(({ stage }) => stage === 'submission'), false)
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.equal(state.tracker.getSnapshot().submission?.status, 'TLE', 'Job completion is never an AC verdict')
  assert.equal(state.tracker.getSnapshot().submission?.score, 50)
  assert.equal(state.maxInFlight(), 1)
  assert.equal(state.clock.count() + state.listeners(), 0)
  await state.clock.advance(120000)
  assert.equal(state.calls.length, 4)
})

test('the result stage is observable and retains exact empirical timings without filling missing tiers', async (context) => {
  const pending = deferred<ConditionalResponse<SubmissionDetail>>()
  const state = setup(context, { getSubmission: () => pending.promise })
  state.start()
  await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'fetching-result')
  assert.equal(state.tracker.getSnapshot().submission, undefined)
  const original = { ...submission(), subtask_timings: submission().subtask_timings.slice(0, 2), compiler_output: null, judged_at: null, max_time_ms: null }
  pending.resolve(detail(original))
  await setImmediate()
  assert.deepEqual(state.tracker.getSnapshot().submission, original)
  original.subtask_timings[0].time_ms = 999
  assert.equal(state.tracker.getSnapshot().submission?.subtask_timings[0].time_ms, 4, 'Keep an owned copy of valid response data')
})

for (const status of ['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'IE'] as const) {
  test(`valid ${status} Submission is kept as that verdict, independently of Job.status`, async (context) => {
    const result = { ...submission(), status, score: status === 'AC' ? 100 : 0, subtask_timings: [] }
    const state = setup(context, { getSubmission: async () => detail(result) })
    state.start(); await setImmediate()
    assert.equal(state.tracker.getSnapshot().phase, 'completed')
    assert.deepEqual(state.tracker.getSnapshot().submission, result)
  })
}

test('non-final Submission PENDING/RUNNING is re-read with pauses without re-polling a completed Job', async (context) => {
  let reads = 0
  const state = setup(context, { getSubmission: async () => detail({ ...submission(), status: (['PENDING', 'RUNNING', 'TLE'] as const)[reads++] }) })
  state.start(); await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'fetching-result')
  assert.equal(state.tracker.getSnapshot().submission?.status, 'PENDING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().submission?.status, 'RUNNING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.equal(state.calls.filter(({ stage }) => stage === 'job').length, 1)
})

test('FAILED Job stops with server error data retained but no unsafe message echoed or result GET', async (context) => {
  const failed = { ...job('FAILED'), error_code: 'JUDGE_FAILURE', error_message: 'sensitive/path/private-data' }
  const state = setup(context, { getJob: async () => failed })
  state.start(); await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'failed')
  assert.deepEqual(state.tracker.getSnapshot().job, failed)
  assert.doesNotMatch(state.tracker.getSnapshot().message!, /sensitive/)
  assert.equal(state.clock.count() + state.listeners(), 0)
  await state.clock.advance(120000)
  assert.equal(state.calls.length, 1)
})

for (const patch of [{ type: 'PROBLEM_GENERATE' }, { status: 'CANCELLED' }, { id: nextJobId }, { updated_at: null },
  { resource_type: 'PROBLEM' }, { resource_id: nextSubmissionId }]) {
  test(`rejects invalid or mismatched Job ${JSON.stringify(patch)}`, async (context) => {
    const state = setup(context, { getJob: async () => ({ ...job(), ...patch }) as Job })
    state.start(); await setImmediate()
    assert.equal(state.tracker.getSnapshot().phase, 'error')
    assert.equal(state.tracker.getSnapshot().reason, 'invalid-response')
    assert.equal(state.calls.length, 1)
    assert.equal(state.clock.count() + state.listeners(), 0)
  })
}

for (const fields of [{ resource_type: null, resource_id: null }, { resource_type: 'SUBMISSION' as const, resource_id: submissionId }]) {
  test(`optional/nullable Job resource fields obey Contract: ${JSON.stringify(fields)}`, async (context) => {
    const state = setup(context, { getJob: async () => ({ ...job(), ...fields }) })
    state.start(); await setImmediate()
    assert.equal(state.tracker.getSnapshot().phase, 'completed')
  })
}

for (const patch of [{ id: nextSubmissionId }, { problem_id: nextProblemId }, { student_id: '11111111-1111-4111-8111-111111111113' },
  { status: 'COMPLETED' }, { score: null }, { subtask_timings: null }, { subtask_timings: [{ ...submission().subtask_timings[0], memory_kb: -1 }] }]) {
  test(`invalid or mismatched Submission is rejected: ${Object.keys(patch)[0]}`, async (context) => {
    const state = setup(context, { getSubmission: async () => detail({ ...submission(), ...patch } as SubmissionDetail) })
    state.start(); await setImmediate()
    assert.equal(state.tracker.getSnapshot().phase, 'error')
    assert.equal(state.tracker.getSnapshot().reason, 'invalid-response')
    assert.equal(state.tracker.getSnapshot().submission, undefined)
    assert.equal(state.clock.count() + state.listeners(), 0)
  })
}

test('304 without a cached Submission body retries unconditionally once, then errors without fabricating data', async (context) => {
  const state = setup(context, { getSubmission: async () => ({ status: 304, headers: new Headers(), data: undefined }) })
  state.start(); await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'error')
  assert.equal(state.tracker.getSnapshot().reason, 'invalid-response')
  assert.equal(state.tracker.getSnapshot().submission, undefined)
  assert.equal(state.tracker.resume(), false)
  assert.equal(state.calls.filter(({ stage }) => stage === 'submission').length, 2)
})

for (const stage of ['job', 'submission'] as const) {
  for (const status of [401, 403, 404]) {
    test(`HTTP ${status} at ${stage} stops without a polling retry or synthetic FAILED`, async (context) => {
      const failure = async () => { throw httpError(status) }
      const state = setup(context, stage === 'job' ? { getJob: failure } : { getSubmission: failure })
      state.start(); await setImmediate()
      assert.equal(state.tracker.getSnapshot().phase, 'error')
      assert.equal(state.tracker.getSnapshot().httpStatus, status)
      assert.equal(state.tracker.getSnapshot().retries, 0)
      assert.equal(state.tracker.resume(), false)
      assert.equal(state.clock.count() + state.listeners(), 0)
    })
  }
}

for (const failure of ['network', 429, 500, 503] as const) {
  for (const stage of ['job', 'submission'] as const) {
    test(`${failure} at ${stage} retries GET with bounded backoff then stops without Job FAILED`, async (context) => {
      let recover = false
      async function reject(): Promise<never> { throw failure === 'network' ? new TypeError('Connection lost') : httpError(failure) }
      const handlers = stage === 'job'
        ? { getJob: () => recover ? Promise.resolve(job()) : reject() }
        : { getSubmission: () => recover ? Promise.resolve(detail()) : reject() }
      const state = setup(context, handlers, { maxRetries: 2 })
      state.start(); await setImmediate()
      assert.equal(state.tracker.getSnapshot().retryInMs, 2000)
      await state.clock.advance(1999)
      assert.equal(state.calls.filter((call) => call.stage === stage).length, 1)
      await state.clock.advance(1)
      assert.equal(state.tracker.getSnapshot().retryInMs, 4000)
      await state.clock.advance(4000)
      assert.equal(state.tracker.getSnapshot().phase, 'error')
      assert.equal(state.tracker.getSnapshot().retries, 2)
      assert.equal(state.calls.filter((call) => call.stage === stage).length, 3)
      assert.equal(state.maxInFlight(), 1)
      assert.equal(state.clock.count() + state.listeners(), 0)
      await state.clock.advance(120000)
      assert.equal(state.calls.filter((call) => call.stage === stage).length, 3)
      assert.equal(state.tracker.getSnapshot().accepted?.job_id, jobId)
      assert.equal(state.tracker.getSnapshot().accepted?.submission_id, submissionId)
      recover = true
      const previous = state.calls.length
      assert.equal(state.tracker.resume(), true)
      assert.equal(state.tracker.resume(), false)
      await setImmediate()
      assert.equal(state.tracker.getSnapshot().phase, 'completed')
      assert.equal(state.tracker.resume(), false)
      assert.deepEqual(state.calls.slice(previous).map(({ stage, id }) => [stage, id]),
        stage === 'job' ? [['job', jobId], ['submission', submissionId]] : [['submission', submissionId]])
    })
  }
}

test('a transient result error recovers by retrying only the result GET', async (context) => {
  let gets = 0
  const state = setup(context, { getSubmission: async () => { if (++gets === 1) throw httpError(503); return detail() } })
  state.start(); await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'fetching-result')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
  assert.equal(state.calls.filter(({ stage }) => stage === 'job').length, 1)
})

test('retry backoff has a cap and a total budget across both Job and result GETs', async (context) => {
  let gets = 0
  const state = setup(context, { getJob: async () => { if (++gets <= 2) throw httpError(500); return job() },
    getSubmission: async () => { throw httpError(500) } }, { maxRetries: 2, maxRetryDelayMs: 2500 })
  state.start(); await setImmediate()
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().retryInMs, 2500)
  await state.clock.advance(2500)
  assert.equal(state.tracker.getSnapshot().phase, 'error')
  assert.equal(state.calls.length, 4)
})

test('duplicate start cannot overlap a pending GET or create another polling loop', async (context) => {
  const pending = deferred<Job>()
  const state = setup(context, { getJob: () => pending.promise })
  assert.equal(state.start(), true)
  assert.equal(state.start(), false)
  await state.clock.advance(5000)
  assert.equal(state.calls.length, 1)
  pending.resolve(job('PENDING'))
  await setImmediate()
  await state.clock.advance(1999)
  assert.equal(state.calls.length, 1)
  assert.equal(state.maxInFlight(), 1)
})

for (const reason of ['duration', 'request-timeout', 'request-limit'] as const) {
  test(`${reason} stops tracking, cleans resources and never declares a Job failure`, async (context) => {
    const pending = deferred<Job>()
    const state = setup(context, { getJob: () => reason === 'request-limit' ? Promise.resolve(job('RUNNING')) : pending.promise },
      reason === 'duration' ? { maxDurationMs: 1000 } : reason === 'request-timeout' ? { requestTimeoutMs: 1000 } : { maxAttempts: 1 })
    state.start(); await setImmediate()
    await state.clock.advance(reason === 'request-limit' ? 2000 : 1000)
    assert.equal(state.tracker.getSnapshot().phase, 'timeout')
    assert.equal(state.tracker.getSnapshot().reason, reason)
    assert.equal(state.tracker.getSnapshot().canResume, true)
    assert.equal(state.tracker.getSnapshot().accepted?.job_id, jobId)
    assert.equal(state.tracker.getSnapshot().accepted?.submission_id, submissionId)
    if (reason !== 'request-limit') assert.equal(state.calls[0].signal?.aborted, true)
    assert.equal(state.clock.count() + state.listeners(), 0)
    const terminal = state.tracker.getSnapshot()
    pending.resolve(job())
    await setImmediate()
    assert.equal(state.tracker.getSnapshot(), terminal)
    assert.equal(state.calls.length, 1)
  })
}

test('Resume after a result timeout reads only Submission and uses scoped ETags within the new run', async (context) => {
  const late = deferred<Response>()
  const state = etagSetup(context, read => {
    if (read === 1) return late.promise
    if (read === 2) return Response.json({ ...submission(), status: 'RUNNING' }, { headers: { ETag: 'W/"resumed"' } })
    if (read === 3) return new Response(null, { status: 304 })
    return Response.json(submission())
  }, { requestTimeoutMs: 1000 })
  state.start(); await setImmediate()
  await state.clock.advance(1000)
  assert.equal(state.resultRequests()[0].signal?.aborted, true)
  assert.equal(state.tracker.getSnapshot().job?.status, 'COMPLETED')
  assert.equal(state.tracker.resume(), true)
  late.resolve(Response.json({ ...submission(), status: 'CE' }))
  await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'fetching-result')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().submission?.status, 'RUNNING')
  await state.clock.advance(2000)
  assert.equal(state.tracker.getSnapshot().submission?.status, 'TLE')
  assert.deepEqual(state.resultRequests().map(({ path, etag }) => [path, etag]), [
    [`/api/v1/submissions/${submissionId}`, null], [`/api/v1/submissions/${submissionId}`, null],
    [`/api/v1/submissions/${submissionId}`, 'W/"resumed"'], [`/api/v1/submissions/${submissionId}`, 'W/"resumed"'],
  ])
  assert.equal(state.requests.filter(({ path }) => path.includes('/jobs/')).length, 1)
})

test('paused tracking cannot resume under a new login by the same student', async (context) => {
  const state = setup(context, { getJob: async () => { throw new TypeError('Offline') } }, { maxRetries: 0 })
  state.start(); await setImmediate()
  state.store.setSession(login)
  assert.equal(state.tracker.resume(), false)
  assert.equal(state.calls.length, 1)
})

for (const action of ['new submission', 'new session', 'unmount'] as const) {
  test(`${action} aborts a resumed read and keeps its late result out`, async (context) => {
    const pending = deferred<Job>()
    let reads = 0
    const state = setup(context, { getJob: async (id) => {
      if (id === nextJobId) return job('COMPLETED', id)
      if (++reads === 1) throw new TypeError('Offline')
      return pending.promise
    } }, { maxRetries: 0 })
    state.start(); await setImmediate()
    assert.equal(state.tracker.resume(), true)
    if (action === 'new submission') assert.equal(state.start(nextAccepted), true)
    else if (action === 'new session') state.store.setSession(login)
    else state.tracker.dispose()
    assert.equal(state.calls[1].signal?.aborted, true)
    pending.resolve(job())
    await setImmediate()
    const result = state.tracker.getSnapshot()
    assert.equal(state.clock.count(), 0)
    assert.equal(state.tracker.resume(), false)
    if (action === 'new submission') assert.equal(result.submission?.id, nextSubmissionId)
    else assert.equal(result.submission, undefined)
    if (action === 'new session') assert.equal(result.accepted, undefined)
  })
}

for (const action of ['abort', 'cancel', 'dispose', 'logout', 'login', 'problem'] as const) {
  test(`${action} cancels an in-flight read, removes timers/listeners and ignores a late result`, async (context) => {
    const pending = deferred<Job>()
    const controller = new AbortController()
    const state = setup(context, { getJob: () => pending.promise })
    state.start(accepted, controller.signal)
    if (action === 'abort') controller.abort()
    if (action === 'cancel') state.tracker.cancel()
    if (action === 'dispose') state.tracker.dispose()
    if (action === 'logout') state.store.logout()
    if (action === 'login') state.store.setSession(login)
    if (action === 'problem') state.problem(nextProblemId)
    assert.equal(state.tracker.getSnapshot().phase, 'cancelled')
    assert.equal(state.calls[0].signal?.aborted, true)
    assert.equal(state.clock.count() + state.listeners(), 0)
    const terminal = state.tracker.getSnapshot()
    pending.resolve(job())
    await setImmediate()
    await state.clock.advance(120000)
    assert.equal(state.tracker.getSnapshot(), terminal)
    assert.equal(state.calls.length, 1)
    if (action === 'dispose') { assert.equal(state.start(), false); state.tracker.dispose() }
  })
}

test('already-aborted start makes no GET and leaves no timer/listener', (context) => {
  const state = setup(context)
  const controller = new AbortController()
  controller.abort()
  state.start(accepted, controller.signal)
  assert.equal(state.tracker.getSnapshot().phase, 'cancelled')
  assert.equal(state.calls.length + state.clock.count() + state.listeners(), 0)
})

test('token rotation and source/language edits on the same Problem do not cancel tracking', async (context) => {
  const pending = deferred<Job>()
  const state = setup(context, { getJob: () => pending.promise })
  state.start()
  state.store.updateTokens({ ...login, access_token: 'rotated-unit-access', refresh_token: 'rotated-unit-refresh' }, state.store.getSession()!)
  state.edit('new source draft')
  state.language()
  assert.equal(state.calls[0].signal?.aborted, false)
  pending.resolve(job())
  await setImmediate()
  assert.equal(state.tracker.getSnapshot().phase, 'completed')
})

for (const stage of ['job', 'submission'] as const) {
  test(`a late ${stage} from the previous run cannot overwrite the newer completed result`, async (context) => {
    const oldJob = deferred<Job>()
    const oldSubmission = deferred<ConditionalResponse<SubmissionDetail>>()
    const state = setup(context, {
      getJob: async (id) => id === jobId && stage === 'job' ? oldJob.promise : job('COMPLETED', id),
      getSubmission: async (id) => id === submissionId ? oldSubmission.promise : detail(submission(id)),
    })
    state.start(); await setImmediate()
    state.start(nextAccepted); await setImmediate()
    const latest = state.tracker.getSnapshot()
    assert.equal(latest.phase, 'completed')
    assert.equal(latest.submission?.id, nextSubmissionId)
    oldJob.resolve(job()); oldSubmission.resolve(detail())
    await setImmediate()
    assert.equal(state.tracker.getSnapshot(), latest)
    assert.equal(state.calls.find((call) => call.id === (stage === 'job' ? jobId : submissionId))?.signal?.aborted, true)
    assert.equal(state.clock.count() + state.listeners(), 0)
  })
}

test('after dispose a subscriber cannot reentrantly start a fresh tracking run', (context) => {
  const state = setup(context, { getJob: () => new Promise(() => {}) })
  state.start()
  state.tracker.subscribe(() => { state.start(nextAccepted) })
  state.tracker.dispose()
  assert.equal(state.calls.length, 1)
  assert.equal(state.clock.count() + state.listeners(), 0)
})

test('a new start inside an old request abort listener is not overwritten by old cancellation', (context) => {
  const state = setup(context, { getJob: () => new Promise(() => {}) })
  state.start()
  state.calls[0].signal!.addEventListener('abort', () => state.start(nextAccepted), { once: true })
  state.tracker.cancel()
  assert.equal(state.tracker.getSnapshot().phase, 'polling')
  assert.equal(state.tracker.getSnapshot().accepted?.job_id, nextJobId)
  assert.equal(state.calls.length, 2)
})

test('replacement cleanup cannot overwrite a newer reentrant tracking start', (context) => {
  const state = setup(context, { getJob: () => new Promise(() => {}) })
  const newest = { ...nextAccepted, job_id: '55555555-5555-4555-8555-555555555504' }
  state.start()
  state.calls[0].signal!.addEventListener('abort', () => state.start(newest), { once: true })
  assert.equal(state.start(nextAccepted), false)
  assert.equal(state.tracker.getSnapshot().accepted?.job_id, newest.job_id)
  assert.deepEqual(state.calls.map(({ id }) => id), [jobId, newest.job_id])
})

for (const patch of [{ type: 'PROBLEM_GENERATE' }, { job_id: 'invalid' }, { submission_id: 'invalid' }, { poll_url: undefined }, { status: 'CANCELLED' }]) {
  test(`invalid AcceptedSubmissionResponse never starts GET: ${Object.keys(patch)[0]}`, (context) => {
    const state = setup(context)
    assert.equal(state.start({ ...accepted, ...patch } as AcceptedSubmissionResponse), false)
    assert.equal(state.tracker.getSnapshot().phase, 'error')
    assert.equal(state.calls.length + state.clock.count() + state.listeners(), 0)
  })
}

test('wrong Problem or signed-out context never starts tracking', (context) => {
  const state = setup(context)
  assert.equal(state.tracker.start({ accepted, problemId: nextProblemId }), false)
  state.store.logout()
  assert.equal(state.start(), false)
  assert.equal(state.calls.length + state.clock.count() + state.listeners(), 0)
})

test('real Workspace API + Auth refreshes a 401 GET safely, uses IDs rather than poll_url and never POSTs a Submission', async (context) => {
  const clock = fakeClock()
  const store = createSessionStore('http://localhost:4010')
  store.setSession(login)
  const requests: { path: string; method?: string; token: string | null }[] = []
  let jobReads = 0
  const auth = createAuthSession({ store, baseUrl: 'http://localhost:4010', fetch: async (url, init) => {
    const path = new URL(String(url)).pathname
    const headers = new Headers(init?.headers)
    requests.push({ path, method: init?.method, token: headers.get('Authorization') })
    assert.equal(headers.get('If-None-Match'), null)
    if (path === '/api/v1/auth/refresh') return Response.json({ ...login, access_token: 'after-refresh', refresh_token: 'after-refresh-token' })
    assert.equal(init?.method, 'GET')
    if (path === `/api/v1/jobs/${jobId}`) return ++jobReads === 1 ? Response.json({}, { status: 401 }) : Response.json(job())
    assert.equal(path, `/api/v1/submissions/${submissionId}`)
    return Response.json(submission())
  } })
  const tracker = createSubmissionTracker({ auth, draft: createEditorDraftStore(problemId), now: clock.now, schedule: clock.schedule })
  context.after(() => tracker.dispose())
  tracker.start({ accepted: { ...accepted, poll_url: 'https://untrusted.example/job' }, problemId })
  await setImmediate()
  assert.equal(tracker.getSnapshot().phase, 'completed')
  assert.deepEqual(requests.map(({ method }) => method), ['GET', 'POST', 'GET', 'GET'])
  assert.equal(requests[2].token, 'Bearer after-refresh')
  assert.equal(requests.some(({ path, method }) => path === '/api/v1/submissions' && method === 'POST'), false)
  assert.deepEqual(tracker.getSnapshot().submission?.subtask_timings, submission().subtask_timings)
  assert.equal(clock.count(), 0)
})

test('real Auth refresh failure logs out and cancels tracking rather than treating 401 as a Job failure', async (context) => {
  const clock = fakeClock()
  const store = createSessionStore('http://localhost:4010')
  store.setSession(login)
  const requests: string[] = []
  const auth = createAuthSession({ store, baseUrl: 'http://localhost:4010', fetch: async (url) => {
    requests.push(new URL(String(url)).pathname)
    return Response.json({}, { status: 401 })
  } })
  const tracker = createSubmissionTracker({ auth, draft: createEditorDraftStore(problemId), now: clock.now, schedule: clock.schedule })
  context.after(() => tracker.dispose())
  tracker.start({ accepted, problemId })
  await setImmediate()
  assert.equal(store.getSession(), null)
  assert.equal(tracker.getSnapshot().phase, 'cancelled')
  assert.equal(tracker.getSnapshot().reason, 'session-changed')
  assert.equal(clock.count(), 0)
  assert.deepEqual(requests, [`/api/v1/jobs/${jobId}`, '/api/v1/auth/refresh'])
})
