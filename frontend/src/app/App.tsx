import { useEffect } from 'react'
import AuthPage from '../features/auth/AuthPage.tsx'
import { navigate, usePath } from '../features/auth/navigation.ts'
import { useSession } from '../features/auth/use-session.ts'
import type { AuthService } from '../features/auth/use-session.ts'
import DashboardPage from '../pages/dashboard/DashboardPage.tsx'
import StartPage from '../pages/start/StartPage.tsx'
import StudioPage from '../features/studio/StudioPage.tsx'
import { resolveRoute } from './routes.ts'

export default function App({ auth }: { auth: AuthService }) {
  const session = useSession(auth)
  const path = usePath()
  const route = resolveRoute(path, session?.user.role ?? null)
  useEffect(() => {
    if (route.redirect) navigate(route.redirect, true)
  }, [route.redirect])

  const logout = () => { auth.logout(); navigate('/login', true) }
  if (session && route.page === 'studio') return <StudioPage key={session.user.id} client={auth.apiClient} onLogout={logout} />
  if (session && route.page === 'dashboard') return <DashboardPage session={session} onLogout={logout} />
  if (route.page === 'login' || route.page === 'register') return <AuthPage key={route.page} mode={route.page} auth={auth} />
  if (route.page === 'not-found') return <main className="dashboard"><p className="brand">AlgoBloom</p><h1>Không tìm thấy trang</h1><p><a href={session ? session.user.role === 'TEACHER' ? '#/teacher' : '#/student' : '#/'}>Về trang chính</a></p></main>
  return <StartPage />
}
