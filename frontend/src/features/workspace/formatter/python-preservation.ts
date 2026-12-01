import { Parser } from 'web-tree-sitter'
import { createWasmLanguageLoader } from '../syntax-gate/wasm-loader.ts'
import type { LanguageLoader } from '../syntax-gate/wasm-loader.ts'

const defaultLoader = createWasmLanguageLoader()

// Ruff deliberately normalizes docstrings. Refuse that result rather than
// silently changing __doc__ or string contents. This conservative check may
// also reject a harmless literal rewrite; it never rewrites the source itself.
export async function assertPythonPreserved(before: string, after: string, loadLanguage: LanguageLoader = defaultLoader) {
  const language = await loadLanguage('python')
  const parser = new Parser()
  function sensitiveTokens(source: string): string[] {
    const tree = parser.parse(source)
    if (!tree) throw new Error('Unable to verify Python Formatter output.')
    try {
      if (tree.rootNode.hasError) throw new Error('Unable to verify Python Formatter syntax.')
      const cursor = tree.walk()
      const tokens: string[] = []
      try {
        while (true) {
          const node = cursor.currentNode
          const sensitive = node.type === 'string' || node.type === 'comment'
          if (sensitive) tokens.push(node.text)
          if (!sensitive && cursor.gotoFirstChild()) continue
          while (!cursor.gotoNextSibling()) { if (!cursor.gotoParent()) return tokens }
        }
      } finally { cursor.delete() }
    } finally { tree.delete() }
  }
  try {
    parser.setLanguage(language)
    const original = sensitiveTokens(before)
    const formatted = sensitiveTokens(after)
    if (original.length !== formatted.length || original.some((token, index) => token !== formatted[index])) {
      throw new Error('Formatter would change a Python string literal or comment; output was rejected.')
    }
  } finally { parser.delete() }
}
