import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAuthApi } from '../src/features/auth/api.ts'
import { createAuthSession, SessionChangedError } from '../src/features/auth/auth-client.ts'
import { createSessionStore, SESSION_STORAGE_KEY } from '../src/features/auth/session.ts'
import type { SessionStorage } from '../src/features/auth/session.ts'
import { InvalidAuthResponseError } from '../src/features/auth/types.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import { createApiClient } from '../src/lib/api/client.ts'
import { ApiError } from '../src/lib/api/errors.ts'

// Synthetic fixtures only: these are not JWTs and are never used by application code.
function fixture(suffix = 'initial', role: 'TEACHER' | 'STUDENT' = 'STUDENT'): AuthResponse {
  return {
    access_token: `test-access-${suffix}`, refresh_token: `test-refresh-${suffix}`,
    token_type: 'Bearer', expires_in: 3600,
    user: {
      id: '11111111-1111-4111-8111-111111111112', email: 'student@example.test',
      full_name: 'Test Student', role, created_at: '2026-11-24T08:00:00Z',
    },
  }
}

function memoryStorage(): SessionStorage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) },
    removeItem: (key) => { values.delete(key) },
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

function setup(fetch: typeof globalThis.fetch, signedIn = true) {
  const storage = memoryStorage()
  const store = createSessionStore(storage)
  if (signedIn) store.setSession(fixture())
  return { storage, store, auth: createAuthSession({ baseUrl: 'http://localhost:8000', fetch, store }) }
}

const unauthorized = () => Response.json({ error: {
  code: 'UNAUTHORIZED', message: 'Authentication required.', details: [], request_id: 'test-401',
} }, { status: 401 })

test('login validates and saves tokens/user to memory and sessionStorage without Bearer', async () => {
  const { auth, store, storage } = setup(async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/api/v1/auth/login')
    assert.equal(init?.method, 'POST')
    assert.equal(new Headers(init?.headers).has('Authorization'), false)
    assert.deepEqual(JSON.parse(String(init?.body)), { email: 'student@example.test', password: 'test-password' })
    return Response.json(fixture('login', 'TEACHER'))
  }, false)
  await auth.login({ email: 'student@example.test', password: 'test-password' })
  assert.equal(store.getSession()?.access_token, 'test-access-login')
  assert.equal(store.getSession()?.user.role, 'TEACHER')
  assert.deepEqual(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!), fixture('login', 'TEACHER'))
})

test('register sends exactly RegisterRequest fields and establishes a session', async () => {
  const body = { email: 'student@example.test', password: 'test-password', full_name: 'Test Student', role: 'STUDENT' as const }
  const { auth, store } = setup(async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/api/v1/auth/register')
    assert.equal(new Headers(init?.headers).has('Authorization'), false)
    assert.deepEqual(JSON.parse(String(init?.body)), body)
    return Response.json(fixture(), { status: 201 })
  }, false)
  await auth.register(body)
  assert.equal(store.getSession()?.user.role, 'STUDENT')
})

test('getCurrentUser uses Bearer and validates the User response', async () => {
  const { auth } = setup(async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/api/v1/auth/me')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-access-initial')
    return Response.json(fixture().user)
  })
  assert.deepEqual(await auth.getCurrentUser(), fixture().user)
})

test('explicit refresh sends RefreshTokenRequest without access token and rotates both tokens', async () => {
  const { auth, store, storage } = setup(async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/api/v1/auth/refresh')
    assert.equal(new Headers(init?.headers).has('Authorization'), false)
    assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: 'test-refresh-initial' })
    return Response.json(fixture('rotated'))
  })
  await auth.refreshToken()
  assert.equal(store.getSession()?.access_token, 'test-access-rotated')
  assert.equal(store.getSession()?.refresh_token, 'test-refresh-rotated')
  assert.deepEqual(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!), fixture('rotated'))
})

test('401 refreshes and retries once, preserving method, query, headers, JSON and signal', async () => {
  const requests: { url: string; init: RequestInit }[] = []
  const controller = new AbortController()
  const { auth } = setup(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) return Response.json(fixture('rotated'))
    requests.push({ url: String(url), init: init! })
    return requests.length === 1 ? unauthorized() : Response.json({ ok: true }, { status: 202 })
  })
  const result = await auth.apiClient.request<{ ok: boolean }>('/submissions', {
    method: 'POST', query: { page: 1 }, headers: { 'X-Request-ID': 'test-request' },
    json: { problem_id: 'test-problem', language: 'cpp20', source_code: 'test-code' }, signal: controller.signal,
  })
  assert.equal(result.status, 202)
  assert.equal(result.data?.ok, true)
  assert.equal(requests.length, 2)
  const [first, retry] = requests
  assert.equal(first.url, retry.url)
  assert.equal(first.init.method, retry.init.method)
  assert.equal(first.init.body, retry.init.body)
  assert.equal(retry.init.signal, controller.signal)
  assert.equal(new Headers(retry.init.headers).get('X-Request-ID'), 'test-request')
  assert.equal(new Headers(first.init.headers).get('Authorization'), 'Bearer test-access-initial')
  assert.equal(new Headers(retry.init.headers).get('Authorization'), 'Bearer test-access-rotated')
})

for (const failure of ['401', '500', 'malformed', 'network']) {
  test(`refresh failure (${failure}) clears session and notifies subscribers`, async () => {
    let calls = 0
    const { auth, store, storage } = setup(async (url) => {
      calls++
      if (!new URL(String(url)).pathname.endsWith('/refresh')) return unauthorized()
      if (failure === 'network') throw new TypeError('Network failure')
      if (failure === 'malformed') return Response.json({ access_token: 'incomplete' })
      return new Response(null, { status: Number(failure) })
    })
    let notifications = 0
    store.subscribe(() => { notifications++ })
    await assert.rejects(auth.apiClient.request('/auth/me'))
    assert.equal(calls, 2)
    assert.equal(store.getSession(), null)
    assert.equal(storage.getItem(SESSION_STORAGE_KEY), null)
    assert.equal(notifications, 1)
  })
}

test('retry returning 401 logs out without another refresh', async () => {
  let refreshes = 0
  let protectedCalls = 0
  const { auth, store } = setup(async (url) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) { refreshes++; return Response.json(fixture('rotated')) }
    protectedCalls++
    return unauthorized()
  })
  await assert.rejects(auth.apiClient.request('/auth/me'), ApiError)
  assert.equal(refreshes, 1)
  assert.equal(protectedCalls, 2)
  assert.equal(store.getSession(), null)
})

test('public Auth endpoints and explicit auth:none do not refresh even with a session', async () => {
  let calls = 0
  const { auth } = setup(async (_url, init) => {
    calls++
    assert.equal(new Headers(init?.headers).has('Authorization'), false)
    return unauthorized()
  })
  for (const endpoint of ['/auth/login', '/auth/register', '/api/v1/auth/refresh']) {
    await assert.rejects(auth.apiClient.request(endpoint, { method: 'POST' }), ApiError)
  }
  await assert.rejects(auth.apiClient.request('/tags', { auth: 'none' }), ApiError)
  assert.equal(calls, 4)
})

test('401 without a Bearer session never attempts refresh', async () => {
  let calls = 0
  const { auth } = setup(async () => { calls++; return unauthorized() }, false)
  await assert.rejects(auth.apiClient.request('/auth/me'), ApiError)
  assert.equal(calls, 1)
})

test('simultaneous 401 responses share one in-flight refresh', async () => {
  const gate = deferred<void>()
  const started = deferred<void>()
  let refreshes = 0
  let protectedCalls = 0
  const { auth } = setup(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) {
      refreshes++
      started.resolve()
      await gate.promise
      return Response.json(fixture('rotated'))
    }
    protectedCalls++
    return new Headers(init?.headers).get('Authorization') === 'Bearer test-access-initial'
      ? unauthorized() : Response.json({ ok: true })
  })
  const pending = Promise.all(Array.from({ length: 3 }, () => auth.apiClient.request('/auth/me')))
  await started.promise
  gate.resolve()
  await pending
  assert.equal(refreshes, 1)
  assert.equal(protectedCalls, 6)
})

test('a late 401 for the old token reuses the already refreshed session', async () => {
  const lateResponse = deferred<Response>()
  let calls = 0
  let refreshes = 0
  const { auth } = setup(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) { refreshes++; return Response.json(fixture('rotated')) }
    calls++
    if (calls === 2) return lateResponse.promise
    return new Headers(init?.headers).get('Authorization') === 'Bearer test-access-initial'
      ? unauthorized() : Response.json({ ok: true })
  })
  const first = auth.apiClient.request('/auth/me')
  const late = auth.apiClient.request('/auth/me')
  await first
  lateResponse.resolve(unauthorized())
  await late
  assert.equal(refreshes, 1)
})

test('restores validated session on reload, freezes data, and removes it on logout', () => {
  const storage = memoryStorage()
  const first = createSessionStore(storage)
  first.setSession(fixture())
  const restored = createSessionStore(storage)
  assert.deepEqual(restored.getSession(), fixture())
  assert.equal(Object.isFrozen(restored.getSession()), true)
  assert.equal(Object.isFrozen(restored.getSession()?.user), true)
  restored.logout()
  assert.equal(restored.getSession(), null)
  assert.equal(storage.getItem(SESSION_STORAGE_KEY), null)
  assert.equal(createSessionStore(storage).getSession(), null)
})

test('rejects incomplete AuthResponse and corrupt stored data without persisting it', async () => {
  for (const invalid of [{}, { ...fixture(), user: { ...fixture().user, role: 'ADMIN' } }, { ...fixture(), access_token: '' }, { ...fixture(), expires_in: -1 }]) {
    const storage = memoryStorage()
    const store = createSessionStore(storage)
    assert.throws(() => store.setSession(invalid), InvalidAuthResponseError)
    assert.equal(storage.getItem(SESSION_STORAGE_KEY), null)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(invalid))
    assert.equal(createSessionStore(storage).getSession(), null)
    assert.equal(storage.getItem(SESSION_STORAGE_KEY), null)
  }
  const api = createAuthApi(createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => Response.json({}) }))
  await assert.rejects(api.login({ email: 'test@example.test', password: 'test' }), InvalidAuthResponseError)
})

test('session remains usable in memory if sessionStorage is unavailable', () => {
  const store = createSessionStore({
    getItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
    removeItem: () => { throw new Error('blocked') },
  })
  store.setSession(fixture())
  assert.equal(store.getSession()?.user.role, 'STUDENT')
  store.logout()
  assert.equal(store.getSession(), null)
})

test('logout during refresh cannot resurrect the old session', async () => {
  const response = deferred<Response>()
  const started = deferred<void>()
  const { auth, store } = setup(async (url) => {
    if (!new URL(String(url)).pathname.endsWith('/refresh')) return unauthorized()
    started.resolve()
    return response.promise
  })
  const pending = auth.apiClient.request('/auth/me')
  const rejected = assert.rejects(pending, SessionChangedError)
  await started.promise
  auth.logout()
  response.resolve(Response.json(fixture('late')))
  await rejected
  assert.equal(store.getSession(), null)
})

test('failed refresh from an old session cannot clear a new login', async () => {
  const response = deferred<Response>()
  const started = deferred<void>()
  const { auth, store } = setup(async (url) => {
    if (!new URL(String(url)).pathname.endsWith('/refresh')) return unauthorized()
    started.resolve()
    return response.promise
  })
  const pending = assert.rejects(auth.apiClient.request('/auth/me'), ApiError)
  await started.promise
  store.setSession(fixture('new-login', 'TEACHER'))
  response.resolve(unauthorized())
  await pending
  assert.equal(store.getSession()?.access_token, 'test-access-new-login')
})

test('abort while waiting for shared refresh does not log out or cancel other callers', async () => {
  const response = deferred<Response>()
  const started = deferred<void>()
  const controller = new AbortController()
  const { auth, store } = setup(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) { started.resolve(); return response.promise }
    return new Headers(init?.headers).get('Authorization') === 'Bearer test-access-initial'
      ? unauthorized() : Response.json({ ok: true })
  })
  const aborted = auth.apiClient.request('/auth/me', { signal: controller.signal })
  const rejected = assert.rejects(aborted, (error: unknown) => error instanceof DOMException && error.name === 'AbortError')
  const other = auth.apiClient.request('/auth/me')
  await started.promise
  controller.abort()
  await rejected
  response.resolve(Response.json(fixture('rotated')))
  await other
  assert.equal(store.getSession()?.access_token, 'test-access-rotated')
})
