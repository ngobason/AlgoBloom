import type { GenerationState } from './generation.ts'
import { canResumeGeneration } from './generation.ts'

export default function GenerationPanel({ state, onStop, onResume, onOpenProblem }: {
  state: GenerationState; onStop: () => void; onResume: () => void; onOpenProblem?: () => void
}) {
  const job = state.job
  const code = job?.error_code
  // Job messages can contain paths, source fragments or credentials; don't echo them.
  const safeCode = code && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : undefined
  const verified = job?.result?.verified
  const tiers = job?.result?.tiers_passed
  return <section className="studio-panel" aria-labelledby="generation-title" aria-busy={state.phase === 'submitting' || state.phase === 'tracking'}>
    <h2 id="generation-title">Trạng thái tạo đề</h2>
    {state.phase === 'idle' && <p>Chưa có yêu cầu tạo đề.</p>}
    {state.phase === 'submitting' && <p role="status">Đang gửi yêu cầu tạo đề…</p>}
    {state.accepted && <>
      <dl className="job-details"><dt>Job ID</dt><dd>{state.accepted.job_id}</dd><dt>Job.status</dt><dd>{job?.status ?? state.accepted.status}</dd></dl>
    </>}
    {state.phase === 'tracking' && <><p role="status">Đang theo dõi job…</p><button type="button" className="secondary-button" onClick={onStop}>Ngừng theo dõi</button></>}
    {state.phase === 'completed' && <>
      <p role="status" className="session-status">Job đã hoàn tất.</p>
      <dl className="job-details"><dt>resource_type</dt><dd>{job?.resource_type}</dd><dt>resource_id (ID đề bài)</dt><dd>{job?.resource_id}</dd></dl>
      {typeof verified === 'boolean' && <p>Kết quả xác minh từ job (verified): <strong>{String(verified)}</strong></p>}
      {typeof tiers === 'number' && Number.isSafeInteger(tiers) && tiers >= 0 && <p>Số tầng đạt (tiers_passed): {tiers}</p>}
      {verified !== true && <p className="muted">Chưa có xác minh thành công để mở đề bài.</p>}
      {onOpenProblem && <button type="button" className="secondary-button" onClick={onOpenProblem}>Mở đề bài</button>}
    </>}
    {(state.phase === 'failed' || state.phase === 'error') && <p role="alert" className="form-error">{state.message}</p>}
    {state.phase === 'failed' && safeCode && <p>Mã lỗi từ job: {safeCode}</p>}
    {state.phase === 'stopped' && <p role="status">{state.message}</p>}
    {canResumeGeneration(state) && <button type="button" className="secondary-button" onClick={onResume}>Tiếp tục theo dõi</button>}
  </section>
}
