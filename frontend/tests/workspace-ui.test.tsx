import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act, StrictMode } from 'react'
import { JSDOM } from 'jsdom'
import RealApp from '../src/app/App.tsx'
import { loadFakeMonaco } from './helpers/monaco.tsx'
import type { AuthService } from '../src/features/auth/use-session.ts'
import { resolveRoute } from '../src/app/routes.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import type { ProblemDetail } from '../src/features/workspace/types.ts'
import { createApiClient } from '../src/lib/api/client.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, HashChangeEvent: dom.window.HashChangeEvent, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const { render, screen, fireEvent, waitFor, cleanup, within } = await import('@testing-library/react')

const id = '33333333-3333-4333-8333-333333333301'
const secondId = '33333333-3333-4333-8333-333333333302'
const userId = '11111111-1111-4111-8111-111111111112'
const date = '2026-11-24T09:00:00Z'
const etag = 'W/"problem-v1"'
const path = `/student/workspace/${id}`

function App({ auth }: { auth: AuthService }) { return <RealApp auth={auth} editorLoader={loadFakeMonaco} /> }

beforeEach(() => {
  dom.window.history.replaceState(null, '', `/#${path}`)
  dom.window.sessionStorage.clear()
})
afterEach(cleanup)

function session(role: 'TEACHER' | 'STUDENT' = 'STUDENT'): AuthResponse {
  return { access_token: 'test-access', refresh_token: 'test-refresh', token_type: 'Bearer', expires_in: 3600,
    user: { id: userId, email: 'student@example.test', full_name: 'Test Student', role, created_at: date } }
}

function problem(problemId = id, title = 'Longest Increasing Energy Chain'): ProblemDetail {
  return { id: problemId, slug: 'longest-increasing-energy-chain', title, difficulty: 1600, time_limit_ms: 2000,
    memory_limit_mb: 256, target_complexity: 'O(N log N)', status: 'PUBLISHED',
    tags: [{ id: '22222222-2222-4222-8222-222222222201', slug: 'dp', name: 'Dynamic Programming', category: 'ALGORITHM' }],
    created_at: date, created_by: userId, updated_at: date,
    statement_md: 'Find the **longest increasing subsequence**.\n\n- Keep the original order.\n\nUse `N` elements.',
    input_format_md: 'Read **N**, then the array.', output_format_md: 'Print the maximum length.', constraints_md: '`1 <= N <= 100000`',
    sample_cases: [{ input: '6\n10 9 2 5 3 7', output: '3', explanation: 'One subsequence is **[2, 3, 7]**.' }, { input: '1\n5', output: '1' }],
    subtask_tiers: [{ tier: 1, max_n: 100, points: 25, time_limit_ms: 2000 }, { tier: 2, max_n: 1000, points: 25, time_limit_ms: 2000 },
      { tier: 3, max_n: 10000, points: 25, time_limit_ms: 2000 }, { tier: 4, max_n: 100000, points: 25, time_limit_ms: 2000 }],
  }
}

function setup(fetch: typeof globalThis.fetch, role: 'TEACHER' | 'STUDENT' | null = 'STUDENT', baseUrl = 'http://localhost:4010') {
  const store = createSessionStore(baseUrl, dom.window.sessionStorage)
  if (role) store.setSession(session(role))
  return createAuthSession({ baseUrl, store, fetch: (url, init) => {
    if (new URL(String(url)).pathname === '/api/v1/auth/logout') {
      assert.equal(init?.method, 'POST')
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return fetch(url, init)
  } })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => { resolve = res })
  return { promise, resolve }
}

function go(nextPath: string) {
  act(() => {
    dom.window.history.replaceState(null, '', `/#${nextPath}`)
    dom.window.dispatchEvent(new dom.window.HashChangeEvent('hashchange'))
  })
}

async function loaded(title = problem().title) {
  await screen.findByRole('heading', { name: title })
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Tải lại đề' }) as HTMLButtonElement).disabled, false))
}

test('Workspace route is restricted to STUDENT and validates UUID before access', () => {
  assert.deepEqual(resolveRoute(path, 'STUDENT'), { page: 'workspace', problemId: id })
  assert.deepEqual(resolveRoute(path, null), { page: 'login', redirect: '/login' })
  assert.deepEqual(resolveRoute(path, 'TEACHER'), { page: 'dashboard', redirect: '/teacher' })
  for (const suffix of ['', '/bad', `/${id}/extra`, '/%2e%2e']) assert.deepEqual(resolveRoute(`/student/workspace${suffix}`, 'STUDENT'), { page: 'invalid-problem' })
  assert.deepEqual(resolveRoute('/teacher/studio', 'TEACHER'), { page: 'studio' })
  assert.deepEqual(resolveRoute('/student', 'STUDENT'), { page: 'dashboard' })
})

for (const role of [null, 'TEACHER'] as const) {
  test(`${role ?? 'anonymous'} cannot render Workspace or load Problem`, async () => {
    let calls = 0
    render(<App auth={setup(async () => { calls++; return Response.json(problem()) }, role)} />)
    await screen.findByRole('heading', { name: role ? 'Tổng quan giáo viên' : 'Chào mừng trở lại' })
    assert.equal(window.location.hash, role ? '#/teacher' : '#/login')
    assert.equal(screen.queryByRole('heading', { name: 'Code Workspace' }), null)
    assert.equal(calls, 0)
  })
}

test('invalid Workspace UUID displays a useful error and makes no API call', () => {
  go('/student/workspace/not-a-uuid')
  let calls = 0
  render(<App auth={setup(async () => { calls++; return Response.json(problem()) })} />)
  assert.ok(screen.getByRole('heading', { name: 'Mã đề bài không hợp lệ' }))
  assert.equal(calls, 0)
})

test('Student Dashboard validates an initially empty UUID and opens the requested Problem', async () => {
  go('/student')
  let calls = 0
  render(<App auth={setup(async (url) => {
    calls++
    assert.equal(String(url), `http://localhost:4010/api/v1/problems/${id}`)
    return Response.json(problem())
  })} />)
  const input = screen.getByLabelText('Mã đề bài (UUID)') as HTMLInputElement
  assert.equal(input.value, '')
  fireEvent.click(screen.getByRole('button', { name: 'Mở đề bài' }))
  assert.ok(screen.getByRole('alert'))
  fireEvent.change(input, { target: { value: 'invalid' } })
  fireEvent.click(screen.getByRole('button', { name: 'Mở đề bài' }))
  assert.equal(calls, 0)
  assert.equal(window.location.hash, '#/student')
  fireEvent.change(input, { target: { value: id } })
  fireEvent.click(screen.getByRole('button', { name: 'Mở đề bài' }))
  await loaded()
  assert.equal(window.location.hash, `#${path}`)
  assert.equal(calls, 1)
})

test('Problem Panel renders Contract fields and Markdown without exposing internal fields', async () => {
  const requests: string[] = []
  render(<App auth={setup(async (url, init) => {
    requests.push(String(url))
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-access')
    return Response.json({ ...problem(), reference_solution_cpp: 'SECRET_REFERENCE', generator_code: 'SECRET_GENERATOR' })
  })} />)
  await loaded()
  const panel = screen.getByRole('region', { name: 'Đề bài' })
  assert.ok(within(panel).getByText('1600'))
  assert.ok(within(panel).getByText('256 MB'))
  assert.ok(within(panel).getByText('Đã công bố'))
  assert.ok(within(panel).getByText('Dynamic Programming'))
  assert.equal(within(panel).getByText('longest increasing subsequence').tagName, 'STRONG')
  assert.ok(within(panel).getByText('Read', { exact: false }))
  assert.ok(within(panel).getByText('Print the maximum length.'))
  assert.ok(within(panel).getByText('1 <= N <= 100000'))
  assert.equal(screen.getByLabelText('Input ví dụ 1').textContent, '6\n10 9 2 5 3 7')
  assert.equal(screen.getByLabelText('Output ví dụ 1').textContent, '3')
  assert.ok(within(panel).getByText('[2, 3, 7]'))
  assert.equal(screen.getByLabelText('Ví dụ 2').textContent?.includes('Giải thích'), false)
  assert.equal(within(screen.getByRole('table')).getAllByRole('row').length, 5)
  assert.equal(document.body.textContent?.includes('SECRET_REFERENCE'), false)
  assert.equal(document.body.textContent?.includes('SECRET_GENERATOR'), false)
  assert.equal(within(panel).queryByRole('textbox'), null)
  assert.equal(screen.queryByRole('button', { name: /Submit/ }), null)
  assert.equal(requests.length, 1)
})

test('empty optional presentation arrays stay empty without invented samples or tiers', async () => {
  render(<App auth={setup(async () => Response.json({ ...problem(), tags: [], sample_cases: [], subtask_tiers: [] }))} />)
  await loaded()
  assert.ok(screen.getByText('Chưa có nhãn thuật toán.'))
  assert.ok(screen.getByText('Chưa có ví dụ.'))
  assert.ok(screen.getByText('Chưa có thông tin phân tầng.'))
  assert.equal(screen.queryByRole('table'), null)
})

test('loading is visible and reload is locked until the Problem resolves', async () => {
  const work = deferred<Response>()
  render(<App auth={setup(async () => work.promise)} />)
  assert.ok(within(screen.getByRole('region', { name: 'Đề bài' })).getByRole('status', { name: '' }))
  assert.equal((screen.getByRole('button', { name: 'Tải lại đề' }) as HTMLButtonElement).disabled, true)
  await act(async () => { work.resolve(Response.json(problem())) })
  await loaded()
  assert.equal(screen.queryByText('Đang tải đề bài…'), null)
})

for (const failure of ['404', 'network'] as const) {
  test(`${failure} displays a safe error and Retry loads the Problem`, async () => {
    let calls = 0
    render(<App auth={setup(async () => {
      calls++
      if (calls > 1) return Response.json(problem())
      if (failure === 'network') throw new TypeError('SECRET_NETWORK_DETAILS')
      return Response.json({ error: { code: 'NOT_FOUND', message: 'SECRET_BACKEND_DETAILS', details: [], request_id: 'test' } }, { status: 404 })
    })} />)
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent!, failure === '404' ? /Không tìm thấy đề bài/ : /Không tải được đề bài/)
    assert.equal(document.body.textContent?.includes('SECRET_'), false)
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    await loaded()
    assert.equal(calls, 2)
  })
}

test('failed refresh after a Problem 401 returns to Login without stale content', async () => {
  let calls = 0
  const auth = setup(async () => { calls++; return Response.json({}, { status: 401 }) })
  render(<App auth={auth} />)
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(window.location.hash, '#/login')
  assert.equal(auth.store.getSession(), null)
  assert.equal(calls, 2)
  assert.equal(screen.queryByRole('region', { name: 'Đề bài' }), null)
})

for (const status of [401, 403, 404]) {
  test(`successful Problem then reload ${status} removes displayed content and its cached ETag`, async () => {
    let calls = 0
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 2 ? etag : null)
      if (calls === 1) return Response.json(problem(), { headers: { ETag: etag } })
      if (calls === 2) return Response.json({}, { status })
      // After eviction this 304 must fall back to a fresh unconditional GET.
      if (calls === 3) return new Response(null, { status: 304 })
      return Response.json(problem(id, 'Fresh Problem'))
    }
    const auth = setup(fetch)
    // Isolate the hook's final-401 policy; real refresh/logout is tested separately.
    if (status === 401) auth.apiClient.request = createApiClient({ baseUrl: auth.baseUrl, fetch }).request
    render(<App auth={auth} />)
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
    const alert = await screen.findByRole('alert')
    assert.match(alert.textContent!, status === 401 ? /Phiên đăng nhập đã hết hạn/ : status === 403 ? /không có quyền/ : /Không tìm thấy đề bài/)
    assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
    assert.equal(screen.queryByLabelText('Input ví dụ 1'), null)
    assert.equal(screen.queryByRole('table'), null)
    assert.equal(screen.queryByText(/Đang hiển thị nội dung đã tải trước đó/), null)
    assert.ok(auth.store.getSession())
    assert.equal(window.location.hash, `#${path}`)
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    await loaded('Fresh Problem')
    assert.equal(calls, 4)
    assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
  })
}

test('a loaded Problem disappears when reload 401 also fails the existing refresh flow', async () => {
  let reads = 0
  let refreshes = 0
  const auth = setup(async (url) => {
    if (String(url).endsWith('/refresh')) { refreshes++; return Response.json({}, { status: 401 }) }
    return ++reads === 1 ? Response.json(problem(), { headers: { ETag: etag } }) : Response.json({}, { status: 401 })
  })
  render(<App auth={auth} />)
  await loaded()
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(auth.store.getSession(), null)
  assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
  assert.equal(refreshes, 1)
})

for (const failure of ['network', 500, 503] as const) {
  test(`reload ${failure} retains content with a stale notice and can revalidate with 304`, async () => {
    let calls = 0
    const auth = setup(async (_url, init) => {
      calls++
      assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 1 ? null : etag)
      if (calls === 1) return Response.json(problem(), { headers: { ETag: etag } })
      if (calls === 2) {
        if (failure === 'network') throw new TypeError('Temporary network failure')
        return Response.json({}, { status: failure })
      }
      return new Response(null, { status: 304 })
    })
    render(<App auth={auth} />)
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
    await screen.findByRole('alert')
    assert.ok(screen.getByRole('heading', { name: problem().title }))
    assert.match(within(screen.getByRole('region', { name: 'Đề bài' })).getByRole('status').textContent!, /nội dung đã tải trước đó/)
    assert.ok(auth.store.getSession())
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    await loaded()
    assert.equal(screen.queryByRole('alert'), null)
    assert.equal(screen.queryByText(/Đang hiển thị nội dung đã tải trước đó/), null)
    assert.equal(calls, 3)
  })
}

for (const action of ['switch', 'logout'] as const) {
  test(`retained content cannot reappear after ${action} during a pending retry`, async () => {
    const work = deferred<Response>()
    let reads = 0
    let retrySignal: AbortSignal | null | undefined
    const auth = setup(async (url, init) => {
      if (String(url).endsWith(secondId)) return Response.json(problem(secondId, 'Second Problem'))
      reads++
      if (reads === 1) return Response.json(problem(), { headers: { ETag: etag } })
      if (reads === 2) throw new TypeError('Temporary network failure')
      retrySignal = init?.signal
      return work.promise
    })
    render(<App auth={auth} />)
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    if (action === 'switch') {
      go(`/student/workspace/${secondId}`)
      await loaded('Second Problem')
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
      await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
    }
    assert.equal(retrySignal?.aborted, true)
    await act(async () => { work.resolve(Response.json(problem())) })
    assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
    assert.equal(screen.queryByText(/Đang hiển thị nội dung đã tải trước đó/), null)
  })
}

test('reload uses ETag and a 304 preserves Problem content while revalidating', async () => {
  const second = deferred<Response>()
  let calls = 0
  render(<App auth={setup(async (_url, init) => {
    calls++
    assert.equal(new Headers(init?.headers).get('If-None-Match'), calls === 1 ? null : etag)
    return calls === 1 ? Response.json(problem(), { headers: { ETag: etag } }) : second.promise
  })} />)
  await loaded()
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
  assert.ok(screen.getByRole('heading', { name: problem().title }))
  assert.ok(screen.getByText('Đang tải đề bài…'))
  await act(async () => { second.resolve(new Response(null, { status: 304 })) })
  await loaded()
  assert.equal(calls, 2)
  assert.equal(screen.queryByRole('alert'), null)
})

test('a new Problem aborts the pending old request and ignores its late response', async () => {
  const old = deferred<Response>()
  let oldSignal: AbortSignal | null | undefined
  const auth = setup(async (url, init) => {
    if (String(url).endsWith(id)) { oldSignal = init?.signal; return old.promise }
    return Response.json(problem(secondId, 'Second Problem'))
  })
  render(<App auth={auth} />)
  go(`/student/workspace/${secondId}`)
  await loaded('Second Problem')
  assert.equal(oldSignal?.aborted, true)
  await act(async () => { old.resolve(Response.json(problem())) })
  assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
  assert.ok(screen.getByRole('heading', { name: 'Second Problem' }))
})

test('switching Problems hides old content and returning reuses its scoped cache', async () => {
  const second = deferred<Response>()
  let firstReads = 0
  render(<App auth={setup(async (url, init) => {
    if (String(url).endsWith(secondId)) return second.promise
    firstReads++
    assert.equal(new Headers(init?.headers).get('If-None-Match'), firstReads === 1 ? null : etag)
    return firstReads === 1 ? Response.json(problem(), { headers: { ETag: etag } }) : new Response(null, { status: 304 })
  })} />)
  await loaded()
  go(`/student/workspace/${secondId}`)
  assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
  assert.ok(screen.getByText('Đang tải đề bài…'))
  await act(async () => { second.resolve(Response.json(problem(secondId, 'Second Problem'))) })
  await loaded('Second Problem')
  go(path)
  await loaded()
  assert.equal(firstReads, 2)
})

for (const action of ['logout', 'unmount'] as const) {
  test(`${action} aborts Problem loading and ignores its late response`, async () => {
    const work = deferred<Response>()
    let signal: AbortSignal | null | undefined
    const auth = setup(async (_url, init) => { signal = init?.signal; return work.promise })
    const view = render(<App auth={auth} />)
    if (action === 'logout') {
      fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
      await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
    } else view.unmount()
    assert.equal(signal?.aborted, true)
    await act(async () => { work.resolve(Response.json(problem())) })
    assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
    assert.equal(screen.queryByRole('region', { name: 'Đề bài' }), null)
  })
}

test('restored session keeps a direct Workspace route and uses the injected Gateway origin', async () => {
  setup(async () => Response.json(problem()), 'STUDENT', 'http://localhost:8000')
  const store = createSessionStore('http://localhost:8000', dom.window.sessionStorage)
  const auth = createAuthSession({ baseUrl: 'http://localhost:8000', store, fetch: async (url) => {
    assert.equal(String(url), `http://localhost:8000/api/v1/problems/${id}`)
    return Response.json(problem())
  } })
  render(<App auth={auth} />)
  await loaded()
  assert.equal(window.location.hash, `#${path}`)
})

test('refresh rotates tokens without remounting Workspace or losing its ETag', async () => {
  let reads = 0
  const auth = setup(async (url, init) => {
    if (String(url).endsWith('/refresh')) return Response.json({ ...session(), access_token: 'test-rotated-access', refresh_token: 'test-rotated-refresh' })
    reads++
    assert.equal(new Headers(init?.headers).get('If-None-Match'), reads === 1 ? null : etag)
    return reads === 1 ? Response.json(problem(), { headers: { ETag: etag } }) : new Response(null, { status: 304 })
  })
  render(<App auth={auth} />)
  await loaded()
  await act(async () => { await auth.refreshToken() })
  assert.equal(window.location.hash, `#${path}`)
  assert.equal(reads, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
  await loaded()
  assert.equal(reads, 2)
})

test('StrictMode replaces the disposed cache and aborts pending revalidation on unmount', async () => {
  const signals: (AbortSignal | null | undefined)[] = []
  const revalidation = deferred<Response>()
  const auth = setup(async (_url, init) => {
    signals.push(init?.signal)
    return new Headers(init?.headers).has('If-None-Match') ? revalidation.promise : Response.json(problem(), { headers: { ETag: etag } })
  })
  const view = render(<StrictMode><App auth={auth} /></StrictMode>)
  await loaded()
  assert.equal(signals[0]?.aborted, true)
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
  assert.ok(screen.getByText('Đang tải đề bài…'))
  view.unmount()
  assert.equal(signals.at(-1)?.aborted, true)
  await act(async () => { revalidation.resolve(new Response(null, { status: 304 })) })
  assert.equal(screen.queryByRole('region', { name: 'Đề bài' }), null)
})

test('changing the injected Auth/server context hides data from the previous server', async () => {
  const oldAuth = setup(async () => Response.json(problem()), 'STUDENT', 'http://localhost:4010')
  const view = render(<App auth={oldAuth} />)
  await loaded()
  const work = deferred<Response>()
  const nextAuth = setup(async (url, init) => {
    assert.equal(String(url), `http://localhost:8000/api/v1/problems/${id}`)
    assert.equal(new Headers(init?.headers).get('If-None-Match'), null)
    return work.promise
  }, 'STUDENT', 'http://localhost:8000')
  view.rerender(<App auth={nextAuth} />)
  assert.equal(screen.queryByRole('heading', { name: problem().title }), null)
  assert.ok(screen.getByText('Đang tải đề bài…'))
  await act(async () => { work.resolve(Response.json(problem(id, 'Gateway Problem'))) })
  await loaded('Gateway Problem')
})

test('Markdown never renders raw HTML, executable URLs or remote images', async () => {
  const malicious = '<script>window.pwned=1</script>\n\n<img src="x" onerror="alert(1)">\n\n<iframe src="https://evil.test"></iframe>\n\n[unsafe](javascript:alert%281%29)\n\n![remote](https://evil.test/pixel.png)\n\n**Safe text**'
  render(<App auth={setup(async () => Response.json({ ...problem(), statement_md: malicious, input_format_md: malicious,
    output_format_md: malicious, constraints_md: malicious, sample_cases: [{ input: '<script>unsafe</script>', output: '<img src=x>', explanation: malicious }] }))} />)
  await loaded()
  const panel = screen.getByRole('region', { name: 'Đề bài' })
  assert.equal(panel.querySelector('script, img, iframe, svg'), null)
  for (const link of panel.querySelectorAll('a')) assert.doesNotMatch(link.getAttribute('href') ?? '', /^(javascript|data|vbscript):/i)
  assert.equal(panel.querySelectorAll('strong').length, 5)
  assert.equal(screen.getByLabelText('Input ví dụ 1').textContent, '<script>unsafe</script>')
})

test('Workspace drafts reset for a different Problem without resetting the Problem cache', async () => {
  const requests: string[] = []
  render(<App auth={setup(async (url) => {
    requests.push(String(url))
    return Response.json(String(url).endsWith(secondId) ? problem(secondId, 'Second Problem') : problem())
  })} />)
  await loaded()
  const editor = await screen.findByRole('textbox', { name: 'Mã nguồn' })
  fireEvent.change(editor, { target: { value: 'draft for first problem' } })
  go(`/student/workspace/${secondId}`)
  await loaded('Second Problem')
  assert.equal((await screen.findByRole('textbox', { name: 'Mã nguồn' }) as HTMLTextAreaElement).value, '')
  fireEvent.change(screen.getByRole('textbox', { name: 'Mã nguồn' }), { target: { value: 'draft for second problem' } })
  go(path)
  await loaded()
  assert.equal((await screen.findByRole('textbox', { name: 'Mã nguồn' }) as HTMLTextAreaElement).value, '')
  assert.equal(requests.length, 3)
  assert.ok(requests.every((url) => url.includes('/api/v1/problems/')))
})

test('Problem reload and token refresh preserve the current source and language', async () => {
  let reads = 0
  const auth = setup(async (url) => {
    if (String(url).endsWith('/refresh')) return Response.json({ ...session(), access_token: 'test-new', refresh_token: 'test-new-refresh' })
    reads++
    return reads === 1 ? Response.json(problem(), { headers: { ETag: etag } }) : new Response(null, { status: 304 })
  })
  render(<App auth={auth} />)
  await loaded()
  await screen.findByRole('textbox', { name: 'Mã nguồn' })
  fireEvent.change(screen.getByLabelText('Ngôn ngữ lập trình'), { target: { value: 'python3' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Mã nguồn' }), { target: { value: 'print(42)' } })
  await act(async () => { await auth.refreshToken() })
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại đề' }))
  await loaded()
  assert.equal((screen.getByRole('textbox', { name: 'Mã nguồn' }) as HTMLTextAreaElement).value, 'print(42)')
  assert.equal((screen.getByLabelText('Ngôn ngữ lập trình') as HTMLSelectElement).value, 'python3')
  assert.equal(reads, 2)
})
