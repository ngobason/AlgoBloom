const API_PREFIX = '/api/v1'
const DEFAULT_API_ORIGIN = 'http://localhost:8000'

export function resolveApiBaseUrl(configuredUrl: string | undefined): string {
  try {
    return normalizeBaseUrl(configuredUrl ?? DEFAULT_API_ORIGIN)
  } catch {
    throw new Error('VITE_API_BASE_URL must be a non-empty HTTP(S) server origin, optionally ending in /api/v1.')
  }
}

/** Accept a server origin, or an origin already ending in /api/v1. */
export function normalizeBaseUrl(value: string): string {
  const url = new URL(value.trim())
  const path = url.pathname.replace(/\/+$/, '')

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username || url.password || url.search || url.hash ||
    (path !== '' && path !== API_PREFIX)
  ) {
    throw new Error('API base URL must be an HTTP(S) server origin, optionally ending in /api/v1.')
  }

  return `${url.origin}${API_PREFIX}`
}

export function buildApiUrl(
  baseUrl: string,
  endpoint: string,
  query?: Record<string, string | number | boolean | null | undefined>,
): URL {
  // Public contract paths contain names, UUIDs and hyphens. Reject absolute
  // URLs, traversal and embedded query strings; use query for parameters.
  const path = endpoint.replace(/^\/?api\/v1\//, '').replace(/^\//, '')
  if (!/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(path) || /^api\/v1(?:\/|$)/.test(path)) {
    throw new Error('Use a public API path such as /tags or /api/v1/tags; pass query parameters separately.')
  }

  const url = new URL(`${normalizeBaseUrl(baseUrl)}/${path}`)
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  return url
}
