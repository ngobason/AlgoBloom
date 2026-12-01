import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act } from 'react'
import { JSDOM } from 'jsdom'
import SyntaxStatus from '../src/features/workspace/syntax-gate/SyntaxStatus.tsx'
import { createDiagnosticsController } from '../src/features/workspace/syntax-gate/diagnostics-controller.ts'
import { createSyntaxGateRegistry } from '../src/features/workspace/syntax-gate/registry.ts'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const { render, screen, fireEvent } = await import('@testing-library/react')

test('student status presents checking, load failure/retry, error locations and clean results', async () => {
  let run: (() => void) | undefined
  let fail = true
  const draft = createEditorDraftStore('problem-a')
  const gate = createSyntaxGateRegistry()
  gate.register({ supports: () => true, check: async (input) => {
    if (fail) throw new Error('INTERNAL ABI HTTP DETAILS')
    return input.sourceCode === 'broken' ? [{ message: 'Missing token: )', severity: 'error', range: { start: { line: 2, column: 7 }, end: { line: 2, column: 7 } } }] : []
  } })
  const controller = createDiagnosticsController({ draft, gate, markers: { apply: () => true, clear: () => {} }, schedule: (callback) => { run = callback; return () => { run = undefined } } })
  const view = render(<SyntaxStatus controller={controller} />)
  assert.equal(screen.getByRole('status').textContent, 'Đang kiểm tra cú pháp…')
  await act(async () => { run?.() })
  assert.match(screen.getByRole('status').textContent!, /Không thể kiểm tra cú pháp/)
  assert.equal(document.body.textContent?.includes('INTERNAL'), false)
  fail = false
  fireEvent.click(screen.getByRole('button', { name: 'Thử kiểm tra lại' }))
  await act(async () => { run?.() })
  assert.equal(screen.getByRole('status').textContent, 'Không phát hiện lỗi cú pháp.')
  act(() => draft.setSourceCode('broken'))
  await act(async () => { run?.() })
  assert.equal(screen.getByRole('status').textContent, 'Phát hiện 1 lỗi cú pháp.')
  assert.match(screen.getByRole('listitem').textContent!, /Dòng 2, cột 7/)
  act(() => draft.setSourceCode('fixed'))
  await act(async () => { run?.() })
  assert.equal(screen.getByRole('status').textContent, 'Không phát hiện lỗi cú pháp.')
  view.unmount()
  controller.dispose()
})
