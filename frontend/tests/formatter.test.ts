import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { Parser } from 'web-tree-sitter'
import { createClientFormatter } from '../src/features/workspace/formatter/client-formatter.ts'
import { assertPythonPreserved } from '../src/features/workspace/formatter/python-preservation.ts'
import { getSourceCodeLength, isCreateSubmissionRequest } from '../src/features/workspace/validation.ts'
import { createWasmLanguageLoader } from '../src/features/workspace/syntax-gate/wasm-loader.ts'
import { formatterFixtures, runFormatterCases } from './browser/formatter-cases.ts'

const assets = { cpp: 'node_modules/@wasm-fmt/clang-format/clang-format.wasm', python: 'node_modules/@astral-sh/ruff-wasm-web/ruff_wasm_bg.wasm' }
const loadLanguage = createWasmLanguageLoader({
  assets: { runtime: 'public/wasm/syntax-gate/tree-sitter.wasm', cpp: 'public/wasm/syntax-gate/tree-sitter-cpp.wasm', python: 'public/wasm/syntax-gate/tree-sitter-python.wasm' },
  readAsset: (file) => readFile(file),
})
const reads: string[] = []
const formatter = createClientFormatter({ assets, loadPythonLanguage: loadLanguage,
  readAsset: async (file) => { reads.push(file); return readFile(file) } })

test('Formatter failed WASM load rejects and can be retried', async () => {
  let fail = true
  const retryable = createClientFormatter({ assets, readAsset: async (file) => {
    if (fail) throw new Error('WASM unavailable')
    return readFile(file)
  } })
  for (const language of ['cpp17', 'python3'] as const) {
    await assert.rejects(retryable.format({ language, sourceCode: '' }), /WASM unavailable/)
  }
  fail = false
  assert.match(await retryable.format({ language: 'cpp17', sourceCode: 'int main(){return 0;}' }), /int main\(\)/)
  retryable.dispose()
})

test('Formatter does not load WASM at construction', () => {
  assert.deepEqual(reads, [])
})

test('real formatters handle indentation, literals, comments, C++20, CRLF and idempotency', async () => {
  const result = await runFormatterCases(formatter)
  assert.equal(result.results.length, 4)
  assert.equal(result.invalidPythonRejected, true)
  assert.equal(result.incompleteCppAccepted, true)
  assert.equal(reads.filter((file) => file === assets.python).length, 1)
})

test('Python docstring rewrites are rejected instead of silently changing literal contents', async () => {
  await assert.rejects(formatter.format({ language: 'python3', sourceCode: 'def f():\n  """  doc text\n   extra space\n  """\n  return 1\n' }), /string literal or comment/)
})
for (const [index, fixture] of formatterFixtures.entries()) {
  test(`real ${fixture.language} fixture ${index}: syntax tree structure and leaf tokens survive formatting`, async () => {
    const language = await loadLanguage(fixture.language === 'python3' ? 'python' : 'cpp')
    const parser = new Parser()
    try {
      parser.setLanguage(language)
      const output = await formatter.format({ language: fixture.language, sourceCode: fixture.source })
      const before = parser.parse(fixture.source)!
      const after = parser.parse(output)!
      try {
        assert.equal(before.rootNode.hasError, false)
        assert.equal(after.rootNode.hasError, false)
        assert.equal(after.rootNode.toString(), before.rootNode.toString())
        // Exact textual leaves include literals and comments; whitespace between
        // nodes is omitted. This proves preservation for these fixtures only.
        const leaves = (tree: typeof before) => {
          const cursor = tree.walk()
          const tokens: string[] = []
          try {
            while (true) {
              if (cursor.gotoFirstChild()) continue
              tokens.push(cursor.currentNode.text)
              while (!cursor.gotoNextSibling()) { if (!cursor.gotoParent()) return tokens }
            }
          } finally { cursor.delete() }
        }
        assert.deepEqual(leaves(after), leaves(before))
      } finally { before.delete(); after.delete() }
    } finally { parser.delete() }
  })
}

test('Formatter cancellation and disposal never return success', async () => {
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(formatter.format({ language: 'cpp20', sourceCode: '', signal: controller.signal }), { name: 'AbortError' })
  const pendingController = new AbortController()
  const pending = formatter.format({ language: 'python3', sourceCode: 'print(1)', signal: pendingController.signal })
  pendingController.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  const disposable = createClientFormatter({ assets, readAsset: (file) => readFile(file) })
  const inFlight = disposable.format({ language: 'cpp17', sourceCode: 'int x=1;' })
  disposable.dispose()
  await assert.rejects(inFlight, /disposed/)
  await assert.rejects(disposable.format({ language: 'cpp17', sourceCode: '' }), /disposed/)
})

test('Formatter rejects unsupported language and source over Contract limit', async () => {
  await assert.rejects(formatter.format({ language: 'python3', sourceCode: ' '.repeat(65537) }), /65536/)
  // Deliberately exercise a JavaScript caller that bypasses TypeScript.
  await assert.rejects(formatter.format({ language: 'rust' as 'cpp17', sourceCode: '' }), /Unsupported/)
})

for (const [language, prefix, suffix] of [
  ['cpp17', '// 😀', '\n'],
  ['cpp20', 'const char *s="😀', '";\n'],
  ['python3', 'text = "😀', '"\n'],
] as const) {
  test(`${language}: Formatter and Submission validation agree at Unicode character boundaries`, async () => {
    for (const length of [65535, 65536, 65537]) {
      const sourceCode = prefix + 'x'.repeat(length - Array.from(prefix + suffix).length) + suffix
      assert.equal(getSourceCodeLength(sourceCode), length)
      assert.equal(sourceCode.length, length + 1, 'The emoji occupies two UTF-16 code units')
      assert.equal(isCreateSubmissionRequest({
        problem_id: '33333333-3333-4333-8333-333333333301', language, source_code: sourceCode,
      }), length <= 65536)
      if (length <= 65536) {
        assert.ok((await formatter.format({ language, sourceCode })).includes('😀'))
      } else {
        await assert.rejects(formatter.format({ language, sourceCode }), /Source exceeds 65536 characters/)
      }
    }
  })
}

test('Python preservation deletes the parser even when setLanguage throws', async (context) => {
  await loadLanguage('python')
  const failure = new Error('Unable to set parser language')
  const setLanguage = context.mock.method(Parser.prototype, 'setLanguage', () => { throw failure })
  const parse = context.mock.method(Parser.prototype, 'parse')
  const cleanup = context.mock.method(Parser.prototype, 'delete')
  await assert.rejects(assertPythonPreserved('text = "before"', 'text = "before"', loadLanguage), (error) => error === failure)
  assert.equal(setLanguage.mock.callCount(), 1)
  assert.equal(parse.mock.callCount(), 0)
  assert.equal(cleanup.mock.callCount(), 1)
  assert.equal(cleanup.mock.calls[0].this, setLanguage.mock.calls[0].this)
})

test('local Formatter assets have pinned source, hashes, package and LLVM licenses', async () => {
  const manifest = JSON.parse(await readFile('public/wasm/formatter/provenance.json', 'utf8')) as { name: string; version: string; file: string; sha256: string; integrity: string }[]
  assert.deepEqual(manifest.map(({ version }) => version), ['23.1.1', '0.17.6'])
  for (const item of manifest) {
    const bytes = await readFile(`node_modules/${item.name}/${item.file}`)
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256)
    assert.match(item.integrity, /^sha512-/)
    assert.match(await readFile(`public/wasm/formatter/${item.name.split('/').at(-1)}.LICENSE`, 'utf8'), /MIT/)
  }
  assert.match(await readFile('public/wasm/formatter/LLVM-LICENSE.txt', 'utf8'), /LLVM Exceptions/)
})
