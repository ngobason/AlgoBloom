import type { UserRole } from '../features/auth/types.ts'

export default function AccountHeader({ role, studio = false, workspace = false, catalog = false, onLogout }: { role: UserRole; studio?: boolean; workspace?: boolean; catalog?: boolean; onLogout: () => void }) {
  return <header className="dashboard-header">
    <p className="brand">AlgoBloom</p>
    <nav className="account-nav" aria-label="Điều hướng tài khoản">
      <a href={role === 'TEACHER' ? '#/teacher' : '#/student'} aria-current={!studio && !workspace && !catalog ? 'page' : undefined}>Tổng quan</a>
      {role === 'STUDENT' && <a href="#/student/problems" aria-current={catalog ? 'page' : undefined}>Danh sách đề bài</a>}
      {role === 'TEACHER' && <a href="#/teacher/studio" aria-current={studio ? 'page' : undefined}>Studio</a>}
      <button type="button" className="secondary-button" onClick={onLogout}>Đăng xuất</button>
    </nav>
  </header>
}
