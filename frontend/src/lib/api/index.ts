import { createAuthSession } from '../../features/auth/auth-client.ts'
import { resolveApiBaseUrl } from './url.ts'

/** No network activity until request() is explicitly called. */
export const authSession = createAuthSession({
  baseUrl: resolveApiBaseUrl(import.meta.env.VITE_API_BASE_URL),
})
export const apiClient = authSession.apiClient

// The raw client remains available for stateless callers and unit tests.
export { createApiClient } from './client.ts'
export type { ApiClientOptions } from './client.ts'
export { ApiError, ApiProtocolError } from './errors.ts'
export type { ApiErrorCode, ApiRequestOptions, ApiResponse, ErrorBody, ErrorDetail, ErrorResponse } from './types.ts'
