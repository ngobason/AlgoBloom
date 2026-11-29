import type { UserRole } from '../features/auth/types.ts'

type Page = 'start' | 'login' | 'register' | 'dashboard' | 'studio' | 'not-found'
export function resolveRoute(path: string, role: UserRole | null): { page: Page; redirect?: string } {
  const protectedPath = path === '/teacher' || path.startsWith('/teacher/') || path === '/student' || path.startsWith('/student/')
  if (!role) {
    if (protectedPath) return { page: 'login', redirect: '/login' }
    if (path === '/') return { page: 'start' }
    if (path === '/login' || path === '/register') return { page: path.slice(1) as 'login' | 'register' }
    return { page: 'not-found' }
  }
  const home = role === 'TEACHER' ? '/teacher' : '/student'
  if (path === home) return { page: 'dashboard' }
  if (role === 'TEACHER' && path === '/teacher/studio') return { page: 'studio' }
  if (['/', '/login', '/register'].includes(path) ||
    (role === 'STUDENT' && (path === '/teacher' || path.startsWith('/teacher/'))) ||
    (role === 'TEACHER' && (path === '/student' || path.startsWith('/student/')))) {
    return { page: 'dashboard', redirect: home }
  }
  return { page: 'not-found' }
}
