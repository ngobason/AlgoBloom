import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act, StrictMode } from 'react'
import { JSDOM } from 'jsdom'
import App from '../src/app/App.tsx'
import { resolveRoute } from '../src/app/routes.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse, UserRole } from '../src/features/auth/types.ts'
import type { ProblemDetail, ProblemSummary } from '../src/features/workspace/types.ts'
import type { ProblemListResponse } from '../src/features/catalog/types.ts'
import { loadFakeMonaco } from './helpers/monaco.tsx'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, HashChangeEvent: dom.window.HashChangeEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const { render, screen, within, fireEvent, waitFor, cleanup } = await import('@testing-library/react')

const catalogPath = '/student/problems'
const firstId = '33333333-3333-4333-8333-333333333301'
const secondId = '33333333-3333-4333-8333-333333333302'
const userId = '11111111-1111-4111-8111-111111111112'
const otherUserId = '11111111-1111-4111-8111-111111111113'
const date = '2026-11-24T08:30:00Z'
const tag = { id: '22222222-2222-4222-8222-222222222201', slug: 'dp', name: 'Dynamic Programming', category: 'ALGORITHM' as const }

beforeEach(() => {
  dom.window.history.replaceState(null, '', `/#${catalogPath}`)
  dom.window.sessionStorage.clear()
})
afterEach(cleanup)

function session(role: UserRole = 'STUDENT', id = userId): AuthResponse {
  return { access_token: 'test-access', refresh_token: 'test-refresh', token_type: 'Bearer', expires_in: 3600,
    user: { id, email: 'test@example.test', full_name: 'Test User', role, created_at: date } }
}
function summary(id = firstId, title = 'Bài tập thứ nhất'): ProblemSummary {
  return { id, slug: 'problem-slug', title, difficulty: 1601, time_limit_ms: 2000, memory_limit_mb: 256,
    target_complexity: 'O(N log N)', status: 'PUBLISHED', tags: [tag], created_at: date }
}
function list(title = 'Bài tập thứ nhất'): ProblemListResponse {
  return { data: [summary(firstId, title), summary(secondId, 'Bài tập thứ hai')],
    pagination: { page: 1, limit: 20, total_items: 2, total_pages: 1 } }
}
function detail(id: string): ProblemDetail {
  return { ...summary(id, id === firstId ? 'Bài tập thứ nhất' : 'Bài tập thứ hai'),
    statement_md: 'Nội dung đề bài.', input_format_md: 'Dữ liệu vào.', output_format_md: 'Dữ liệu ra.',
    constraints_md: '1 <= N <= 1000', sample_cases: [], subtask_tiers: [],
    created_by: userId, updated_at: date }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
interface RecordedRequest { url: URL; method: string; signal: AbortSignal | null | undefined; authorization: string | null }
type Handler = (request: RecordedRequest) => Promise<Response> | undefined
function setup(handler?: Handler, role: UserRole | null = 'STUDENT', baseUrl = 'http://localhost:4010') {
  const requests: RecordedRequest[] = []
  const store = createSessionStore(baseUrl, dom.window.sessionStorage)
  if (role) store.setSession(session(role))
  const auth = createAuthSession({ baseUrl, store, fetch: async (input, init) => {
    const request: RecordedRequest = { url: new URL(String(input)), method: init?.method ?? 'GET',
      signal: init?.signal, authorization: new Headers(init?.headers).get('Authorization') }
    requests.push(request)
    const custom = handler?.(request)
    if (custom) return custom
    const path = request.url.pathname
    if (path === '/api/v1/auth/logout') return new Response(null, { status: 204 })
    if (path === '/api/v1/auth/refresh' || path === '/api/v1/auth/login') return Response.json({ ...session(), access_token: 'rotated-access' })
    assert.equal(request.method, 'GET', `Unexpected mutation: ${path}`)
    if (path === '/api/v1/problems') return Response.json(list())
    if (path === '/api/v1/tags') return Response.json({ data: [tag], total: 1 })
    if (path === `/api/v1/problems/${firstId}`) return Response.json(detail(firstId))
    if (path === `/api/v1/problems/${secondId}`) return Response.json(detail(secondId))
    assert.fail(`Unexpected endpoint: ${path}`)
  } })
  return { auth, requests }
}
function show(auth: ReturnType<typeof setup>['auth']) { return render(<App auth={auth} editorLoader={loadFakeMonaco} />) }
function go(path: string) {
  act(() => {
    dom.window.history.replaceState(null, '', `/#${path}`)
    dom.window.dispatchEvent(new dom.window.HashChangeEvent('hashchange'))
  })
}
function accountNav() { return within(screen.getByRole('navigation', { name: 'Điều hướng tài khoản' })) }
function headerLink(name: string) { return accountNav().getByRole('link', { name }) }
async function loaded(title = 'Bài tập thứ nhất') {
  await screen.findByRole('link', { name: title })
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Làm mới' }) as HTMLButtonElement).disabled, false))
}
function problemRequests(app: ReturnType<typeof setup>) { return app.requests.filter((request) => request.url.pathname === '/api/v1/problems') }
function tagRequests(app: ReturnType<typeof setup>) { return app.requests.filter((request) => request.url.pathname === '/api/v1/tags') }
function protectedReads(app: ReturnType<typeof setup>) { return app.requests.filter((request) => !request.url.pathname.startsWith('/api/v1/auth/')) }
function assertNoJudgeOrAI(app: ReturnType<typeof setup>) {
  assert.ok(protectedReads(app).every((request) => request.method === 'GET'))
  assert.ok(app.requests.every((request) => !/submissions|generate|analysis|jobs|students/.test(request.url.pathname)))
}
function changeDifficulty(value: string) { fireEvent.change(screen.getByLabelText('Độ khó chính xác'), { target: { value } }) }
async function applyDifficulty(value = '1601') {
  changeDifficulty(value)
  fireEvent.click(screen.getByRole('button', { name: 'Áp dụng bộ lọc' }))
  await loaded()
}

test('Catalog route permits Student and preserves existing RBAC redirects', () => {
  assert.deepEqual(resolveRoute(catalogPath, 'STUDENT'), { page: 'catalog' })
  assert.deepEqual(resolveRoute(catalogPath, null), { page: 'login', redirect: '/login' })
  assert.deepEqual(resolveRoute(catalogPath, 'TEACHER'), { page: 'dashboard', redirect: '/teacher' })
  assert.deepEqual(resolveRoute('/student', 'STUDENT'), { page: 'dashboard' })
  assert.deepEqual(resolveRoute('/teacher', 'TEACHER'), { page: 'dashboard' })
  assert.deepEqual(resolveRoute('/teacher/studio', 'TEACHER'), { page: 'studio' })
  assert.deepEqual(resolveRoute(`/student/workspace/${firstId}`, 'STUDENT'), { page: 'workspace', problemId: firstId })
})

test('Catalog routing retains unknown and malformed URL handling', () => {
  for (const path of ['/student/problems/', '/student/problems/extra', '/student/problems?sort=bad', '/student/%70roblems', '/missing']) {
    assert.deepEqual(resolveRoute(path, 'STUDENT'), { page: 'not-found' })
  }
  assert.deepEqual(resolveRoute('/student/workspace/bad-uuid', 'STUDENT'), { page: 'invalid-problem' })
  assert.deepEqual(resolveRoute('/student/problems/extra', null), { page: 'login', redirect: '/login' })
  assert.deepEqual(resolveRoute('/student/problems/extra', 'TEACHER'), { page: 'dashboard', redirect: '/teacher' })
})

test('Student direct Catalog URL loads only list/tags and marks the Catalog header link current', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  assert.equal(window.location.hash, `#${catalogPath}`)
  assert.equal(headerLink('Danh sách đề bài').getAttribute('aria-current'), 'page')
  assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), null)
  assert.equal(problemRequests(app).length, 1)
  assert.equal(tagRequests(app).length, 1)
  assert.equal(app.requests.length, 2)
  assertNoJudgeOrAI(app)
})

for (const role of [null, 'TEACHER'] as const) {
  test(`${role ?? 'Anonymous'} direct Catalog access redirects without loading protected APIs`, async () => {
    const app = setup(undefined, role)
    show(app.auth)
    await screen.findByRole('heading', { name: role ? 'Tổng quan giáo viên' : 'Chào mừng trở lại' })
    assert.equal(window.location.hash, role ? '#/teacher' : '#/login')
    assert.equal(app.requests.length, 0)
    assert.equal(screen.queryByRole('link', { name: 'Danh sách đề bài' }), null)
    assert.equal(screen.queryByRole('heading', { name: 'Danh sách đề bài' }), null)
    if (role) {
      assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), 'page')
      assert.equal(headerLink('Studio').getAttribute('href'), '#/teacher/studio')
    }
  })
}

test('Restored Student session retains a direct Catalog URL and scoped Bearer token', async () => {
  const initial = setup()
  const restoredStore = createSessionStore(initial.auth.baseUrl, dom.window.sessionStorage)
  assert.equal(restoredStore.getGeneration(), 0)
  const requests: string[] = []
  const restored = createAuthSession({ baseUrl: initial.auth.baseUrl, store: restoredStore, fetch: async (input, init) => {
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-access')
    const path = new URL(String(input)).pathname
    requests.push(path)
    return Response.json(path.endsWith('/tags') ? { data: [tag], total: 1 } : list())
  } })
  show(restored)
  await loaded()
  assert.equal(window.location.hash, `#${catalogPath}`)
  assert.deepEqual(requests.sort(), ['/api/v1/problems', '/api/v1/tags'])
})

test('Student Dashboard offers primary Catalog access and manual UUID entry without prefetching', () => {
  go('/student')
  const app = setup()
  show(app.auth)
  const primary = within(screen.getByRole('region', { name: 'Code Workspace' })).getByRole('link', { name: 'Danh sách đề bài' })
  assert.equal(primary.getAttribute('href'), `#${catalogPath}`)
  assert.ok(primary.classList.contains('primary-button'))
  assert.ok(screen.getByLabelText('Mã đề bài (UUID)'))
  assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), 'page')
  assert.equal(headerLink('Danh sách đề bài').getAttribute('aria-current'), null)
  assert.equal(app.requests.length, 0)
})

test('Dashboard to Catalog to selected Workspace and back uses exact UUID without prefetch or mutations', async () => {
  go('/student')
  const app = setup()
  show(app.auth)
  const primary = within(screen.getByRole('region', { name: 'Code Workspace' })).getByRole('link', { name: 'Danh sách đề bài' })
  fireEvent.click(primary)
  await loaded()
  assert.equal(app.requests.length, 2)
  const link = screen.getByRole('link', { name: 'Bài tập thứ hai' })
  assert.equal(link.getAttribute('href'), `#/student/workspace/${secondId}`)
  assert.equal(screen.queryByText(secondId), null)
  fireEvent.click(link)
  await screen.findByRole('heading', { name: 'Bài tập thứ hai' })
  await screen.findByRole('textbox', { name: 'Mã nguồn' })
  assert.equal(window.location.hash, `#/student/workspace/${secondId}`)
  assert.deepEqual(app.requests.map((request) => request.url.pathname), ['/api/v1/problems', '/api/v1/tags', `/api/v1/problems/${secondId}`])
  assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), null)
  assert.equal(headerLink('Danh sách đề bài').getAttribute('aria-current'), null)
  fireEvent.click(headerLink('Danh sách đề bài'))
  await loaded()
  assert.equal(headerLink('Danh sách đề bài').getAttribute('aria-current'), 'page')
  fireEvent.click(headerLink('Tổng quan'))
  await screen.findByRole('heading', { name: 'Tổng quan học sinh' })
  assert.equal(window.location.hash, '#/student')
  assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), 'page')
  assert.equal(problemRequests(app).length, 2)
  assertNoJudgeOrAI(app)
})

test('Browser hash history Back returns from Workspace to Catalog; unmounted filters reset', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  await applyDifficulty()
  fireEvent.click(screen.getByRole('link', { name: 'Bài tập thứ nhất' }))
  await screen.findByRole('heading', { name: 'Bài tập thứ nhất' })
  await screen.findByRole('textbox', { name: 'Mã nguồn' })
  act(() => window.history.back())
  await loaded()
  assert.equal(window.location.hash, `#${catalogPath}`)
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '')
  assert.equal(problemRequests(app).at(-1)!.url.searchParams.has('difficulty'), false)
  assertNoJudgeOrAI(app)
})

test('Manual UUID form retains invalid-input protection and opens existing Workspace', async () => {
  go('/student')
  const app = setup()
  show(app.auth)
  fireEvent.click(screen.getByRole('button', { name: 'Mở đề bài' }))
  assert.ok(screen.getByRole('alert'))
  fireEvent.change(screen.getByLabelText('Mã đề bài (UUID)'), { target: { value: 'bad-uuid' } })
  fireEvent.click(screen.getByRole('button', { name: 'Mở đề bài' }))
  assert.equal(app.requests.length, 0)
  fireEvent.change(screen.getByLabelText('Mã đề bài (UUID)'), { target: { value: ` ${firstId} ` } })
  fireEvent.click(screen.getByRole('button', { name: 'Mở đề bài' }))
  await screen.findByRole('heading', { name: 'Bài tập thứ nhất' })
  await screen.findByRole('textbox', { name: 'Mã nguồn' })
  assert.equal(window.location.hash, `#/student/workspace/${firstId}`)
  assert.deepEqual(app.requests.map((request) => request.url.pathname), [`/api/v1/problems/${firstId}`])
  assertNoJudgeOrAI(app)
})

for (const lateFailure of [false, true]) {
  test(`Logout aborts pending Catalog and tag reads and ignores late ${lateFailure ? 'errors' : 'successes'}`, async () => {
    const problems = deferred<Response>()
    const tags = deferred<Response>()
    const app = setup((request) => request.url.pathname.endsWith('/problems') ? problems.promise : request.url.pathname.endsWith('/tags') ? tags.promise : undefined)
    show(app.auth)
    assert.equal(protectedReads(app).length, 2)
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
    await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
    assert.equal(window.location.hash, '#/login')
    assert.ok(protectedReads(app).every((request) => request.signal?.aborted))
    await act(async () => {
      if (lateFailure) { problems.reject(new TypeError('Late network failure')); tags.reject(new TypeError('Late tags failure')) }
      else { problems.resolve(Response.json(list('Nội dung phiên cũ'))); tags.resolve(Response.json({ data: [tag], total: 1 })) }
    })
    assert.equal(screen.queryByRole('link', { name: 'Nội dung phiên cũ' }), null)
    assert.equal(screen.queryByText(/Không tải được danh mục nhãn/), null)
    assert.equal(app.auth.store.getSession(), null)
    assert.equal(app.requests.filter((request) => request.url.pathname.endsWith('/auth/logout')).length, 1)
    assertNoJudgeOrAI(app)
  })
}

test('Logout removes already rendered Catalog cards and navigation', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(screen.queryByRole('link', { name: 'Bài tập thứ nhất' }), null)
  assert.equal(screen.queryByRole('link', { name: 'Danh sách đề bài' }), null)
})

test('Leaving Catalog for Dashboard aborts pending requests and ignores late results', async () => {
  const problems = deferred<Response>()
  const tags = deferred<Response>()
  const app = setup((request) => request.url.pathname.endsWith('/problems') ? problems.promise : tags.promise)
  show(app.auth)
  fireEvent.click(headerLink('Tổng quan'))
  await screen.findByRole('heading', { name: 'Tổng quan học sinh' })
  assert.ok(protectedReads(app).every((request) => request.signal?.aborted))
  await act(async () => { problems.resolve(Response.json(list('Kết quả đã rời trang'))); tags.resolve(Response.json({ data: [tag], total: 1 })) })
  assert.equal(screen.queryByRole('link', { name: 'Kết quả đã rời trang' }), null)
  assert.equal(app.requests.length, 2)
})

for (const sameUser of [true, false]) {
  test(`${sameUser ? 'Same-user new login' : 'Account switch'} resets Catalog filters and aborts old in-flight results`, async () => {
    const pending = deferred<Response>()
    let replacement = false
    const app = setup((request) => {
      if (request.url.pathname !== '/api/v1/problems') return undefined
      if (replacement) return Promise.resolve(Response.json(list('Phiên đăng nhập mới')))
      if (request.url.searchParams.has('difficulty')) return pending.promise
      return undefined
    })
    show(app.auth)
    await loaded()
    changeDifficulty('1601')
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng bộ lọc' }))
    const oldRequest = problemRequests(app).at(-1)!
    assert.equal(oldRequest.url.searchParams.get('difficulty'), '1601')
    replacement = true
    const next = session('STUDENT', sameUser ? userId : otherUserId)
    act(() => app.auth.store.setSession(next))
    await loaded('Phiên đăng nhập mới')
    assert.equal(oldRequest.signal?.aborted, true)
    assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '')
    assert.equal(problemRequests(app).at(-1)!.url.searchParams.has('difficulty'), false)
    await act(async () => pending.resolve(Response.json(list('Kết quả phiên trước'))))
    assert.equal(screen.queryByRole('link', { name: 'Kết quả phiên trước' }), null)
    assert.ok(screen.getByRole('link', { name: 'Phiên đăng nhập mới' }))
  })
}

test('New login replaces pending tag state and ignores a late previous-session error', async () => {
  const oldTags = deferred<Response>()
  let replacement = false
  const app = setup((request) => request.url.pathname.endsWith('/tags') && !replacement ? oldTags.promise : undefined)
  show(app.auth)
  await loaded()
  replacement = true
  await act(async () => { await app.auth.login({ email: 'test@example.test', password: 'test-password' }) })
  await loaded()
  await waitFor(() => assert.equal((screen.getByRole('button', { name: /Nhãn thuật toán/ }) as HTMLButtonElement).disabled, false))
  assert.equal(tagRequests(app)[0].signal?.aborted, true)
  await act(async () => oldTags.reject(new TypeError('Old session tag failure')))
  assert.equal(screen.queryByText(/Không tải được danh mục nhãn/), null)
  assert.equal(window.location.hash, `#${catalogPath}`)
})

for (const baseUrl of ['http://localhost:4010', 'http://localhost:8000']) {
  test(`Injected Auth context ${baseUrl} hides previous rows, tags and draft state`, async () => {
    const oldTags = deferred<Response>()
    const first = setup((request) => request.url.pathname.endsWith('/tags') ? oldTags.promise : undefined)
    const view = show(first.auth)
    await loaded()
    await applyDifficulty()
    changeDifficulty('2400')
    const nextProblems = deferred<Response>()
    const second = setup((request) => request.url.pathname.endsWith('/problems') ? nextProblems.promise : undefined, 'STUDENT', baseUrl)
    view.rerender(<App auth={second.auth} editorLoader={loadFakeMonaco} />)
    assert.equal(screen.queryByRole('link', { name: 'Bài tập thứ nhất' }), null)
    assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '')
    assert.ok(protectedReads(first).every((request) => request.signal?.aborted))
    assert.ok(protectedReads(second).every((request) => request.url.origin === baseUrl))
    await act(async () => {
      oldTags.resolve(Response.json({ data: [{ ...tag, slug: 'old-tag', name: 'Nhãn phiên cũ' }], total: 1 }))
      nextProblems.resolve(Response.json(list('Context mới')))
    })
    await loaded('Context mới')
    fireEvent.click(screen.getByRole('button', { name: /Nhãn thuật toán/ }))
    assert.equal(screen.queryByRole('checkbox', { name: /Nhãn phiên cũ/ }), null)
    assert.ok(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
    assert.equal(problemRequests(second).at(-1)!.url.searchParams.has('difficulty'), false)
  })
}

test('App token refresh preserves applied and draft filters and does not remount Catalog', async () => {
  const app = setup()
  const view = show(app.auth)
  await loaded()
  await applyDifficulty()
  changeDifficulty('2400')
  const oldInput = screen.getByLabelText('Độ khó chính xác')
  const generation = app.auth.store.getGeneration()
  const count = app.requests.length
  const currentRequest = problemRequests(app).at(-1)!
  await act(async () => { await app.auth.refreshToken() })
  view.rerender(<App auth={app.auth} editorLoader={loadFakeMonaco} />)
  assert.equal(app.auth.store.getGeneration(), generation)
  assert.equal(screen.getByLabelText('Độ khó chính xác'), oldInput)
  assert.equal((oldInput as HTMLInputElement).value, '2400')
  assert.equal(currentRequest.signal?.aborted, false)
  assert.equal(app.requests.length, count + 1)
  assert.equal(tagRequests(app).length, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Làm mới' }))
  await loaded()
  assert.equal(problemRequests(app).at(-1)!.url.searchParams.get('difficulty'), '1601')
  assert.equal(problemRequests(app).at(-1)!.authorization, 'Bearer rotated-access')
})

test('Catalog 401 reuses existing refresh; failed refresh removes content and redirects to Login', async () => {
  const app = setup((request) => ['/api/v1/problems', '/api/v1/auth/refresh'].includes(request.url.pathname)
    ? Promise.resolve(Response.json({}, { status: 401 })) : undefined)
  show(app.auth)
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(window.location.hash, '#/login')
  assert.equal(app.auth.store.getSession(), null)
  assert.equal(app.requests.filter((request) => request.url.pathname.endsWith('/auth/refresh')).length, 1)
  assert.equal(problemRequests(app).length, 1)
  assert.equal(screen.queryByRole('heading', { name: 'Danh sách đề bài' }), null)
})

test('Role change to Teacher aborts Catalog and follows existing dashboard policy', async () => {
  const pending = deferred<Response>()
  const app = setup(() => pending.promise)
  show(app.auth)
  act(() => app.auth.store.setSession(session('TEACHER')))
  await screen.findByRole('heading', { name: 'Tổng quan giáo viên' })
  assert.equal(window.location.hash, '#/teacher')
  assert.equal(screen.queryByRole('link', { name: 'Danh sách đề bài' }), null)
  assert.ok(protectedReads(app).every((request) => request.signal?.aborted))
  await act(async () => pending.resolve(Response.json(list('Dữ liệu Student cũ'))))
  assert.equal(screen.queryByRole('link', { name: 'Dữ liệu Student cũ' }), null)
  assert.equal(app.requests.length, 2)
})

test('Catalog StrictMode aborts replaced setups; ordinary App rerenders do not duplicate requests', async () => {
  const app = setup()
  const view = render(<StrictMode><App auth={app.auth} editorLoader={loadFakeMonaco} /></StrictMode>)
  await loaded()
  assert.equal(problemRequests(app).length, 2)
  assert.equal(tagRequests(app).length, 2)
  assert.equal(problemRequests(app)[0].signal?.aborted, true)
  assert.equal(tagRequests(app)[0].signal?.aborted, true)
  assert.equal(problemRequests(app)[1].signal?.aborted, false)
  const count = app.requests.length
  view.rerender(<StrictMode><App auth={app.auth} editorLoader={loadFakeMonaco} /></StrictMode>)
  assert.equal(app.requests.length, count)
  view.unmount()
  assert.ok(protectedReads(app).every((request) => request.signal?.aborted))
  assertNoJudgeOrAI(app)
})

test('Catalog title URLs use validated UUIDs rather than API slugs or arbitrary navigation metadata', async () => {
  const payload = list()
  payload.data[0] = { ...payload.data[0], slug: 'https://untrusted.test/path' }
  const app = setup((request) => request.url.pathname.endsWith('/problems')
    ? Promise.resolve(Response.json({ ...payload, navigation_url: 'javascript:alert(1)' })) : undefined)
  show(app.auth)
  await loaded()
  const title = screen.getByRole('link', { name: 'Bài tập thứ nhất' })
  assert.equal(title.getAttribute('href'), `#/student/workspace/${firstId}`)
  assert.equal(title.tagName, 'A')
  assert.equal(title.getAttribute('tabindex'), null)
  assert.equal(screen.queryByText(firstId), null)
  assertNoJudgeOrAI(app)
})

test('Catalog invalid UUID response cannot create a Workspace link', async () => {
  const payload = list()
  payload.data[0].id = 'not-a-uuid'
  const app = setup((request) => request.url.pathname.endsWith('/problems') ? Promise.resolve(Response.json(payload)) : undefined)
  show(app.auth)
  await screen.findByRole('heading', { name: 'Chưa thể tải danh sách đề bài' })
  assert.equal(screen.queryByRole('link', { name: 'Bài tập thứ nhất' }), null)
  assert.ok(app.requests.every((request) => !request.url.pathname.includes('/problems/')))
})

test('Teacher Studio header navigation and active-link semantics remain unchanged', async () => {
  go('/teacher')
  const app = setup(undefined, 'TEACHER')
  show(app.auth)
  assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), 'page')
  assert.equal(headerLink('Studio').getAttribute('aria-current'), null)
  fireEvent.click(headerLink('Studio'))
  fireEvent.click(await screen.findByRole('button', { name: /Nhãn thuật toán/ }))
  await screen.findByRole('checkbox', { name: /Dynamic Programming/ })
  assert.equal(window.location.hash, '#/teacher/studio')
  assert.equal(headerLink('Studio').getAttribute('aria-current'), 'page')
  assert.equal(headerLink('Tổng quan').getAttribute('aria-current'), null)
  assert.equal(screen.queryByRole('link', { name: 'Danh sách đề bài' }), null)
  assert.equal(problemRequests(app).length, 0)
  assertNoJudgeOrAI(app)
})
