import type { ErrorBody, ErrorResponse } from './types.ts'

const ERROR_CODES = new Set([
  'BAD_REQUEST', 'UNAUTHORIZED', 'FORBIDDEN', 'NOT_FOUND',
  'VALIDATION_ERROR', 'RATE_LIMITED', 'INTERNAL_ERROR',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function isErrorResponse(value: unknown): value is ErrorResponse {
  if (!isRecord(value) || !isRecord(value.error)) return false
  const error = value.error
  return (
    typeof error.code === 'string' && ERROR_CODES.has(error.code) &&
    typeof error.message === 'string' && typeof error.request_id === 'string' &&
    Array.isArray(error.details) && error.details.every(
      (detail: unknown) => isRecord(detail) &&
        typeof detail.field === 'string' && typeof detail.reason === 'string',
    )
  )
}

/** A non-success HTTP response; malformed/non-JSON errors retain their status. */
export class ApiError extends Error {
  readonly status: number
  readonly headers: Headers
  readonly error: ErrorBody | undefined
  readonly payload: unknown

  constructor(response: Response, payload: unknown) {
    const error = isErrorResponse(payload) ? payload.error : undefined
    super(error?.message ?? `API request failed (HTTP ${response.status}).`)
    this.name = 'ApiError'
    this.status = response.status
    this.headers = response.headers
    this.error = error
    this.payload = payload
  }
}

/** A successful HTTP response whose body is not valid JSON. */
export class ApiProtocolError extends Error {
  readonly status: number

  constructor(status: number, message = `Expected a JSON response from API (HTTP ${status}).`) {
    super(message)
    this.name = 'ApiProtocolError'
    this.status = status
  }
}
