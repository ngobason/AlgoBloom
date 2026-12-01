import init, { Workspace, PositionEncoding } from '@astral-sh/ruff-wasm-web'
import { assertPythonPreserved } from './python-preservation.ts'
import type { LanguageLoader } from '../syntax-gate/wasm-loader.ts'

let ready: Promise<void> | undefined
export function initialize(read?: () => Promise<Uint8Array>) {
  if (!ready) {
    ready = read ? read().then(async (bytes) => { await init({ module_or_path: new Uint8Array(bytes) }) })
      : init().then(() => {})
    void ready.catch(() => { ready = undefined })
  }
  return ready
}

export async function formatPython(source: string, loadLanguage?: LanguageLoader): Promise<string> {
  const workspace = new Workspace({
    'line-length': 88, 'indent-width': 4,
    format: { 'indent-style': 'space', 'quote-style': 'preserve', 'line-ending': 'lf', 'docstring-code-format': false },
  }, PositionEncoding.Utf16)
  let output: string
  try { output = workspace.format(source) } finally { workspace.free() }
  await assertPythonPreserved(source, output, loadLanguage)
  return output
}
