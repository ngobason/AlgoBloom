import { useEffect, useRef, useState } from 'react'
import { studioErrorMessage } from './api.ts'
import type { createStudioApi } from './api.ts'
import { isStudentId } from './form.ts'
import type { LoadState, StudentWeakness } from './types.ts'

export default function WeaknessPanel({ studentId, api }: { studentId: string; api: ReturnType<typeof createStudioApi> }) {
  const [state, setState] = useState<LoadState<StudentWeakness>>({ status: 'idle' })
  const controller = useRef<AbortController | null>(null)
  const pending = useRef(false)
  useEffect(() => () => controller.current?.abort(), [])

  async function load() {
    if (pending.current) return
    if (!isStudentId(studentId)) {
      setState({ status: 'error', message: 'Nhập UUID học sinh hợp lệ trước khi xem điểm yếu.' })
      return
    }
    const request = new AbortController()
    controller.current = request
    pending.current = true
    setState({ status: 'loading' })
    try {
      const data = await api.getStudentWeaknesses(studentId, request.signal)
      if (!request.signal.aborted) setState({ status: 'success', data })
    } catch (error) {
      if (!request.signal.aborted) setState({ status: 'error', message: studioErrorMessage(error) })
    } finally { pending.current = false }
  }

  return <section className="studio-panel" aria-labelledby="weakness-title">
    <h2 id="weakness-title">Điểm yếu học sinh</h2>
    <p className="muted">Tùy chọn. Nhập UUID học sinh ở form rồi yêu cầu xem hồ sơ.</p>
    <button type="button" className="secondary-button" disabled={state.status === 'loading'} onClick={() => { void load() }}>
      {state.status === 'loading' ? 'Đang tải hồ sơ…' : state.status === 'error' ? 'Thử lại hồ sơ' : 'Xem điểm yếu'}
    </button>
    {state.status === 'idle' && <p className="muted">Chưa yêu cầu hồ sơ học sinh.</p>}
    {state.status === 'loading' && <p role="status">Đang tải điểm yếu học sinh…</p>}
    {state.status === 'error' && <p role="alert" className="form-error">{state.message}</p>}
    {state.status === 'success' && <>
      <p className="uuid-value">Học sinh: {state.data.student_id}</p>
      <p>Độ khó gợi ý: <strong>{state.data.recommended_difficulty}</strong></p>
      <p className="field-help">Thời điểm tổng hợp: <time dateTime={state.data.computed_at}>{state.data.computed_at}</time></p>
      {state.data.weak_tags.length === 0 ? <p>Chưa có dữ liệu điểm yếu theo tag.</p> : <div className="table-scroll" role="region" aria-label="Thống kê điểm yếu" tabIndex={0}>
        <table className="weakness-table"><caption>Thống kê theo tag từ lịch sử nộp bài</caption>
          <thead><tr><th scope="col">Tag</th><th scope="col">Lượt nộp</th><th scope="col">AC</th><th scope="col">TLE</th><th scope="col">WA</th><th scope="col">mastery_score (0–1)</th></tr></thead>
          <tbody>{state.data.weak_tags.map((tag) => <tr key={tag.tag_slug}><th scope="row">{tag.tag_name}<small>{tag.tag_slug}</small></th><td>{tag.attempt_count}</td><td>{tag.ac_count}</td><td>{tag.tle_count}</td><td>{tag.wa_count}</td><td>{tag.mastery_score}</td></tr>)}</tbody>
        </table>
      </div>}
    </>}
  </section>
}
