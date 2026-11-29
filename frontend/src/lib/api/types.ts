/** Public error envelope from contracts/openapi.yaml (ErrorResponse). */
export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR'

export interface ErrorDetail {
  field: string
  reason: string
}

export interface ErrorBody {
  code: ApiErrorCode
  message: string
  details: ErrorDetail[]
  request_id: string
}

export interface ErrorResponse {
  error: ErrorBody
}

/** T describes JSON at compile time; it is not runtime schema validation. */
export interface ApiResponse<T> {
  status: number
  headers: Headers
  /** Undefined for an empty response, including HTTP 204/205/304. */
  data: T | undefined
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  query?: Record<string, string | number | boolean | null | undefined>
  json?: unknown
  headers?: HeadersInit
  signal?: AbortSignal
  /** Use none for public Auth requests and the future refresh request. */
  auth?: 'optional' | 'none'
}
