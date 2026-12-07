import { useId, useSyncExternalStore } from 'react'
import { bigOBlockMessages } from './big-o-analysis.ts'
import type { WorkspaceSubmitStore } from './workspace-submit-store.ts'
import type { SubmissionTrackingState } from './submission-tracker.ts'
import type { SubmissionStatus } from './types.ts'

const verdicts: Record<SubmissionStatus, string> = { PENDING: 'Đang chờ', RUNNING: 'Đang chấm', AC: 'Chấp nhận', WA: 'Sai kết quả',
  TLE: 'Quá thời gian', MLE: 'Quá bộ nhớ', RE: 'Lỗi khi chạy', CE: 'Lỗi biên dịch', IE: 'Lỗi hệ thống chấm' }
function message(state: SubmissionTrackingState) {
  if (state.phase === 'completed') return 'Đã nhận kết quả chấm bài.'
  if (state.phase === 'failed') return 'Tác vụ chấm thất bại.'
  if (state.phase === 'timeout') return 'Hết thời gian theo dõi, chưa kết luận bài chấm thất bại.'
  if (state.phase === 'cancelled') return 'Đã dừng theo dõi.'
  if (state.phase === 'error') {
    if (state.httpStatus === 401) return 'Phiên đăng nhập không còn hợp lệ. Vui lòng đăng nhập lại.'
    if (state.httpStatus === 403) return 'Bạn không có quyền xem kết quả bài nộp này.'
    if (state.httpStatus === 404) return 'Không tìm thấy tác vụ hoặc bài nộp để theo dõi.'
    if (state.reason === 'invalid-response') return 'Không thể cập nhật kết quả: dữ liệu phản hồi không hợp lệ.'
    if (state.canResume) return 'Đã dừng theo dõi do lỗi tạm thời, chưa kết luận bài chấm thất bại.'
    return 'Không thể cập nhật kết quả. Chưa kết luận bài chấm thất bại.'
  }
  if (state.phase === 'fetching-result') return 'Đã xử lý tác vụ chấm, đang chờ kết quả bài nộp cuối cùng.'
  return state.job?.status === 'RUNNING' ? 'Đang chấm bài.' : 'Đang chờ chấm.'
}

export default function SubmissionResultPanel({ store, problemId }: { store: WorkspaceSubmitStore; problemId: string }) {
  const id = useId()
  const { tracking, state: submitState } = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  if (!tracking || tracking.phase === 'idle' || tracking.problemId !== problemId) return null
  const result = tracking.phase === 'completed' ? tracking.submission : undefined
  const blockReason = result ? store.getAnalysisBlockReason() : undefined
  return <section className="workspace-panel submission-result-panel" aria-labelledby={`${id}-title`} data-phase={tracking.phase}>
    <h2 id={`${id}-title`}>Kết quả chấm bài</h2>
    <p role="status">{message(tracking)}</p>
    {tracking.phase === 'fetching-result' && <p>{bigOBlockMessages['not-final']}</p>}
    {tracking.retryInMs !== undefined && <p>Đang chờ thử cập nhật lại kết quả.</p>}
    {tracking.canResume && <button type="button" className="secondary-button" onClick={() => store.resumeTracking()}>Tiếp tục theo dõi</button>}
    {tracking.accepted && submitState.phase !== 'accepted' && <dl className="job-details">
      <dt>Submission ID</dt><dd>{tracking.accepted.submission_id}</dd><dt>Job ID</dt><dd>{tracking.accepted.job_id}</dd>
    </dl>}
    {result && <>
      <button type="button" className="secondary-button" disabled={blockReason !== undefined && blockReason !== 'busy'}
        aria-disabled={blockReason === 'busy' || undefined} onClick={() => { void store.analyze() }}>Phân tích Big-O</button>
      {blockReason && blockReason !== 'busy' && <p>{bigOBlockMessages[blockReason]}</p>}
      <p className="submission-verdict">Kết quả: <strong>{result.status} — {verdicts[result.status]}</strong></p>
      <p>Điểm: <strong>{result.score}</strong></p>
      {result.max_time_ms != null && <p>Thời gian tối đa: {result.max_time_ms} ms</p>}
      {result.max_memory_kb != null && <p>Bộ nhớ tối đa: {result.max_memory_kb} KB</p>}
      {result.subtask_timings.length === 0 ? <p>Chưa có dữ liệu thời gian theo từng tầng.</p> : <div className="table-scroll"><table className="submission-timings">
        <caption>Kết quả theo từng tầng</caption>
        <thead><tr><th scope="col">Tầng</th><th scope="col">N tối đa</th><th scope="col">Kết quả</th><th scope="col">Thời gian (ms)</th><th scope="col">Bộ nhớ (KB)</th><th scope="col">Số test đạt</th></tr></thead>
        <tbody>{result.subtask_timings.map((timing, index) => <tr key={index} className={timing.status === 'TLE' ? 'subtask-tle' : undefined}>
          <th scope="row">{timing.tier}</th><td>{timing.max_n}</td><td>{timing.status} — {verdicts[timing.status]}</td>
          <td>{timing.time_ms}</td><td>{timing.memory_kb}</td><td>{timing.passed_cases}/{timing.total_cases}</td>
        </tr>)}</tbody>
      </table></div>}
    </>}
  </section>
}
