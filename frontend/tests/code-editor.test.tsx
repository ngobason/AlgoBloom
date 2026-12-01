import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { act, useEffect } from 'react'
import { JSDOM } from 'jsdom'
import CodeEditor from '../src/features/workspace/CodeEditor.tsx'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'
import { FakeMonacoEditor, loadFakeMonaco } from './helpers/monaco.tsx'
import type { EditorProps } from '@monaco-editor/react'
import type { EditorLoader } from '../src/features/workspace/CodeEditor.tsx'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const { render, screen, fireEvent, cleanup } = await import('@testing-library/react')
afterEach(cleanup)

test('language UI switches highlighting/drafts while source edits update the snapshot', async () => {
  const draft = createEditorDraftStore('problem-a')
  render(<CodeEditor draft={draft} loadEditor={loadFakeMonaco} />)
  await screen.findByRole('textbox', { name: 'Mã nguồn' })
  const language = screen.getByLabelText('Ngôn ngữ lập trình')
  assert.equal((language as HTMLSelectElement).value, 'cpp20')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'cpp20 code' } })
  assert.equal(draft.getSnapshot().contentVersion, 1)
  fireEvent.change(language, { target: { value: 'cpp17' } })
  assert.equal(screen.getByRole('textbox').getAttribute('data-language'), 'cpp')
  assert.equal((screen.getByRole('textbox') as HTMLTextAreaElement).value, '')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'cpp17 code' } })
  fireEvent.change(language, { target: { value: 'python3' } })
  assert.equal(screen.getByRole('textbox').getAttribute('data-language'), 'python')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'print(42)' } })
  fireEvent.change(language, { target: { value: 'cpp20' } })
  assert.equal((screen.getByRole('textbox') as HTMLTextAreaElement).value, 'cpp20 code')
  assert.equal(draft.getSnapshot().contentVersion, 6)
  assert.equal(screen.queryByRole('button', { name: /Submit/ }), null)
})

test('editing and language changes preserve a single mounted editor surface', async () => {
  let mounts = 0
  let unmounts = 0
  function Surface(props: EditorProps) {
    useEffect(() => { mounts++; return () => { unmounts++ } }, [])
    assert.equal(props.options?.automaticLayout, true)
    assert.equal(props.options?.quickSuggestions, false)
    assert.equal(props.keepCurrentModel, false)
    return <FakeMonacoEditor {...props} />
  }
  const load: EditorLoader = async () => Surface
  const draft = createEditorDraftStore('problem-a')
  const view = render(<CodeEditor draft={draft} loadEditor={load} />)
  await screen.findByRole('textbox')
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } })
  fireEvent.change(screen.getByLabelText('Ngôn ngữ lập trình'), { target: { value: 'python3' } })
  assert.equal(mounts, 1)
  view.unmount()
  assert.equal(unmounts, 1)
  draft.setSourceCode('after unmount')
  assert.equal(screen.queryByRole('textbox'), null)
})

test('failed initialization offers editable fallback and Retry preserves source', async () => {
  let calls = 0
  const load: EditorLoader = async () => { if (++calls === 1) throw new Error('failed'); return FakeMonacoEditor }
  const draft = createEditorDraftStore('problem-a')
  render(<CodeEditor draft={draft} loadEditor={load} />)
  await screen.findByRole('alert')
  fireEvent.change(screen.getByRole('textbox', { name: 'Mã nguồn' }), { target: { value: 'keep this source' } })
  fireEvent.click(screen.getByRole('button', { name: 'Thử tải trình soạn thảo' }))
  const editor = await screen.findByRole('textbox', { name: 'Mã nguồn' })
  assert.equal((editor as HTMLTextAreaElement).value, 'keep this source')
  assert.equal(screen.queryByRole('alert'), null)
  assert.equal(calls, 2)
})

test('unmount during editor loading ignores the late module', async () => {
  let finish!: (value: typeof FakeMonacoEditor) => void
  const load: EditorLoader = () => new Promise((resolve) => { finish = resolve })
  const view = render(<CodeEditor draft={createEditorDraftStore('problem-a')} loadEditor={load} />)
  assert.ok(screen.getByRole('progressbar', { name: 'Đang tải trình soạn thảo' }))
  await act(async () => {})
  view.unmount()
  await act(async () => { finish(FakeMonacoEditor) })
  assert.equal(screen.queryByRole('textbox'), null)
})

test('an editor that never mounts falls back after the initialization deadline', async () => {
  const originalTimeout = window.setTimeout
  let expire: (() => void) | undefined
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    if (timeout === 15000 && typeof handler === 'function') { expire = () => { handler() }; return 0 }
    return Reflect.apply(originalTimeout, window, [handler, timeout, ...args]) as number
  }) as typeof window.setTimeout
  function NeverReady() { return <p>Starting editor</p> }
  const load: EditorLoader = async () => NeverReady
  try {
    render(<CodeEditor draft={createEditorDraftStore('problem-a')} loadEditor={load} />)
    await act(async () => {})
    assert.ok(screen.getByText('Starting editor'))
    assert.ok(expire)
    act(() => { expire?.() })
    assert.ok(screen.getByRole('alert'))
    assert.ok(screen.getByRole('textbox', { name: 'Mã nguồn' }))
  } finally { window.setTimeout = originalTimeout }
})
