import { useState } from 'react'
import type { FormEvent } from 'react'
import { navigate } from '../auth/navigation.ts'
import { isUuid } from './validation.ts'

export default function OpenProblemForm() {
  const [problemId, setProblemId] = useState('')
  const [error, setError] = useState('')

  function open(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const id = problemId.trim()
    if (!isUuid(id)) { setError('Vui lòng nhập mã đề bài UUID hợp lệ.'); return }
    navigate(`/student/workspace/${id}`)
  }

  return <form onSubmit={open} noValidate className="open-problem-form">
    <div className="field">
      <label htmlFor="workspace-problem-id">Mã đề bài (UUID)</label>
      <input id="workspace-problem-id" value={problemId} required autoComplete="off" spellCheck={false}
        onChange={(event) => { setProblemId(event.target.value); setError('') }}
        aria-invalid={Boolean(error)} aria-describedby={error ? 'open-problem-error' : 'open-problem-help'} />
      {error ? <p id="open-problem-error" className="field-error" role="alert">{error}</p>
        : <p id="open-problem-help" className="field-help">Nhập mã đề do giáo viên cung cấp.</p>}
    </div>
    <button type="submit" className="primary-button">Mở đề bài</button>
  </form>
}
