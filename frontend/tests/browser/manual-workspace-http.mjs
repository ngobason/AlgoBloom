import assert from 'node:assert/strict'
import { createBigOAcceptanceHttp } from './big-o-acceptance.mjs'

// Test-only credentials/response. Login still runs through the real form,
// Auth API, response validation and SessionStore; no session injection.
export const manualCredentials = { email: 'browser@example.test', password: 'AlgoBloom-test-14!' }

export function createManualWorkspaceHttp(context, auth, { scenario = 'tle' } = {}) {
  assert.ok(['tle', 'ce'].includes(scenario), 'Unknown manual Workspace scenario')
  const base = createBigOAcceptanceHttp({ ...context, async send(method, params) {
    // Reuse the existing CE fixture, with no successful judging tiers/points.
    // This changes only the HTTP mock body; the real Syntax Gate still runs.
    if (scenario === 'ce' && method === 'Fetch.fulfillRequest' && params.body) {
      const body = JSON.parse(Buffer.from(params.body, 'base64').toString())
      if (body.status === 'CE' && Array.isArray(body.subtask_timings)) {
        Object.assign(body, { score: 0, subtask_timings: [], compiler_output: 'Compilation failed (manual HTTP fixture).' })
        params = { ...params, body: Buffer.from(JSON.stringify(body)).toString('base64') }
      }
    }
    return context.send(method, params)
  } })
  base.setMode(scenario === 'ce' ? 'ce' : 'main')
  base.setAnalysisMode('cached')
  let signedIn = false
  const headers = [
    { name: 'Content-Type', value: 'application/json' },
    { name: 'Access-Control-Allow-Origin', value: context.origin },
    { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, If-None-Match' },
    { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
  ]
  async function reply(requestId, status, body) {
    await context.send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: headers,
      body: body === undefined ? '' : Buffer.from(JSON.stringify(body)).toString('base64') })
  }
  async function error(requestId, status, code, message) {
    await reply(requestId, status, { error: { code, message, request_id: 'manual-test' } })
  }
  async function handle(requestId, request) {
    const url = new URL(request.url)
    // Intercept all API calls in manual mode; never forward to a real Gateway.
    assert.equal(url.origin, 'http://localhost:4010', 'Rebuild with VITE_API_BASE_URL=http://localhost:4010')
    console.log(`[HTTP mock] ${request.method} ${url.pathname}`)
    if (request.method === 'OPTIONS') return reply(requestId, 204)
    if (url.pathname === '/api/v1/auth/login' && request.method === 'POST') {
      const input = JSON.parse(request.postData)
      if (input.email !== manualCredentials.email || input.password !== manualCredentials.password) {
        return error(requestId, 401, 'UNAUTHORIZED', 'Use the manual test account printed in the terminal.')
      }
      signedIn = true
      return reply(requestId, 200, auth)
    }
    if (url.pathname === '/api/v1/auth/refresh' && request.method === 'POST') {
      const input = JSON.parse(request.postData)
      return signedIn && input.refresh_token === auth.refresh_token
        ? reply(requestId, 200, auth) : error(requestId, 401, 'UNAUTHORIZED', 'Manual session is not available.')
    }
    if (url.pathname === '/api/v1/auth/logout' && request.method === 'POST') {
      const input = JSON.parse(request.postData)
      if (typeof input.refresh_token !== 'string' || !input.refresh_token.trim()) {
        return error(requestId, 400, 'BAD_REQUEST', 'refresh_token is required.')
      }
      if (input.refresh_token !== auth.refresh_token) {
        return error(requestId, 401, 'UNAUTHORIZED', 'Invalid refresh token.')
      }
      signedIn = false
      return reply(requestId, 204)
    }
    const authorization = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1]
    if (!signedIn || authorization !== `Bearer ${auth.access_token}`) {
      return error(requestId, 401, 'UNAUTHORIZED', 'Sign in with the manual test account.')
    }
    if (url.pathname === '/api/v1/auth/me' && request.method === 'GET') return reply(requestId, 200, auth.user)
    const allowed = request.method === 'POST' && url.pathname === '/api/v1/submissions'
      || request.method === 'GET' && /^\/api\/v1\/(problems|jobs|submissions)\/[\da-f-]+$/i.test(url.pathname)
      || request.method === 'POST' && /^\/api\/v1\/submissions\/[\da-f-]+\/analyze$/i.test(url.pathname)
    if (!allowed) return error(requestId, 404, 'NOT_FOUND', 'Endpoint is outside the manual Workspace scenario.')
    return base.handle(requestId, request)
  }
  return { ...base, handle }
}
