import { createClientSyntaxGate, createTreeSitterPlugin } from '../../src/features/workspace/syntax-gate/index.ts'
import { createWasmLanguageLoader, localWasmAssets } from '../../src/features/workspace/syntax-gate/wasm-loader.ts'
import type { LanguageLoader } from '../../src/features/workspace/syntax-gate/wasm-loader.ts'
import type { SyntaxGateInput, SyntaxGateLanguage } from '../../src/features/workspace/syntax-gate/types.ts'

function expect(value: unknown, label: string): asserts value {
  if (!value) throw new Error(`WASM smoke failed: ${label}`)
}

/** Runs in a browser with the real local runtime/grammars, also reused by Node. */
export async function runSyntaxWasmCases(options: { loadLanguage?: LanguageLoader; checkMissingAsset?: boolean } = {}) {
  const loader = options.loadLanguage ?? createWasmLanguageLoader()
  const gate = createClientSyntaxGate({ loadLanguage: loader })
  const request = (sourceCode: string, language: SyntaxGateLanguage = 'cpp20', contentVersion = 1): SyntaxGateInput =>
    ({ sourceCode, language, contentVersion, signal: new AbortController().signal })
  try {
    const cpp = await loader('cpp')
    const python = await loader('python')
    expect(cpp.abiVersion === 14 && python.abiVersion === 15, 'grammar ABI')
    for (const language of ['cpp17', 'cpp20', 'python3'] as const) {
      const result = await gate.check(request(language === 'python3' ? 'def f():\n    return 42\n' : 'int main() { return 0; }', language))
      expect(result.status === 'completed' && result.diagnostics.length === 0, `${language} valid source`)
    }
    const line = ' const char*s="😀é"; @;'
    const cppError = await gate.check(request(`int main(){\r\n${line}\r\n}`))
    expect(cppError.status === 'completed' && cppError.diagnostics.some((item) =>
      item.range.start.line === 2 && item.range.start.column === line.indexOf('@') + 1 && item.range.end.column === line.indexOf('@') + 2), 'C++ Unicode/CRLF ERROR location')
    const missing = await gate.check(request('int main() { return 0;'))
    expect(missing.status === 'completed' && missing.diagnostics.some((item) => item.message === 'Missing token: }' && item.range.start.column === 23 && item.range.end.column === 23), 'C++ missing brace')
    const pythonError = await gate.check(request('x="😀é"\r\nprint(@)\r\n', 'python3'))
    expect(pythonError.status === 'completed' && pythonError.diagnostics.some((item) => item.range.start.line === 2 && item.range.start.column === 7), 'Python ERROR location')
    const pythonMissing = await gate.check(request('def f(:\r\n    pass\r\n', 'python3'))
    expect(pythonMissing.status === 'completed' && pythonMissing.diagnostics.some((item) => item.message === 'Missing token: )' && item.range.start.column === 7), 'Python missing parenthesis')

    let release!: () => void
    const waiting = new Promise<void>((resolve) => { release = resolve })
    const delayed = createClientSyntaxGate({ loadLanguage: async (pack) => { await waiting; return loader(pack) } })
    const controller = new AbortController()
    const old = delayed.check({ ...request('int main( {'), signal: controller.signal })
    controller.abort()
    expect((await old).status === 'cancelled', 'abort ignores old result')
    release()
    const current = await delayed.check(request('int main() {}', 'cpp20', 2))
    expect(current.status === 'completed' && current.contentVersion === 2 && current.diagnostics.length === 0, 'new content version')
    delayed.dispose()

    const plugin = createTreeSitterPlugin({ loadLanguage: loader })
    plugin.dispose?.()
    let disposedRejected = false
    try { await plugin.check(request('int main() {}')) } catch { disposedRejected = true }
    expect(disposedRejected, 'disposed plugin rejects reuse')

    if (!options.loadLanguage) {
      // Verify the public, zero-configuration factory with its shared local loader.
      for (const language of ['cpp20', 'python3'] as const) {
        const defaultGate = createClientSyntaxGate()
        try {
          const result = await defaultGate.check(request(language === 'python3' ? 'print(42)' : 'int main() {}', language))
          expect(result.status === 'completed' && result.diagnostics.length === 0, 'default factory local assets')
        } finally { defaultGate.dispose() }
      }
    }

    if (options.checkMissingAsset) {
      const assets = localWasmAssets()
      const missingGate = createClientSyntaxGate({ loadLanguage: createWasmLanguageLoader({ assets: { ...assets, cpp: `${assets.cpp}.not-found` } }) })
      let rejected = false
      try { await missingGate.check(request('int main() {}')) } catch { rejected = true }
      finally { missingGate.dispose() }
      expect(rejected, 'missing grammar is not valid syntax')
    }
    return { runtime: '0.25.10', cpp: { version: '0.23.4', abi: cpp.abiVersion }, python: { version: '0.25.0', abi: python.abiVersion },
      validLanguages: 3, invalidLanguages: 2, unicodeAndCRLF: true, missingTokens: true, cancellationAndVersion: true, disposal: true,
      missingAssetRejected: options.checkMissingAsset ?? false }
  } finally { gate.dispose() }
}
