import type { Language } from '../types.ts'
import type { LanguageLoader } from '../syntax-gate/wasm-loader.ts'
import { getSourceCodeLength, MAX_SOURCE_CODE_LENGTH } from '../validation.ts'

export interface FormatInput {
  language: Language
  sourceCode: string
  signal?: AbortSignal
}

async function readBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Unable to load Formatter WASM (HTTP ${response.status}).`)
  return new Uint8Array(await response.arrayBuffer())
}

// A standalone, explicit operation. It does not validate syntax, mutate an editor,
// call an API, or subscribe to typing. The Submit pipeline is a later integration.
export function createClientFormatter(options: {
  // Optional explicit assets/readers for tests or custom hosting. By default
  // each package's import.meta.url resolves to a local Vite-emitted WASM asset.
  assets?: { cpp: string; python: string }
  readAsset?: (url: string) => Promise<Uint8Array>
  loadPythonLanguage?: LanguageLoader
} = {}) {
  const read = options.readAsset ?? readBytes
  let cpp: Promise<typeof import('./cpp-formatter.ts')> | undefined
  let python: Promise<typeof import('./python-formatter.ts')> | undefined
  let disposed = false

  function assertActive(signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (disposed) throw new Error('Formatter has been disposed.')
  }

  return {
    async format({ language, sourceCode, signal }: FormatInput): Promise<string> {
      assertActive(signal)
      if (!['cpp17', 'cpp20', 'python3'].includes(language)) throw new Error('Unsupported Formatter language.')
      if (getSourceCodeLength(sourceCode) > MAX_SOURCE_CODE_LENGTH) throw new Error(`Source exceeds ${MAX_SOURCE_CODE_LENGTH} characters.`)
      let result: string
      if (language === 'python3') {
        if (!python) {
          python = import('./python-formatter.ts').then(async (module) => {
            await module.initialize(options.assets ? () => read(options.assets!.python) : undefined)
            return module
          })
          void python.catch(() => { python = undefined })
        }
        const module = await python
        assertActive(signal)
        result = await module.formatPython(sourceCode, options.loadPythonLanguage)
      } else {
        if (!cpp) {
          cpp = import('./cpp-formatter.ts').then(async (module) => {
            await module.initialize(options.assets ? () => read(options.assets!.cpp) : undefined)
            return module
          })
          void cpp.catch(() => { cpp = undefined })
        }
        const module = await cpp
        assertActive(signal)
        result = module.formatCpp(sourceCode)
      }
      // The native format call is synchronous; cancellation suppresses a result,
      // but cannot interrupt WASM while it occupies this thread.
      assertActive(signal)
      return result
    },
    dispose() { disposed = true },
  }
}
