import { useEffect, useId, useState, useSyncExternalStore } from 'react'
import type { ComponentType } from 'react'
import type { EditorProps } from '@monaco-editor/react'
import { editorLanguages } from './editor-draft.ts'
import type { EditorDraftStore } from './editor-draft.ts'
import { isLanguage } from './validation.ts'

export type EditorSurfaceProps = EditorProps & { draft: EditorDraftStore }
export type EditorLoader = () => Promise<ComponentType<EditorSurfaceProps>>
const loadLocalEditor: EditorLoader = () => import('./MonacoSurface.tsx').then((module) => module.default)

export default function CodeEditor({ draft, loadEditor = loadLocalEditor }: { draft: EditorDraftStore; loadEditor?: EditorLoader }) {
  const snapshot = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot)
  const ownerId = useId()
  const [attempt, setAttempt] = useState(0)
  const [loaded, setLoaded] = useState<{ loader: EditorLoader; attempt: number; Component?: ComponentType<EditorSurfaceProps>; failed?: boolean; markReady?: () => void } | null>(null)

  useEffect(() => {
    let active = true
    const timer = window.setTimeout(() => {
      if (active) setLoaded({ loader: loadEditor, attempt, failed: true })
    }, 15000)
    const markReady = () => window.clearTimeout(timer)
    void Promise.resolve().then(loadEditor).then(
      (Component) => { if (active) setLoaded({ loader: loadEditor, attempt, Component, markReady }) },
      () => { window.clearTimeout(timer); if (active) setLoaded({ loader: loadEditor, attempt, failed: true }) },
    )
    return () => { active = false; window.clearTimeout(timer) }
  }, [loadEditor, attempt])

  const current = loaded?.loader === loadEditor && loaded.attempt === attempt ? loaded : null
  const Surface = current?.Component
  const path = `algobloom-code://workspace/${snapshot.problemId}/${encodeURIComponent(ownerId)}/${snapshot.language}`
  return <section className="workspace-panel code-editor-panel" aria-labelledby={`${ownerId}-title`}>
    <h2 id={`${ownerId}-title`}>Không gian viết mã</h2>
    <div className="field editor-language-field">
      <label htmlFor={`${ownerId}-language`}>Ngôn ngữ lập trình</label>
      <select id={`${ownerId}-language`} value={snapshot.language} onChange={(event) => {
        if (isLanguage(event.target.value)) draft.selectLanguage(event.target.value)
      }}>
        <option value="cpp17">C++17</option><option value="cpp20">C++20</option><option value="python3">Python 3</option>
      </select>
    </div>
    <div className="code-editor-frame" aria-busy={current === null}>
      {!current && <p className="muted" role="progressbar" aria-label="Đang tải trình soạn thảo">Đang tải trình soạn thảo…</p>}
      {current?.failed && <>
        <p role="alert" className="form-error">Không mở được trình soạn thảo. Bạn có thể nhập mã bên dưới và thử lại.</p>
        <button type="button" className="secondary-button" onClick={() => setAttempt((value) => value + 1)}>Thử tải trình soạn thảo</button>
        <label className="fallback-code-label" htmlFor={`${ownerId}-fallback`}>Mã nguồn</label>
        <textarea id={`${ownerId}-fallback`} className="code-editor-fallback" value={snapshot.sourceCode} spellCheck={false}
          onChange={(event) => draft.setSourceCode(event.target.value)} />
      </>}
      {Surface && <Surface draft={draft} value={snapshot.sourceCode} language={editorLanguages[snapshot.language]} path={path}
        onMount={current?.markReady}
        height="100%" width="100%" keepCurrentModel={false} saveViewState={false}
        loading={<p className="muted" role="progressbar" aria-label="Đang tải trình soạn thảo">Đang tải trình soạn thảo…</p>}
        onChange={(value) => draft.setSourceCode(value ?? '')}
        options={{ automaticLayout: true, ariaLabel: 'Mã nguồn', minimap: { enabled: false }, lineNumbers: 'on',
          tabSize: 4, insertSpaces: true, detectIndentation: false, autoIndent: 'brackets', wordWrap: 'on',
          scrollBeyondLastLine: false, fontSize: 14, quickSuggestions: false, suggestOnTriggerCharacters: false,
          wordBasedSuggestions: 'off', parameterHints: { enabled: false }, inlineSuggest: { enabled: false },
          formatOnPaste: false, formatOnType: false }} />}
    </div>
  </section>
}
