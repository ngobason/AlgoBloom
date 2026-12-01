import { useEffect, useRef, useState } from 'react'
import { Editor } from '@monaco-editor/react'
import type { EditorSurfaceProps } from './CodeEditor.tsx'
import { monaco } from './monaco-runtime.ts'
import { createClientSyntaxGate } from './syntax-gate/index.ts'
import { createMonacoSyntaxMarkers } from './syntax-gate/monaco-diagnostics.ts'
import { createDiagnosticsController } from './syntax-gate/diagnostics-controller.ts'
import SyntaxStatus from './syntax-gate/SyntaxStatus.tsx'

/** One editor; models switch with language. The wrapper disposes the active model,
 * while this owner disposes inactive models when Workspace is unmounted.
 */
export default function MonacoSurface({ draft, ...props }: EditorSurfaceProps) {
  const instance = useRef<monaco.editor.IStandaloneCodeEditor | null>(null)
  const models = useRef(new Set<monaco.editor.ITextModel>())
  const subscriptions = useRef<monaco.IDisposable[]>([])
  const diagnostics = useRef<ReturnType<typeof createDiagnosticsController> | null>(null)
  const [controller, setController] = useState<ReturnType<typeof createDiagnosticsController> | null>(null)

  useEffect(() => () => {
    diagnostics.current?.dispose()
    diagnostics.current = null
    for (const subscription of subscriptions.current) subscription.dispose()
    subscriptions.current = []
    const activeModel = instance.current?.getModel()
    for (const model of models.current) if (model !== activeModel && !model.isDisposed()) model.dispose()
    models.current.clear()
    instance.current = null
  }, [])

  return <div className="monaco-surface"><div className="monaco-editor-host"><Editor {...props} keepCurrentModel={false} saveViewState={false} onMount={(editor, api) => {
    instance.current = editor
    const remember = () => { const model = editor.getModel(); if (model) models.current.add(model) }
    remember()
    diagnostics.current?.dispose()
    const checks = createDiagnosticsController({ draft, gate: createClientSyntaxGate(), markers: createMonacoSyntaxMarkers(editor, monaco) })
    diagnostics.current = checks
    setController(checks)
    subscriptions.current.push(editor.onDidChangeModel(() => { remember(); checks.refresh() }), editor.onDidDispose(() => { checks.dispose(); instance.current = null }))
    props.onMount?.(editor, api)
  }} /></div><SyntaxStatus controller={controller} /></div>
}
