import { createSyntaxGateRegistry } from './registry.ts'
import { createTreeSitterPlugin } from './tree-sitter-plugin.ts'
import type { LanguageLoader } from './wasm-loader.ts'

/** Construct once per editor; the diagnostics controller requests checks on demand. */
export function createClientSyntaxGate(options: { loadLanguage?: LanguageLoader } = {}) {
  const registry = createSyntaxGateRegistry()
  registry.register(createTreeSitterPlugin(options))
  return registry
}

export { createTreeSitterPlugin } from './tree-sitter-plugin.ts'
export { createWasmLanguageLoader, localWasmAssets } from './wasm-loader.ts'
