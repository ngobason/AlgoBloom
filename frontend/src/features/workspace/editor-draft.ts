import type { Language } from './types.ts'

export const editorLanguages: Readonly<Record<Language, 'cpp' | 'python'>> = {
  cpp17: 'cpp', cpp20: 'cpp', python3: 'python',
}

export interface CodeSnapshot {
  readonly problemId: string
  readonly language: Language
  readonly sourceCode: string
  readonly contentVersion: number
}

/** Memory only, owned by one Workspace/problem. No source rewriting or API calls. */
export function createEditorDraftStore(problemId: string) {
  const drafts: Record<Language, string> = { cpp17: '', cpp20: '', python3: '' }
  let snapshot: CodeSnapshot = Object.freeze({ problemId, language: 'cpp20', sourceCode: '', contentVersion: 0 })
  const listeners = new Set<() => void>()
  function publish(language: Language, sourceCode: string) {
    snapshot = Object.freeze({ problemId, language, sourceCode, contentVersion: snapshot.contentVersion + 1 })
    for (const listener of listeners) listener()
  }
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    setSourceCode(sourceCode: string) {
      if (sourceCode === snapshot.sourceCode) return
      drafts[snapshot.language] = sourceCode
      publish(snapshot.language, sourceCode)
    },
    selectLanguage(language: Language) {
      if (language === snapshot.language) return
      publish(language, drafts[language])
    },
  }
}

export type EditorDraftStore = ReturnType<typeof createEditorDraftStore>
