import type { SyntaxGateInput, SyntaxGateLanguage, SyntaxGatePlugin, SyntaxGateResult } from './types.ts'

/** One registry per owner (e.g. Workspace). First registered matching plugin wins.
 * The owner aborts old checks on edits/model switches and compares contentVersion
 * before displaying results. Independent checks are not automatically superseded.
 */
export function createSyntaxGateRegistry() {
  const plugins = new Set<SyntaxGatePlugin>()
  let disposed = false

  function assertActive() {
    if (disposed) throw new Error('Syntax Gate registry has been disposed.')
  }

  function register(plugin: SyntaxGatePlugin): void {
    assertActive()
    plugins.add(plugin)
  }

  function getPlugin(language: SyntaxGateLanguage): SyntaxGatePlugin | undefined {
    assertActive()
    return [...plugins].find((plugin) => plugin.supports(language))
  }

  async function check(input: SyntaxGateInput): Promise<SyntaxGateResult> {
    assertActive()
    const request = { ...input }
    const identity = { language: request.language, contentVersion: request.contentVersion }
    const cancelled = (): SyntaxGateResult => ({ ...identity, status: 'cancelled' })
    if (request.signal.aborted) return cancelled()
    const plugin = getPlugin(request.language)
    if (!plugin) return { ...identity, status: 'unavailable' }
    try {
      const diagnostics = await plugin.check(request)
      // A parser may ignore AbortSignal and still resolve after cancellation.
      if (disposed || request.signal.aborted) return cancelled()
      return { ...identity, status: 'completed', diagnostics }
    } catch (error) {
      if (disposed || request.signal.aborted) return cancelled()
      // Real implementation errors must not appear as successful empty diagnostics.
      throw error
    }
  }

  /** Takes ownership of registered plugins; clean up each instance at most once. */
  function dispose(): void {
    if (disposed) return
    disposed = true
    const registered = [...plugins]
    plugins.clear()
    const errors: unknown[] = []
    for (const plugin of registered) {
      try { plugin.dispose?.() } catch (error) { errors.push(error) }
    }
    if (errors.length) throw new AggregateError(errors, 'Syntax Gate cleanup failed.')
  }

  return { register, getPlugin, check, dispose }
}
