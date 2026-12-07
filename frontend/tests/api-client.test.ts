import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApiClient } from '../src/lib/api/client.ts'
import { ApiError, ApiProtocolError } from '../src/lib/api/errors.ts'
import { buildApiUrl, resolveApiBaseUrl } from '../src/lib/api/url.ts'

test('defaults to Gateway and normalizes an explicit Prism override', () => {
  assert.equal(resolveApiBaseUrl(undefined), 'http://localhost:8000/api/v1')
  assert.equal(resolveApiBaseUrl(' http://localhost:4010/api/v1/ '), 'http://localhost:4010/api/v1')
})

test('rejects an empty or invalid API override without echoing the value', () => {
  for (const value of ['', '  ', 'not a URL', 'http://localhost:8000/internal', 'http://user:secret@localhost:8000']) {
    assert.throws(() => resolveApiBaseUrl(value), {
      message: 'VITE_API_BASE_URL must be a non-empty HTTP(S) server origin, optionally ending in /api/v1.',
    })
  }
})

test('normalizes both servers and path prefixes, and encodes filters', () => {
  for (const server of ['http://localhost:4010', 'http://localhost:8000']) {
    for (const base of [server, `${server}/`, `${server}/api/v1/`]) {
      for (const path of ['problems', '/problems', '/api/v1/problems', 'api/v1/problems']) {
        const url = buildApiUrl(base, path, { tags: 'dp,binary-search', page: 1, omitted: undefined })
        assert.equal(url.origin, server)
        assert.equal(url.pathname, '/api/v1/problems')
        assert.equal(url.searchParams.get('tags'), 'dp,binary-search')
        assert.equal(url.searchParams.get('page'), '1')
        assert.equal(url.searchParams.has('omitted'), false)
      }
    }
  }
})

test('rejects URL escapes, repeated prefixes and invalid base URLs before fetching', () => {
  for (const path of ['https://other.test/tags', '//other.test', '../internal/ai', '%2e%2e/tags', '/api/v1/api/v1/tags', '/tags?page=1']) {
    assert.throws(() => buildApiUrl('http://localhost:4010', path))
  }
  for (const base of ['file:///api/v1', 'http://user:pass@localhost:4010', 'http://localhost:4010/internal', 'http://localhost:4010?token=secret']) {
    assert.throws(() => buildApiUrl(base, '/tags'))
  }
})

test('reads a fresh token per request, serializes JSON and can opt out of auth', async () => {
  const requests: RequestInit[] = []
  let token: string | null = null
  const client = createApiClient({
    baseUrl: 'http://localhost:4010',
    getAccessToken: () => token,
    fetch: async (_url, init) => {
      requests.push(init ?? {})
      return Response.json({ accepted: true }, { status: 202 })
    },
  })
  await client.request('/tags')
  token = 'unit-test-only'
  const result = await client.request<{ accepted: boolean }>('/submissions', {
    method: 'POST', json: { source_code: 'test' },
  })
  await client.request('/auth/login', { method: 'POST', auth: 'none' })
  assert.equal(new Headers(requests[0].headers).has('Authorization'), false)
  assert.equal(new Headers(requests[1].headers).get('Authorization'), 'Bearer unit-test-only')
  assert.equal(new Headers(requests[1].headers).get('Content-Type'), 'application/json')
  assert.equal(new Headers(requests[0].headers).has('Content-Type'), false)
  assert.equal(requests[1].body, JSON.stringify({ source_code: 'test' }))
  assert.equal(new Headers(requests[2].headers).has('Authorization'), false)
  assert.equal(result.status, 202)
  assert.equal(result.data?.accepted, true)
})

test('preserves Contract error details/status and notifies 401 once without retry', async () => {
  let calls = 0
  let notifications = 0
  const payload = { error: {
    code: 'UNAUTHORIZED', message: 'Authentication required.', details: [], request_id: 'unit-test-request',
  } }
  const client = createApiClient({
    baseUrl: 'http://localhost:8000',
    onUnauthorized: () => { notifications++ },
    fetch: async () => { calls++; return Response.json(payload, { status: 401 }) },
  })
  await assert.rejects(client.request('/auth/me'), (error: unknown) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 401)
    assert.deepEqual(error.error, payload.error)
    return true
  })
  await assert.rejects(client.request('/auth/refresh', { method: 'POST', auth: 'none' }), ApiError)
  assert.equal(calls, 2)
  assert.equal(notifications, 1)
})

test('retains validation errors and falls back safely for non-Contract HTTP errors', async () => {
  const payload = { error: {
    code: 'VALIDATION_ERROR', message: 'Invalid difficulty.',
    details: [{ field: 'difficulty', reason: 'must be between 800 and 3500' }], request_id: 'unit-test-validation',
  } }
  const client = createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => Response.json(payload, { status: 422 }) })
  await assert.rejects(client.request('/problems/generate'), (error: unknown) => {
    assert.ok(error instanceof ApiError)
    assert.deepEqual(error.error?.details, payload.error.details)
    return true
  })
  for (const body of ['<html>Unavailable</html>', '{broken', '{"error":{"code":"OTHER"}}']) {
    const failing = createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => new Response(body, { status: 500 }) })
    await assert.rejects(failing.request('/tags'), (error: unknown) => {
      assert.ok(error instanceof ApiError)
      assert.equal(error.status, 500)
      assert.equal(error.error, undefined)
      return true
    })
  }
})

test('empty success/304 preserve status and headers; invalid success JSON is distinct', async () => {
  for (const status of [200, 204, 205, 304]) {
    const client = createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => new Response(null, { status, headers: { ETag: 'unit-test' } }) })
    const result = await client.request('/problems/test-id')
    assert.equal(result.status, status)
    assert.equal(result.headers.get('ETag'), 'unit-test')
    assert.equal(result.data, undefined)
  }
  const invalid = createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => new Response('invalid JSON') })
  await assert.rejects(invalid.request('/tags'), ApiProtocolError)
})

test('does not swallow network failures or abort signals', async () => {
  const controller = new AbortController()
  controller.abort()
  const failure = new DOMException('Aborted', 'AbortError')
  const client = createApiClient({ baseUrl: 'http://localhost:4010', fetch: async (_url, init) => {
    assert.equal(init?.signal, controller.signal)
    throw failure
  } })
  await assert.rejects(client.request('/tags', { signal: controller.signal }), (error: unknown) => error === failure)
})
