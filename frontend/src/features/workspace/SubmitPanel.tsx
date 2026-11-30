import { useEffect, useId, useSyncExternalStore } from 'react'
import type { AuthService } from '../auth/use-session.ts'
import type { EditorDraftStore } from './editor-draft.ts'
import type { SubmitState } from './submit-pipeline.ts'
import type { SyntaxDiagnostic } from './syntax-gate/types.ts'
import type { SubmitPipelineFactory, WorkspaceSubmitStore } from './workspace-submit-store.ts'

function message(state: SubmitState): string {
  switch (state.phase) {
    case 'idle': return 'Nhập mã nguồn rồi chọn Nộp bài.'
    case 'validating': return 'Đang kiểm tra cú pháp.'
    case 'formatting': return 'Đang định dạng mã nguồn.'
    case 'submitting': return 'Đang gửi bài.'
    case 'accepted': return 'Bài nộp đã được tiếp nhận.'
    case 'blocked':
      switch (state.reason) {
        case 'syntax-error': return 'Có lỗi cú pháp, cần sửa trước khi nộp.'
        case 'syntax-unavailable': return 'Không thể kiểm tra cú pháp, chưa thể nộp bài. Vui lòng thử lại.'
        case 'invalid-input': return state.stage === 'formatted'
          ? 'Mã sau định dạng không đáp ứng giới hạn 1–65.536 ký tự. Hãy kiểm tra, rút gọn mã rồi thử lại.'
          : 'Vui lòng chọn ngôn ngữ hợp lệ và nhập mã nguồn từ 1 đến 65.536 ký tự.'
        case 'unauthenticated': case 'session-changed': return 'Phiên đăng nhập đã thay đổi. Vui lòng đăng nhập lại trước khi nộp.'
        case 'snapshot-changed': return 'Đã dừng lượt nộp trước vì mã nguồn, ngôn ngữ hoặc đề bài đã thay đổi.'
        case 'busy': return 'Bài nộp đang được xử lý.'
        default: return 'Đã dừng nộp bài.'
      }
    case 'error':
      if (state.reason === 'formatter') return 'Không thể định dạng mã nguồn. Hãy kiểm tra mã và thử lại.'
      if (state.outcomeUnknown) return 'Chưa thể xác nhận kết quả gửi bài.'
      switch (state.status) {
        case 401: return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
        case 403: return 'Bạn không có quyền nộp bài này.'
        case 404: return 'Không tìm thấy đề bài. Vui lòng kiểm tra lại đề.'
        case 400: case 422: return 'Bài nộp chưa hợp lệ. Hãy kiểm tra mã nguồn và thử lại.'
        case 429: return 'Bạn đang nộp quá nhanh. Vui lòng chờ một lát rồi thử lại.'
        default: return 'Không thể gửi bài. Vui lòng thử lại sau.'
      }
  }
}

function diagnosticMessage(diagnostic: SyntaxDiagnostic) {
  if (diagnostic.message === 'Syntax error.') return 'Lỗi cú pháp.'
  if (diagnostic.message.startsWith('Missing token: ')) return `Thiếu ký hiệu ${diagnostic.message.slice('Missing token: '.length)}.`
  return diagnostic.message
}

export default function SubmitPanel({ auth, draft, store, canSubmit, createPipeline }: {
  auth: AuthService
  draft: EditorDraftStore
  store: WorkspaceSubmitStore
  canSubmit: boolean
  createPipeline?: SubmitPipelineFactory
}) {
  const id = useId()
  const session = useSyncExternalStore(auth.store.subscribe, auth.store.getSession, () => null)
  const generation = auth.store.getGeneration()
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  useEffect(() => {
    if (session?.user.role !== 'STUDENT') return
    return store.connect(auth, draft, createPipeline)
  }, [auth, draft, store, createPipeline, session?.user.role, session?.user.id, generation])
  if (session?.user.role !== 'STUDENT') return null
  const { state, uncertain, riskConfirmed } = view
  const busy = ['validating', 'formatting', 'submitting'].includes(state.phase)
  const errors = state.phase === 'blocked' && state.reason === 'syntax-error' ? state.diagnostics ?? [] : []
  const failed = state.phase === 'error' || state.phase === 'blocked'
  return <section className="workspace-panel submit-panel" aria-labelledby={`${id}-title`} aria-busy={busy} data-phase={state.phase}>
    <h2 id={`${id}-title`}>Nộp bài</h2>
    <p role={failed ? 'alert' : 'status'} className={failed ? 'form-error' : undefined}>{message(state)}</p>
    {errors.length > 0 && <div className="submit-diagnostics">
      <p>Phát hiện {errors.length} lỗi cú pháp:</p>
      <ul>{errors.slice(0, 10).map((diagnostic, index) => <li key={index}>
        Dòng {diagnostic.range.start.line}, cột {diagnostic.range.start.column}: {diagnosticMessage(diagnostic)}
      </li>)}</ul>
      {errors.length > 10 && <p>Chỉ hiển thị 10 lỗi đầu tiên.</p>}
    </div>}
    {state.phase === 'accepted' && <dl className="job-details">
      <dt>Submission ID</dt><dd>{state.submission.submission_id}</dd>
      <dt>Job ID</dt><dd>{state.submission.job_id}</dd>
    </dl>}
    {uncertain && <div className="submit-uncertain" role="alert">
      <p>Chưa xác định được máy chủ đã tiếp nhận bài hay chưa. Nộp lại có thể tạo bài trùng.</p>
      {state.phase === 'accepted' && <p>Thông tin tiếp nhận bên trên chỉ áp dụng cho lượt nộp mới; kết quả lượt gửi trước vẫn chưa xác định.</p>}
      <p>Mã đề của lượt gửi trước: <span className="uuid-value">{uncertain.problemId}</span></p>
      <label className="submit-risk-confirm"><input type="checkbox" checked={riskConfirmed} disabled={busy}
        onChange={(event) => store.confirmRisk(event.target.checked)} />
        Tôi hiểu nguy cơ nộp trùng và muốn nộp lại.
      </label>
    </div>}
    <button type="button" className="primary-button" disabled={!view.ready || !canSubmit || busy || state.phase === 'accepted' || (!!uncertain && !riskConfirmed)}
      onClick={() => { void store.submit() }}>Nộp bài</button>
  </section>
}
