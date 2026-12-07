import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAuthApi } from '../src/features/auth/api.ts'
import { createAuthSession, SessionChangedError } from '../src/features/auth/auth-client.ts'
import { createSessionStore, sessionStorageKeys } from '../src/features/auth/session.ts'
import type { SessionStorage } from '../src/features/auth/session.ts'
import { InvalidAuthResponseError } from '../src/features/auth/types.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import { createApiClient } from '../src/lib/api/client.ts'
import { ApiError } from '../src/lib/api/errors.ts'

const gatewayUrl = 'http://localhost:8000'
const prismUrl = 'http://localhost:4010'
const { sessionKey } = sessionStorageKeys(gatewayUrl)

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
  const store = createSessionStore(gatewayUrl, storage)
  if (signedIn) store.setSession(fixture())
  return { storage, store, auth: createAuthSession({ baseUrl: gatewayUrl, fetch, store }) }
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
  assert.deepEqual(JSON.parse(storage.getItem(sessionKey)!), fixture('login', 'TEACHER'))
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
  assert.deepEqual(JSON.parse(storage.getItem(sessionKey)!), fixture('rotated'))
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
    assert.equal(storage.getItem(sessionKey), null)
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
  for (const endpoint of ['/auth/login', '/auth/register', '/api/v1/auth/refresh', '/api/v1/auth/logout']) {
    await assert.rejects(auth.apiClient.request(endpoint, { method: 'POST' }), ApiError)
  }
  await assert.rejects(auth.apiClient.request('/tags', { auth: 'none' }), ApiError)
  assert.equal(calls, 5)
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
  const first = createSessionStore(gatewayUrl, storage)
  first.setSession(fixture())
  const restored = createSessionStore(`${gatewayUrl}/api/v1/`, storage)
  assert.deepEqual(restored.getSession(), fixture())
  assert.equal(Object.isFrozen(restored.getSession()), true)
  assert.equal(Object.isFrozen(restored.getSession()?.user), true)
  restored.logout()
  assert.equal(restored.getSession(), null)
  assert.equal(storage.getItem(sessionKey), null)
  assert.equal(createSessionStore(gatewayUrl, storage).getSession(), null)
})

test('Prism credentials never reach Gateway, and each server restores only its own session', async () => {
  const storage = memoryStorage()
  const prism = createSessionStore(prismUrl, storage)
  prism.setSession(fixture('prism'))
  const calls: [string, string | null, RequestInit['body']][] = []
  const gateway = createAuthSession({
    baseUrl: gatewayUrl,
    store: createSessionStore(gatewayUrl, storage),
    fetch: async (url, init) => {
      calls.push([String(url), new Headers(init?.headers).get('Authorization'), init?.body])
      return unauthorized()
    },
  })
  assert.equal(gateway.store.getSession(), null)
  await assert.rejects(gateway.apiClient.request('/auth/me'), ApiError)
  assert.deepEqual(calls, [[`${gatewayUrl}/api/v1/auth/me`, null, undefined]])

  gateway.store.setSession(fixture('gateway'))
  assert.deepEqual(createSessionStore(gatewayUrl, storage).getSession(), fixture('gateway'))
  assert.deepEqual(createSessionStore(prismUrl, storage).getSession(), fixture('prism'))
  await gateway.logout()
  assert.equal(createSessionStore(gatewayUrl, storage).getSession(), null)
  assert.deepEqual(createSessionStore(prismUrl, storage).getSession(), fixture('prism'))
})

test('legacy unscoped tokens and expiry are ignored by both servers', () => {
  const storage = memoryStorage()
  storage.setItem('algobloom.auth.session', JSON.stringify(fixture('legacy')))
  storage.setItem('algobloom.auth.expires-at', String(Date.now() + 3600000))
  for (const url of [gatewayUrl, prismUrl]) {
    const store = createSessionStore(url, storage)
    assert.equal(store.getSession(), null)
    assert.equal(store.getExpiresAt(), null)
  }
})

test('rejects injecting a session store for a different API server', () => {
  const store = createSessionStore(prismUrl, memoryStorage())
  store.setSession(fixture('prism'))
  assert.throws(() => createAuthSession({ baseUrl: gatewayUrl, store }), /same API base URL/)
})

test('rejects incomplete AuthResponse and corrupt stored data without persisting it', async () => {
  for (const invalid of [{}, { ...fixture(), user: { ...fixture().user, role: 'ADMIN' } }, { ...fixture(), access_token: '' }, { ...fixture(), expires_in: -1 }]) {
    const storage = memoryStorage()
    const store = createSessionStore(gatewayUrl, storage)
    assert.throws(() => store.setSession(invalid), InvalidAuthResponseError)
    assert.equal(storage.getItem(sessionKey), null)
    storage.setItem(sessionKey, JSON.stringify(invalid))
    assert.equal(createSessionStore(gatewayUrl, storage).getSession(), null)
    assert.equal(storage.getItem(sessionKey), null)
  }
  const api = createAuthApi(createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => Response.json({}) }))
  await assert.rejects(api.login({ email: 'test@example.test', password: 'test' }), InvalidAuthResponseError)
})

test('session remains usable in memory if sessionStorage is unavailable', () => {
  const store = createSessionStore(gatewayUrl, {
    getItem: () => { throw new Error('blocked') },
    setItem: () => { throw new Error('blocked') },
    removeItem: () => { throw new Error('blocked') },
  })
  store.setSession(fixture())
  assert.equal(store.getSession()?.user.role, 'STUDENT')
  store.logout()
  assert.equal(store.getSession(), null)
})

test('logout posts the current refresh token without Bearer and confirms an empty 204', async () => {
  const { auth, store, storage } = setup(async (url, init) => {
    assert.equal(String(url), `${gatewayUrl}/api/v1/auth/logout`)
    assert.equal(init?.method, 'POST')
    assert.equal(new Headers(init?.headers).get('Authorization'), null)
    assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: 'test-refresh-current' })
    return new Response(null, { status: 204 })
  })
  store.setSession(fixture('current'))
  const logout = auth.logout()
  assert.equal(store.getSession(), null)
  assert.equal(storage.getItem(sessionKey), null)
  assert.equal(await logout, 'revoked')
})

test('logout without a session makes no HTTP request', async () => {
  let calls = 0
  const { auth } = setup(async () => { calls++; return new Response(null, { status: 204 }) }, false)
  assert.equal(await auth.logout(), 'no-session')
  assert.equal(calls, 0)
})

for (const failure of [400, 401, 500, 200, 'network'] as const) {
  test(`logout failure (${failure}) leaves local logout intact without refresh or retry`, async () => {
    const paths: string[] = []
    const { auth, store, storage } = setup(async (url) => {
      paths.push(new URL(String(url)).pathname)
      if (failure === 'network') throw new TypeError('Offline')
      return new Response(null, { status: failure })
    })
    assert.equal(await auth.logout(), 'unconfirmed')
    assert.equal(store.getSession(), null)
    assert.equal(storage.getItem(sessionKey), null)
    assert.deepEqual(paths, ['/api/v1/auth/logout'])
  })
}

test('logout times out and aborts the HTTP request even if fetch ignores the signal', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const started = deferred<AbortSignal>()
  const response = deferred<Response>()
  const { auth, store } = setup(async (_url, init) => {
    started.resolve(init!.signal!)
    return response.promise
  })
  const logout = auth.logout()
  const signal = await started.promise
  assert.equal(store.getSession(), null)
  context.mock.timers.tick(5000)
  assert.equal(await logout, 'unconfirmed')
  assert.equal(signal.aborted, true)
  response.resolve(new Response(null, { status: 204 }))
})

test('concurrent logout calls share one request and a later signed-out call does nothing', async () => {
  let calls = 0
  const response = deferred<Response>()
  const { auth, store } = setup(async () => { calls++; return response.promise })
  const generation = store.getGeneration()
  const first = auth.logout()
  assert.equal(auth.logout(), first)
  assert.equal(store.getGeneration(), generation + 1)
  response.resolve(new Response(null, { status: 204 }))
  assert.equal(await first, 'revoked')
  assert.equal(await auth.logout(), 'no-session')
  assert.equal(calls, 1)
})

test('logout waits for a rotating token, revokes it and prevents the old request retry', async () => {
  const response = deferred<Response>()
  const started = deferred<void>()
  const paths: string[] = []
  const { auth, store, storage } = setup(async (url, init) => {
    const path = new URL(String(url)).pathname
    paths.push(path)
    if (path.endsWith('/refresh')) { started.resolve(); return response.promise }
    if (path.endsWith('/logout')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: 'test-refresh-late' })
      return new Response(null, { status: 204 })
    }
    return unauthorized()
  })
  const pending = auth.apiClient.request('/auth/me')
  const rejected = assert.rejects(pending, SessionChangedError)
  await started.promise
  const logout = auth.logout()
  assert.equal(store.getSession(), null)
  await assert.rejects(auth.refreshToken(), SessionChangedError)
  assert.deepEqual(paths, ['/api/v1/auth/me', '/api/v1/auth/refresh'])
  response.resolve(Response.json(fixture('late')))
  await rejected
  assert.equal(await logout, 'revoked')
  assert.equal(store.getSession(), null)
  assert.equal(storage.getItem(sessionKey), null)
  assert.deepEqual(paths, ['/api/v1/auth/me', '/api/v1/auth/refresh', '/api/v1/auth/logout'])
})

test('a failed rotation leaves revocation unconfirmed even if logout of the original token returns 204', async () => {
  const response = deferred<Response>()
  const tokens: string[] = []
  const { auth, store } = setup(async (url, init) => {
    if (String(url).endsWith('/refresh')) return response.promise
    tokens.push(JSON.parse(String(init?.body)).refresh_token)
    return new Response(null, { status: 204 })
  })
  const rotation = assert.rejects(auth.refreshToken(), ApiError)
  const logout = auth.logout()
  response.resolve(new Response(null, { status: 500 }))
  await rotation
  assert.equal(await logout, 'unconfirmed')
  assert.deepEqual(tokens, ['test-refresh-initial'])
  assert.equal(store.getSession(), null)
})

test('logout times out waiting for rotation and late tokens never restore the session', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const response = deferred<Response>()
  const tokens: string[] = []
  const { auth, store, storage } = setup(async (url, init) => {
    if (String(url).endsWith('/refresh')) return response.promise
    tokens.push(JSON.parse(String(init?.body)).refresh_token)
    return new Response(null, { status: 204 })
  })
  const rotation = assert.rejects(auth.refreshToken(), SessionChangedError)
  const logout = auth.logout()
  await Promise.resolve()
  context.mock.timers.tick(5000)
  assert.equal(await logout, 'unconfirmed')
  response.resolve(Response.json(fixture('too-late')))
  await rotation
  assert.deepEqual(tokens, ['test-refresh-initial'])
  assert.equal(store.getSession(), null)
  assert.equal(storage.getItem(sessionKey), null)
})

test('a new login survives the previous session rotation, stale 401 and delayed revocation', async () => {
  const rotationResponse = deferred<Response>()
  const oldRequest = deferred<Response>()
  const revokeResponse = deferred<Response>()
  const revokeStarted = deferred<void>()
  const paths: string[] = []
  const { auth, store, storage } = setup(async (url, init) => {
    const path = new URL(String(url)).pathname
    paths.push(path)
    if (path.endsWith('/refresh')) return rotationResponse.promise
    if (path.endsWith('/login')) return Response.json(fixture('new', 'TEACHER'))
    if (path.endsWith('/logout')) {
      assert.deepEqual(JSON.parse(String(init?.body)), { refresh_token: 'test-refresh-old-rotated' })
      revokeStarted.resolve()
      return revokeResponse.promise
    }
    return oldRequest.promise
  })
  const stale = assert.rejects(auth.apiClient.request('/auth/me'), SessionChangedError)
  const rotation = assert.rejects(auth.refreshToken(), SessionChangedError)
  const logout = auth.logout()
  await auth.login({ email: 'test@example.test', password: 'test' })
  oldRequest.resolve(unauthorized())
  await stale
  rotationResponse.resolve(Response.json(fixture('old-rotated')))
  await rotation
  await revokeStarted.promise
  revokeResponse.resolve(new Response(null, { status: 204 }))
  assert.equal(await logout, 'revoked')
  assert.deepEqual(store.getSession(), fixture('new', 'TEACHER'))
  assert.deepEqual(JSON.parse(storage.getItem(sessionKey)!), fixture('new', 'TEACHER'))
  assert.deepEqual(paths, ['/api/v1/auth/me', '/api/v1/auth/refresh', '/api/v1/auth/login', '/api/v1/auth/logout'])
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
