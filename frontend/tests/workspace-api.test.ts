import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkspaceApi } from '../src/features/workspace/api.ts'
import { isAcceptedSubmissionResponse, isCreateSubmissionRequest, isProblemDetail, isSubmissionDetail, isSubmissionJob, isSubtaskTiming, WorkspaceValidationError } from '../src/features/workspace/validation.ts'
import type { AcceptedSubmissionResponse, CreateSubmissionRequest, Job, ProblemDetail, SubmissionDetail, SubtaskTiming } from '../src/features/workspace/types.ts'
import { createApiClient } from '../src/lib/api/client.ts'
import { ApiError } from '../src/lib/api/errors.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'

const problemId = '33333333-3333-4333-8333-333333333301'
const submissionId = '44444444-4444-4444-8444-444444444401'
const jobId = '55555555-5555-4555-8555-555555555502'
const userId = '11111111-1111-4111-8111-111111111112'
const date = '2026-11-24T09:00:00Z'
const payload: CreateSubmissionRequest = { problem_id: problemId, language: 'cpp20', source_code: 'int main() {}' }
const accepted: AcceptedSubmissionResponse = { job_id: jobId, submission_id: submissionId, type: 'SUBMISSION_JUDGE', status: 'PENDING', poll_url: `/api/v1/jobs/${jobId}` }
const timing: SubtaskTiming = { tier: 1, max_n: 100, status: 'AC', time_ms: 4, memory_kb: 3200, passed_cases: 5, total_cases: 5 }

function problem(): ProblemDetail {
  return {
    id: problemId, slug: 'longest-increasing-energy-chain', title: 'Longest Increasing Energy Chain',
    difficulty: 1600, time_limit_ms: 2000, memory_limit_mb: 256, target_complexity: 'O(N log N)', status: 'PUBLISHED',
    tags: [{ id: '22222222-2222-4222-8222-222222222201', slug: 'dp', name: 'Dynamic Programming', category: 'ALGORITHM' }],
    created_at: date, statement_md: 'Find the longest strictly increasing subsequence.', input_format_md: 'N and N integers.',
    output_format_md: 'Maximum chain length.', constraints_md: 'N <= 100000', sample_cases: [{ input: '6\n10 9 2 5 3 7', output: '3' }],
    subtask_tiers: [100, 1000, 10000, 100000].map((max_n, index) => ({ tier: index + 1, max_n: max_n as 100 | 1000 | 10000 | 100000, points: 25, time_limit_ms: 2000 })),
    created_by: userId, updated_at: date,
  }
}

function submission(): SubmissionDetail {
  return {
    id: submissionId, problem_id: problemId, student_id: userId, language: 'cpp20', status: 'TLE', score: 50,
    source_code: payload.source_code, created_at: date,
    subtask_timings: [timing, { ...timing, tier: 2, max_n: 1000, time_ms: 48, memory_kb: 3456 },
      ...[10000, 100000].map((max_n, index): SubtaskTiming => ({ ...timing, tier: index + 3, max_n, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0 }))],
  }
}

function job(): Job {
  return { id: jobId, type: 'SUBMISSION_JUDGE', status: 'COMPLETED', created_at: date, updated_at: date, resource_type: 'SUBMISSION', resource_id: submissionId }
}

function apiWith(fetch: typeof globalThis.fetch) {
  return createWorkspaceApi(createApiClient({ baseUrl: 'http://localhost:4010', fetch }))
}

function omit(value: object, key: string) {
  const result = { ...value } as Record<string, unknown>
  delete result[key]
  return result
}

test('ProblemDetail validates nested Contract data and preserves response headers', async () => {
  const data = problem()
  const signal = new AbortController().signal
  const api = apiWith(async (url, init) => {
    assert.equal(String(url), `http://localhost:4010/api/v1/problems/${problemId}`)
    assert.equal(init?.signal, signal)
    assert.equal(init?.method, 'GET')
    return Response.json(data, { headers: { ETag: 'W/"problem-v1"', 'Cache-Control': 'private, max-age=60' } })
  })
  const result = await api.getProblem(problemId, signal)
  assert.equal(result.status, 200)
  assert.deepEqual(result.data, data)
  assert.equal(result.headers.get('ETag'), 'W/"problem-v1"')
})

test('ProblemDetail rejects missing required fields, nulls, invalid dates and nested data', () => {
  for (const key of Object.keys(problem())) assert.equal(isProblemDetail(omit(problem(), key)), false, key)
  for (const patch of [
    { title: null }, { difficulty: 799 }, { difficulty: 3501 }, { difficulty: 1600.5 }, { time_limit_ms: '2000' },
    { status: 'COMPLETED' }, { created_at: '2026-02-30T09:00:00Z' }, { updated_at: '2026-11-24' }, { created_by: 'invalid' },
    { tags: [{ ...problem().tags[0], category: 'OTHER' }] }, { tags: [{ ...problem().tags[0], id: 'invalid' }] },
    { sample_cases: [{ input: '1' }] }, { sample_cases: [{ input: '', output: '', explanation: null }] },
    ...[{ tier: 5 }, { max_n: 101 }, { points: 0 }, { points: 101 }, { time_limit_ms: 499 }].map((patch) => ({ subtask_tiers: [{ ...problem().subtask_tiers[0], ...patch }] })),
  ]) assert.equal(isProblemDetail({ ...problem(), ...patch }), false, JSON.stringify(patch))
  assert.equal(isProblemDetail({ ...problem(), tags: [], sample_cases: [], subtask_tiers: [] }), true)
})

test('detail APIs reject invalid schema, mismatched identity and unexpected success status', async () => {
  for (const [method, id, body] of [
    ['getProblem', problemId, omit(problem(), 'statement_md')],
    ['getProblem', problemId, { ...problem(), id: submissionId }],
    ['getSubmission', submissionId, omit(submission(), 'subtask_timings')],
    ['getSubmission', submissionId, { ...submission(), id: problemId }],
  ] as const) {
    await assert.rejects(apiWith(async () => Response.json(body))[method](id), WorkspaceValidationError)
  }
  for (const status of [201, 202, 204]) {
    const api = apiWith(async () => status === 204 ? new Response(null, { status }) : Response.json(problem(), { status }))
    await assert.rejects(api.getProblem(problemId), WorkspaceValidationError)
    await assert.rejects(api.getSubmission(submissionId), WorkspaceValidationError)
  }
})

test('invalid UUIDs fail before any Workspace endpoint request', async () => {
  let calls = 0
  const api = apiWith(async () => { calls++; return Response.json({}) })
  for (const id of ['', 'not-a-uuid', `${problemId}/other`, ` ${problemId}`]) {
    for (const method of ['getProblem', 'getSubmission', 'getJob'] as const) {
      await assert.rejects(api[method](id), WorkspaceValidationError)
    }
    await assert.rejects(api.createSubmission({ ...payload, problem_id: id }), WorkspaceValidationError)
  }
  assert.equal(calls, 0)
})

test('Submission POST sends exactly three fields and accepts validated HTTP 202', async () => {
  const signal = new AbortController().signal
  const api = apiWith(async (url, init) => {
    assert.equal(String(url), 'http://localhost:4010/api/v1/submissions')
    assert.equal(init?.method, 'POST')
    assert.equal(init?.signal, signal)
    assert.deepEqual(JSON.parse(String(init?.body)), payload)
    return Response.json(accepted, { status: 202 })
  })
  assert.deepEqual(await api.createSubmission({ ...payload, sha256: 'must-not-be-sent', metadata: {} } as CreateSubmissionRequest, signal), accepted)
})

test('submission request validation enforces languages and Unicode character length before fetch', async () => {
  let calls = 0
  const api = apiWith(async () => { calls++; return Response.json(accepted, { status: 202 }) })
  for (const patch of [{ language: 'cpp23' }, { language: null }, { source_code: '' }, { source_code: null }, { source_code: 'x'.repeat(65537) }]) {
    await assert.rejects(api.createSubmission({ ...payload, ...patch } as CreateSubmissionRequest), WorkspaceValidationError)
  }
  assert.equal(calls, 0)
  for (const language of ['cpp17', 'cpp20', 'python3'] as const) assert.equal(isCreateSubmissionRequest({ ...payload, language }), true)
  for (const source_code of ['x', ' ', 'x'.repeat(65536), '😀'.repeat(65536)]) assert.equal(isCreateSubmissionRequest({ ...payload, source_code }), true)
  assert.equal(isCreateSubmissionRequest({ ...payload, source_code: '😀'.repeat(65537) }), false)
})

test('submission acceptance rejects wrong HTTP status or invalid required fields', async () => {
  for (const status of [200, 201, 204]) {
    await assert.rejects(apiWith(async () => status === 204 ? new Response(null, { status }) : Response.json(accepted, { status })).createSubmission(payload), WorkspaceValidationError)
  }
  for (const key of Object.keys(accepted)) {
    await assert.rejects(apiWith(async () => Response.json(omit(accepted, key), { status: 202 })).createSubmission(payload), WorkspaceValidationError)
  }
  for (const patch of [{ submission_id: 'bad' }, { job_id: null }, { poll_url: null }, { type: 'PROBLEM_GENERATE' }, { status: 'AC' }]) {
    assert.equal(isAcceptedSubmissionResponse({ ...accepted, ...patch }), false)
  }
  for (const status of ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED']) assert.equal(isAcceptedSubmissionResponse({ ...accepted, status }), true)
})

for (const status of ['AC', 'TLE', 'CE'] as const) {
  test(`SubmissionDetail returns ${status} independently of Job status`, async () => {
    const data = { ...submission(), status, subtask_timings: status === 'CE' ? [] : submission().subtask_timings }
    const result = await apiWith(async () => Response.json(data)).getSubmission(submissionId)
    assert.equal(result.status, 200)
    assert.deepEqual(result.data, data)
  })
}

test('SubmissionDetail respects required, optional and nullable fields without padding timings', () => {
  assert.equal(isSubmissionDetail(submission()), true)
  for (const key of Object.keys(submission())) assert.equal(isSubmissionDetail(omit(submission(), key)), false, key)
  for (const value of [null, 0, 2001]) assert.equal(isSubmissionDetail({ ...submission(), max_time_ms: value, max_memory_kb: value }), true)
  for (const value of [null, '', 'compiler diagnostic']) assert.equal(isSubmissionDetail({ ...submission(), compiler_output: value }), true)
  for (const value of [null, date, '2026-11-24T16:00:00+07:00']) assert.equal(isSubmissionDetail({ ...submission(), judged_at: value }), true)
  for (const patch of [{ score: -1 }, { score: 101 }, { score: 0.5 }, { status: 'COMPLETED' }, { source_code: null }, { max_time_ms: 1.5 }, { max_memory_kb: '5' }, { compiler_output: 5 }, { judged_at: 'bad' }, { subtask_timings: null }]) {
    assert.equal(isSubmissionDetail({ ...submission(), ...patch }), false)
  }
  for (const status of ['PENDING', 'RUNNING', 'AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'IE']) {
    assert.equal(isSubmissionDetail({ ...submission(), status, subtask_timings: [] }), true)
  }
  assert.equal(isSubmissionDetail({ ...submission(), source_code: '' }), true) // Response schema has no minLength.
})

test('SubtaskTiming validates every required field, enum and numeric Contract limit', () => {
  assert.equal(isSubtaskTiming(timing), true)
  for (const key of Object.keys(timing)) assert.equal(isSubtaskTiming(omit(timing, key)), false, key)
  for (const patch of [{ tier: 0 }, { tier: 5 }, { tier: 1.5 }, { max_n: '100' }, { max_n: 0.5 }, { status: 'COMPLETED' }, { time_ms: -1 }, { time_ms: Infinity }, { memory_kb: -1 }, { passed_cases: -1 }, { total_cases: 0 }, { total_cases: null }]) {
    assert.equal(isSubtaskTiming({ ...timing, ...patch }), false, JSON.stringify(patch))
    assert.equal(isSubmissionDetail({ ...submission(), subtask_timings: [{ ...timing, ...patch }] }), false)
  }
  // Unlike SubtaskTier.max_n, timing.max_n has no enum/minimum in the Contract.
  assert.equal(isSubtaskTiming({ ...timing, max_n: 42, time_ms: 0, memory_kb: 0, passed_cases: 0 }), true)
})

test('submission timing arrays remain empty or partial exactly as received', async () => {
  for (const timings of [[], [timing], submission().subtask_timings]) {
    const result = await apiWith(async () => Response.json({ ...submission(), subtask_timings: timings })).getSubmission(submissionId)
    assert.equal(result.status, 200)
    assert.deepEqual(result.data?.subtask_timings, timings)
  }
})

test('conditional GET distinguishes 304 without data from a validated 200 resource', async () => {
  for (const [method, id, data] of [['getProblem', problemId, problem()], ['getSubmission', submissionId, submission()]] as const) {
    const etag = 'W/"resource-v1"'
    let calls = 0
    const api = apiWith(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 1 ? null : etag)
      return calls === 1 ? Response.json(data, { headers: { ETag: etag } }) : new Response(null, { status: 304 })
    })
    const first = await api[method](id)
    assert.equal(first.status, 200)
    const second = await api[method](id, undefined, { ifNoneMatch: first.headers.get('ETag')! })
    assert.equal(second.status, 304)
    assert.equal(second.data, undefined)
    assert.deepEqual(first.data, data)
  }
  await assert.rejects(apiWith(async () => new Response(null, { status: 200 })).getProblem(problemId), WorkspaceValidationError)
  await assert.rejects(apiWith(async () => new Response(null, { status: 200 })).getSubmission(submissionId), WorkspaceValidationError)
})

test('judging Job validates identity/type/status without following poll_url or interpreting result', async () => {
  const data = { ...job(), result: { arbitrary: ['opaque', 1] } }
  const api = apiWith(async (url) => {
    assert.equal(String(url), `http://localhost:4010/api/v1/jobs/${jobId}`)
    return Response.json(data)
  })
  assert.deepEqual(await api.getJob(jobId), data)
  for (const patch of [{ id: problemId }, { type: 'PROBLEM_GENERATE' }, { status: 'TLE' }, { status: 'PUBLISHED' }]) {
    await assert.rejects(apiWith(async () => Response.json({ ...job(), ...patch })).getJob(jobId), WorkspaceValidationError)
  }
  await assert.rejects(apiWith(async () => new Response(null, { status: 304 })).getJob(jobId), WorkspaceValidationError)
})

test('Job nullable metadata stays optional and no completion resource is fabricated', () => {
  const minimal = { id: jobId, type: 'SUBMISSION_JUDGE', status: 'COMPLETED', created_at: date, updated_at: date }
  assert.equal(isSubmissionJob(minimal), true)
  for (const key of Object.keys(minimal)) assert.equal(isSubmissionJob(omit(minimal, key)), false)
  const nullableKeys = ['resource_type', 'resource_id', 'result', 'error_code', 'error_message', 'completed_at']
  assert.equal(isSubmissionJob({ ...minimal, ...Object.fromEntries(nullableKeys.map((key) => [key, null])) }), true)
  for (const patch of [{ resource_type: 'OTHER' }, { resource_id: 'bad' }, { result: [] }, { error_code: 1 }, { error_message: {} }, { completed_at: 'bad' }]) assert.equal(isSubmissionJob({ ...minimal, ...patch }), false)
  for (const status of ['PENDING', 'RUNNING', 'COMPLETED', 'FAILED']) assert.equal(isSubmissionJob({ ...minimal, status }), true)
})

test('Workspace preserves HTTP error envelopes and network failures without retries', async () => {
  for (const status of [400, 401, 403, 404, 422, 429, 500]) {
    const body = { error: { code: 'VALIDATION_ERROR', message: 'Rejected', details: [], request_id: 'test-request' } }
    await assert.rejects(apiWith(async () => Response.json(body, { status })).createSubmission(payload), (error: unknown) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, status)
      assert.deepEqual(error.error, body.error)
      return true
    })
  }
  const networkError = new TypeError('Network unavailable')
  await assert.rejects(apiWith(async () => { throw networkError }).getProblem(problemId), (error) => error === networkError)
})

test('Workspace aborts before requests and forwards an active AbortSignal unchanged', async () => {
  const controller = new AbortController()
  let calls = 0
  const api = apiWith(async (_url, init) => {
    calls++
    assert.equal(init?.signal, controller.signal)
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
  })
  const pending = api.getProblem(problemId, controller.signal)
  controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  for (const method of ['getProblem', 'getSubmission', 'getJob'] as const) await assert.rejects(api[method](problemId, controller.signal), { name: 'AbortError' })
  await assert.rejects(api.createSubmission(payload, controller.signal), { name: 'AbortError' })
  assert.equal(calls, 1)
})

test('Workspace reuses Auth-aware Bearer refresh and retries the same submission once', async () => {
  const store = createSessionStore('http://localhost:8000')
  const authResponse: AuthResponse = { access_token: 'test-old-access', refresh_token: 'test-old-refresh', token_type: 'Bearer', expires_in: 3600, user: { id: userId, email: 'student@example.test', full_name: 'Test Student', role: 'STUDENT', created_at: date } }
  store.setSession(authResponse)
  const controller = new AbortController()
  let submits = 0
  let refreshes = 0
  const auth = createAuthSession({ baseUrl: 'http://localhost:8000', store, fetch: async (url, init) => {
    if (String(url).endsWith('/auth/refresh')) {
      refreshes++
      assert.equal(new Headers(init?.headers).has('Authorization'), false)
      assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: 'test-old-refresh' })
      return Response.json({ ...authResponse, access_token: 'test-new-access', refresh_token: 'test-new-refresh' })
    }
    submits++
    assert.equal(String(url), 'http://localhost:8000/api/v1/submissions')
    assert.equal(init?.signal, controller.signal)
    assert.deepEqual(JSON.parse(String(init?.body)), payload)
    assert.equal(new Headers(init?.headers).get('Authorization'), submits === 1 ? 'Bearer test-old-access' : 'Bearer test-new-access')
    return submits === 1 ? Response.json({}, { status: 401 }) : Response.json(accepted, { status: 202 })
  } })
  assert.deepEqual(await createWorkspaceApi(auth.apiClient).createSubmission(payload, controller.signal), accepted)
  assert.equal(submits, 2)
  assert.equal(refreshes, 1)
  assert.equal(store.getSession()?.refresh_token, 'test-new-refresh')
})
