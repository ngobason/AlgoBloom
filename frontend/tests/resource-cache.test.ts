import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createWorkspaceResourceCache, ResourceCacheError } from '../src/features/workspace/resource-cache.ts'
import { createWorkspaceApi } from '../src/features/workspace/api.ts'
import { WorkspaceValidationError } from '../src/features/workspace/validation.ts'
import type { ProblemDetail, SubmissionDetail } from '../src/features/workspace/types.ts'
import { createAuthSession, SessionChangedError } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import { ApiError } from '../src/lib/api/errors.ts'

const id = '33333333-3333-4333-8333-333333333301'
const userId = '11111111-1111-4111-8111-111111111112'
const otherUserId = '11111111-1111-4111-8111-111111111113'
const date = '2026-11-24T09:00:00Z'
const weakEtag = 'W/"resource-v1"'
const strongEtag = '"resource-v2"'

function session(id = userId): AuthResponse {
  return { access_token: 'test-access', refresh_token: 'test-refresh', token_type: 'Bearer', expires_in: 3600,
    user: { id, email: 'student@example.test', full_name: 'Test Student', role: 'STUDENT', created_at: date } }
}

function problem(title = 'Problem v1'): ProblemDetail {
  return { id, slug: 'test-problem', title, difficulty: 1600, time_limit_ms: 2000, memory_limit_mb: 256,
    target_complexity: 'O(N log N)', status: 'PUBLISHED', tags: [], created_at: date, updated_at: date, created_by: userId,
    statement_md: 'Test statement', input_format_md: 'Input', output_format_md: 'Output', constraints_md: 'N <= 100000',
    sample_cases: [{ input: '1', output: '1' }], subtask_tiers: [] }
}

function submission(score = 50): SubmissionDetail {
  return { id, problem_id: id, student_id: userId, language: 'cpp20', status: 'TLE', score,
    source_code: 'int main() {}', created_at: date, subtask_timings: [] }
}

function setup(fetch: typeof globalThis.fetch, baseUrl = 'http://localhost:4010') {
  const store = createSessionStore()
  store.setSession(session())
  const auth = createAuthSession({ baseUrl, store, fetch })
  const api = createWorkspaceApi(auth.apiClient)
  const cache = createWorkspaceResourceCache({ baseUrl, store, api })
  return { cache, store, auth, api }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

for (const method of ['getProblem', 'getSubmission'] as const) {
  const resource = () => method === 'getProblem' ? problem() : submission()
  test(`${method}: first 200 caches validated data; 304 reuses exact weak ETag`, async () => {
    let calls = 0
    const { cache } = setup(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 1 ? null : weakEtag)
      return calls === 1 ? Response.json(resource(), { headers: { ETag: weakEtag } }) : new Response(null, { status: 304 })
    })
    const first = await cache[method](id)
    assert.equal(first.status, 200)
    assert.equal(first.fromCache, false)
    assert.equal(first.etag, weakEtag)
    const second = await cache[method](id)
    assert.equal(second.status, 304)
    assert.equal(second.fromCache, true)
    assert.deepEqual(second.data, resource())
    assert.equal(second.etag, weakEtag)
    assert.equal(calls, 2)
    cache.dispose()
  })

  test(`${method}: changed ETag replaces data and preserves strong quotes`, async () => {
    let calls = 0
    const updated = method === 'getProblem' ? problem('Problem v2') : submission(75)
    const { cache } = setup(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 1 ? null : calls === 2 ? weakEtag : strongEtag)
      if (calls === 3) return new Response(null, { status: 304 })
      return Response.json(calls === 1 ? resource() : updated, { headers: { ETag: calls === 1 ? weakEtag : strongEtag } })
    })
    await cache[method](id)
    assert.deepEqual((await cache[method](id)).data, updated)
    const third = await cache[method](id)
    assert.deepEqual(third.data, updated)
    assert.equal(third.etag, strongEtag)
    cache.dispose()
  })

  test(`${method}: a 200 without ETag removes the old validator`, async () => {
    let calls = 0
    const { cache } = setup(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 2 ? weakEtag : null)
      return Response.json(resource(), { headers: calls === 1 ? { ETag: weakEtag } : {} })
    })
    await cache[method](id)
    assert.equal((await cache[method](id)).etag, null)
    assert.equal((await cache[method](id)).etag, null)
    cache.dispose()
  })

  test(`${method}: cacheless 304 retries once without conditions and stores the 200`, async () => {
    let calls = 0
    const { cache } = setup(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 3 ? weakEtag : null)
      return calls === 2 ? Response.json(resource(), { headers: { ETag: weakEtag } }) : new Response(null, { status: 304 })
    })
    assert.equal((await cache[method](id)).status, 200)
    assert.equal(calls, 2)
    assert.deepEqual((await cache[method](id)).data, resource())
    assert.equal(calls, 3)
    cache.dispose()
  })

  test(`${method}: two cacheless 304 responses fail clearly without infinite retry`, async () => {
    let calls = 0
    const { cache } = setup(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), null)
      return new Response(null, { status: 304 })
    })
    await assert.rejects(cache[method](id), (error: unknown) => error instanceof ResourceCacheError && /one unconditional retry/.test(error.message))
    assert.equal(calls, 2)
    cache.dispose()
  })
}

test('resource kind and UUID independently partition cache keys', async () => {
  const secondId = '33333333-3333-4333-8333-333333333302'
  const seen: (string | null)[] = []
  const { cache } = setup(async (url, init) => {
    seen.push(new Headers(init?.headers).get('If-None-Match'))
    const data = String(url).includes('/problems/') ? problem() : submission()
    return Response.json({ ...data, id: String(url).endsWith(secondId) ? secondId : id }, { headers: { ETag: weakEtag } })
  })
  await cache.getProblem(id)
  await cache.getSubmission(id)
  await cache.getProblem(secondId)
  await cache.getProblem(id)
  assert.deepEqual(seen, [null, null, null, weakEtag])
  cache.dispose()
})

test('server instances remain isolated even with identical user, generation and ID', async () => {
  const seen: [string, string | null][] = []
  const mockFetch: typeof fetch = async (url, init) => {
    seen.push([new URL(String(url)).origin, new Headers(init?.headers).get('If-None-Match')])
    return Response.json(problem(), { headers: { ETag: weakEtag } })
  }
  const { cache, store } = setup(mockFetch)
  const gatewayAuth = createAuthSession({ baseUrl: 'http://localhost:8000', store, fetch: mockFetch })
  const gateway = createWorkspaceResourceCache({ baseUrl: 'http://localhost:8000', store, api: createWorkspaceApi(gatewayAuth.apiClient) })
  await cache.getProblem(id)
  await gateway.getProblem(id)
  await cache.getProblem(id)
  assert.deepEqual(seen, [['http://localhost:4010', null], ['http://localhost:8000', null], ['http://localhost:4010', weakEtag]])
  cache.dispose(); gateway.dispose()
})

test('account switching and a new login for the same user never reuse the old cache', async () => {
  const seen: (string | null)[] = []
  const { cache, store } = setup(async (_url, init) => {
    seen.push(new Headers(init?.headers).get('If-None-Match'))
    return Response.json(problem(), { headers: { ETag: weakEtag } })
  })
  await cache.getProblem(id)
  store.setSession(session(otherUserId))
  await cache.getProblem(id)
  store.setSession(session())
  await cache.getProblem(id)
  store.logout()
  await assert.rejects(cache.getProblem(id), SessionChangedError)
  store.setSession(session())
  await cache.getProblem(id)
  assert.deepEqual(seen, [null, null, null, null])
  cache.dispose()
})

test('logout aborts in-flight work and a late 200 cannot repopulate the new session', async () => {
  const work = deferred<Response>()
  let signal: AbortSignal | null | undefined
  let calls = 0
  const { cache, store } = setup(async (_url, init) => {
    calls++
    assert.equal(new Headers(init?.headers).get('If-None-Match'), null)
    signal = init?.signal
    return calls === 1 ? work.promise : Response.json(problem('New account'), { headers: { ETag: strongEtag } })
  })
  const old = cache.getProblem(id)
  store.logout()
  assert.equal(signal?.aborted, true)
  store.setSession(session(otherUserId))
  work.resolve(Response.json(problem('Old account'), { headers: { ETag: weakEtag } }))
  await assert.rejects(old, SessionChangedError)
  assert.equal((await cache.getProblem(id)).data.title, 'New account')
  cache.dispose()
})

test('a late 304 cannot return old cached source after account switch', async () => {
  const work = deferred<Response>()
  let calls = 0
  const { cache, store } = setup(async () => {
    calls++
    return calls === 1 ? Response.json(submission(), { headers: { ETag: weakEtag } }) : work.promise
  })
  await cache.getSubmission(id)
  const old = cache.getSubmission(id)
  store.setSession(session(otherUserId))
  work.resolve(new Response(null, { status: 304 }))
  await assert.rejects(old, SessionChangedError)
  assert.equal(calls, 2)
  cache.dispose()
})

test('pre-aborted reads and invalid IDs create no request', async () => {
  let calls = 0
  const { cache } = setup(async () => { calls++; return Response.json(problem()) })
  const controller = new AbortController()
  controller.abort()
  for (const method of ['getProblem', 'getSubmission'] as const) {
    await assert.rejects(cache[method](id, controller.signal), { name: 'AbortError' })
    await assert.rejects(cache[method]('invalid'), WorkspaceValidationError)
  }
  assert.equal(calls, 0)
  cache.dispose()
})

test('an aborted read ignores a late 200 and cannot seed the cache', async () => {
  const work = deferred<Response>()
  let calls = 0
  let requestSignal: AbortSignal | null | undefined
  const { cache } = setup(async (_url, init) => {
    calls++
    requestSignal = init?.signal
    assert.equal(new Headers(init?.headers).get('If-None-Match'), null)
    return calls === 1 ? work.promise : Response.json(problem())
  })
  const controller = new AbortController()
  const old = cache.getProblem(id, controller.signal)
  controller.abort()
  assert.equal(requestSignal?.aborted, true)
  work.resolve(Response.json(problem(), { headers: { ETag: weakEtag } }))
  await assert.rejects(old, { name: 'AbortError' })
  await cache.getProblem(id)
  cache.dispose()
})

test('an aborted conditional read never returns a successful cached 304', async () => {
  const work = deferred<Response>()
  let calls = 0
  const { cache } = setup(async () => ++calls === 1 ? Response.json(submission(), { headers: { ETag: weakEtag } }) : work.promise)
  await cache.getSubmission(id)
  const controller = new AbortController()
  const old = cache.getSubmission(id, controller.signal)
  controller.abort()
  work.resolve(new Response(null, { status: 304 }))
  await assert.rejects(old, { name: 'AbortError' })
  cache.dispose()
})

test('older overlapping 200 responses cannot overwrite the latest cached revision', async () => {
  const oldWork = deferred<Response>()
  let calls = 0
  const { cache } = setup(async (_url, init) => {
    calls++
    if (calls === 1) return oldWork.promise
    if (calls === 2) return Response.json(problem('New revision'), { headers: { ETag: strongEtag } })
    assert.equal(new Headers(init?.headers).get('If-None-Match'), strongEtag)
    return new Response(null, { status: 304 })
  })
  const old = cache.getProblem(id)
  await cache.getProblem(id)
  oldWork.resolve(Response.json(problem('Old revision'), { headers: { ETag: weakEtag } }))
  await old
  assert.equal((await cache.getProblem(id)).data.title, 'New revision')
  cache.dispose()
})

test('returned objects cannot mutate the stored validated resource', async () => {
  let calls = 0
  const { cache } = setup(async () => ++calls === 1 ? Response.json(problem(), { headers: { ETag: weakEtag } }) : new Response(null, { status: 304 }))
  const first = await cache.getProblem(id)
  first.data.sample_cases[0].output = 'Changed by caller'
  const second = await cache.getProblem(id)
  assert.equal(second.data.sample_cases[0].output, '1')
  second.data.sample_cases[0].output = 'Changed again'
  assert.equal((await cache.getProblem(id)).data.sample_cases[0].output, '1')
  cache.dispose()
})

test('invalid data and HTTP failures propagate instead of falling back to stale data', async () => {
  let calls = 0
  const { cache } = setup(async () => {
    calls++
    if (calls === 1) return Response.json(problem(), { headers: { ETag: weakEtag } })
    return calls === 2 ? Response.json({ id }) : Response.json({}, { status: 403 })
  })
  await cache.getProblem(id)
  await assert.rejects(cache.getProblem(id), WorkspaceValidationError)
  await assert.rejects(cache.getProblem(id), (error: unknown) => error instanceof ApiError && error.status === 403)
  cache.dispose()
})

test('clear and dispose invalidate data, reject late results and release the subscription', async () => {
  const work = deferred<Response>()
  let calls = 0
  const { cache, store, api } = setup(async () => ++calls === 1 ? work.promise : Response.json(problem()))
  const pending = cache.getProblem(id)
  cache.clear()
  work.resolve(Response.json(problem(), { headers: { ETag: weakEtag } }))
  await assert.rejects(pending, ResourceCacheError)
  await cache.getProblem(id)
  cache.dispose()
  cache.dispose()
  store.setSession(session(otherUserId))
  await assert.rejects(cache.getProblem(id), /disposed/)
  assert.equal(calls, 2)
  // A separately owned cache can still use the same store/API after disposal.
  const next = createWorkspaceResourceCache({ baseUrl: 'http://localhost:4010', store, api })
  await next.getProblem(id)
  next.dispose()
})

test('token rotation preserves the cache and shared 401 refresh retains conditional headers', async () => {
  let reads = 0
  let refreshes = 0
  const { cache, store } = setup(async (url, init) => {
    if (String(url).endsWith('/auth/refresh')) {
      refreshes++
      return Response.json({ ...session(), access_token: 'test-new-access', refresh_token: 'test-new-refresh' })
    }
    reads++
    assert.equal(new Headers(init?.headers).get('If-None-Match'), reads === 1 ? null : weakEtag)
    if (reads === 1) return Response.json(problem(), { headers: { ETag: weakEtag } })
    if (reads === 2) return Response.json({}, { status: 401 })
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-new-access')
    return new Response(null, { status: 304 })
  })
  await cache.getProblem(id)
  const generation = store.getGeneration()
  assert.equal((await cache.getProblem(id)).fromCache, true)
  assert.equal(store.getGeneration(), generation)
  assert.equal(refreshes, 1)
  assert.equal(reads, 3)
  cache.dispose()
})

test('Job reads remain uncached and never receive If-None-Match', async () => {
  const { cache, api } = setup(async (url, init) => {
    if (String(url).includes('/jobs/')) {
      assert.equal(new Headers(init?.headers).get('If-None-Match'), null)
      return Response.json({ id, type: 'SUBMISSION_JUDGE', status: 'COMPLETED', created_at: date, updated_at: date })
    }
    return Response.json(problem(), { headers: { ETag: weakEtag } })
  })
  await cache.getProblem(id)
  await api.getJob(id)
  assert.equal('getJob' in cache, false)
  cache.dispose()
})

test('invalidating one Problem evicts its ETag without clearing other resources', async () => {
  const secondId = '33333333-3333-4333-8333-333333333302'
  const seen: (string | null)[] = []
  const { cache } = setup(async (url, init) => {
    seen.push(new Headers(init?.headers).get('If-None-Match'))
    const data = String(url).includes('/submissions/') ? submission() : { ...problem(), id: String(url).endsWith(secondId) ? secondId : id }
    return Response.json(data, { headers: { ETag: weakEtag } })
  })
  await cache.getProblem(id)
  await cache.getProblem(secondId)
  await cache.getSubmission(id)
  cache.invalidateProblem(id)
  await cache.getProblem(id)
  await cache.getProblem(secondId)
  await cache.getSubmission(id)
  assert.deepEqual(seen, [null, null, null, null, weakEtag, weakEtag])
  cache.dispose()
})

test('invalidation rejects an in-flight 304 holding a snapshot of the removed Problem', async () => {
  const work = deferred<Response>()
  let calls = 0
  const { cache } = setup(async (_url, init) => {
    calls++
    assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 2 ? weakEtag : null)
    return calls === 2 ? work.promise : Response.json(problem(), { headers: { ETag: weakEtag } })
  })
  await cache.getProblem(id)
  const old = cache.getProblem(id)
  cache.invalidateProblem(id)
  work.resolve(new Response(null, { status: 304 }))
  await assert.rejects(old, ResourceCacheError)
  await cache.getProblem(id)
  assert.equal(calls, 3)
  cache.dispose()
})
