import { SessionChangedError } from '../auth/auth-client.ts'
import type { SessionStore } from '../auth/session.ts'
import { normalizeBaseUrl } from '../../lib/api/url.ts'
import type { createWorkspaceApi } from './api.ts'
import type { ConditionalGetOptions, ConditionalResponse, ProblemDetail, SubmissionDetail } from './types.ts'
import { isProblemDetail, isSubmissionDetail, isUuid, WorkspaceValidationError } from './validation.ts'

type Resource = ProblemDetail | SubmissionDetail
type Entry = { data: Resource; etag: string | null }

/** HTTP status stays observable; a resolved 304 contains the cached resource. */
export interface CachedResourceResponse<T> {
  status: 200 | 304
  data: T
  headers: Headers
  etag: string | null
  fromCache: boolean
}

export class ResourceCacheError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ResourceCacheError'
  }
}

/** Bind one instance to the same server and SessionStore as its injected API.
 * All reads revalidate; no persistence or freshness timer. Recreate on server change.
 * Caller-owned resources are cloned so edits cannot corrupt validated cache data.
 */
export function createWorkspaceResourceCache(options: {
  baseUrl: string
  store: SessionStore
  api: Pick<ReturnType<typeof createWorkspaceApi>, 'getProblem' | 'getSubmission'>
}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl)
  const { store, api } = options
  const entries = new Map<string, Entry>()
  const latest = new Map<string, number>()
  const invalidations = new Map<string, number>()
  const pending = new Set<AbortController>()
  let sequence = 0
  let epoch = 0
  let disposed = false

  function sessionScope() {
    const session = store.getSession()
    return session ? JSON.stringify([session.user.id, session.user.role, store.getGeneration()]) : null
  }

  let scope = sessionScope()
  function invalidate(reason: Error) {
    epoch++
    entries.clear()
    latest.clear()
    invalidations.clear()
    for (const controller of pending) controller.abort(reason)
    pending.clear()
  }

  const unsubscribe = store.subscribe(() => {
    const nextScope = sessionScope()
    if (nextScope !== scope) {
      scope = nextScope
      invalidate(new SessionChangedError())
    }
  })

  function resourceKey(kind: 'problem' | 'submission', id: string, requestedScope: string) {
    return JSON.stringify([baseUrl, requestedScope, kind, id.toLowerCase()])
  }

  async function read<T extends Resource>(
    kind: 'problem' | 'submission', id: string,
    load: (id: string, signal?: AbortSignal, options?: ConditionalGetOptions) => Promise<ConditionalResponse<T>>,
    valid: (value: unknown) => value is T, signal?: AbortSignal,
  ): Promise<CachedResourceResponse<T>> {
    if (disposed) throw new ResourceCacheError('Resource cache has been disposed.')
    signal?.throwIfAborted()
    if (!isUuid(id)) throw new WorkspaceValidationError('Invalid resource ID: expected a UUID.')
    const requestedScope = sessionScope()
    if (requestedScope === null) throw new SessionChangedError()
    const requestedEpoch = epoch
    const key = resourceKey(kind, id, requestedScope)
    const invalidation = invalidations.get(key) ?? 0
    const requestNumber = ++sequence
    latest.set(key, requestNumber)
    const cached = entries.get(key)
    const controller = new AbortController()
    const abort = () => controller.abort(signal?.reason)
    signal?.addEventListener('abort', abort, { once: true })
    pending.add(controller)

    function assertCurrent() {
      signal?.throwIfAborted()
      controller.signal.throwIfAborted()
      if (disposed || epoch !== requestedEpoch || sessionScope() !== requestedScope) throw new SessionChangedError()
      if ((invalidations.get(key) ?? 0) !== invalidation) throw new ResourceCacheError('Resource was invalidated while the request was in progress.')
    }

    try {
      assertCurrent()
      let response = await load(id, controller.signal, cached?.etag == null ? undefined : { ifNoneMatch: cached.etag })
      assertCurrent()
      if (response.status === 304 && cached && valid(cached.data)) {
        return { status: 304, data: structuredClone(cached.data), headers: response.headers, etag: cached.etag, fromCache: true }
      }
      if (response.status === 304) {
        // A cacheless 304 cannot supply a resource. Retry unconditionally once.
        response = await load(id, controller.signal)
        assertCurrent()
        if (response.status === 304) throw new ResourceCacheError('Received HTTP 304 without cached resource data after one unconditional retry.')
      }
      if (!valid(response.data) || response.data.id.toLowerCase() !== id.toLowerCase()) {
        throw new WorkspaceValidationError('Resource response does not match the expected Contract schema and ID.')
      }
      const etag = response.headers.get('ETag')
      // Older overlapping reads may finish, but cannot overwrite a later read's entry.
      if (latest.get(key) === requestNumber) entries.set(key, { data: structuredClone(response.data), etag })
      return { status: 200, data: structuredClone(response.data), headers: response.headers, etag, fromCache: false }
    } finally {
      pending.delete(controller)
      signal?.removeEventListener('abort', abort)
    }
  }

  return {
    getProblem: (id: string, signal?: AbortSignal) => read('problem', id, api.getProblem, isProblemDetail, signal),
    getSubmission: (id: string, signal?: AbortSignal) => read('submission', id, api.getSubmission, isSubmissionDetail, signal),
    invalidateProblem(id: string) {
      if (disposed) throw new ResourceCacheError('Resource cache has been disposed.')
      if (!isUuid(id)) throw new WorkspaceValidationError('Invalid resource ID: expected a UUID.')
      const currentScope = sessionScope()
      if (currentScope === null) return
      const key = resourceKey('problem', id, currentScope)
      entries.delete(key)
      latest.delete(key)
      // In-flight reads may still hold a pre-invalidation snapshot for a 304.
      invalidations.set(key, (invalidations.get(key) ?? 0) + 1)
    },
    clear() { invalidate(new ResourceCacheError('Resource cache was cleared.')) },
    dispose() {
      if (disposed) return
      disposed = true
      unsubscribe()
      invalidate(new ResourceCacheError('Resource cache has been disposed.'))
    },
  }
}
