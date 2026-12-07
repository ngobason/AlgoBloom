import { useEffect, useSyncExternalStore } from 'react'
import type { createAuthSession } from './auth-client.ts'

export type AuthService = ReturnType<typeof createAuthSession>

export function useSession(auth: AuthService) {
  const session = useSyncExternalStore(auth.store.subscribe, auth.store.getSession, () => null)

  useEffect(() => {
    const expiresAt = auth.store.getExpiresAt()
    if (!session || expiresAt === null) return
    // Refresh only when the access lifetime expires. A failed refresh clears the
    // store and this subscription returns the UI to the unauthenticated flow.
    let active = true
    const schedule = () => {
      if (!active || auth.store.getSession() !== session) return
      const remaining = expiresAt - Date.now()
      if (remaining > 0) timer = window.setTimeout(schedule, Math.min(remaining, 2_147_483_647))
      else void auth.refreshToken().catch(() => { /* Store handles logout. */ })
    }
    let timer: number | undefined
    schedule()
    return () => { active = false; window.clearTimeout(timer) }
  }, [auth, session])

  return session
}
