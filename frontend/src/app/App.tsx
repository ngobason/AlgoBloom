import { useEffect, useState } from 'react'
import AuthPage from '../features/auth/AuthPage.tsx'
import type { LogoutOutcome } from '../features/auth/auth-client.ts'
import { navigate, usePath } from '../features/auth/navigation.ts'
import { useSession } from '../features/auth/use-session.ts'
import type { AuthService } from '../features/auth/use-session.ts'
import DashboardPage from '../pages/dashboard/DashboardPage.tsx'
import StartPage from '../pages/start/StartPage.tsx'
import StudioPage from '../features/studio/StudioPage.tsx'
import WorkspacePage from '../features/workspace/WorkspacePage.tsx'
import CatalogPage from '../features/catalog/CatalogPage.tsx'
import AccountHeader from './AccountHeader.tsx'
import type { EditorLoader } from '../features/workspace/CodeEditor.tsx'
import { resolveRoute } from './routes.ts'

type LogoutNotice = { auth: AuthService; generation: number; status: 'pending' | LogoutOutcome }

export default function App({ auth, editorLoader }: { auth: AuthService; editorLoader?: EditorLoader }) {
  const session = useSession(auth)
  const [logoutNotice, setLogoutNotice] = useState<LogoutNotice>()
  const path = usePath()
  const route = resolveRoute(path, session?.user.role ?? null)
  useEffect(() => {
    if (route.redirect) navigate(route.redirect, true)
  }, [route.redirect])

  function logout() {
    const revocation = auth.logout()
    const notice: LogoutNotice = { auth, generation: auth.store.getGeneration(), status: 'pending' }
    setLogoutNotice(notice)
    navigate('/login', true)
    void revocation.then((status) => setLogoutNotice((current) => current === notice ? { ...notice, status } : current))
  }
  if (session && route.page === 'catalog') return <CatalogPage auth={auth} onLogout={logout} />
  if (session && route.page === 'workspace') return <WorkspacePage key={`${session.user.id}:${auth.store.getGeneration()}`} auth={auth} problemId={route.problemId} onLogout={logout} editorLoader={editorLoader} />
  if (session && route.page === 'invalid-problem') return <main className="dashboard"><AccountHeader role={session.user.role} workspace onLogout={logout} /><h1>Mã đề bài không hợp lệ</h1><p>Vui lòng mở đề bằng mã UUID hợp lệ.</p><a href="#/student">Về tổng quan học sinh</a></main>
  if (session && route.page === 'studio') return <StudioPage key={session.user.id} auth={auth} onLogout={logout} />
  if (session && route.page === 'dashboard') return <DashboardPage session={session} onLogout={logout} />
  if (route.page === 'login' || route.page === 'register') {
    const logoutStatus = logoutNotice?.auth === auth && logoutNotice.generation === auth.store.getGeneration()
      ? logoutNotice.status : undefined
    return <AuthPage key={route.page} mode={route.page} auth={auth} logoutStatus={logoutStatus} />
  }
  if (route.page === 'not-found') return <main className="dashboard"><p className="brand">AlgoBloom</p><h1>Không tìm thấy trang</h1><p><a href={session ? session.user.role === 'TEACHER' ? '#/teacher' : '#/student' : '#/'}>Về trang chính</a></p></main>
  return <StartPage />
}
