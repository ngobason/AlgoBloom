import { createApiClient } from '../../lib/api/client.ts'
import type { ApiClientOptions } from '../../lib/api/client.ts'
import { ApiError } from '../../lib/api/errors.ts'
import { buildApiUrl, normalizeBaseUrl } from '../../lib/api/url.ts'
import type { ApiRequestOptions, ApiResponse } from '../../lib/api/types.ts'
import { createAuthApi } from './api.ts'
import { createSessionStore } from './session.ts'
import type { SessionStore } from './session.ts'
import type { AuthResponse, LoginRequest, RegisterRequest, Session } from './types.ts'

export class SessionChangedError extends Error {
  constructor() {
    super('Authentication session changed while the request was in progress.')
    this.name = 'SessionChangedError'
  }
}

export type LogoutOutcome = 'no-session' | 'revoked' | 'unconfirmed'
const LOGOUT_STEP_TIMEOUT_MS = 5000

// A caller can stop waiting even when the shared operation ignores its signal.
function waitForResult<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (result) => { signal.removeEventListener('abort', abort); resolve(result) },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

async function withLogoutTimeout<T>(operation: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOGOUT_STEP_TIMEOUT_MS)
  try {
    return await waitForResult(operation(controller.signal), controller.signal)
  } finally {
    clearTimeout(timer)
  }
}

export function createAuthSession(options: Pick<ApiClientOptions, 'baseUrl' | 'fetch'> & { store?: SessionStore }) {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const store = options.store ?? createSessionStore(baseUrl)
  if (store.baseUrl !== baseUrl) throw new Error('The session store must use the same API base URL as the auth client.')
  const transport = createApiClient({
    baseUrl,
    fetch: options.fetch,
    getAccessToken: () => store.getSession()?.access_token,
  })
  const publicApi = createAuthApi(transport)
  let inFlight: { generation: number; response: Promise<AuthResponse>; applied: Promise<void> } | undefined
  let logoutInFlight: Promise<LogoutOutcome> | undefined

  function refresh(expected: Session, generation: number): Promise<void> {
    if (store.getGeneration() !== generation) return Promise.reject(new SessionChangedError())
    if (inFlight?.generation === generation) return inFlight.applied
    // A delayed 401 for an old access token can reuse the tokens already rotated.
    if (store.getSession() !== expected) return Promise.resolve()

    const response = publicApi.refreshToken({ refresh_token: expected.refresh_token })
    const applied = response
      .then((response) => {
        if (store.getGeneration() !== generation || !store.updateTokens(response, expected)) {
          throw new SessionChangedError()
        }
      })
      .catch((error: unknown) => {
        if (store.getGeneration() === generation && store.getSession() === expected) store.logout()
        throw error
      })
      .finally(() => { if (inFlight === entry) inFlight = undefined })
    const entry = { generation, response, applied }
    inFlight = entry
    return applied
  }

  async function revokeSession(session: Session, pendingRefresh?: Promise<AuthResponse>): Promise<LogoutOutcome> {
    let refreshToken = session.refresh_token
    let rotationKnown = true
    if (pendingRefresh) {
      try {
        const rotated = await withLogoutTimeout(() => pendingRefresh)
        if (rotated.user.id === session.user.id) refreshToken = rotated.refresh_token
        else rotationKnown = false
      } catch {
        rotationKnown = false
      }
    }
    try {
      await withLogoutTimeout((signal) => publicApi.logout({ refresh_token: refreshToken }, signal))
      // A 204 for the original token cannot confirm revocation of a lost successor.
      return rotationKnown ? 'revoked' : 'unconfirmed'
    } catch {
      return 'unconfirmed'
    }
  }

  function logout(): Promise<LogoutOutcome> {
    const session = store.getSession()
    if (!session) return logoutInFlight ?? Promise.resolve('no-session')
    const pendingRefresh = inFlight?.generation === store.getGeneration() ? inFlight.response : undefined
    // Capture only this generation's credentials before notifying subscribers.
    const operation = Promise.resolve().then(() => revokeSession(session, pendingRefresh))
      .finally(() => { if (logoutInFlight === operation) logoutInFlight = undefined })
    logoutInFlight = operation
    store.logout()
    return operation
  }

  async function request<T = unknown>(endpoint: string, requestOptions: ApiRequestOptions = {}): Promise<ApiResponse<T>> {
    const path = buildApiUrl(baseUrl, endpoint).pathname
    const publicAuth = ['/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/refresh', '/api/v1/auth/logout'].includes(path)
    // Snapshot mutable input once, so a retry has the same method/query/JSON/headers.
    const original: ApiRequestOptions = {
      ...requestOptions,
      auth: publicAuth ? 'none' : requestOptions.auth,
      headers: new Headers(requestOptions.headers),
      query: requestOptions.query ? { ...requestOptions.query } : undefined,
      json: requestOptions.json === undefined ? undefined : JSON.parse(JSON.stringify(requestOptions.json)) as unknown,
    }
    const sentSession = store.getSession()
    const generation = store.getGeneration()
    try {
      return await transport.request<T>(endpoint, original)
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 401 || original.auth === 'none' || !sentSession) throw error
      original.signal?.throwIfAborted()
      if (store.getGeneration() !== generation) throw new SessionChangedError()
      await waitForResult(refresh(sentSession, generation), original.signal)
      original.signal?.throwIfAborted()
      if (store.getGeneration() !== generation || !store.getSession()) throw new SessionChangedError()
      const retrySession = store.getSession()
      try {
        // Deliberately bypass this wrapper: at most one retry, never recurse on 401.
        return await transport.request<T>(endpoint, original)
      } catch (retryError) {
        if (retryError instanceof ApiError && retryError.status === 401 &&
          store.getGeneration() === generation && store.getSession() === retrySession) store.logout()
        throw retryError
      }
    }
  }

  const apiClient = { request }
  const authenticatedApi = createAuthApi(apiClient)

  async function establish(operation: () => Promise<AuthResponse>) {
    const generation = store.getGeneration()
    const response = await operation()
    if (store.getGeneration() !== generation) throw new SessionChangedError()
    store.setSession(response)
    return response
  }

  return {
    baseUrl,
    apiClient,
    store,
    login: (body: LoginRequest, signal?: AbortSignal) => establish(() => publicApi.login(body, signal)),
    register: (body: RegisterRequest, signal?: AbortSignal) => establish(() => publicApi.register(body, signal)),
    getCurrentUser: authenticatedApi.getCurrentUser,
    async refreshToken() {
      const current = store.getSession()
      if (!current) throw new SessionChangedError()
      const generation = store.getGeneration()
      await refresh(current, generation)
      const updated = store.getSession()
      if (!updated || store.getGeneration() !== generation) throw new SessionChangedError()
      return updated
    },
    logout,
  }
}
