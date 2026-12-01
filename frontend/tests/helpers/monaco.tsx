import { useEffect } from 'react'
import type { EditorProps } from '@monaco-editor/react'
import type { EditorLoader } from '../../src/features/workspace/CodeEditor.tsx'

/** UI-only stand-in. Real Monaco/worker behavior is checked in the browser smoke. */
export function FakeMonacoEditor(props: EditorProps) {
  useEffect(() => {
    type MountArgs = Parameters<NonNullable<EditorProps['onMount']>>
    props.onMount?.({} as MountArgs[0], {} as MountArgs[1])
  }, [props.onMount])
  return <textarea aria-label={props.options?.ariaLabel ?? 'Mã nguồn'} value={props.value} data-language={props.language} data-model-path={props.path}
    onChange={(event) => props.onChange?.(event.target.value, {} as Parameters<NonNullable<EditorProps['onChange']>>[1])} />
}

export const loadFakeMonaco: EditorLoader = async () => FakeMonacoEditor
