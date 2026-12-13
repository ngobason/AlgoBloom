import type { Session } from '../../features/auth/types.ts'
import AccountHeader from '../../app/AccountHeader.tsx'
import OpenProblemForm from '../../features/workspace/OpenProblemForm.tsx'

export default function DashboardPage({ session, onLogout }: { session: Session; onLogout: () => void }) {
  const teacher = session.user.role === 'TEACHER'
  return (
    <main className="dashboard">
      <AccountHeader role={session.user.role} onLogout={onLogout} />
      <p role="status" className="session-status">Bạn đã đăng nhập.</p>
      <h1>{teacher ? 'Tổng quan giáo viên' : 'Tổng quan học sinh'}</h1>
      <p className="intro">Xin chào, {session.user.full_name}.</p>
      <dl className="session-details"><div><dt>Email</dt><dd>{session.user.email}</dd></div><div><dt>Vai trò</dt><dd>{teacher ? 'Giáo viên' : 'Học sinh'} ({session.user.role})</dd></div></dl>
      <section className="upcoming" aria-labelledby="upcoming-title">
        <p className="eyebrow">{teacher ? 'CHUẨN BỊ ĐỀ BÀI' : 'KHÔNG GIAN HỌC TẬP'}</p>
        <h2 id="upcoming-title">{teacher ? 'Tag-Combiner Studio' : 'Code Workspace'}</h2>
        <p>{teacher ? 'Chọn kỹ năng, cấu hình đề và tham khảo điểm yếu học sinh.' : 'Mở đề bài để xem nội dung, ví dụ và các tầng giới hạn.'}</p>
        {teacher && <a className="primary-button" href="#/teacher/studio">Mở Studio</a>}
        {!teacher && <>
          <a className="primary-button" href="#/student/problems">Danh sách đề bài</a>
          <OpenProblemForm />
        </>}
      </section>
    </main>
  )
}
