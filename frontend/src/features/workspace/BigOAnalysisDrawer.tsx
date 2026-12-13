import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react'
import type { WorkspaceSubmitStore } from './workspace-submit-store.ts'
import type { BigOAnalysisState } from './big-o-analysis.ts'
import { bigOBlockMessages } from './big-o-analysis.ts'
import type { BigOAnalysisResponse } from './types.ts'

function GuidingQuestions({ result }: { result: BigOAnalysisResponse }) {
  const [disclosure, setDisclosure] = useState({ result, count: 1 })
  // Each successful analysis owns a new result object; ordinary store updates
  // retain it. Closing/loading unmounts this local presentation state.
  if (disclosure.result !== result) setDisclosure({ result, count: 1 })
  const questions = result.guiding_questions.slice(0, 4)
  const count = Math.min(disclosure.result === result ? disclosure.count : 1, questions.length)
  const progressId = useId()
  return <section className="big-o-hints">
    <h3>Câu hỏi định hướng</h3>
    {questions.length > 0 && <ol>{questions.slice(0, count).map((question, index) => <li key={index}>{question}</li>)}</ol>}
    <div className="big-o-hint-controls">
      <p id={progressId} role="status">{count}/{questions.length} gợi ý</p>
      {questions.length === 0 && <p>Chưa có câu hỏi định hướng.</p>}
      {questions.length > 1 && <button type="button" className="secondary-button" aria-describedby={progressId}
        disabled={count === questions.length}
        onClick={() => setDisclosure((current) => ({ ...current, count: Math.min(current.count + 1, questions.length) }))}>Gợi ý tiếp</button>}
    </div>
  </section>
}

function errorText(state: Extract<BigOAnalysisState, { phase: 'error' }>) {
  if (state.reason === 'invalid-response') return 'Không thể hiển thị phân tích vì dữ liệu phản hồi không hợp lệ.'
  if (state.status === 422) return state.apiError?.message ?? 'Yêu cầu phân tích chưa đáp ứng điều kiện của máy chủ.'
  if (state.status === 401) return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
  if (state.status === 403) return 'Bạn không có quyền phân tích bài nộp này.'
  if (state.status === 404) return 'Không tìm thấy bài nộp.'
  if (state.status === 429) return 'Có quá nhiều yêu cầu. Vui lòng chờ trước khi thử lại.'
  return 'Không thể phân tích lúc này. Kiểm tra kết nối và thử lại khi phù hợp.'
}

export default function BigOAnalysisDrawer({ store }: { store: WorkspaceSubmitStore }) {
  const view = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot)
  const dialog = useRef<HTMLDialogElement>(null)
  const close = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    if (!view.analysisOpen) return
    const element = dialog.current
    const previous = document.activeElement
    element?.showModal()
    close.current?.focus()
    return () => { element?.close(); if (previous instanceof HTMLElement && previous.isConnected) previous.focus() }
  }, [view.analysisOpen])
  if (!view.analysisOpen) return null
  const state = view.analysis
  return <dialog ref={dialog} className="big-o-drawer" aria-labelledby={`${id}-title`} onCancel={(event) => { event.preventDefault(); store.closeAnalysis() }}>
    <header><h2 id={`${id}-title`}>Phân tích Big-O &amp; Gợi ý</h2><button ref={close} type="button" className="secondary-button" onClick={() => store.closeAnalysis()}>Đóng phân tích</button></header>
    {state?.phase === 'loading' && <p role="status">{bigOBlockMessages.busy}</p>}
    {state?.phase === 'success' && <>
      {state.data.cached === true && <p className="cached-label">Cached</p>}
      <dl><dt>Độ phức tạp phát hiện</dt><dd>{state.data.detected_complexity}</dd><dt>Độ phức tạp mục tiêu</dt><dd>{state.data.target_complexity}</dd></dl>
      <h3>Điểm nghẽn</h3><p>{state.data.bottleneck_summary}</p>
      <h3>Gợi ý gợi mở</h3><p>{state.data.socratic_hint}</p>
      <GuidingQuestions result={state.data} />
    </>}
    {state?.phase === 'error' && <>
      <p role="alert">{errorText(state)}</p>
      {state.status === 422 && state.apiError && <ul>{state.apiError.details.map((detail, index) => <li key={index}>{detail.field}: {detail.reason}</li>)}</ul>}
      {state.status !== 401 && state.status !== 403 && state.status !== 404 && <button type="button" className="secondary-button" onClick={() => { void store.analyze() }}>Thử phân tích lại</button>}
    </>}
    {state?.phase === 'blocked' && <p role="alert">{bigOBlockMessages[state.reason]}</p>}
  </dialog>
}
