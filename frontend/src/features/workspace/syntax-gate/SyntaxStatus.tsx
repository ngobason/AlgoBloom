import { useSyncExternalStore } from 'react'
import type { createDiagnosticsController, SyntaxCheckState } from './diagnostics-controller.ts'
import { syntaxMessage } from './monaco-diagnostics.ts'

type Controller = ReturnType<typeof createDiagnosticsController>
const subscribe = () => () => {}
const initial: SyntaxCheckState | null = null
const empty = () => initial

export default function SyntaxStatus({ controller }: { controller: Controller | null }) {
  const state = useSyncExternalStore(controller?.subscribe ?? subscribe, controller?.getSnapshot ?? empty, empty)
  return <section className="syntax-status" aria-label="Kiểm tra cú pháp" aria-live="polite" data-phase={state?.phase ?? 'checking'}>
    {(!state || state.phase === 'checking') && <p role="status">Đang kiểm tra cú pháp…</p>}
    {state?.phase === 'clean' && <p role="status">Không phát hiện lỗi cú pháp.</p>}
    {state?.phase === 'errors' && <>
      <p role="status">Phát hiện {state.diagnostics.length} lỗi cú pháp.</p>
      <ul>{state.diagnostics.slice(0, 5).map((item, index) => <li key={index}>
        {syntaxMessage(item)} Dòng {item.range.start.line}, cột {item.range.start.column}.
      </li>)}</ul>
      {state.diagnostics.length > 5 && <p>Và {state.diagnostics.length - 5} vị trí khác.</p>}
    </>}
    {state?.phase === 'unavailable' && <>
      <p role="status">Không thể kiểm tra cú pháp. Vui lòng thử lại.</p>
      <button type="button" className="text-button" onClick={controller?.refresh}>Thử kiểm tra lại</button>
    </>}
  </section>
}
