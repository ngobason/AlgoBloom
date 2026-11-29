import { ApiError, ApiProtocolError } from './errors.ts'
import { buildApiUrl, normalizeBaseUrl } from './url.ts'
import type { ApiRequestOptions, ApiResponse } from './types.ts'

export interface ApiClientOptions {
  baseUrl: string
  /** Read the current token for every request; no token storage in this layer. */
  getAccessToken?: () => string | null | undefined
  /**
   * Session/refresh integration point for step 13.5. Notification only:
   * no automatic refresh, retry or token mutation. Not called for auth: none.
   * Hook failures propagate to the caller; otherwise the original ApiError is thrown.
   */
  onUnauthorized?: (error: ApiError) => void | Promise<void>
  fetch?: typeof globalThis.fetch
}

export function createApiClient(options: ApiClientOptions) {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const fetchRequest = options.fetch ?? globalThis.fetch.bind(globalThis)

  async function request<T = unknown>(
    endpoint: string,
    requestOptions: ApiRequestOptions = {},
  ): Promise<ApiResponse<T>> {
    const { method = 'GET', query, json, signal, auth = 'optional' } = requestOptions
    const headers = new Headers(requestOptions.headers)
    headers.set('Accept', 'application/json')

    // Authorization is owned by the token provider, not arbitrary request headers.
    headers.delete('Authorization')
    if (auth !== 'none') {
      const token = options.getAccessToken?.()
      if (token) headers.set('Authorization', `Bearer ${token}`)
    }

    if (method === 'GET' && json !== undefined) {
      throw new Error('GET requests cannot have a JSON body.')
    }
    if (json !== undefined) headers.set('Content-Type', 'application/json')

    // Network failures and AbortError propagate unchanged, distinct from HTTP errors.
    const response = await fetchRequest(buildApiUrl(baseUrl, endpoint, query), {
      method, headers, signal,
      body: json === undefined ? undefined : JSON.stringify(json),
      credentials: 'omit',
      redirect: 'error',
    })

    if (response.status === 304) {
      return { status: response.status, headers: response.headers, data: undefined }
    }

    const text = await response.text()
    let payload: unknown = undefined
    if (text) {
      try {
        payload = JSON.parse(text) as unknown
      } catch {
        if (response.ok) throw new ApiProtocolError(response.status)
        payload = text
      }
    }

    if (!response.ok) {
      const error = new ApiError(response, payload)
      if (response.status === 401 && auth !== 'none') await options.onUnauthorized?.(error)
      throw error
    }

    return { status: response.status, headers: response.headers, data: payload as T | undefined }
  }

  return { request }
}
