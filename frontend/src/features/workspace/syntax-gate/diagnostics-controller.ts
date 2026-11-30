import type { CodeSnapshot, EditorDraftStore } from '../editor-draft.ts'
import type { createSyntaxGateRegistry } from './registry.ts'
import type { SyntaxDiagnostic } from './types.ts'
import type { SyntaxMarkerTarget } from './monaco-diagnostics.ts'

export interface SyntaxCheckState {
  readonly phase: 'checking' | 'clean' | 'errors' | 'unavailable'
  readonly snapshot: CodeSnapshot
  readonly diagnostics: readonly SyntaxDiagnostic[]
}

/** Owns one editor's checks. Runtime/grammar loading remains inside the plugin. */
export function createDiagnosticsController(options: {
  draft: EditorDraftStore
  gate: ReturnType<typeof createSyntaxGateRegistry>
  markers: SyntaxMarkerTarget
  debounceMs?: number
  schedule?: (callback: () => void, delayMs: number) => () => void
}) {
  const { draft, gate, markers } = options
  const schedule = options.schedule ?? ((callback, delay) => { const timer = setTimeout(callback, delay); return () => clearTimeout(timer) })
  let state: SyntaxCheckState = { phase: 'checking', snapshot: draft.getSnapshot(), diagnostics: [] }
  const listeners = new Set<() => void>()
  let disposed = false
  let revision = 0
  let request: AbortController | undefined
  let cancelTimer: (() => void) | undefined

  function publish(next: SyntaxCheckState) { state = next; for (const listener of listeners) listener() }
  function cancel() { revision++; request?.abort(); cancelTimer?.(); cancelTimer = undefined }
  function refresh() {
    if (disposed) return
    cancel()
    markers.clear()
    const snapshot = draft.getSnapshot()
    const current = revision
    const active = new AbortController()
    request = active
    const isCurrent = () => !disposed && !active.signal.aborted && revision === current && draft.getSnapshot() === snapshot
    publish({ phase: 'checking', snapshot, diagnostics: [] })
    cancelTimer = schedule(() => {
      cancelTimer = undefined
      if (!isCurrent()) return
      void gate.check({ language: snapshot.language, sourceCode: snapshot.sourceCode, contentVersion: snapshot.contentVersion, signal: active.signal }).then(
        (result) => {
          if (!isCurrent()) return
          if (result.language !== snapshot.language || result.contentVersion !== snapshot.contentVersion || result.status !== 'completed') {
            publish({ phase: 'unavailable', snapshot, diagnostics: [] }); return
          }
          if (!markers.apply(snapshot, result.diagnostics)) { publish({ phase: 'unavailable', snapshot, diagnostics: [] }); return }
          const errors = result.diagnostics.filter((item) => item.severity === 'error')
          publish({ phase: errors.length ? 'errors' : 'clean', snapshot, diagnostics: errors })
        },
        () => { if (isCurrent()) publish({ phase: 'unavailable', snapshot, diagnostics: [] }) },
      )
    }, options.debounceMs ?? 350)
  }
  const unsubscribe = draft.subscribe(refresh)
  refresh()
  return {
    refresh,
    getSnapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    dispose() {
      if (disposed) return
      disposed = true
      cancel()
      unsubscribe()
      markers.clear()
      gate.dispose()
      listeners.clear()
    },
  }
}
