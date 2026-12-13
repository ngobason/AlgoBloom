import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import type { TestContext } from 'node:test'
import { act, StrictMode } from 'react'
import { JSDOM } from 'jsdom'
import WorkspacePage from '../src/features/workspace/WorkspacePage.tsx'
import BigOAnalysisDrawer from '../src/features/workspace/BigOAnalysisDrawer.tsx'
import { createEditorDraftStore } from '../src/features/workspace/editor-draft.ts'
import { createWorkspaceSubmitStore } from '../src/features/workspace/workspace-submit-store.ts'
import { createSubmitPipeline } from '../src/features/workspace/submit-pipeline.ts'
import { createSubmissionTracker } from '../src/features/workspace/submission-tracker.ts'
import type { SubmissionPollingOptions } from '../src/features/workspace/submission-tracker.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import { loadFakeMonaco } from './helpers/monaco.tsx'
import type { AuthResponse } from '../src/features/auth/types.ts'
import type { SyntaxGateInput, SyntaxGateResult } from '../src/features/workspace/syntax-gate/types.ts'
import type { FormatInput } from '../src/features/workspace/formatter/client-formatter.ts'
import type { ProblemDetail } from '../src/features/workspace/types.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const { render, screen, fireEvent, cleanup, waitFor } = await import('@testing-library/react')
dom.window.HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
dom.window.HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
afterEach(cleanup)

const id = '33333333-3333-4333-8333-333333333301'
const nextId = '33333333-3333-4333-8333-333333333302'
const userId = '11111111-1111-4111-8111-111111111112'
const date = '2026-11-24T09:00:00Z'
const accepted = { submission_id: '44444444-4444-4444-8444-444444444401', job_id: '55555555-5555-4555-8555-555555555502',
  type: 'SUBMISSION_JUDGE', status: 'PENDING', poll_url: '/api/v1/jobs/55555555-5555-4555-8555-555555555502' }
const session: AuthResponse = { access_token: 'unit-access', refresh_token: 'unit-refresh', token_type: 'Bearer', expires_in: 3600,
  user: { id: userId, role: 'STUDENT', email: 'student@example.test', full_name: 'Student Test', created_at: date } }
function problem(problemId: string): ProblemDetail {
  return { id: problemId, slug: 'test-problem', title: `Problem ${problemId}`, difficulty: 1600, tags: [], status: 'PUBLISHED',
    created_at: date, updated_at: date, created_by: userId, time_limit_ms: 2000, memory_limit_mb: 256, target_complexity: 'O(N)',
    statement_md: '**Problem content**', input_format_md: 'Input', output_format_md: 'Output', constraints_md: 'N <= 100', sample_cases: [], subtask_tiers: [] }
}
const clean = (input: SyntaxGateInput): SyntaxGateResult => ({ status: 'completed', language: input.language, contentVersion: input.contentVersion, diagnostics: [] })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

// Only the deadline scenario uses this injected clock. React/DOM waits and the
// other tracker scenarios retain their normal timers and production defaults.
function createDeadlineClock() {
  let time = 0
  let nextId = 0
  const tasks = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => time,
    schedule(callback: () => void, delay: number) {
      const key = ++nextId
      tasks.set(key, { at: time + delay, callback })
      return () => { tasks.delete(key) }
    },
    advance(ms: number) {
      time += ms
      for (const [key, task] of [...tasks].sort((a, b) => a[1].at - b[1].at)) {
        if (tasks.has(key) && task.at <= time) { tasks.delete(key); task.callback() }
      }
    },
    pending: () => tasks.size,
  }
}

async function setup(context: TestContext, options: {
  check?: (input: SyntaxGateInput, call: number) => Promise<SyntaxGateResult>
  format?: (input: FormatInput) => Promise<string>
  post?: (init?: RequestInit) => Promise<Response>
  strict?: boolean
  session?: AuthResponse | null
  readResult?: typeof globalThis.fetch
  analyze?: typeof globalThis.fetch
  polling?: SubmissionPollingOptions
} = {}) {
  const posts: RequestInit[] = []
  const analyses: RequestInit[] = []
  const requests: string[] = []
  const gets: { url: string; etag: string | null }[] = []
  const checks: SyntaxGateInput[] = []
  const formats: FormatInput[] = []
  let creations = 0
  let disposals = 0
  const store = createSessionStore('http://localhost:4010')
  if (options.session !== null) store.setSession(options.session ?? session)
  const auth = createAuthSession({ store, baseUrl: 'http://localhost:4010', fetch: async (url, init) => {
    requests.push(`${init?.method ?? 'GET'} ${String(url)}`)
    if (String(url).endsWith('/analyze')) {
      analyses.push(init!)
      return options.analyze ? options.analyze(url, init) : Response.json({})
    }
    if (String(url).endsWith('/submissions') && init?.method === 'POST') {
      posts.push(init)
      return options.post ? options.post(init) : Response.json(accepted, { status: 202 })
    }
    if (/\/(jobs|submissions)\//.test(String(url))) {
      return options.readResult ? options.readResult(url, init) : Response.json({}, { status: 404 })
    }
    assert.match(String(url), /\/problems\/[^/]+$/)
    const etag = new Headers(init?.headers).get('If-None-Match')
    gets.push({ url: String(url), etag })
    return etag ? new Response(null, { status: 304 })
      : Response.json(problem(String(url).split('/').at(-1)!), { headers: { ETag: 'W/"submit-problem"' } })
  } })
  const factory = (base: Parameters<typeof createSubmitPipeline>[0]) => {
    creations++
    return createSubmitPipeline({ ...base,
      createSyntaxGate: () => ({
        async check(input) { checks.push(input); return options.check ? options.check(input, checks.length) : clean(input) },
        dispose() { disposals++ },
      }),
      createFormatter: () => ({
        async format(input) { formats.push(input); return options.format ? options.format(input) : `${input.sourceCode}\n` },
        dispose() {},
      }),
    })
  }
  const page = (problemId: string) => <WorkspacePage auth={auth} problemId={problemId} onLogout={auth.logout}
    editorLoader={loadFakeMonaco} submitPipelineFactory={factory}
    submissionTrackerFactory={(base) => createSubmissionTracker({ ...base, ...options.polling })} />
  const root = (problemId: string) => options.strict ? <StrictMode>{page(problemId)}</StrictMode> : page(problemId)
  const view = render(root(id))
  context.after(() => view.unmount())
  if (options.session !== null) await screen.findByRole('heading', { name: `Problem ${id}` })
  await screen.findByRole('textbox', { name: 'Mã nguồn' })
  return { posts, analyses, requests, gets, checks, formats, auth, view, creations: () => creations, disposals: () => disposals,
    changeProblem: (problemId: string) => view.rerender(root(problemId)) }
}
function write(source = 'int main(){return 0;}') { fireEvent.change(screen.getByRole('textbox', { name: 'Mã nguồn' }), { target: { value: source } }) }
function submitButton() { return screen.getByRole('button', { name: 'Nộp bài' }) as HTMLButtonElement }
function submit() { fireEvent.click(submitButton()) }
const uncertaintyMessage = 'Chưa xác định được máy chủ đã tiếp nhận bài hay chưa. Nộp lại có thể tạo bài trùng.'
const riskLabel = 'Tôi hiểu nguy cơ nộp trùng và muốn nộp lại.'
const resumeLabel = 'Tiếp tục theo dõi'

function judgeJob(status = 'COMPLETED') { return { id: accepted.job_id, type: 'SUBMISSION_JUDGE', status, created_at: date, updated_at: date } }
function judged(status = 'TLE', score: number | null = 50) { return { id: accepted.submission_id, problem_id: id, student_id: userId,
  language: 'cpp20', source_code: 'int main() {}', status, score, created_at: date, max_time_ms: null, max_memory_kb: null,
  subtask_timings: [{ tier: 1, max_n: 100, status: 'AC', time_ms: 4, memory_kb: 3200, passed_cases: 5, total_cases: 5 },
    { tier: 3, max_n: 10000, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0, total_cases: 5 }] } }

test('accepted starts one serial tracker in StrictMode and renders pending/running before final result', async (context) => {
  const jobs = [deferred<Response>(), deferred<Response>(), deferred<Response>()]
  let gets = 0
  const state = await setup(context, { strict: true, polling: { intervalMs: 5 }, readResult: async (url) => {
    if (String(url).includes('/jobs/')) return jobs[gets++].promise
    return Response.json(judged())
  } })
  write(); submit()
  await screen.findByText('Đang chờ chấm.')
  await act(async () => jobs[0].resolve(Response.json(judgeJob('PENDING'))))
  await waitFor(() => assert.equal(gets, 2))
  await act(async () => jobs[1].resolve(Response.json(judgeJob('RUNNING'))))
  await screen.findByText('Đang chấm bài.')
  await waitFor(() => assert.equal(gets, 3))
  await act(async () => jobs[2].resolve(Response.json(judgeJob())))
  await screen.findByText('TLE — Quá thời gian', { selector: 'strong' })
  assert.equal(state.posts.length, 1)
  assert.equal(gets, 3)
  assert.ok(screen.getByText('50'))
  const table = screen.getByRole('table', { name: 'Kết quả theo từng tầng' })
  assert.equal(table.querySelectorAll('tbody tr').length, 2)
  assert.equal(table.querySelectorAll('.subtask-tle').length, 1)
  assert.equal(screen.queryByText(/Thời gian tối đa:/), null)
  assert.equal(screen.queryByText(/Bộ nhớ tối đa:/), null)
})

for (const verdict of ['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'IE']) {
  test(`renders ${verdict} only from valid SubmissionDetail`, async (context) => {
    const state = await setup(context, { readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged(verdict)) })
    write(); submit()
    await screen.findByText(new RegExp(`^${verdict} —`), { selector: 'strong' })
    assert.equal(state.posts.length, 1)
  })
}

for (const mode of ['failed', 'pending-result', 'null-score', '403', '404', '401', 'timeout'] as const) {
  test(`tracking ${mode} retains accepted IDs and does not fabricate a final verdict`, async (context) => {
    const clock = mode === 'timeout' ? createDeadlineClock() : undefined
    const state = await setup(context, { polling: clock ? { maxDurationMs: 20, requestTimeoutMs: 1000, now: clock.now, schedule: clock.schedule } : undefined, readResult: async (url) => {
      if (mode === 'timeout') return new Promise(() => {})
      if (['401', '403', '404'].includes(mode)) return Response.json({}, { status: Number(mode) })
      if (String(url).includes('/jobs/')) return Response.json(judgeJob(mode === 'failed' ? 'FAILED' : 'COMPLETED'))
      return Response.json(mode === 'null-score' ? judged('AC', null) : judged('PENDING'))
    } })
    write(); submit()
    if (mode === 'failed') await screen.findByText('Tác vụ chấm thất bại.')
    else if (mode === 'pending-result') await screen.findByText('Đã xử lý tác vụ chấm, đang chờ kết quả bài nộp cuối cùng.')
    else if (mode === 'timeout') {
      await screen.findByText('Đang chờ chấm.')
      act(() => clock!.advance(19))
      assert.equal(screen.queryByText('Hết thời gian theo dõi, chưa kết luận bài chấm thất bại.'), null)
      act(() => clock!.advance(1))
      await screen.findByText('Hết thời gian theo dõi, chưa kết luận bài chấm thất bại.')
      assert.equal(clock!.pending(), 0, 'Deadline and request timers are cleaned after timeout')
    }
    else if (mode === '401') await waitFor(() => assert.equal(state.auth.store.getSession(), null))
    else await waitFor(() => assert.ok(document.querySelector('.submission-result-panel[data-phase="error"], .submission-result-panel[data-phase="cancelled"]')))
    assert.equal(screen.queryByText(/^AC —/, { selector: 'strong' }), null)
    assert.equal(screen.queryByRole('table', { name: 'Kết quả theo từng tầng' }), null)
    if (mode !== '401') assert.ok(screen.getByText(accepted.submission_id))
    assert.equal(screen.queryByRole('button', { name: resumeLabel }) !== null, mode === 'timeout')
    assert.equal(state.posts.length, 1)
  })
}

for (const action of ['problem', 'logout', 'unmount']) {
  test(`${action} aborts result reads and suppresses a late response`, async (context) => {
    const response = deferred<Response>()
    let signal: AbortSignal | null | undefined
    const state = await setup(context, { readResult: async (_url, init) => { signal = init?.signal; return response.promise } })
    write(); submit()
    await screen.findByText('Đang chờ chấm.')
    if (action === 'problem') state.changeProblem(nextId)
    if (action === 'logout') act(() => state.auth.store.logout())
    if (action === 'unmount') state.view.unmount()
    assert.equal(signal?.aborted, true)
    await act(async () => response.resolve(Response.json(judgeJob())))
    assert.equal(screen.queryByText(/^TLE —/, { selector: 'strong' }), null)
    assert.equal(state.posts.length, 1)
  })
}

test('typing, changing language and opening a Problem never auto-submit; pipeline survives rerenders', async (context) => {
  const state = await setup(context)
  assert.equal(state.creations(), 1)
  write()
  fireEvent.change(screen.getByLabelText('Ngôn ngữ lập trình'), { target: { value: 'python3' } })
  write('print(42)')
  assert.equal(state.posts.length + state.checks.length + state.formats.length, 0)
  assert.equal(state.creations(), 1)
  assert.equal(submitButton().disabled, false)
})

test('valid code shows each loading stage, locks double-click, sends formatted payload and shows actual IDs', async (context) => {
  const syntax = deferred<SyntaxGateResult>()
  const formatting = deferred<string>()
  const response = deferred<Response>()
  const state = await setup(context, { check: async (input, call) => call === 1 ? syntax.promise : clean(input),
    format: () => formatting.promise, post: () => response.promise })
  write()
  submit(); submit()
  assert.ok(screen.getByText('Đang kiểm tra cú pháp.'))
  assert.equal(submitButton().disabled, true)
  assert.equal(state.checks.length, 1)
  await act(async () => syntax.resolve(clean(state.checks[0])))
  assert.ok(screen.getByText('Đang định dạng mã nguồn.'))
  assert.equal(submitButton().disabled, true)
  await act(async () => formatting.resolve('int main() { return 0; }\n'))
  assert.ok(screen.getByText('Đang gửi bài.'))
  submit(); submit()
  assert.equal(state.posts.length, 1)
  assert.equal(submitButton().disabled, true)
  await act(async () => response.resolve(Response.json(accepted, { status: 202 })))
  assert.ok(screen.getByText('Bài nộp đã được tiếp nhận.'))
  assert.ok(screen.getByText(accepted.submission_id))
  assert.ok(screen.getByText(accepted.job_id))
  assert.equal(submitButton().disabled, true, 'A second click after a fast 202 must not resubmit the same draft')
  submit()
  assert.equal(state.posts.length, 1)
  assert.equal(state.checks.length, 2)
  assert.deepEqual(JSON.parse(String(state.posts[0].body)), { problem_id: id, language: 'cpp20', source_code: 'int main() { return 0; }\n' })
  assert.equal((screen.getByRole('textbox') as HTMLTextAreaElement).value, 'int main(){return 0;}')
  assert.equal(state.gets.length, 1, 'No Job Polling or submission-result request')
  assert.equal(screen.queryByText('TLE'), null)
})

for (const missing of [false, true]) {
  test(`${missing ? 'missing token' : 'syntax error'} shows count and location and never POSTs`, async (context) => {
    const state = await setup(context, { check: async (input) => ({ ...clean(input), status: 'completed', diagnostics: [{
      severity: 'error', message: missing ? 'Missing token: }' : 'Syntax error.',
      range: { start: { line: 2, column: 8 }, end: { line: 2, column: missing ? 8 : 9 } },
    }] }) })
    write('broken code'); submit()
    await screen.findByText('Có lỗi cú pháp, cần sửa trước khi nộp.')
    assert.ok(screen.getByText('Phát hiện 1 lỗi cú pháp:'))
    assert.ok(screen.getByText(/Dòng 2, cột 8/))
    assert.equal(state.posts.length + state.formats.length, 0)
    assert.equal(submitButton().disabled, false)
  })
}

test('unavailable Syntax Gate blocks POST and supports a manual retry', async (context) => {
  const state = await setup(context, { check: async (input, call) => call === 1 ? { ...clean(input), status: 'unavailable' } : clean(input) })
  write(); submit()
  await screen.findByText('Không thể kiểm tra cú pháp, chưa thể nộp bài. Vui lòng thử lại.')
  assert.equal(state.posts.length, 0)
  submit()
  await screen.findByText('Bài nộp đã được tiếp nhận.')
  assert.equal(state.posts.length, 1)
})

test('Formatter failure leaves code untouched, reports a safe error and never POSTs', async (context) => {
  const state = await setup(context, { format: async () => { throw new Error('Sensitive internal details') } })
  write(); submit()
  await screen.findByText('Không thể định dạng mã nguồn. Hãy kiểm tra mã và thử lại.')
  assert.equal(screen.queryByText(/Sensitive/), null)
  assert.equal(state.posts.length, 0)
  assert.equal((screen.getByRole('textbox') as HTMLTextAreaElement).value, 'int main(){return 0;}')
})

for (const change of ['code', 'language', 'problem'] as const) {
  test(`${change} change while validating cancels the old pipeline work`, async (context) => {
    const work = deferred<SyntaxGateResult>()
    const state = await setup(context, { check: () => work.promise })
    write(); submit()
    if (change === 'code') write('int x;')
    if (change === 'language') fireEvent.change(screen.getByLabelText('Ngôn ngữ lập trình'), { target: { value: 'python3' } })
    if (change === 'problem') state.changeProblem(nextId)
    assert.equal(state.checks[0].signal.aborted, true)
    await act(async () => work.resolve(clean(state.checks[0])))
    assert.equal(state.posts.length, 0)
    assert.equal(screen.queryByText('Bài nộp đã được tiếp nhận.'), null)
    if (change === 'problem') {
      await screen.findByRole('heading', { name: `Problem ${nextId}` })
      assert.equal((screen.getByRole('textbox') as HTMLTextAreaElement).value, '')
      assert.equal(state.creations(), 2)
      assert.equal(state.disposals(), 1)
    }
  })
}

for (const end of ['logout', 'unmount'] as const) {
  test(`${end} disposes the pipeline and ignores late results`, async (context) => {
    const work = deferred<SyntaxGateResult>()
    const state = await setup(context, { check: () => work.promise })
    write(); submit()
    if (end === 'logout') act(() => state.auth.store.logout())
    else state.view.unmount()
    assert.equal(state.checks[0].signal.aborted, true)
    assert.equal(state.disposals(), 1)
    await act(async () => work.resolve(clean(state.checks[0])))
    assert.equal(state.posts.length, 0)
    assert.equal(screen.queryByRole('button', { name: 'Nộp bài' }), null)
  })
}

test('network loss locks resubmission until explicit acknowledgement, even after editing or changing Problems', async (context) => {
  const state = await setup(context, { post: async () => { throw new TypeError('Connection lost') } })
  write(); submit()
  await screen.findByText('Chưa xác định được máy chủ đã tiếp nhận bài hay chưa. Nộp lại có thể tạo bài trùng.')
  assert.equal(submitButton().disabled, true)
  write('int x;')
  assert.equal(submitButton().disabled, true)
  fireEvent.change(screen.getByLabelText('Ngôn ngữ lập trình'), { target: { value: 'python3' } })
  assert.equal(submitButton().disabled, true)
  state.changeProblem(nextId)
  await screen.findByRole('heading', { name: `Problem ${nextId}` })
  assert.ok(screen.getByText('Chưa xác định được máy chủ đã tiếp nhận bài hay chưa. Nộp lại có thể tạo bài trùng.'))
  assert.ok(screen.getByText(id))
  submit()
  assert.equal(state.posts.length, 1)
  write('int main() {}')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Tôi hiểu nguy cơ nộp trùng và muốn nộp lại.' }))
  assert.equal(submitButton().disabled, false)
  submit()
  await waitFor(() => assert.equal(state.posts.length, 2))
  await waitFor(() => assert.equal(submitButton().disabled, true))
})

test('switching Problem while POST is pending retains the uncertainty warning and blocks duplicate submission', async (context) => {
  const response = deferred<Response>()
  const state = await setup(context, { post: () => response.promise })
  write(); submit()
  await screen.findByText('Đang gửi bài.')
  state.changeProblem(nextId)
  await screen.findByRole('heading', { name: `Problem ${nextId}` })
  assert.equal(state.posts[0].signal?.aborted, true)
  assert.ok(screen.getByText('Chưa xác định được máy chủ đã tiếp nhận bài hay chưa. Nộp lại có thể tạo bài trùng.'))
  await act(async () => response.resolve(Response.json(accepted, { status: 202 })))
  assert.equal(screen.queryByText(accepted.submission_id), null)
  assert.equal(submitButton().disabled, true)
  assert.equal(state.posts.length, 1)
})

for (const failure of ['syntax', 'syntax-unavailable', 'formatter', 'formatted-validation', 'input-validation'] as const) {
  test(`unknown delivery -> acknowledged retry -> ${failure}: keeps old warning and consumes acknowledgement`, async (context) => {
    let retry = false
    const state = await setup(context, {
      post: async () => { throw new TypeError('Lost response') },
      check: async (input) => {
        if (retry && failure === 'syntax-unavailable') return { ...clean(input), status: 'unavailable' }
        return retry && failure === 'syntax' ? { ...clean(input), status: 'completed', diagnostics: [{
          severity: 'error', message: 'Syntax error.', range: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } },
        }] } : clean(input)
      },
      format: async (input) => {
        if (retry && failure === 'formatter') throw new Error('Formatter failure')
        return retry && failure === 'formatted-validation' ? 'x'.repeat(65537) : `${input.sourceCode}\n`
      },
    })
    write(); submit()
    await screen.findByText(uncertaintyMessage)
    retry = true
    if (failure === 'input-validation') write('')
    fireEvent.click(screen.getByRole('checkbox', { name: riskLabel }))
    submit()
    const expected = {
      syntax: 'Có lỗi cú pháp, cần sửa trước khi nộp.',
      'syntax-unavailable': 'Không thể kiểm tra cú pháp, chưa thể nộp bài. Vui lòng thử lại.',
      formatter: 'Không thể định dạng mã nguồn. Hãy kiểm tra mã và thử lại.',
      'formatted-validation': 'Mã sau định dạng không đáp ứng giới hạn 1–65.536 ký tự. Hãy kiểm tra, rút gọn mã rồi thử lại.',
      'input-validation': 'Vui lòng chọn ngôn ngữ hợp lệ và nhập mã nguồn từ 1 đến 65.536 ký tự.',
    }[failure]
    await screen.findByText(expected)
    assert.ok(screen.getByText(uncertaintyMessage))
    assert.ok(screen.getByText(id))
    assert.equal(state.posts.length, 1, 'The retry was blocked before POST')
    assert.equal((screen.getByRole('checkbox', { name: riskLabel }) as HTMLInputElement).checked, false)
    assert.equal(submitButton().disabled, true)
    const previousChecks = state.checks.length
    submit()
    assert.equal(state.checks.length, previousChecks, 'Cannot reuse a consumed acknowledgement')
    assert.equal(state.posts.length, 1)
    retry = false
    if (failure === 'input-validation') write()
    fireEvent.click(screen.getByRole('checkbox', { name: riskLabel }))
    submit()
    await waitFor(() => assert.equal(state.posts.length, 2))
    await waitFor(() => assert.equal(submitButton().disabled, true))
    assert.ok(screen.getByText(uncertaintyMessage))
  })
}

test('new 202 only accepts the new request and never resolves the earlier unknown delivery', async (context) => {
  let posts = 0
  const state = await setup(context, { post: async () => {
    if (++posts === 1) throw new TypeError('First response lost')
    return Response.json(accepted, { status: 202 })
  } })
  write(); submit()
  await screen.findByText(uncertaintyMessage)
  assert.equal(screen.queryByRole('button', { name: resumeLabel }), null)
  state.changeProblem(nextId)
  await screen.findByRole('heading', { name: `Problem ${nextId}` })
  write('int x;')
  fireEvent.click(screen.getByRole('checkbox', { name: riskLabel }))
  submit()
  await screen.findByText('Bài nộp đã được tiếp nhận.')
  assert.ok(screen.getByText(accepted.submission_id))
  assert.ok(screen.getByText(uncertaintyMessage))
  assert.ok(screen.getByText('Thông tin tiếp nhận bên trên chỉ áp dụng cho lượt nộp mới; kết quả lượt gửi trước vẫn chưa xác định.'))
  assert.ok(screen.getByText(id), 'Keep the first unknown request’s Problem ID')
  assert.equal((screen.getByRole('checkbox', { name: riskLabel }) as HTMLInputElement).checked, false)
  assert.equal(state.posts.length, 2)
  submit()
  write('int y;')
  submit()
  assert.ok(screen.getByText(uncertaintyMessage))
  assert.equal(submitButton().disabled, true)
  assert.equal(state.posts.length, 2)
})

test('a later uncertain POST retains the first unresolved Problem instead of replacing it', async (context) => {
  const state = await setup(context, { post: async () => { throw new TypeError('Response lost') } })
  write(); submit()
  await screen.findByText(uncertaintyMessage)
  state.changeProblem(nextId)
  await screen.findByRole('heading', { name: `Problem ${nextId}` })
  write('int x;')
  fireEvent.click(screen.getByRole('checkbox', { name: riskLabel }))
  submit()
  await waitFor(() => assert.equal(state.posts.length, 2))
  await waitFor(() => assert.equal(submitButton().disabled, true))
  assert.ok(screen.getByText(id))
  assert.equal((screen.getByRole('checkbox', { name: riskLabel }) as HTMLInputElement).checked, false)
})

for (const newUser of [false, true]) {
  test(`${newUser ? 'another user' : 'a new login by the same user'} clears previous-session uncertainty`, async (context) => {
    const state = await setup(context, { post: async () => { throw new TypeError('Response lost') } })
    write(); submit()
    await screen.findByText(uncertaintyMessage)
    act(() => state.auth.store.updateTokens({ ...session, access_token: 'rotated-unit-access' }, state.auth.store.getSession()!))
    assert.ok(screen.getByText(uncertaintyMessage), 'Token rotation is still the same session')
    act(() => state.auth.store.setSession({ ...session, user: { ...session.user,
      id: newUser ? '11111111-1111-4111-8111-111111111113' : userId } }))
    assert.equal(screen.queryByText(uncertaintyMessage), null)
    assert.equal(screen.queryByRole('checkbox', { name: riskLabel }), null)
    assert.equal(state.posts.length, 1)
  })
}

for (const status of [200, 422]) {
  test(`HTTP ${status} never falsely reports acceptance`, async (context) => {
    const state = await setup(context, { post: async () => Response.json(status === 200 ? accepted : { error: 'Rejected' }, { status }) })
    write(); submit()
    await waitFor(() => assert.ok(screen.getAllByRole('alert').length))
    assert.equal(screen.queryByText('Bài nộp đã được tiếp nhận.'), null)
    assert.equal(state.posts.length, 1)
    assert.equal(submitButton().disabled, status === 200)
  })
}

test('StrictMode creates fresh resources after cleanup; rerender, token rotation and ETag reload keep the draft', async (context) => {
  const state = await setup(context, { strict: true })
  assert.equal(state.creations(), 2)
  assert.equal(state.disposals(), 1)
  write('int main() {}')
  act(() => state.auth.store.updateTokens({ ...session, access_token: 'rotated-test-access' }, state.auth.store.getSession()!))
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
  await waitFor(() => assert.ok(state.gets.some(({ etag }) => etag === 'W/"submit-problem"')))
  await screen.findByRole('heading', { name: `Problem ${id}` })
  assert.equal(state.creations(), 2)
  assert.equal((screen.getByRole('textbox') as HTMLTextAreaElement).value, 'int main() {}')
  submit()
  await screen.findByText('Bài nộp đã được tiếp nhận.')
  assert.equal(state.posts.length, 1)
})

for (const current of [null, { ...session, user: { ...session.user, role: 'TEACHER' as const } }]) {
  test(`${current ? 'TEACHER' : 'anonymous'} has no Submit control even if WorkspacePage is mounted directly`, async (context) => {
    const state = await setup(context, { session: current })
    assert.equal(screen.queryByRole('button', { name: 'Nộp bài' }), null)
    assert.equal(state.creations(), 0)
    assert.equal(state.posts.length, 0)
  })
}

const analysisFixture = { submission_id: accepted.submission_id, detected_complexity: 'O(N^2)', target_complexity: 'O(N log N)',
  bottleneck_summary: '<img src=x onerror=alert(1)>', socratic_hint: 'Consider sorted tails.', guiding_questions: ['First question?', 'Second question?'], cached: false }

for (const nextOutcome of ['rejected', 'accepted'] as const) {
  test(`replacement prevents Analyze of the hidden submission when the new POST is ${nextOutcome}`, async (context) => {
    const replacement = { ...accepted, submission_id: '44444444-4444-4444-8444-444444444402',
      job_id: '55555555-5555-4555-8555-555555555503', poll_url: '/api/v1/jobs/55555555-5555-4555-8555-555555555503' }
    const postStarted = deferred<void>()
    const nextPost = deferred<Response>()
    const oldResponse = deferred<Response>()
    const analyses: { id: string; signal?: AbortSignal | null }[] = []
    let posts = 0
    const auth = createAuthSession({ baseUrl: 'http://localhost:4010', async fetch(url, init) {
      const path = new URL(String(url)).pathname
      if (path === '/api/v1/submissions' && init?.method === 'POST') {
        if (++posts === 1) return Response.json(accepted, { status: 202 })
        postStarted.resolve()
        return nextPost.promise
      }
      if (path.endsWith('/analyze')) {
        assert.equal(init?.method, 'POST')
        const submissionId = path.split('/').at(-2)!
        analyses.push({ id: submissionId, signal: init?.signal })
        return submissionId === accepted.submission_id ? oldResponse.promise
          : Response.json({ ...analysisFixture, submission_id: submissionId, socratic_hint: 'Hint for the replacement.' })
      }
      if (path.startsWith('/api/v1/jobs/')) {
        return Response.json({ ...judgeJob(), id: path.split('/').at(-1) })
      }
      assert.match(path, /^\/api\/v1\/submissions\//)
      return Response.json({ ...judged('AC', 100), id: path.split('/').at(-1) })
    } })
    auth.store.setSession(session)
    const draft = createEditorDraftStore(id)
    const store = createWorkspaceSubmitStore()
    const disconnect = store.connect(auth, draft, (options) => createSubmitPipeline({ ...options,
      createSyntaxGate: () => ({ check: async (input) => clean(input), dispose() {} }),
      createFormatter: () => ({ format: async (input) => input.sourceCode, dispose() {} }),
    }))
    const view = render(<BigOAnalysisDrawer store={store} />)
    context.after(() => { view.unmount(); disconnect() })
    await act(async () => {
      draft.setSourceCode('int main() {}')
      await store.submit()
      await waitFor(() => assert.equal(store.getSnapshot().tracking?.submission?.id, accepted.submission_id))
    })
    assert.equal(store.getAnalysisBlockReason(), undefined)

    let oldAnalysis: ReturnType<typeof store.analyze>
    if (nextOutcome === 'accepted') {
      act(() => { oldAnalysis = store.analyze() })
      assert.ok(screen.getByRole('dialog'))
      assert.deepEqual(analyses.map((request) => request.id), [accepted.submission_id])
    }
    const priorPosts = analyses.length
    let submitting: ReturnType<typeof store.submit>
    await act(async () => {
      draft.setSourceCode('int main() { return 1; }')
      submitting = store.submit()
      await postStarted.promise
    })
    assert.equal(store.getSnapshot().tracking, undefined)
    assert.equal(screen.queryByRole('dialog'), null)
    async function assertAnalyzeBlocked() {
      assert.equal(store.getAnalysisBlockReason(), 'invalid-submission')
      await act(async () => assert.deepEqual(await store.analyze(), { phase: 'blocked', reason: 'invalid-submission' }))
      assert.equal(analyses.length, priorPosts)
      assert.equal(screen.queryByRole('dialog'), null)
    }
    await assertAnalyzeBlocked()

    if (nextOutcome === 'rejected') {
      await act(async () => { nextPost.resolve(new Response(null, { status: 400 })); await submitting })
      assert.equal(store.getSnapshot().state.phase, 'error')
      await assertAnalyzeBlocked()
      assert.deepEqual(analyses, [])
    } else {
      assert.equal(analyses[0].signal?.aborted, true)
      await act(async () => {
        oldResponse.resolve(Response.json(analysisFixture))
        assert.deepEqual(await oldAnalysis, { phase: 'cancelled' })
      })
      assert.equal(store.getSnapshot().tracking, undefined)
      assert.equal(screen.queryByRole('dialog'), null)
      assert.equal(screen.queryByText(analysisFixture.socratic_hint), null)
      await act(async () => {
        nextPost.resolve(Response.json(replacement, { status: 202 }))
        await submitting
        await waitFor(() => assert.equal(store.getSnapshot().tracking?.submission?.id, replacement.submission_id))
      })
      await act(async () => { await store.analyze() })
      assert.ok(screen.getByText('Hint for the replacement.'))
      assert.deepEqual(analyses.map((request) => request.id), [accepted.submission_id, replacement.submission_id])
    }
    assert.equal(posts, 2)
  })
}

for (const verdict of ['TLE', 'CE'] as const) {
  test(`Resume reads the original Submission without another POST or parsing and preserves Big-O for ${verdict}`, async (context) => {
    const response = deferred<Response>()
    const reads: string[] = []
    let details = 0
    const state = await setup(context, { polling: { maxRetries: 0 },
      readResult: async (url, init) => {
        const path = new URL(String(url)).pathname
        reads.push(`${init?.method} ${path}`)
        if (path.includes('/jobs/')) return Response.json(judgeJob())
        return ++details === 1 ? new Response(null, { status: 503 }) : response.promise
      },
      analyze: async () => Response.json(analysisFixture),
    })
    write(); submit()
    const resume = await screen.findByRole('button', { name: resumeLabel })
    assert.ok(screen.getByText(accepted.job_id))
    assert.ok(screen.getByText(accepted.submission_id))
    assert.ok(screen.getByText(/Đã dừng theo dõi do lỗi tạm thời/))
    assert.equal(screen.queryByRole('button', { name: 'Phân tích Big-O' }), null)
    fireEvent.click(resume); fireEvent.click(resume)
    assert.equal(screen.queryByRole('button', { name: resumeLabel }), null)
    await act(async () => response.resolve(Response.json(judged(verdict))))
    assert.ok(await screen.findByText(new RegExp(`^${verdict} —`), { selector: 'strong' }))
    assert.equal(screen.queryByRole('button', { name: resumeLabel }), null)
    assert.deepEqual(reads, [`GET /api/v1/jobs/${accepted.job_id}`,
      `GET /api/v1/submissions/${accepted.submission_id}`, `GET /api/v1/submissions/${accepted.submission_id}`])
    assert.equal(state.posts.length, 1)
    assert.equal(state.checks.length, 2)
    assert.equal(state.formats.length, 1)
    assert.equal(state.analyses.length, 0)
    const analyze = screen.getByRole<HTMLButtonElement>('button', { name: 'Phân tích Big-O' })
    assert.equal(analyze.disabled, verdict === 'CE')
    if (verdict === 'TLE') {
      fireEvent.click(analyze)
      await screen.findByText(analysisFixture.socratic_hint)
      assert.equal(state.analyses.length, 1)
    }
  })
}

for (const verdict of ['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'PENDING', 'RUNNING']) {
  test(`Big-O gate for ${verdict} never automatically calls Analyze`, async (context) => {
    const state = await setup(context, { readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged(verdict)) })
    write(); submit()
    if (verdict === 'PENDING' || verdict === 'RUNNING') {
      await screen.findByText('Đang chờ kết quả chấm để phân tích Big-O.')
      assert.equal(screen.queryByRole('button', { name: 'Phân tích Big-O' }), null)
    } else {
      const button = await screen.findByRole('button', { name: 'Phân tích Big-O' }) as HTMLButtonElement
      assert.equal(button.disabled, verdict === 'CE')
      if (verdict === 'CE') fireEvent.click(button)
    }
    assert.equal(state.analyses.length, 0)
  })
}

for (const { verdict, message } of [
  { verdict: 'IE', message: 'Hệ thống chấm gặp lỗi nội bộ. Chưa thể phân tích Big-O cho bài nộp này.' },
  { verdict: 'AC', message: 'Bài nộp thiếu dữ liệu thời gian chấm để phân tích Big-O.' },
]) {
  test(`${verdict} without timings explains why Analyze is disabled and sends zero POSTs`, async (context) => {
    const state = await setup(context, { readResult: async (url) => Response.json(String(url).includes('/jobs/')
      ? judgeJob() : { ...judged(verdict), subtask_timings: [], compiler_output: 'private-internal-diagnostics' }) })
    write(); submit()
    const button = await screen.findByRole<HTMLButtonElement>('button', { name: 'Phân tích Big-O' })
    assert.equal(button.disabled, true)
    assert.ok(screen.getByText(message))
    fireEvent.click(button)
    assert.equal(screen.queryByRole('dialog'), null)
    assert.equal(screen.queryByText('private-internal-diagnostics'), null)
    assert.equal(state.analyses.length, 0)
  })
}
for (const cached of [false, true]) {
  test(`manual analysis shows all fields safely, cached=${cached}, closes and restores focus`, async (context) => {
    const work = deferred<Response>()
    const state = await setup(context, { strict: true, analyze: () => work.promise,
      readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()) })
    write(); submit()
    const trigger = await screen.findByRole('button', { name: 'Phân tích Big-O' })
    trigger.focus(); fireEvent.click(trigger); fireEvent.click(trigger)
    await screen.findByText('Đang phân tích bài nộp…')
    assert.equal(state.analyses.length, 1)
    assert.equal(document.activeElement, screen.getByRole('button', { name: 'Đóng phân tích' }))
    await act(async () => work.resolve(Response.json({ ...analysisFixture, cached })))
    const dialog = screen.getByRole('dialog')
    assert.ok(screen.getByText('O(N^2)'))
    assert.ok(screen.getByText('O(N log N)'))
    assert.ok(screen.getByText('Consider sorted tails.'))
    assert.deepEqual(Array.from(dialog.querySelectorAll('ol li'), item => item.textContent), ['First question?'])
    assert.ok(screen.getByText('1/2 gợi ý'))
    const requests = [...state.requests]
    fireEvent.click(screen.getByRole('button', { name: 'Gợi ý tiếp' }))
    assert.deepEqual(Array.from(dialog.querySelectorAll('ol li'), item => item.textContent), ['First question?', 'Second question?'])
    assert.ok(screen.getByText('2/2 gợi ý'))
    assert.equal(screen.getByRole<HTMLButtonElement>('button', { name: 'Gợi ý tiếp' }).disabled, true)
    assert.deepEqual(state.requests, requests)
    assert.equal(dialog.querySelector('img,script'), null)
    assert.equal(screen.queryByText('Cached') !== null, cached)
    fireEvent.click(screen.getByRole('button', { name: 'Đóng phân tích' }))
    assert.equal(screen.queryByRole('dialog'), null)
    assert.equal(document.activeElement, trigger)
    assert.equal(state.posts.length, 1)
  })
}
for (const mode of ['422', '429', '500', 'network', 'invalid']) {
  test(`Drawer error ${mode} never assumes CE or retries automatically`, async (context) => {
    const state = await setup(context, { readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()),
      analyze: async () => {
        if (mode === 'network') throw new TypeError('offline')
        return mode === 'invalid' ? Response.json({}) : Response.json({ error: { code: 'VALIDATION_ERROR', message: 'Empirical data unavailable',
          details: [{ field: 'subtask_timings', reason: 'No empirical evidence' }], request_id: 'test' } }, { status: Number(mode) })
      } })
    write(); submit()
    fireEvent.click(await screen.findByRole('button', { name: 'Phân tích Big-O' }))
    await screen.findByRole('button', { name: 'Thử phân tích lại' })
    assert.equal(state.analyses.length, 1)
    assert.equal(screen.queryByText(/Bài nộp lỗi biên dịch/), null)
    if (mode === '422') assert.ok(screen.getByText('subtask_timings: No empirical evidence'))
  })
}
for (const action of ['close', 'problem', 'logout', 'submission']) {
  test(`Drawer ${action} cancels an outstanding request and rejects late hints`, async (context) => {
    const work = deferred<Response>()
    const state = await setup(context, { analyze: () => work.promise, readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()) })
    write(); submit()
    fireEvent.click(await screen.findByRole('button', { name: 'Phân tích Big-O' }))
    await screen.findByText('Đang phân tích bài nộp…')
    if (action === 'close') fireEvent.click(screen.getByRole('button', { name: 'Đóng phân tích' }))
    if (action === 'problem') state.changeProblem(nextId)
    if (action === 'logout') act(() => state.auth.store.logout())
    if (action === 'submission') { write('int x;'); submit() }
    assert.equal(state.analyses[0].signal?.aborted, true)
    await act(async () => work.resolve(Response.json(analysisFixture)))
    assert.equal(screen.queryByRole('dialog'), null)
    assert.equal(screen.queryByText('Consider sorted tails.'), null)
    assert.equal(screen.queryByText('First question?'), null)
    assert.equal(screen.queryByText('Second question?'), null)
  })
}

for (const total of [0, 1, 2, 4, 6]) {
  test(`progressive questions preserve content/order and send zero HTTP requests, available=${total}`, async (context) => {
    const questions = ['  Vì sao <script> này?\nGiữ nguyên dấu.  ', 'Câu hỏi thứ hai?', 'Câu hỏi thứ ba?', 'Câu hỏi thứ tư?', 'Không hiển thị 5', 'Không hiển thị 6'].slice(0, total)
    const state = await setup(context, { strict: true,
      analyze: async () => Response.json({ ...analysisFixture, guiding_questions: questions }),
      readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()) })
    write(); submit()
    fireEvent.click(await screen.findByRole('button', { name: 'Phân tích Big-O' }))
    await screen.findByText(analysisFixture.socratic_hint)
    const requests = [...state.requests]
    const available = Math.min(total, 4)
    const visible = () => Array.from(screen.getByRole('dialog').querySelectorAll('ol li'), (item) => item.textContent)
    assert.deepEqual(visible(), questions.slice(0, Math.min(1, available)))
    assert.ok(screen.getByText(`${Math.min(1, available)}/${available} gợi ý`))
    if (available === 0) assert.ok(screen.getByText('Chưa có câu hỏi định hướng.'))
    if (available <= 1) assert.equal(screen.queryByRole('button', { name: 'Gợi ý tiếp' }), null)
    for (let count = 2; count <= available; count++) {
      const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Gợi ý tiếp' })
      assert.equal(button.disabled, false)
      button.focus()
      fireEvent.click(button)
      assert.equal(document.activeElement, button)
      assert.deepEqual(visible(), questions.slice(0, count))
      assert.ok(screen.getByText(`${count}/${available} gợi ý`))
      assert.equal(button.disabled, count === available)
    }
    if (available > 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Gợi ý tiếp' }))
      assert.deepEqual(visible(), questions.slice(0, available))
    }
    assert.equal(screen.getByRole('dialog').querySelector('script'), null)
    assert.deepEqual(state.requests, requests)
  })
}

test('ordinary rerenders, store notifications and same-session token rotation preserve revealed questions', async (context) => {
  const state = await setup(context, { analyze: async () => Response.json(analysisFixture),
    readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()) })
  write(); submit()
  fireEvent.click(await screen.findByRole('button', { name: 'Phân tích Big-O' }))
  await screen.findByText('First question?')
  fireEvent.click(screen.getByRole('button', { name: 'Gợi ý tiếp' }))
  const requests = [...state.requests]
  state.changeProblem(id)
  write('int changed;')
  act(() => state.auth.store.updateTokens({ ...session, access_token: 'rotated-hint-token' }, state.auth.store.getSession()!))
  assert.ok(screen.getByText('2/2 gợi ý'))
  assert.ok(screen.getByText('Second question?'))
  assert.deepEqual(state.requests, requests)
})

test('late cancelled response cannot replace a reopened drawer or its disclosure progress', async (context) => {
  const old = deferred<Response>()
  let calls = 0
  const state = await setup(context, { analyze: async () => ++calls === 1 ? old.promise
    : Response.json({ ...analysisFixture, guiding_questions: ['New first?', 'New second?'] }),
    readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()) })
  write(); submit()
  const trigger = await screen.findByRole('button', { name: 'Phân tích Big-O' })
  fireEvent.click(trigger)
  await screen.findByText('Đang phân tích bài nộp…')
  fireEvent.click(screen.getByRole('button', { name: 'Đóng phân tích' }))
  assert.equal(state.analyses[0].signal?.aborted, true)
  fireEvent.click(trigger)
  await screen.findByText('New first?')
  fireEvent.click(screen.getByRole('button', { name: 'Gợi ý tiếp' }))
  await act(async () => old.resolve(Response.json(analysisFixture)))
  assert.deepEqual(Array.from(screen.getByRole('dialog').querySelectorAll('ol li'), (item) => item.textContent), ['New first?', 'New second?'])
  assert.ok(screen.getByText('2/2 gợi ý'))
  assert.equal(screen.queryByText('First question?'), null)
  assert.equal(state.analyses.length, 2)
})

for (const action of ['analysis', 'close', 'submission', 'problem'] as const) {
  test(`revealed questions reset after ${action}`, async (context) => {
    let calls = 0
    const state = await setup(context, { analyze: async () => Response.json({ ...analysisFixture,
      guiding_questions: [++calls === 1 ? 'Original first?' : 'Replacement first?', 'Second question?'] }),
      readResult: async (url) => Response.json(String(url).includes('/jobs/') ? judgeJob() : judged()) })
    write(); submit()
    fireEvent.click(await screen.findByRole('button', { name: 'Phân tích Big-O' }))
    await screen.findByText('Original first?')
    fireEvent.click(screen.getByRole('button', { name: 'Gợi ý tiếp' }))
    assert.ok(screen.getByText('2/2 gợi ý'))
    if (action === 'close') fireEvent.click(screen.getByRole('button', { name: 'Đóng phân tích' }))
    if (action === 'submission') { write('int replacement;'); submit() }
    if (action === 'problem') {
      state.changeProblem(nextId)
      assert.equal(screen.queryByRole('dialog'), null)
      assert.equal(screen.queryByText('Second question?'), null)
      state.changeProblem(id)
      await screen.findByRole('textbox', { name: 'Mã nguồn' })
      write(); submit()
    }
    fireEvent.click(await screen.findByRole('button', { name: 'Phân tích Big-O' }))
    await screen.findByText('Replacement first?')
    assert.ok(screen.getByText('1/2 gợi ý'))
    assert.equal(screen.queryByText('Original first?'), null)
    assert.equal(screen.queryByText('Second question?'), null)
    assert.equal(state.analyses.length, 2)
  })
}
