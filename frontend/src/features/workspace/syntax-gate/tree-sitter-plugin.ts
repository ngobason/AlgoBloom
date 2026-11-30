import { Parser } from 'web-tree-sitter'
import type { Node, Tree } from 'web-tree-sitter'
import { createWasmLanguageLoader, grammarForLanguage } from './wasm-loader.ts'
import type { LanguageLoader } from './wasm-loader.ts'
import type { GrammarPack } from './wasm-loader.ts'
import type { SyntaxDiagnostic, SyntaxGatePlugin } from './types.ts'

// Compiled immutable grammars are shared across default plugin lifecycles.
let defaultLanguageLoader: LanguageLoader | undefined

function waitForLanguage<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted()
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(signal.reason) }
    signal.addEventListener('abort', abort, { once: true })
    promise.then(
      (value) => { signal.removeEventListener('abort', abort); resolve(value) },
      (error: unknown) => { signal.removeEventListener('abort', abort); reject(error) },
    )
  })
}

function diagnostic(node: Node): SyntaxDiagnostic {
  // Pinned web binding uses UTF-16 code units (including surrogate pairs),
  // not UTF-8 bytes. Missing tokens deliberately keep a zero-width range.
  return { message: node.isMissing ? `Missing token: ${node.type}` : 'Syntax error.', severity: 'error', range: {
    start: { line: node.startPosition.row + 1, column: node.startPosition.column + 1 },
    end: { line: node.endPosition.row + 1, column: node.endPosition.column + 1 },
  } }
}

function collectDiagnostics(tree: Tree, signal: AbortSignal, assertWithinBudget: () => void): SyntaxDiagnostic[] {
  const cursor = tree.walk()
  const diagnostics: SyntaxDiagnostic[] = []
  const seen = new Set<string>()
  try {
    for (;;) {
      signal.throwIfAborted()
      assertWithinBudget()
      const node = cursor.currentNode
      if (node.isError || node.type === 'ERROR' || node.isMissing) {
        const item = diagnostic(node)
        const key = JSON.stringify(item)
        if (!seen.has(key)) { seen.add(key); diagnostics.push(item) }
      }
      if (cursor.gotoFirstChild()) continue
      while (!cursor.gotoNextSibling()) if (!cursor.gotoParent()) return diagnostics
    }
  } finally { cursor.delete() }
}

export function createTreeSitterPlugin(options: { loadLanguage?: LanguageLoader } = {}): SyntaxGatePlugin {
  const loadLanguage = options.loadLanguage ?? (defaultLanguageLoader ??= createWasmLanguageLoader())
  const lifecycle = new AbortController()
  const parsers = new Map<GrammarPack, Parser>()
  return {
    supports: (language) => Object.hasOwn(grammarForLanguage, language),
    async check(input) {
      const signal = AbortSignal.any([input.signal, lifecycle.signal])
      signal.throwIfAborted()
      const pack = grammarForLanguage[input.language]
      if (!pack) throw new Error('Unsupported Syntax Gate language.')
      // Cancellation stops this caller, not another caller's shared grammar load.
      const language = await waitForLanguage(loadLanguage(pack), signal)
      signal.throwIfAborted()
      let parser = parsers.get(pack)
      if (!parser) {
        parser = new Parser()
        try { parser.setLanguage(language) } catch (error) { parser.delete(); throw error }
        parsers.set(pack, parser)
      }
      let tree: Tree | null = null
      try {
        parser.reset()
        // Bound synchronous work on the UI thread, including pathological recovery.
        const started = performance.now()
        const expired = () => performance.now() - started > 100
        const assertWithinBudget = () => { if (expired()) throw new Error('Syntax check exceeded the synchronous time budget.') }
        tree = parser.parse(input.sourceCode, null, { progressCallback: () => signal.aborted || expired() })
        signal.throwIfAborted()
        assertWithinBudget()
        if (!tree) throw new Error('Syntax parser returned no tree.')
        const diagnostics = tree.rootNode.hasError ? collectDiagnostics(tree, signal, assertWithinBudget) : []
        if (tree.rootNode.hasError && diagnostics.length === 0) throw new Error('Syntax parser reported an error without diagnostic locations.')
        return diagnostics
      } finally { tree?.delete(); parser.reset() }
    },
    dispose() {
      lifecycle.abort(new Error('Syntax Gate plugin has been disposed.'))
      for (const parser of parsers.values()) parser.delete()
      parsers.clear()
    },
  }
}
