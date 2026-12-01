import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { Parser, Tree, TreeCursor, LANGUAGE_VERSION, MIN_COMPATIBLE_VERSION } from 'web-tree-sitter'
import type { Language } from 'web-tree-sitter'
import { createClientSyntaxGate, createTreeSitterPlugin } from '../src/features/workspace/syntax-gate/index.ts'
import { createWasmLanguageLoader, localWasmAssets } from '../src/features/workspace/syntax-gate/wasm-loader.ts'
import type { SyntaxGateInput, SyntaxGateLanguage } from '../src/features/workspace/syntax-gate/types.ts'
import { runSyntaxWasmCases } from './browser/syntax-wasm-cases.ts'

const assets = { runtime: path.resolve('public/wasm/syntax-gate/tree-sitter.wasm'),
  cpp: path.resolve('public/wasm/syntax-gate/tree-sitter-cpp.wasm'), python: path.resolve('public/wasm/syntax-gate/tree-sitter-python.wasm') }
const loadLanguage = createWasmLanguageLoader({ assets, readAsset: (file) => readFile(file) })
function input(sourceCode: string, language: SyntaxGateLanguage = 'cpp20', overrides: Partial<SyntaxGateInput> = {}): SyntaxGateInput {
  return { sourceCode, language, contentVersion: 1, signal: new AbortController().signal, ...overrides }
}

test('pinned WASM grammars load with supported ABIs and actually parse source', async () => {
  for (const [pack, abi, source] of [['cpp', 14, 'int main() { return 0; }'], ['python', 15, 'print(42)\n']] as const) {
    const language = await loadLanguage(pack)
    assert.equal(language.abiVersion, abi)
    assert.ok(abi >= MIN_COMPATIBLE_VERSION && abi <= LANGUAGE_VERSION)
    const parser = new Parser()
    parser.setLanguage(language)
    const tree = parser.parse(source)
    assert.ok(tree)
    try { assert.equal(tree.rootNode.hasError, false) } finally { tree.delete(); parser.delete() }
  }
  assert.equal(MIN_COMPATIBLE_VERSION, 13)
  assert.equal(LANGUAGE_VERSION, 15)
})

test('prepared assets retain pinned provenance, package integrity, licenses and hashes', async () => {
  const manifest = JSON.parse(await readFile('public/wasm/syntax-gate/provenance.json', 'utf8')) as { name: string; version: string; file: string; sha256: string; integrity: string; resolved: string }[]
  assert.deepEqual(manifest.map(({ name, version }) => [name, version]), [['web-tree-sitter', '0.25.10'], ['tree-sitter-cpp', '0.23.4'], ['tree-sitter-python', '0.25.0']])
  for (const item of manifest) {
    const bytes = await readFile(path.join('public/wasm/syntax-gate', item.file))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), item.sha256)
    assert.match(item.integrity, /^sha512-/)
    assert.match(item.resolved, /^https:\/\/registry\.npmjs\.org\//)
    assert.match(await readFile(`public/wasm/syntax-gate/${item.name}.LICENSE`, 'utf8'), /MIT/)
  }
})

test('assets respect Vite base paths; grammar loads are lazy, deduplicated and shared for C++', async () => {
  assert.equal(localWasmAssets('/algobloom/').cpp, '/algobloom/wasm/syntax-gate/tree-sitter-cpp.wasm')
  const reads: string[] = []
  const loader = createWasmLanguageLoader({ assets, readAsset: async (file) => { reads.push(file); return readFile(file) } })
  const gate = createClientSyntaxGate({ loadLanguage: loader })
  assert.equal(reads.length, 0)
  await Promise.all([gate.check(input('int main() {}', 'cpp17')), gate.check(input('int main() {}', 'cpp20'))])
  assert.equal(reads.filter((file) => file === assets.cpp).length, 1)
  assert.equal(reads.includes(assets.python), false)
  await gate.check(input('print(42)', 'python3'))
  assert.equal(reads.filter((file) => file === assets.python).length, 1)
  gate.dispose()
})

for (const [language, source] of [['cpp17', '#include <vector>\nint main(){std::vector<int> v{1}; return v[0];}'],
  ['cpp20', 'template<typename T> concept Addable = requires(T a){a+a;}; int main() {}'],
  ['python3', 'def twice(x):\n    return x * 2\nprint(twice(21))\n']] as const) {
  test(`real ${language} grammar accepts valid code`, async () => {
    const gate = createClientSyntaxGate({ loadLanguage })
    const result = await gate.check(input(source, language, { contentVersion: 9 }))
    assert.deepEqual(result, { status: 'completed', language, contentVersion: 9, diagnostics: [] })
    gate.dispose()
  })
}

test('C++ ERROR diagnostics use UTF-16 columns and an exclusive end after Unicode', async () => {
  const source = 'int main(){const char*s="😀é"; @;}'
  const plugin = createTreeSitterPlugin({ loadLanguage })
  const diagnostics = await plugin.check(input(source))
  assert.equal(diagnostics.length, 1) // Nested ERROR nodes at the same range are deduplicated.
  assert.deepEqual(diagnostics[0], { message: 'Syntax error.', severity: 'error', range: {
    start: { line: 1, column: source.indexOf('@') + 1 }, end: { line: 1, column: source.indexOf('@') + 2 },
  } })
  assert.notEqual(source.indexOf('@'), Buffer.byteLength(source.slice(0, source.indexOf('@')), 'utf8'))
  plugin.dispose?.()
})

test('CRLF and Unicode preserve C++ diagnostic line/column locations', async () => {
  const line = ' const char*s="😀é"; @;'
  const plugin = createTreeSitterPlugin({ loadLanguage })
  const diagnostics = await plugin.check(input(`int main(){\r\n${line}\r\n}`))
  assert.deepEqual(diagnostics[0].range, { start: { line: 2, column: line.indexOf('@') + 1 }, end: { line: 2, column: line.indexOf('@') + 2 } })
  plugin.dispose?.()
})

test('missing C++ closing brace is found even though its node type is not MISSING', async () => {
  const source = 'int main() { return 0;'
  const plugin = createTreeSitterPlugin({ loadLanguage })
  const diagnostics = await plugin.check(input(source))
  assert.deepEqual(diagnostics, [{ message: 'Missing token: }', severity: 'error', range: {
    start: { line: 1, column: source.length + 1 }, end: { line: 1, column: source.length + 1 },
  } }])
  plugin.dispose?.()
})

test('Python ERROR and missing parenthesis produce actual diagnostic locations', async () => {
  const plugin = createTreeSitterPlugin({ loadLanguage })
  const unicodeLine = 'print("😀é", @)\r\n'
  const inlineError = await plugin.check(input(unicodeLine, 'python3'))
  assert.ok(inlineError.some((item) => item.range.start.column === unicodeLine.indexOf('@') + 1 && item.range.end.column === unicodeLine.indexOf('@') + 2))
  const error = await plugin.check(input('x = "😀é"\r\nprint(@)\r\n', 'python3'))
  assert.ok(error.some((item) => item.message === 'Syntax error.' && item.range.start.line === 2 && item.range.start.column === 7 && item.range.end.column === 8))
  const missing = await plugin.check(input('def f(:\r\n    pass\r\n', 'python3'))
  assert.ok(missing.some((item) => item.message === 'Missing token: )' && item.range.start.line === 1 && item.range.start.column === 7 && item.range.end.column === 7))
  plugin.dispose?.()
})

test('missing or corrupt grammar rejects instead of returning empty diagnostics', async () => {
  for (const corrupt of [false, true]) {
    const loader = createWasmLanguageLoader({ assets, readAsset: async (file) => {
      if (file === assets.cpp) {
        if (corrupt) return new Uint8Array([0, 97, 115, 109])
        throw new Error('Grammar unavailable')
      }
      return readFile(file)
    } })
    const gate = createClientSyntaxGate({ loadLanguage: loader })
    await assert.rejects(gate.check(input('int main() {}')))
    gate.dispose()
  }
})

test('a failed grammar download can be retried without poisoning the loader cache', async () => {
  let attempts = 0
  const loader = createWasmLanguageLoader({ assets, readAsset: async (file) => {
    if (file === assets.python && ++attempts === 1) throw new Error('Transient grammar download failure')
    return readFile(file)
  } })
  const gate = createClientSyntaxGate({ loadLanguage: loader })
  await assert.rejects(gate.check(input('print(42)', 'python3')), /Transient/)
  assert.deepEqual((await gate.check(input('print(42)', 'python3'))).status, 'completed')
  gate.dispose()
})

test('aborted language load cannot validate an old version; a new check still succeeds', async () => {
  const language = await loadLanguage('cpp')
  let finish!: (language: Language) => void
  const gate = createClientSyntaxGate({ loadLanguage: () => new Promise((resolve) => { finish = resolve }) })
  const controller = new AbortController()
  const old = gate.check(input('int main( {', 'cpp20', { contentVersion: 1, signal: controller.signal }))
  controller.abort()
  assert.deepEqual(await old, { status: 'cancelled', language: 'cpp20', contentVersion: 1 })
  finish(language)
  const current = gate.check(input('int main() {}', 'cpp20', { contentVersion: 2 }))
  finish(language)
  assert.deepEqual(await current, { status: 'completed', language: 'cpp20', contentVersion: 2, diagnostics: [] })
  gate.dispose()
})

test('an already aborted request never starts a WASM language load', async () => {
  let loads = 0
  const gate = createClientSyntaxGate({ loadLanguage: async (pack) => { loads++; return loadLanguage(pack) } })
  const controller = new AbortController()
  controller.abort()
  assert.equal((await gate.check(input('int main() {}', 'cpp20', { signal: controller.signal }))).status, 'cancelled')
  assert.equal(loads, 0)
  gate.dispose()
})

test('dispose cancels pending checks, is idempotent, and forbids direct plugin reuse', async () => {
  let finish!: (language: Language) => void
  const plugin = createTreeSitterPlugin({ loadLanguage: () => new Promise((resolve) => { finish = resolve }) })
  const pending = plugin.check(input('int main() {}'))
  plugin.dispose?.()
  plugin.dispose?.()
  await assert.rejects(pending, /disposed/)
  finish(await loadLanguage('cpp'))
  await assert.rejects(plugin.check(input('int main() {}')), /disposed/)
})

test('parser is reused while trees/cursors are released, then disposed with the plugin', async (context) => {
  const parserDelete = context.mock.method(Parser.prototype, 'delete')
  const treeDelete = context.mock.method(Tree.prototype, 'delete')
  const cursorDelete = context.mock.method(TreeCursor.prototype, 'delete')
  const plugin = createTreeSitterPlugin({ loadLanguage })
  await plugin.check(input('int main() {}'))
  await plugin.check(input('int main() {'))
  assert.equal(parserDelete.mock.callCount(), 0)
  assert.equal(treeDelete.mock.callCount(), 2)
  assert.equal(cursorDelete.mock.callCount(), 1) // Clean trees need no diagnostics walk.
  plugin.dispose?.()
  assert.equal(parserDelete.mock.callCount(), 1)
  plugin.dispose?.()
  assert.equal(parserDelete.mock.callCount(), 1)
})

test('null parser result is an error, never a successful empty check', async (context) => {
  context.mock.method(Parser.prototype, 'parse', () => null)
  const plugin = createTreeSitterPlugin({ loadLanguage })
  await assert.rejects(plugin.check(input('int main() {}')), /no tree/)
  plugin.dispose?.()
})

test('exceeding the synchronous budget rejects instead of reporting valid syntax', async (context) => {
  const plugin = createTreeSitterPlugin({ loadLanguage })
  await loadLanguage('cpp')
  let reads = 0
  context.mock.method(performance, 'now', () => ++reads === 1 ? 0 : 200)
  await assert.rejects(plugin.check(input('int main() {}')), /time budget/)
  plugin.dispose?.()
})

test('shared browser smoke scenarios also pass with real WASM in Node', async () => {
  const result = await runSyntaxWasmCases({ loadLanguage })
  assert.equal(result.validLanguages, 3)
  assert.equal(result.invalidLanguages, 2)
  assert.equal(result.unicodeAndCRLF, true)
})
