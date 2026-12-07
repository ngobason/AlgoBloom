import Markdown from 'react-markdown'
import type { ProblemDetail } from './types.ts'

const statusLabels = { DRAFT: 'Bản nháp', VERIFYING: 'Đang xác minh', PUBLISHED: 'Đã công bố', FAILED: 'Xác minh thất bại' }

function ProblemMarkdown({ children }: { children: string }) {
  return <div className="problem-markdown"><Markdown skipHtml disallowedElements={['img']}>{children}</Markdown></div>
}

export default function ProblemPanel({ data, loading, message, onReload, showMetadata = false }: {
  data?: ProblemDetail
  loading: boolean
  message?: string
  onReload: () => void
  showMetadata?: boolean
}) {
  return <section className="workspace-panel problem-panel" aria-label="Đề bài" aria-busy={loading}>
    <div className="problem-toolbar"><h2>Đề bài</h2>
      <button type="button" className="secondary-button" disabled={loading} onClick={onReload}>{message ? 'Thử lại' : 'Tải lại đề'}</button>
    </div>
    {loading && <p role="status">Đang tải đề bài…</p>}
    {message && <p role="alert" className="form-error">{message}</p>}
    {message && data && <p role="status" className="muted">Đang hiển thị nội dung đã tải trước đó; chưa cập nhật được đề bài.</p>}
    {data && <>
      <h3 className="problem-title">{data.title}</h3>
      <p className="problem-status">{statusLabels[data.status]}</p>
      <dl className="problem-details">
        <div><dt>Độ khó</dt><dd>{data.difficulty}</dd></div>
        <div><dt>Thời gian</dt><dd>{data.time_limit_ms} ms</dd></div>
        <div><dt>Bộ nhớ</dt><dd>{data.memory_limit_mb} MB</dd></div>
        <div><dt>Độ phức tạp mục tiêu</dt><dd>{data.target_complexity}</dd></div>
        {showMetadata && <>
          <div><dt>ID đề bài</dt><dd>{data.id}</dd></div>
          <div><dt>Slug</dt><dd>{data.slug}</dd></div>
          <div><dt>Người tạo</dt><dd>{data.created_by}</dd></div>
          <div><dt>Ngày tạo</dt><dd><time dateTime={data.created_at}>{data.created_at}</time></dd></div>
          <div><dt>Cập nhật</dt><dd><time dateTime={data.updated_at}>{data.updated_at}</time></dd></div>
        </>}
      </dl>
      {data.tags.length ? <ul className="problem-tags" aria-label="Nhãn thuật toán">{data.tags.map((tag) => <li key={tag.id}>{tag.name}</li>)}</ul> : <p className="muted">Chưa có nhãn thuật toán.</p>}
      <h4>Mô tả</h4><ProblemMarkdown>{data.statement_md}</ProblemMarkdown>
      <h4>Dữ liệu vào</h4><ProblemMarkdown>{data.input_format_md}</ProblemMarkdown>
      <h4>Dữ liệu ra</h4><ProblemMarkdown>{data.output_format_md}</ProblemMarkdown>
      <h4>Ràng buộc</h4><ProblemMarkdown>{data.constraints_md}</ProblemMarkdown>
      <h4>Ví dụ</h4>
      {data.sample_cases.length ? data.sample_cases.map((sample, index) => <section className="problem-sample" key={index} aria-label={`Ví dụ ${index + 1}`}>
        <h5>Ví dụ {index + 1}</h5>
        <p>Input</p><pre aria-label={`Input ví dụ ${index + 1}`}>{sample.input}</pre>
        <p>Output</p><pre aria-label={`Output ví dụ ${index + 1}`}>{sample.output}</pre>
        {sample.explanation !== undefined && <><p>Giải thích</p><ProblemMarkdown>{sample.explanation}</ProblemMarkdown></>}
      </section>) : <p className="muted">Chưa có ví dụ.</p>}
      <h4>Các tầng giới hạn</h4>
      {data.subtask_tiers.length ? <div className="table-scroll"><table className="problem-tiers">
        <caption>Giới hạn và điểm của từng tầng</caption>
        <thead><tr><th scope="col">Tầng</th><th scope="col">N tối đa</th><th scope="col">Điểm</th><th scope="col">Thời gian</th></tr></thead>
        <tbody>{data.subtask_tiers.map((tier, index) => <tr key={index}><th scope="row">{tier.tier}</th><td>{tier.max_n}</td><td>{tier.points}</td><td>{tier.time_limit_ms} ms</td></tr>)}</tbody>
      </table></div> : <p className="muted">Chưa có thông tin phân tầng.</p>}
    </>}
  </section>
}
