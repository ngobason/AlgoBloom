import init, { format } from '@wasm-fmt/clang-format/web'

// The binding owns one WASM runtime per JS realm. Retry a failed initialization;
// share a successful runtime across formatter instances and C++17/C++20.
let ready: Promise<void> | undefined
export function initialize(read?: () => Promise<Uint8Array>) {
  if (!ready) {
    ready = read ? read().then((bytes) => init(new Uint8Array(bytes))) : init()
    void ready.catch(() => { ready = undefined })
  }
  return ready
}

const style = JSON.stringify({
  BasedOnStyle: 'LLVM', IndentWidth: 4, ColumnLimit: 100,
  SortIncludes: 'Never', SortUsingDeclarations: 'Never',
  ReflowComments: 'Never', BreakStringLiterals: false, FixNamespaceComments: false,
})

export function formatCpp(source: string): string {
  // The wrapper releases its native ClangFormat instance in a finally block.
  // Clang-format accepts incomplete code; success is not a syntax verdict.
  return format(source, 'main.cpp', style)
}
