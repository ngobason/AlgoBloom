import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import type * as Monaco from 'monaco-editor/editor/editor.api'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'
import { createSyntaxGateRegistry } from '../src/features/workspace/syntax-gate/registry.ts'
import { createDiagnosticsController } from '../src/features/workspace/syntax-gate/diagnostics-controller.ts'
import { createMonacoSyntaxMarkers, SYNTAX_MARKER_OWNER } from '../src/features/workspace/syntax-gate/monaco-diagnostics.ts'
import type { SyntaxDiagnostic, SyntaxGateInput } from '../src/features/workspace/syntax-gate/types.ts'

const problemId = 'problem-a'
const error: SyntaxDiagnostic = { message: 'Syntax error.', severity: 'error', range: { start: { line: 1, column: 2 }, end: { line: 1, column: 3 } } }

function setup(check: (input: SyntaxGateInput) => Promise<readonly SyntaxDiagnostic[]>) {
  const draft = createEditorDraftStore(problemId)
  const gate = createSyntaxGateRegistry()
  let pluginDisposals = 0
  gate.register({ supports: () => true, check, dispose: () => { pluginDisposals++ } })
  const timers = new Map<number, () => void>()
  const applied: { version: number; language: string; diagnostics: readonly SyntaxDiagnostic[] }[] = []
  let nextTimer = 0
  let clears = 0
  const controller = createDiagnosticsController({ draft, gate, markers: {
    clear: () => { clears++ },
    apply: (snapshot, diagnostics) => { applied.push({ version: snapshot.contentVersion, language: snapshot.language, diagnostics }); return true },
  }, schedule: (callback, delay) => {
    assert.equal(delay, 350)
    const id = ++nextTimer; timers.set(id, callback); return () => { timers.delete(id) }
  } })
  async function flush() { const work = [...timers.values()]; timers.clear(); for (const callback of work) callback(); await setImmediate() }
  return { draft, gate, controller, timers, applied, flush, clears: () => clears, disposals: () => pluginDisposals }
}

test('rapid source edits debounce to the newest snapshot without parsing every render', async () => {
  const requests: SyntaxGateInput[] = []
  const state = setup(async (input) => { requests.push(input); return [] })
  for (let i = 1; i <= 20; i++) state.draft.setSourceCode(`source ${i}`)
  assert.equal(state.timers.size, 1)
  assert.equal(requests.length, 0)
  assert.equal(state.controller.getSnapshot().phase, 'checking')
  await state.flush()
  assert.equal(requests.length, 1)
  assert.equal(requests[0].contentVersion, 20)
  assert.equal(requests[0].sourceCode, 'source 20')
  assert.equal(state.controller.getSnapshot().phase, 'clean')
  state.controller.dispose()
})

test('syntax errors are cleared immediately on edit and a clean result removes markers', async () => {
  const state = setup(async (input) => input.sourceCode === 'broken' ? [error] : [])
  state.draft.setSourceCode('broken')
  await state.flush()
  assert.equal(state.controller.getSnapshot().phase, 'errors')
  assert.equal(state.controller.getSnapshot().diagnostics.length, 1)
  const before = state.clears()
  state.draft.setSourceCode('fixed')
  assert.equal(state.clears(), before + 1)
  assert.equal(state.controller.getSnapshot().phase, 'checking')
  await state.flush()
  assert.equal(state.controller.getSnapshot().phase, 'clean')
  assert.deepEqual(state.applied.at(-1)?.diagnostics, [])
  state.controller.dispose()
})

test('language changes abort old checks and never apply late C++ errors to Python', async () => {
  let complete!: (diagnostics: SyntaxDiagnostic[]) => void
  let oldSignal: AbortSignal | undefined
  const state = setup(async (input) => {
    if (input.language === 'cpp20') { oldSignal = input.signal; return new Promise((resolve) => { complete = resolve }) }
    return []
  })
  state.draft.setSourceCode('broken')
  await state.flush()
  state.draft.selectLanguage('python3')
  assert.equal(oldSignal?.aborted, true)
  await state.flush()
  complete([error])
  await setImmediate()
  assert.equal(state.applied.length, 1)
  assert.equal(state.applied[0].language, 'python3')
  assert.equal(state.controller.getSnapshot().phase, 'clean')
  state.controller.dispose()
})

test('a late result for an older version cannot overwrite newer diagnostics', async () => {
  let finish!: (diagnostics: SyntaxDiagnostic[]) => void
  const state = setup(async (input) => input.sourceCode === 'old' ? new Promise((resolve) => { finish = resolve }) : [])
  state.draft.setSourceCode('old'); await state.flush()
  state.draft.setSourceCode('new'); await state.flush()
  finish([error]); await setImmediate()
  assert.equal(state.controller.getSnapshot().snapshot.sourceCode, 'new')
  assert.equal(state.applied.length, 1)
  assert.equal(state.applied[0].version, 2)
  state.controller.dispose()
})

test('WASM load failure is unavailable and an explicit retry can succeed', async () => {
  let calls = 0
  const state = setup(async () => { if (++calls === 1) throw new Error('WASM internals'); return [] })
  await state.flush()
  assert.equal(state.controller.getSnapshot().phase, 'unavailable')
  assert.equal(state.applied.length, 0)
  state.controller.refresh(); await state.flush()
  assert.equal(state.controller.getSnapshot().phase, 'clean')
  assert.equal(calls, 2)
  state.controller.dispose()
})

test('unmount cancels timers/requests, disposes once and ignores late results', async () => {
  let finish!: (diagnostics: SyntaxDiagnostic[]) => void
  let signal: AbortSignal | undefined
  const state = setup(async (input) => { signal = input.signal; return new Promise((resolve) => { finish = resolve }) })
  await state.flush()
  state.controller.dispose(); state.controller.dispose()
  assert.equal(signal?.aborted, true)
  finish([error]); await setImmediate()
  state.draft.setSourceCode('after unmount')
  assert.equal(state.applied.length, 0)
  assert.equal(state.timers.size, 0)
  assert.equal(state.disposals(), 1)
})

test('dispose before debounce never starts the parser', async () => {
  let calls = 0
  const state = setup(async () => { calls++; return [] })
  state.controller.dispose(); await state.flush()
  assert.equal(calls, 0)
})

test('incorrect result metadata is not displayed as valid code', async () => {
  const state = setup(async () => [])
  state.gate.check = async () => ({ status: 'completed', language: 'python3', contentVersion: 99, diagnostics: [] })
  await state.flush()
  assert.equal(state.controller.getSnapshot().phase, 'unavailable')
  assert.equal(state.applied.length, 0)
  state.controller.dispose()
})

function markerFixture() {
  let disposed = false
  let source = 'abc'
  let language = 'cpp'
  const stored = new Map<string, Monaco.editor.IMarkerData[]>()
  const model = {
    uri: { path: `/${problemId}/owner/cpp20` }, isDisposed: () => disposed,
    getLanguageId: () => language, getValue: () => source,
    validateRange: (range: Monaco.IRange) => range,
  } as unknown as Monaco.editor.ITextModel
  const api = { MarkerSeverity: { Error: 8, Warning: 4, Info: 2, Hint: 1 } as typeof Monaco.MarkerSeverity,
    editor: { setModelMarkers: (_model: Monaco.editor.ITextModel, owner: string, markers: Monaco.editor.IMarkerData[]) => { stored.set(owner, markers) } } }
  const adapter = createMonacoSyntaxMarkers({ getModel: () => model }, api)
  const draft = createEditorDraftStore(problemId); draft.setSourceCode(source)
  return { adapter, stored, snapshot: draft.getSnapshot(), model,
    dispose: () => { disposed = true }, setSource: (value: string) => { source = value }, setLanguage: (value: string) => { language = value } }
}

test('marker adapter maps ranges/severity and clears only its dedicated owner', () => {
  const state = markerFixture()
  state.stored.set('other-feature', [{ message: 'Other feature' } as Monaco.editor.IMarkerData])
  assert.equal(state.adapter.apply(state.snapshot, [error]), true)
  assert.deepEqual(state.stored.get(SYNTAX_MARKER_OWNER)?.[0], { startLineNumber: 1, startColumn: 2, endLineNumber: 1, endColumn: 3,
    severity: 8, message: 'Có lỗi cú pháp tại vị trí này.', source: 'Kiểm tra cú pháp' })
  state.adapter.clear()
  assert.deepEqual(state.stored.get(SYNTAX_MARKER_OWNER), [])
  assert.equal(state.stored.get('other-feature')?.length, 1)
})

test('missing token markers preserve their zero-width insertion position', () => {
  const state = markerFixture()
  state.adapter.apply(state.snapshot, [{ ...error, message: 'Missing token: }', range: { start: { line: 1, column: 4 }, end: { line: 1, column: 4 } } }])
  assert.equal(state.stored.get(SYNTAX_MARKER_OWNER)?.[0].startColumn, 4)
  assert.equal(state.stored.get(SYNTAX_MARKER_OWNER)?.[0].endColumn, 4)
  assert.equal(state.stored.get(SYNTAX_MARKER_OWNER)?.[0].message, 'Thiếu “}”.')
})

test('markers cannot be written to a disposed, changed or different-language model', () => {
  for (const change of ['source', 'language', 'dispose', 'problem'] as const) {
    const state = markerFixture()
    if (change === 'source') state.setSource('new')
    if (change === 'language') state.setLanguage('python')
    if (change === 'dispose') state.dispose()
    const snapshot = change === 'problem' ? { ...state.snapshot, problemId: 'problem-b' } : state.snapshot
    assert.equal(state.adapter.apply(snapshot, [error]), false)
    assert.equal(state.stored.size, 0)
  }
})
