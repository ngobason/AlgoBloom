import { InvalidAuthResponseError, isAuthResponse } from './types.ts'
import type { Session } from './types.ts'
import { normalizeBaseUrl } from '../../lib/api/url.ts'

export function sessionStorageKeys(baseUrl: string) {
  const scope = normalizeBaseUrl(baseUrl)
  return {
    sessionKey: `algobloom.auth.session:${scope}`,
    expiryKey: `algobloom.auth.expires-at:${scope}`,
  }
}
export type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserStorage(): SessionStorage | undefined {
  try {
    return globalThis.sessionStorage
  } catch {
    return undefined
  }
}

export function createSessionStore(serverUrl: string, storage: SessionStorage | undefined = browserStorage()) {
  const baseUrl = normalizeBaseUrl(serverUrl)
  // Legacy keys lack a server identity. Never restore or migrate them.
  const { sessionKey, expiryKey } = sessionStorageKeys(baseUrl)
  let session: Session | null = null
  let expiresAt: number | null = null
  // Changes on login/logout, but not token rotation. Invalidates in-flight work.
  let generation = 0
  const listeners = new Set<() => void>()

  function removeStoredSession() {
    try {
      storage?.removeItem(sessionKey)
      storage?.removeItem(expiryKey)
    } catch { /* Memory remains authoritative. */ }
  }

  function validatedSession(value: unknown): Session {
    if (!isAuthResponse(value)) throw new InvalidAuthResponseError()
    // Persist only Contract fields; no password or decoded JWT claims.
    return Object.freeze({
      access_token: value.access_token,
      refresh_token: value.refresh_token,
      token_type: value.token_type,
      expires_in: value.expires_in,
      user: Object.freeze({
        id: value.user.id, email: value.user.email, full_name: value.user.full_name,
        role: value.user.role, created_at: value.user.created_at,
      }),
    })
  }

  try {
    const stored = storage?.getItem(sessionKey)
    if (stored) {
      session = validatedSession(JSON.parse(stored) as unknown)
      const savedExpiry = Number(storage?.getItem(expiryKey))
      // A scoped session without expiry metadata is revalidated via refresh now.
      expiresAt = Number.isFinite(savedExpiry) && savedExpiry > 0 ? savedExpiry : Date.now()
    }
  } catch {
    session = null
    expiresAt = null
    removeStoredSession()
  }

  function publish(next: Session | null) {
    session = next
    expiresAt = next ? Date.now() + next.expires_in * 1000 : null
    try {
      if (next) {
        storage?.setItem(sessionKey, JSON.stringify(next))
        storage?.setItem(expiryKey, String(expiresAt))
      }
      else removeStoredSession()
    } catch {
      // If persistence is unavailable, continue in memory and discard stale storage.
      removeStoredSession()
    }
    for (const listener of listeners) listener()
  }

  return {
    baseUrl,
    getSession: () => session,
    getExpiresAt: () => expiresAt,
    getGeneration: () => generation,
    setSession(value: unknown) {
      const next = validatedSession(value)
      generation++
      publish(next)
      return next
    },
    updateTokens(value: unknown, expected: Session) {
      const next = validatedSession(value)
      if (next.user.id !== expected.user.id) throw new InvalidAuthResponseError()
      if (session !== expected) return false
      publish(next)
      return true
    },
    logout() {
      generation++
      publish(null)
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

export type SessionStore = ReturnType<typeof createSessionStore>
