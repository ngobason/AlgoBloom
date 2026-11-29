import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSyntaxGateRegistry } from '../src/features/workspace/syntax-gate/registry.ts'
import type { SyntaxDiagnostic, SyntaxGateInput, SyntaxGatePlugin } from '../src/features/workspace/syntax-gate/types.ts'

function input(overrides: Partial<SyntaxGateInput> = {}): SyntaxGateInput {
  return { language: 'cpp17', sourceCode: 'int main() {}', contentVersion: 1, signal: new AbortController().signal, ...overrides }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('registry selects injected C++ and Python plugins without running them', () => {
  const registry = createSyntaxGateRegistry()
  let calls = 0
  const cpp: SyntaxGatePlugin = { supports: (language) => language === 'cpp17' || language === 'cpp20', check: async () => { calls++; return [] } }
  const python: SyntaxGatePlugin = { supports: (language) => language === 'python3', check: async () => { calls++; return [] } }
  registry.register(cpp)
  registry.register(python)
  registry.register({ supports: () => true, check: async () => [] })
  assert.equal(registry.getPlugin('cpp17'), cpp)
  assert.equal(registry.getPlugin('cpp20'), cpp)
  assert.equal(registry.getPlugin('python3'), python)
  assert.equal(calls, 0)
})

test('missing plugin is unavailable, never successful empty diagnostics', async () => {
  const registry = createSyntaxGateRegistry()
  registry.register({ supports: (language) => language === 'cpp17', check: async () => [] })
  assert.equal(registry.getPlugin('python3'), undefined)
  const result = await registry.check(input({ language: 'python3', contentVersion: 4 }))
  assert.deepEqual(result, { status: 'unavailable', language: 'python3', contentVersion: 4 })
  assert.equal('diagnostics' in result, false)
  assert.equal((await createSyntaxGateRegistry().check(input())).status, 'unavailable')
})

test('check passes source, language, version and exact signal; preserves neutral diagnostics', async () => {
  const registry = createSyntaxGateRegistry()
  const request = input({ language: 'cpp20', sourceCode: 'int main( {', contentVersion: 8 })
  const diagnostics: SyntaxDiagnostic[] = [{ message: 'Expected closing parenthesis', severity: 'error', range: { start: { line: 1, column: 11 }, end: { line: 1, column: 12 } } }]
  registry.register({ supports: () => true, check: async (received) => {
    assert.deepEqual(received, request)
    assert.equal(received.signal, request.signal)
    return diagnostics
  } })
  assert.deepEqual(await registry.check(request), { status: 'completed', language: 'cpp20', contentVersion: 8, diagnostics })
})

test('an already aborted request never invokes the plugin', async () => {
  const registry = createSyntaxGateRegistry()
  const controller = new AbortController()
  let calls = 0
  registry.register({ supports: () => true, check: async () => { calls++; return [] } })
  controller.abort()
  assert.equal((await registry.check(input({ signal: controller.signal }))).status, 'cancelled')
  assert.equal(calls, 0)
})

test('late completion after abort cannot replace the newer version result', async () => {
  const registry = createSyntaxGateRegistry()
  const oldWork = deferred<readonly SyntaxDiagnostic[]>()
  const controller = new AbortController()
  registry.register({ supports: () => true, check: async (request) => request.contentVersion === 1 ? oldWork.promise : [] })
  const oldResult = registry.check(input({ signal: controller.signal }))
  controller.abort()
  assert.deepEqual(await registry.check(input({ contentVersion: 2 })), { status: 'completed', language: 'cpp17', contentVersion: 2, diagnostics: [] })
  oldWork.resolve([])
  const result = await oldResult
  assert.deepEqual(result, { status: 'cancelled', language: 'cpp17', contentVersion: 1 })
  assert.equal('diagnostics' in result, false)
})

test('plugin rejection after abort is cancellation, not a syntax result', async () => {
  const registry = createSyntaxGateRegistry()
  const work = deferred<readonly SyntaxDiagnostic[]>()
  const controller = new AbortController()
  registry.register({ supports: () => true, check: () => work.promise })
  const result = registry.check(input({ signal: controller.signal }))
  controller.abort()
  work.reject(new Error('Parser stopped'))
  assert.equal((await result).status, 'cancelled')
})

test('uncancelled plugin failure propagates without fabricating a successful check', async () => {
  const registry = createSyntaxGateRegistry()
  const failure = new Error('Implementation failed')
  registry.register({ supports: () => true, check: async () => { throw failure } })
  await assert.rejects(registry.check(input()), (error) => error === failure)
})

test('dispose cleans each registered instance once and forbids reuse', async () => {
  const registry = createSyntaxGateRegistry()
  let cleanups = 0
  const plugin: SyntaxGatePlugin = { supports: () => true, check: async () => [], dispose: () => { cleanups++ } }
  registry.register(plugin)
  registry.register(plugin)
  registry.register({ supports: () => false, check: async () => [] })
  registry.dispose()
  registry.dispose()
  assert.equal(cleanups, 1)
  assert.throws(() => registry.register(plugin), /disposed/)
  assert.throws(() => registry.getPlugin('cpp17'), /disposed/)
  await assert.rejects(registry.check(input()), /disposed/)
})

test('dispose suppresses in-flight results even if a plugin ignores cleanup', async () => {
  const registry = createSyntaxGateRegistry()
  const work = deferred<readonly SyntaxDiagnostic[]>()
  registry.register({ supports: () => true, check: () => work.promise })
  const result = registry.check(input())
  registry.dispose()
  work.resolve([])
  assert.equal((await result).status, 'cancelled')
})

test('cleanup failure does not prevent remaining plugins from being disposed', () => {
  const registry = createSyntaxGateRegistry()
  let cleaned = false
  registry.register({ supports: () => true, check: async () => [], dispose: () => { throw new Error('Cleanup failed') } })
  registry.register({ supports: () => true, check: async () => [], dispose: () => { cleaned = true } })
  assert.throws(() => registry.dispose(), AggregateError)
  assert.equal(cleaned, true)
  assert.doesNotThrow(() => registry.dispose())
})
