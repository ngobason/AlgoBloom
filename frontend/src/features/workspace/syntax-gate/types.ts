export type SyntaxGateLanguage = 'cpp17' | 'cpp20' | 'python3'

/** One-based lines/columns; columns count UTF-16 code units; end is exclusive. */
export interface SyntaxPosition {
  readonly line: number
  readonly column: number
}

export interface SyntaxDiagnostic {
  readonly message: string
  readonly severity: 'error' | 'warning' | 'info' | 'hint'
  readonly range: {
    readonly start: SyntaxPosition
    readonly end: SyntaxPosition
  }
}

export interface SyntaxGateInput {
  readonly language: SyntaxGateLanguage
  readonly sourceCode: string
  readonly contentVersion: number
  readonly signal: AbortSignal
}

/** Inject a browser-side implementation in Issue #14; no editor/parser dependency. */
export interface SyntaxGatePlugin {
  supports(language: SyntaxGateLanguage): boolean
  check(input: SyntaxGateInput): Promise<readonly SyntaxDiagnostic[]>
  dispose?(): void
}

/** 'completed' means analysis finished, not that the source has no syntax errors. */
export type SyntaxGateResult = {
  readonly language: SyntaxGateLanguage
  readonly contentVersion: number
} & (
  | { readonly status: 'completed'; readonly diagnostics: readonly SyntaxDiagnostic[] }
  | { readonly status: 'unavailable' | 'cancelled' }
)
