import { useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import AccountHeader from '../../app/AccountHeader.tsx'
import type { AuthService } from '../auth/use-session.ts'
import ProblemPanel from '../workspace/ProblemPanel.tsx'
import { useProblem } from '../workspace/use-problem.ts'
import { createStudioApi, studioErrorMessage } from './api.ts'
import { validateStudioForm } from './form.ts'
import type { StudioErrors, StudioFields } from './form.ts'
import type { GenerateProblemRequest, LoadState, TagListResponse } from './types.ts'
import WeaknessPanel from './WeaknessPanel.tsx'
import GenerationPanel from './GenerationPanel.tsx'
import { getVerifiedProblemId } from './generation.ts'
import type { GenerationState } from './generation.ts'
import { useGeneration } from './use-generation.ts'

const numericFields = [
  { key: 'difficulty', label: 'Độ khó (difficulty) *', min: 800, max: 3500, help: 'Bắt buộc · số nguyên từ 800 đến 3500' },
  { key: 'time_limit_ms', label: 'Thời gian (time_limit_ms)', min: 500, max: 10000, help: 'Tùy chọn · 500–10000 ms · mặc định 2000' },
  { key: 'memory_limit_mb', label: 'Bộ nhớ (memory_limit_mb)', min: 64, max: 1024, help: 'Tùy chọn · 64–1024 MB · mặc định 256' },
] as const

function GeneratedProblemPreview({ auth, problemId }: { auth: AuthService; problemId: string }) {
  const problem = useProblem(auth, problemId)
  const container = useRef<HTMLDivElement>(null)
  useEffect(() => { container.current?.focus() }, [])

  return <div className="studio-problem-preview" ref={container} tabIndex={-1} role="group" aria-label="Xem đề đã tạo">
    <ProblemPanel data={problem.data} loading={problem.loading} message={problem.message} onReload={problem.reload} showMetadata />
  </div>
}

export default function StudioPage({ auth, onLogout }: { auth: AuthService; onLogout: () => void }) {
  const api = useMemo(() => createStudioApi(auth.apiClient), [auth])
  const [tags, setTags] = useState<LoadState<TagListResponse>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [fields, setFields] = useState<StudioFields>({ tags: [], difficulty: '', target_student_id: '', time_limit_ms: '2000', memory_limit_mb: '256' })
  const [errors, setErrors] = useState<StudioErrors>({})
  const [prepared, setPrepared] = useState<GenerateProblemRequest | null>(null)
  const { state: generation, tracker } = useGeneration(api)
  const [opened, setOpened] = useState<{ generation: GenerationState; sessionGeneration: number }>()
  const sessionGeneration = auth.store.getGeneration()
  const problemId = getVerifiedProblemId(generation)
  const previewOpen = opened?.generation === generation && opened.sessionGeneration === sessionGeneration
  const busy = generation.phase === 'submitting' || generation.phase === 'tracking'
  const currentValidation = validateStudioForm(fields, tags.status === 'success' ? tags.data.data.map((tag) => tag.slug) : [])

  useEffect(() => {
    const request = new AbortController()
    void api.getTags(request.signal).then(
      (data) => { if (!request.signal.aborted) setTags({ status: 'success', data }) },
      (error: unknown) => { if (!request.signal.aborted) setTags({ status: 'error', message: studioErrorMessage(error) }) },
    )
    return () => request.abort()
  }, [api, attempt])

  function update<K extends keyof StudioFields>(key: K, value: StudioFields[K]) {
    setFields((current) => ({ ...current, [key]: value }))
    setErrors((current) => ({ ...current, [key]: undefined }))
    setPrepared(null)
  }
  function prepare(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (tags.status !== 'success') return
    const result = validateStudioForm(fields, tags.data.data.map((tag) => tag.slug))
    setErrors(result.errors)
    setPrepared(result.request ?? null)
    const first = Object.keys(result.errors)[0]
    if (first) document.getElementById(`studio-${first}`)?.focus()
  }
  function reloadTags() { setTags({ status: 'loading' }); setPrepared(null); setAttempt((current) => current + 1) }
  function generate() {
    if (busy || tags.status !== 'success') return
    const validation = validateStudioForm(fields, tags.data.data.map((tag) => tag.slug))
    setErrors(validation.errors)
    if (validation.request) void tracker.start(validation.request)
  }

  return <main className="studio-page">
    <AccountHeader role="TEACHER" studio onLogout={onLogout} />
    <p className="eyebrow">PROBLEM STUDIO · GIÁO VIÊN</p>
    <h1>Tag-Combiner Studio</h1>
    <p className="intro">Kết hợp kỹ năng và cấu hình đề bài phù hợp với mục tiêu giảng dạy.</p>
    <div className="studio-layout">
      <section className="studio-panel" aria-labelledby="studio-form-title">
        <h2 id="studio-form-title">Cấu hình đề bài</h2>
        <form onSubmit={prepare} noValidate>
          <fieldset id="studio-tags" tabIndex={-1} aria-describedby={errors.tags ? 'studio-error-tags' : 'tags-help'}>
            <legend>Tag thuật toán (tags) *</legend>
            <p id="tags-help" className="field-help">Chọn 1–4 tag · Đã chọn {fields.tags.length}/4</p>
            {tags.status === 'loading' && <p role="status">Đang tải danh mục tag…</p>}
            {tags.status === 'error' && <div><p role="alert" className="form-error">{tags.message}</p><button type="button" className="secondary-button" onClick={reloadTags}>Thử lại danh mục</button></div>}
            {tags.status === 'success' && (tags.data.data.length === 0 ? <div><p>Danh mục tag đang trống.</p><button type="button" className="secondary-button" onClick={reloadTags}>Tải lại danh mục</button></div> : <div className="tag-options">
              {tags.data.data.map((tag) => <label key={tag.id} className={`tag-option${fields.tags.includes(tag.slug) ? ' is-selected' : ''}`}>
                <input type="checkbox" name="tags" value={tag.slug} checked={fields.tags.includes(tag.slug)}
                  disabled={fields.tags.length >= 4 && !fields.tags.includes(tag.slug)}
                  onChange={(event) => update('tags', event.target.checked ? [...fields.tags, tag.slug] : fields.tags.filter((slug) => slug !== tag.slug))} />
                <span>{tag.name}<small>{tag.slug}</small></span>
              </label>)}
            </div>)}
            {errors.tags && <p role="alert" className="field-error" id="studio-error-tags">{errors.tags}</p>}
          </fieldset>
          <div className="studio-fields">
            {numericFields.map(({ key, label, min, max, help }) => <div className="field" key={key}>
              <label htmlFor={`studio-${key}`}>{label}</label>
              <input id={`studio-${key}`} name={key} type="number" inputMode="numeric" step={1} min={min} max={max} required={key === 'difficulty'}
                value={fields[key]} onChange={(event) => update(key, event.target.value)} aria-invalid={Boolean(errors[key])}
                aria-describedby={`studio-help-${key}${errors[key] ? ` studio-error-${key}` : ''}`} />
              <p className="field-help" id={`studio-help-${key}`}>{help}</p>
              {errors[key] && <p className="field-error" id={`studio-error-${key}`}>{errors[key]}</p>}
            </div>)}
            <div className="field full-width">
              <label htmlFor="studio-target_student_id">Học sinh mục tiêu (target_student_id)</label>
              <input id="studio-target_student_id" name="target_student_id" type="text" value={fields.target_student_id}
                onChange={(event) => update('target_student_id', event.target.value)} aria-invalid={Boolean(errors.target_student_id)}
                aria-describedby={`student-help${errors.target_student_id ? ' studio-error-target_student_id' : ''}`} />
              <p id="student-help" className="field-help">Tùy chọn · Nhập UUID học sinh hoặc để trống để bỏ qua.</p>
              {errors.target_student_id && <p className="field-error" id="studio-error-target_student_id">{errors.target_student_id}</p>}
            </div>
          </div>
          <button type="submit" className="primary-button" disabled={tags.status !== 'success' || tags.data.data.length === 0}>Kiểm tra cấu hình</button>
          {prepared && !busy && generation.phase === 'idle' && <p role="status" className="session-status">Cấu hình hợp lệ. Chưa gửi yêu cầu tạo đề.</p>}
          <button type="button" className="primary-button generate-button" disabled={busy || tags.status !== 'success' || !currentValidation.request} onClick={generate}>
            {generation.phase === 'submitting' ? 'Đang gửi…' : generation.phase === 'tracking' ? 'Đang theo dõi…' : 'Generate Problem'}
          </button>
        </form>
      </section>
      <aside className="studio-sidebar">
        <WeaknessPanel key={fields.target_student_id.trim()} studentId={fields.target_student_id.trim()} api={api} />
        <GenerationPanel state={generation} onStop={() => tracker.stop()} onResume={() => { void tracker.resume() }}
          onOpenProblem={problemId && !previewOpen ? () => setOpened({ generation, sessionGeneration }) : undefined} />
      </aside>
      {problemId && previewOpen && <GeneratedProblemPreview auth={auth} problemId={problemId} />}
    </div>
  </main>
}
