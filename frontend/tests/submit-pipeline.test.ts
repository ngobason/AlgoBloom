import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'
import type { CodeSnapshot } from '../src/features/workspace/editor-draft.ts'
import type { FormatInput } from '../src/features/workspace/formatter/client-formatter.ts'
import { createSubmitPipeline } from '../src/features/workspace/submit-pipeline.ts'
import type { SubmitState, SubmitOutcome } from '../src/features/workspace/submit-pipeline.ts'
import type { SyntaxGateInput, SyntaxGateResult, SyntaxDiagnostic } from '../src/features/workspace/syntax-gate/types.ts'
import { createSyntaxGateRegistry } from '../src/features/workspace/syntax-gate/registry.ts'

const problemId = '33333333-3333-4333-8333-333333333301'
const nextProblem = '33333333-3333-4333-8333-333333333302'
const accepted = { submission_id: '44444444-4444-4444-8444-444444444401', job_id: '55555555-5555-4555-8555-555555555502',
  type: 'SUBMISSION_JUDGE', status: 'PENDING', poll_url: '/api/v1/jobs/55555555-5555-4555-8555-555555555502' }
const session: AuthResponse = { access_token: 'unit-test-access', refresh_token: 'unit-test-refresh', token_type: 'Bearer', expires_in: 3600,
  user: { id: '11111111-1111-4111-8111-111111111112', role: 'STUDENT', email: 'student@example.test', full_name: 'Test Student', created_at: '2026-11-24T09:00:00Z' } }
const syntaxError: SyntaxDiagnostic = { message: 'Syntax error.', severity: 'error',
  range: { start: { line: 1, column: 4 }, end: { line: 1, column: 5 } } }
const clean = (input: SyntaxGateInput): SyntaxGateResult => ({ status: 'completed', language: input.language, contentVersion: input.contentVersion, diagnostics: [] })
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function setup(context: TestContext, options: {
  check?: (input: SyntaxGateInput, call: number) => Promise<SyntaxGateResult>
  format?: (input: FormatInput) => Promise<string>
  fetch?: typeof globalThis.fetch
  snapshot?: Partial<CodeSnapshot>
  syntaxCheckTimeoutMs?: number
  session?: AuthResponse | null
} = {}) {
  let draft = createEditorDraftStore(problemId)
  draft.setSourceCode('int main(){return 0;}')
  const listeners = new Set<() => void>()
  const notify = () => { for (const listener of listeners) listener() }
  let detach = draft.subscribe(notify)
  const view = { getSnapshot: () => ({ ...draft.getSnapshot(), ...options.snapshot }),
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } } }
  const checks: SyntaxGateInput[] = []
  const formats: FormatInput[] = []
  const requests: { url: string; init?: RequestInit }[] = []
  const states: SubmitState[] = []
  let gateDisposals = 0
  let formatterDisposals = 0
  const store = createSessionStore('http://localhost:4010')
  if (options.session !== null) store.setSession(options.session ?? session)
  const auth = createAuthSession({ store, baseUrl: 'http://localhost:4010', fetch: async (url, init) => {
    requests.push({ url: String(url), init })
    return options.fetch ? options.fetch(url, init) : Response.json(accepted, { status: 202 })
  } })
  const pipeline = createSubmitPipeline({ auth, draft: view, syntaxCheckTimeoutMs: options.syntaxCheckTimeoutMs,
    createSyntaxGate: () => ({
      async check(input) { checks.push(input); return options.check ? options.check(input, checks.length) : clean(input) },
      dispose() { gateDisposals++ },
    }),
    createFormatter: () => ({
      async format(input) { formats.push(input); return options.format ? options.format(input) : `${input.sourceCode}\n` },
      dispose() { formatterDisposals++ },
    }),
  })
  pipeline.subscribe(() => states.push(pipeline.getSnapshot()))
  context.after(() => { pipeline.dispose(); detach() })
  return { pipeline, checks, formats, requests, states, auth, view,
    edit: (source: string) => draft.setSourceCode(source),
    language: (language: CodeSnapshot['language']) => draft.selectLanguage(language),
    problem(id: string) { detach(); draft = createEditorDraftStore(id); draft.setSourceCode('int main() {}'); detach = draft.subscribe(notify); notify() },
    gateDisposals: () => gateDisposals, formatterDisposals: () => formatterDisposals,
  }
}
function expectBlocked(result: SubmitOutcome, reason: string) {
  assert.equal(result.phase, 'blocked')
  if (result.phase !== 'blocked') throw new Error('Expected blocked result')
  assert.equal(result.reason, reason)
  return result
}

for (const [language, source, formatted] of [
  ['cpp17', 'int main(){return 0;}', 'int main() { return 0; }\n'],
  ['cpp20', 'int main(){return 0;}', 'int main() { return 0; }\n'],
  ['python3', 'print( 42 )', 'print(42)\n'],
] as const) {
  test(`${language}: original syntax -> format -> formatted syntax -> authenticated POST 202`, async (context) => {
    const state = setup(context, { format: async () => formatted })
    state.language(language)
    state.edit(source)
    assert.equal(state.pipeline.getSnapshot().phase, 'idle')
    const original = state.view.getSnapshot()
    const result = await state.pipeline.submit(original)
    assert.equal(result.phase, 'accepted')
    if (result.phase === 'accepted') assert.deepEqual(result.submission, accepted)
    assert.equal(state.checks.length, 2)
    assert.equal(state.checks[0].sourceCode, source)
    assert.equal(state.checks[1].sourceCode, formatted)
    for (const check of state.checks) {
      assert.equal(check.language, language)
      assert.equal(check.contentVersion, original.contentVersion)
      assert.equal(check.signal, state.formats[0].signal)
    }
    assert.equal(state.requests.length, 1)
    assert.equal(state.requests[0].url, 'http://localhost:4010/api/v1/submissions')
    assert.equal(state.requests[0].init?.method, 'POST')
    assert.equal(state.requests[0].init?.signal, state.checks[0].signal)
    assert.equal(new Headers(state.requests[0].init?.headers).get('Authorization'), 'Bearer unit-test-access')
    assert.deepEqual(JSON.parse(String(state.requests[0].init?.body)), { problem_id: problemId, language, source_code: formatted })
    assert.deepEqual(state.view.getSnapshot(), original, 'Formatter must never mutate the editor draft')
    assert.deepEqual(state.states.map(({ phase }) => phase).slice(-5), ['validating', 'formatting', 'validating', 'submitting', 'accepted'])
  })
}

for (const snapshot of [
  { problemId: 'not-a-uuid' }, { language: 'rust' as 'cpp20' }, { sourceCode: '' },
  { sourceCode: 'x'.repeat(65537) }, { contentVersion: -1 },
]) {
  test(`invalid snapshot ${Object.keys(snapshot)[0]} is blocked before syntax, format or POST`, async (context) => {
    const state = setup(context, { snapshot })
    expectBlocked(await state.pipeline.submit(), 'invalid-input')
    assert.equal(state.checks.length + state.formats.length + state.requests.length, 0)
  })
}

for (const diagnostic of [syntaxError, { ...syntaxError, message: 'Missing token: }', range: {
  start: { line: 1, column: 10 }, end: { line: 1, column: 10 },
} }]) {
  test(`${diagnostic.message} blocks submission and retains its exact diagnostic location`, async (context) => {
    const state = setup(context, { check: async (input) => ({ ...clean(input), status: 'completed', diagnostics: [diagnostic] }) })
    const blocked = expectBlocked(await state.pipeline.submit(), 'syntax-error')
    assert.equal(blocked.stage, 'original')
    assert.deepEqual(blocked.diagnostics, [diagnostic])
    assert.equal(state.formats.length + state.requests.length, 0)
  })
}

for (const mode of ['unavailable', 'cancelled', 'exception', 'metadata'] as const) {
  test(`Syntax Gate ${mode} never sends POST`, async (context) => {
    const state = setup(context, { check: async (input) => {
      if (mode === 'exception') throw new Error('Parser failed')
      if (mode === 'metadata') return { ...clean(input), contentVersion: input.contentVersion - 1 }
      return { ...clean(input), status: mode }
    } })
    expectBlocked(await state.pipeline.submit(), 'syntax-unavailable')
    assert.equal(state.requests.length + state.formats.length, 0)
  })
}

test('a hanging Syntax Gate times out, aborts, and cannot publish a late success', async (context) => {
  const pending = deferred<SyntaxGateResult>()
  const state = setup(context, { check: () => pending.promise, syntaxCheckTimeoutMs: 10 })
  expectBlocked(await state.pipeline.submit(), 'syntax-unavailable')
  assert.equal(state.checks[0].signal.aborted, true)
  const terminal = state.pipeline.getSnapshot()
  pending.resolve(clean(state.checks[0]))
  await setImmediate()
  assert.equal(state.pipeline.getSnapshot(), terminal)
  assert.equal(state.requests.length, 0)
})

test('warnings do not block an otherwise completed Syntax Gate', async (context) => {
  const state = setup(context, { check: async (input) => ({ ...clean(input), status: 'completed', diagnostics: [{ ...syntaxError, severity: 'warning' }] }) })
  assert.equal((await state.pipeline.submit()).phase, 'accepted')
})

test('Formatter failure is distinct from syntax/API failures and never POSTs', async (context) => {
  const state = setup(context, { format: async () => { throw new Error('Private implementation error') } })
  const result = await state.pipeline.submit()
  assert.equal(result.phase, 'error')
  if (result.phase === 'error') { assert.equal(result.reason, 'formatter'); assert.doesNotMatch(result.message, /Private/) }
  assert.equal(state.checks.length, 1)
  assert.equal(state.requests.length, 0)
})

for (const source of ['', 'x'.repeat(65537)]) {
  test(`invalid formatted length ${source.length} is blocked before second parse/POST`, async (context) => {
    const state = setup(context, { format: async () => source })
    assert.equal(expectBlocked(await state.pipeline.submit(), 'invalid-input').stage, 'formatted')
    assert.equal(state.checks.length, 1)
    assert.equal(state.requests.length, 0)
  })
}

test('formatted Unicode counts code points and sends exactly the validated output', async (context) => {
  const formatted = '// 😀' + 'x'.repeat(65532)
  assert.equal(Array.from(formatted).length, 65536)
  assert.equal(formatted.length, 65537)
  const state = setup(context, { format: async () => formatted })
  assert.equal((await state.pipeline.submit()).phase, 'accepted')
  assert.equal(JSON.parse(String(state.requests[0].init?.body)).source_code, formatted)
})

test('syntax errors introduced by formatting are blocked before POST', async (context) => {
  const state = setup(context, { check: async (input, call) => call === 1 ? clean(input) : { ...clean(input), status: 'completed', diagnostics: [syntaxError] } })
  const result = expectBlocked(await state.pipeline.submit(), 'syntax-error')
  assert.equal(result.stage, 'formatted')
  assert.equal(state.requests.length, 0)
})

for (const change of ['code', 'language', 'problem', 'logout', 'account'] as const) {
  test(`${change} change while checking cancels immediately and never POSTs`, async (context) => {
    const pending = deferred<SyntaxGateResult>()
    const state = setup(context, { check: () => pending.promise })
    const work = state.pipeline.submit()
    if (change === 'code') state.edit('int main() {return 1;}')
    if (change === 'language') state.language('python3')
    if (change === 'problem') state.problem(nextProblem)
    if (change === 'logout') state.auth.store.logout()
    if (change === 'account') state.auth.store.setSession({ ...session, user: { ...session.user, id: '11111111-1111-4111-8111-111111111113' } })
    expectBlocked(await work, ['logout', 'account'].includes(change) ? 'session-changed' : 'snapshot-changed')
    assert.equal(state.checks[0].signal.aborted, true)
    pending.resolve(clean(state.checks[0]))
    await setImmediate()
    assert.equal(state.requests.length, 0)
  })
}

test('editing during formatting discards the formatted output and cancels before POST', async (context) => {
  const pending = deferred<string>()
  const state = setup(context, { format: () => pending.promise })
  const work = state.pipeline.submit()
  await setImmediate()
  assert.equal(state.pipeline.getSnapshot().phase, 'formatting')
  state.edit('new code')
  expectBlocked(await work, 'snapshot-changed')
  assert.equal(state.formats[0].signal?.aborted, true)
  pending.resolve('old formatted code')
  await setImmediate()
  assert.equal(state.checks.length, 1)
  assert.equal(state.requests.length, 0)
})

test('late old result cannot overwrite an accepted newer attempt', async (context) => {
  const pending = deferred<SyntaxGateResult>()
  const state = setup(context, { check: async (input, call) => call === 1 ? pending.promise : clean(input) })
  const old = state.pipeline.submit()
  state.edit('int main() {}')
  assert.equal((await state.pipeline.submit()).phase, 'accepted')
  const newest = state.pipeline.getSnapshot()
  pending.resolve(clean(state.checks[0]))
  expectBlocked(await old, 'snapshot-changed')
  await setImmediate()
  assert.equal(state.pipeline.getSnapshot(), newest)
  assert.equal(state.requests.length, 1)
})

test('double-submit returns busy without overwriting the running attempt', async (context) => {
  const pending = deferred<SyntaxGateResult>()
  const state = setup(context, { check: async (input, call) => call === 1 ? pending.promise : clean(input) })
  const work = state.pipeline.submit()
  const current = state.pipeline.getSnapshot()
  expectBlocked(await state.pipeline.submit(), 'busy')
  assert.equal(state.pipeline.getSnapshot(), current)
  assert.equal(state.checks.length, 1)
  pending.resolve(clean(state.checks[0]))
  assert.equal((await work).phase, 'accepted')
  assert.equal(state.requests.length, 1)
})

test('external abort stops a noncooperative Syntax Gate and permits an explicit new attempt', async (context) => {
  const pending = deferred<SyntaxGateResult>()
  const state = setup(context, { check: async (input, call) => call === 1 ? pending.promise : clean(input) })
  const controller = new AbortController()
  const work = state.pipeline.submit(state.view.getSnapshot(), controller.signal)
  controller.abort()
  expectBlocked(await work, 'cancelled')
  assert.equal(state.requests.length, 0)
  assert.equal((await state.pipeline.submit()).phase, 'accepted')
  pending.reject(new Error('Ignored late parser failure'))
  await setImmediate()
  assert.equal(state.pipeline.getSnapshot().phase, 'accepted')
})

test('already aborted signal and stale snapshot never run syntax or POST', async (context) => {
  const state = setup(context)
  const controller = new AbortController()
  controller.abort()
  expectBlocked(await state.pipeline.submit(state.view.getSnapshot(), controller.signal), 'cancelled')
  const old = state.view.getSnapshot()
  state.edit('int main() {}')
  expectBlocked(await state.pipeline.submit(old), 'snapshot-changed')
  assert.equal(state.checks.length + state.requests.length, 0)
})

test('token rotation preserves the pipeline while re-login to the same user invalidates it', async (context) => {
  const pending = deferred<SyntaxGateResult>()
  const state = setup(context, { check: async (input, call) => call === 1 ? pending.promise : clean(input) })
  const work = state.pipeline.submit()
  const current = state.auth.store.getSession()!
  state.auth.store.updateTokens({ ...session, access_token: 'rotated-unit-test', refresh_token: 'rotated-refresh-unit-test' }, current)
  assert.equal(state.checks[0].signal.aborted, false)
  pending.resolve(clean(state.checks[0]))
  assert.equal((await work).phase, 'accepted')
  assert.equal(new Headers(state.requests[0].init?.headers).get('Authorization'), 'Bearer rotated-unit-test')
  state.auth.store.setSession(session)
  assert.equal(state.pipeline.getSnapshot().phase, 'idle')
})

for (const current of [null, { ...session, user: { ...session.user, role: 'TEACHER' as const } }]) {
  test(`${current ? 'TEACHER' : 'anonymous'} cannot submit from the pipeline`, async (context) => {
    const state = setup(context, { session: current })
    expectBlocked(await state.pipeline.submit(), 'unauthenticated')
    assert.equal(state.checks.length + state.requests.length, 0)
  })
}

test('the final pre-POST guard catches synchronous edits at the submitting transition', async (context) => {
  const state = setup(context)
  state.pipeline.subscribe(() => { if (state.pipeline.getSnapshot().phase === 'submitting') state.edit('int x;') })
  expectBlocked(await state.pipeline.submit(), 'snapshot-changed')
  assert.equal(state.requests.length, 0)
})

for (const [status, body] of [[200, accepted], [204, null], [202, {}], [202, { ...accepted, type: 'PROBLEM_GENERATE' }],
  [202, { ...accepted, submission_id: undefined }], [202, { ...accepted, status: 'PUBLISHED' }]] as const) {
  test(`HTTP ${status} / ${String(body && 'submission_id' in body ? body.submission_id : 'missing')} only accepts a valid Contract 202`, async (context) => {
    const state = setup(context, { fetch: async () => status === 204 ? new Response(null, { status }) : Response.json(body, { status }) })
    const result = await state.pipeline.submit()
    assert.equal(result.phase, 'error')
    if (result.phase === 'error') assert.equal(result.reason, 'api')
    assert.equal(state.requests.length, 1)
    assert.equal(state.states.some(({ phase }) => phase === 'accepted'), false)
  })
}

test('HTTP errors preserve status and do not retry POST', async (context) => {
  const state = setup(context, { fetch: async () => Response.json({ error: 'Rejected' }, { status: 422 }) })
  const result = await state.pipeline.submit()
  assert.equal(result.phase, 'error')
  if (result.phase === 'error') { assert.equal(result.reason, 'api'); assert.equal(result.status, 422); assert.equal(result.outcomeUnknown, false) }
  assert.equal(state.requests.length, 1)
})

test('network loss after POST is uncertain and never triggers an automatic retry', async (context) => {
  const state = setup(context, { fetch: async () => { throw new TypeError('Connection lost after sending') } })
  const result = await state.pipeline.submit()
  assert.equal(result.phase, 'error')
  if (result.phase === 'error') { assert.equal(result.reason, 'api'); assert.equal(result.outcomeUnknown, true) }
  await setImmediate()
  assert.equal(state.requests.length, 1)
})

test('logout while POST is in flight discards even a late 202 and does not retry', async (context) => {
  const response = deferred<Response>()
  const state = setup(context, { fetch: () => response.promise })
  const work = state.pipeline.submit()
  await setImmediate()
  assert.equal(state.requests.length, 1)
  state.auth.store.logout()
  assert.equal(expectBlocked(await work, 'session-changed').outcomeUnknown, true)
  const terminal = state.pipeline.getSnapshot()
  response.resolve(Response.json(accepted, { status: 202 }))
  await setImmediate()
  assert.equal(state.pipeline.getSnapshot(), terminal)
  assert.equal(state.requests.length, 1)
})

test('dispose aborts, unsubscribes, and cleans only pipeline-owned services exactly once', async (context) => {
  const editorGate = createSyntaxGateRegistry()
  let editorDisposals = 0
  editorGate.register({ supports: () => true, check: async () => [], dispose: () => { editorDisposals++ } })
  context.after(() => editorGate.dispose())
  const pending = deferred<SyntaxGateResult>()
  const state = setup(context, { check: () => pending.promise })
  const work = state.pipeline.submit()
  state.pipeline.dispose()
  state.pipeline.dispose()
  expectBlocked(await work, 'disposed')
  assert.equal(state.checks[0].signal.aborted, true)
  assert.equal(state.gateDisposals(), 1)
  assert.equal(state.formatterDisposals(), 1)
  assert.equal(editorDisposals, 0)
  assert.equal((await editorGate.check({ ...state.checks[0], signal: new AbortController().signal })).status, 'completed')
  const idle = state.pipeline.getSnapshot()
  state.edit('another draft')
  state.auth.store.logout()
  pending.resolve(clean(state.checks[0]))
  await setImmediate()
  assert.equal(state.pipeline.getSnapshot(), idle)
  expectBlocked(await state.pipeline.submit(), 'disposed')
  assert.equal(state.requests.length, 0)
})
