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

// An aborted caller stops waiting without cancelling refresh for other callers.
function waitForRefresh(promise: Promise<void>, signal?: AbortSignal): Promise<void> {
  if (!signal) return promise
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      () => { signal.removeEventListener('abort', abort); resolve() },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

export function createAuthSession(options: Pick<ApiClientOptions, 'baseUrl' | 'fetch'> & { store?: SessionStore }) {
  const store = options.store ?? createSessionStore()
  const transport = createApiClient({
    ...options,
    getAccessToken: () => store.getSession()?.access_token,
  })
  const publicApi = createAuthApi(transport)
  let inFlight: { generation: number; promise: Promise<void> } | undefined

  function refresh(expected: Session, generation: number): Promise<void> {
    if (store.getGeneration() !== generation) return Promise.reject(new SessionChangedError())
    if (inFlight?.generation === generation) return inFlight.promise
    // A delayed 401 for an old access token can reuse the tokens already rotated.
    if (store.getSession() !== expected) return Promise.resolve()

    const entry = { generation, promise: Promise.resolve() }
    entry.promise = publicApi.refreshToken({ refresh_token: expected.refresh_token })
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
    inFlight = entry
    return entry.promise
  }

  async function request<T = unknown>(endpoint: string, requestOptions: ApiRequestOptions = {}): Promise<ApiResponse<T>> {
    const path = buildApiUrl(options.baseUrl, endpoint).pathname
    const publicAuth = ['/api/v1/auth/login', '/api/v1/auth/register', '/api/v1/auth/refresh'].includes(path)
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
      await waitForRefresh(refresh(sentSession, generation), original.signal)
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
    baseUrl: normalizeBaseUrl(options.baseUrl),
    apiClient,
    store,
    login: (body: LoginRequest, signal?: AbortSignal) => establish(() => publicApi.login(body, signal)),
    register: (body: RegisterRequest, signal?: AbortSignal) => establish(() => publicApi.register(body, signal)),
    getCurrentUser: authenticatedApi.getCurrentUser,
    async refreshToken() {
      const current = store.getSession()
      if (!current) throw new SessionChangedError()
      await refresh(current, store.getGeneration())
      const updated = store.getSession()
      if (!updated) throw new SessionChangedError()
      return updated
    },
    logout: store.logout,
  }
}
