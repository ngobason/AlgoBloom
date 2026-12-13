import type { UserRole } from '../features/auth/types.ts'
import { isUuid } from '../features/workspace/validation.ts'

type Page = 'start' | 'login' | 'register' | 'dashboard' | 'studio' | 'catalog' | 'not-found' | 'invalid-problem'
type Route = ({ page: Page } | { page: 'workspace'; problemId: string }) & { redirect?: string }
export function resolveRoute(path: string, role: UserRole | null): Route {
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
  if (role === 'STUDENT' && path === '/student/problems') return { page: 'catalog' }
  if (role === 'STUDENT' && (path === '/student/workspace' || path.startsWith('/student/workspace/'))) {
    const problemId = path.slice('/student/workspace/'.length)
    return isUuid(problemId) ? { page: 'workspace', problemId } : { page: 'invalid-problem' }
  }
  if (['/', '/login', '/register'].includes(path) ||
    (role === 'STUDENT' && (path === '/teacher' || path.startsWith('/teacher/'))) ||
    (role === 'TEACHER' && (path === '/student' || path.startsWith('/student/')))) {
    return { page: 'dashboard', redirect: home }
  }
  return { page: 'not-found' }
}
