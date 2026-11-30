import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEditorDraftStore, editorLanguages } from '../src/features/workspace/editor-draft.ts'

test('Contract languages map to only C++ and Python Monaco highlighting', () => {
  assert.deepEqual(editorLanguages, { cpp17: 'cpp', cpp20: 'cpp', python3: 'python' })
})

test('initial snapshot is an empty cpp20 draft tied to the requested Problem', () => {
  const store = createEditorDraftStore('problem-a')
  assert.deepEqual(store.getSnapshot(), { problemId: 'problem-a', language: 'cpp20', sourceCode: '', contentVersion: 0 })
  assert.equal(Object.isFrozen(store.getSnapshot()), true)
})

test('edits increment version without modifying source and preserve old snapshots', () => {
  const store = createEditorDraftStore('problem-a')
  const original = store.getSnapshot()
  store.setSourceCode('  int main( {\n')
  assert.equal(store.getSnapshot().contentVersion, 1)
  assert.equal(store.getSnapshot().sourceCode, '  int main( {\n')
  store.setSourceCode('')
  assert.equal(store.getSnapshot().contentVersion, 2)
  assert.equal(original.sourceCode, '')
  assert.equal(original.contentVersion, 0)
})

test('language switches restore separate drafts and advance content version', () => {
  const store = createEditorDraftStore('problem-a')
  store.setSourceCode('C++20 draft')
  store.selectLanguage('cpp17')
  assert.equal(store.getSnapshot().sourceCode, '')
  store.setSourceCode('C++17 draft')
  store.selectLanguage('python3')
  store.setSourceCode('Python draft')
  store.selectLanguage('cpp20')
  assert.deepEqual(store.getSnapshot(), { problemId: 'problem-a', language: 'cpp20', sourceCode: 'C++20 draft', contentVersion: 6 })
  store.selectLanguage('cpp17')
  assert.equal(store.getSnapshot().sourceCode, 'C++17 draft')
  store.selectLanguage('python3')
  assert.equal(store.getSnapshot().sourceCode, 'Python draft')
})

test('another Problem has no access to a previous draft', () => {
  const first = createEditorDraftStore('problem-a')
  first.setSourceCode('private draft')
  const second = createEditorDraftStore('problem-b')
  assert.equal(second.getSnapshot().sourceCode, '')
  assert.equal(second.getSnapshot().problemId, 'problem-b')
  assert.equal(second.getSnapshot().contentVersion, 0)
})

test('subscribers observe changes, ignore no-ops and unsubscribe cleanly', () => {
  const store = createEditorDraftStore('problem-a')
  let notifications = 0
  const unsubscribe = store.subscribe(() => { notifications++ })
  store.setSourceCode('')
  store.selectLanguage('cpp20')
  assert.equal(notifications, 0)
  store.setSourceCode('x')
  store.selectLanguage('python3')
  assert.equal(notifications, 2)
  assert.equal(store.getSnapshot().contentVersion, 2)
  unsubscribe()
  store.setSourceCode('print(1)')
  assert.equal(notifications, 2)
})
