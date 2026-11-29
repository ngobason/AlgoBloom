import { InvalidAuthResponseError, isAuthResponse } from './types.ts'
import type { Session } from './types.ts'

export const SESSION_STORAGE_KEY = 'algobloom.auth.session'
export const SESSION_EXPIRY_KEY = 'algobloom.auth.expires-at'
export type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function browserStorage(): SessionStorage | undefined {
  try {
    return globalThis.sessionStorage
  } catch {
    return undefined
  }
}

export function createSessionStore(storage: SessionStorage | undefined = browserStorage()) {
  let session: Session | null = null
  let expiresAt: number | null = null
  // Changes on login/logout, but not token rotation. Invalidates in-flight work.
  let generation = 0
  const listeners = new Set<() => void>()

  function removeStoredSession() {
    try {
      storage?.removeItem(SESSION_STORAGE_KEY)
      storage?.removeItem(SESSION_EXPIRY_KEY)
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
    const stored = storage?.getItem(SESSION_STORAGE_KEY)
    if (stored) {
      session = validatedSession(JSON.parse(stored) as unknown)
      const savedExpiry = Number(storage?.getItem(SESSION_EXPIRY_KEY))
      // Older sessions have no expiry metadata. Revalidate them via refresh now.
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
        storage?.setItem(SESSION_STORAGE_KEY, JSON.stringify(next))
        storage?.setItem(SESSION_EXPIRY_KEY, String(expiresAt))
      }
      else removeStoredSession()
    } catch {
      // If persistence is unavailable, continue in memory and discard stale storage.
      removeStoredSession()
    }
    for (const listener of listeners) listener()
  }

  return {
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
