import type * as Monaco from 'monaco-editor/editor/editor.api'
import type { CodeSnapshot } from '../editor-draft.ts'
import { editorLanguages } from '../editor-draft.ts'
import type { SyntaxDiagnostic } from './types.ts'

export const SYNTAX_MARKER_OWNER = 'algobloom.syntax-gate'

export function syntaxMessage(diagnostic: SyntaxDiagnostic): string {
  if (diagnostic.message.startsWith('Missing token: ')) return `Thiếu “${diagnostic.message.slice('Missing token: '.length)}”.`
  if (diagnostic.message === 'Syntax error.') return 'Có lỗi cú pháp tại vị trí này.'
  return diagnostic.message
}

export interface SyntaxMarkerTarget {
  apply(snapshot: CodeSnapshot, diagnostics: readonly SyntaxDiagnostic[]): boolean
  clear(): void
}

export function createMonacoSyntaxMarkers(
  editor: Pick<Monaco.editor.IStandaloneCodeEditor, 'getModel'>,
  api: { editor: Pick<typeof Monaco.editor, 'setModelMarkers'>; MarkerSeverity: typeof Monaco.MarkerSeverity },
): SyntaxMarkerTarget {
  const touched = new Set<Monaco.editor.ITextModel>()
  const severity = { error: api.MarkerSeverity.Error, warning: api.MarkerSeverity.Warning, info: api.MarkerSeverity.Info, hint: api.MarkerSeverity.Hint }
  return {
    apply(snapshot, diagnostics) {
      const model = editor.getModel()
      if (!model || model.isDisposed() || model.getLanguageId() !== editorLanguages[snapshot.language] || model.getValue() !== snapshot.sourceCode ||
        model.uri.path.split('/')[1] !== snapshot.problemId || model.uri.path.split('/').at(-1) !== snapshot.language) return false
      const markers = diagnostics.map((item): Monaco.editor.IMarkerData => {
        const range = model.validateRange({ startLineNumber: item.range.start.line, startColumn: item.range.start.column,
          endLineNumber: item.range.end.line, endColumn: item.range.end.column })
        // Preserve an empty missing-token range at its exact insertion point.
        return { ...range, message: syntaxMessage(item), severity: severity[item.severity], source: 'Kiểm tra cú pháp' }
      })
      api.editor.setModelMarkers(model, SYNTAX_MARKER_OWNER, markers)
      touched.add(model)
      return true
    },
    clear() {
      for (const model of touched) if (!model.isDisposed()) api.editor.setModelMarkers(model, SYNTAX_MARKER_OWNER, [])
      touched.clear()
    },
  }
}
