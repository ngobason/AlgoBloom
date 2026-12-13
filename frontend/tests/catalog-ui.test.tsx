import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { act, StrictMode } from 'react'
import { JSDOM } from 'jsdom'
import CatalogPage from '../src/features/catalog/CatalogPage.tsx'
import { useCatalog } from '../src/features/catalog/use-catalog.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import type { ProblemListResponse } from '../src/features/catalog/types.ts'
import type { createCatalogApi } from '../src/features/catalog/api.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document,
  navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}
const { render, renderHook, screen, fireEvent, waitFor, cleanup } = await import('@testing-library/react')
afterEach(cleanup)

const tag = { id: '22222222-2222-4222-8222-222222222201', slug: 'dp', name: 'Dynamic Programming', category: 'ALGORITHM' as const }
const binary = { ...tag, id: '22222222-2222-4222-8222-222222222202', slug: 'binary-search', name: 'Binary Search' }
const session: AuthResponse = {
  access_token: 'access', refresh_token: 'refresh', token_type: 'Bearer', expires_in: 3600,
  user: { id: '11111111-1111-4111-8111-111111111112', email: 'student@test.local', full_name: 'Student', role: 'STUDENT', created_at: '2026-11-24T08:30:00Z' },
}
function response(page = 1, limit = 20, total = 45, title = 'Đề bài kiểm thử'): ProblemListResponse {
  return { data: total && page <= Math.ceil(total / limit) ? [{
    id: '33333333-3333-4333-8333-333333333301', slug: 'test-problem', title, difficulty: 1601,
    time_limit_ms: 2000, memory_limit_mb: 256, target_complexity: 'O(N log N)', status: 'PUBLISHED',
    tags: [tag], created_at: '2026-11-24T08:30:00Z',
  }] : [], pagination: { page, limit, total_items: total, total_pages: Math.ceil(total / limit) } }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
function setup(problemHandler?: (url: URL, signal: AbortSignal | null | undefined) => Promise<Response>, tagsHandler?: () => Promise<Response>) {
  const queries: URLSearchParams[] = []
  const signals: (AbortSignal | null | undefined)[] = []
  let tagCalls = 0
  const store = createSessionStore('http://localhost:4010', dom.window.sessionStorage)
  store.setSession(session)
  const auth = createAuthSession({ baseUrl: 'http://localhost:4010', store, fetch: async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/tags')) {
      tagCalls++
      return tagsHandler ? tagsHandler() : Response.json({ data: [tag, binary], total: 2 })
    }
    assert.equal(url.pathname, '/api/v1/problems')
    queries.push(url.searchParams)
    signals.push(init?.signal)
    return problemHandler ? problemHandler(url, init?.signal) : Response.json(response(Number(url.searchParams.get('page')), Number(url.searchParams.get('limit'))))
  } })
  return { auth, queries, signals, tagCalls: () => tagCalls }
}
function show(auth: ReturnType<typeof setup>['auth']) { return render(<CatalogPage auth={auth} onLogout={() => {}} />) }
async function loaded(title = 'Đề bài kiểm thử') {
  await screen.findByRole('heading', { name: title })
  await waitFor(() => assert.equal((screen.getByRole('button', { name: 'Làm mới' }) as HTMLButtonElement).disabled, false))
}
function change(label: string, value: string) { fireEvent.change(screen.getByLabelText(label), { target: { value } }) }
function click(name: string) { fireEvent.click(screen.getByRole('button', { name })) }
async function apply() { click('Áp dụng bộ lọc'); await loaded() }
function currentQuery(app: ReturnType<typeof setup>) { return Object.fromEntries(app.queries.at(-1)!) }

test('Catalog starts loading with contract defaults then renders cards without internal metadata', async () => {
  const pending = deferred<Response>()
  const app = setup(() => pending.promise)
  show(app.auth)
  assert.ok(screen.getByText('Đang tải danh sách đề bài…'))
  assert.equal((screen.getByRole('button', { name: 'Đang tải…' }) as HTMLButtonElement).disabled, true)
  assert.deepEqual(currentQuery(app), { page: '1', limit: '20', sort: 'created_at:desc' })
  await act(async () => pending.resolve(Response.json(response())))
  await loaded()
  assert.ok(screen.getByText('2000 ms'))
  assert.ok(screen.getByText('256 MB'))
  assert.equal(screen.queryByText('O(N log N)'), null)
  assert.equal(screen.queryByText(response().data[0].id), null)
  assert.equal((screen.getByRole('button', { name: 'Trang trước' }) as HTMLButtonElement).disabled, true)
  // Metadata, not the one-item fixture length, enables next page.
  assert.equal((screen.getByRole('button', { name: 'Trang sau' }) as HTMLButtonElement).disabled, false)
})

test('Catalog draft edits do not fetch; apply sends tags, exact rating, sort and page size', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  await waitFor(() => assert.equal((screen.getByRole('button', { name: /Nhãn thuật toán/ }) as HTMLButtonElement).disabled, false))
  fireEvent.click(screen.getByRole('button', { name: /Nhãn thuật toán/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Binary Search/ }))
  change('Độ khó chính xác', '1601')
  change('Sắp xếp', 'difficulty:asc')
  change('Số đề mỗi trang', '10')
  assert.equal(app.queries.length, 1)
  await apply()
  assert.deepEqual(currentQuery(app), { page: '1', limit: '10', sort: 'difficulty:asc', tags: 'dp,binary-search', difficulty: '1601' })
})

for (const difficulty of ['799', '3501', '1600.5']) {
  test(`Catalog invalid rating ${difficulty} shows error without fetching`, async () => {
    const app = setup()
    show(app.auth)
    await loaded()
    change('Độ khó chính xác', difficulty)
    click('Áp dụng bộ lọc')
    assert.match(screen.getByRole('alert').textContent!, /800.*3500/)
    assert.equal(app.queries.length, 1)
    assert.ok(screen.getByRole('heading', { name: 'Đề bài kiểm thử' }))
  })
}

test('Catalog next/previous use applied filters; applying page size resets to page one', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  change('Độ khó chính xác', '1601')
  await apply()
  change('Độ khó chính xác', '2400')
  change('Số đề mỗi trang', '5')
  click('Trang sau')
  await loaded()
  assert.deepEqual(currentQuery(app), { page: '2', limit: '20', sort: 'created_at:desc', difficulty: '1601' })
  click('Trang trước')
  await loaded()
  assert.equal(currentQuery(app).page, '1')
  assert.equal(currentQuery(app).difficulty, '1601')
  click('Trang sau')
  await loaded()
  await apply()
  assert.deepEqual(currentQuery(app), { page: '1', limit: '5', sort: 'created_at:desc', difficulty: '2400' })
})

test('Catalog applying changed filters from another page resets pagination', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  click('Trang sau')
  await loaded()
  change('Độ khó chính xác', '800')
  await apply()
  assert.equal(currentQuery(app).page, '1')
  assert.equal(currentQuery(app).difficulty, '800')
})

test('Catalog Reset restores defaults and clears the draft and validation error', async () => {
  const app = setup()
  show(app.auth)
  await loaded()
  change('Số đề mỗi trang', '1')
  change('Sắp xếp', 'difficulty:desc')
  change('Độ khó chính xác', '3500')
  await apply()
  change('Độ khó chính xác', '700')
  click('Áp dụng bộ lọc')
  click('Đặt lại')
  await loaded()
  assert.deepEqual(currentQuery(app), { page: '1', limit: '20', sort: 'created_at:desc' })
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '')
  assert.equal((screen.getByLabelText('Số đề mỗi trang') as HTMLSelectElement).value, '20')
  assert.equal(screen.queryByRole('alert'), null)
})

test('Catalog Refresh and Retry repeat applied query while ignoring new draft edits', async () => {
  let fail = false
  const app = setup(async (url) => fail ? Response.json({}, { status: 500 }) : Response.json(response(Number(url.searchParams.get('page')), Number(url.searchParams.get('limit')))))
  show(app.auth)
  await loaded()
  change('Độ khó chính xác', '1601')
  await apply()
  click('Trang sau')
  await loaded()
  const expected = currentQuery(app)
  change('Độ khó chính xác', '3500')
  fail = true
  click('Làm mới')
  await screen.findByRole('alert')
  assert.deepEqual(currentQuery(app), expected)
  assert.equal(screen.queryByRole('heading', { name: 'Đề bài kiểm thử' }), null)
  fail = false
  click('Thử lại')
  await loaded()
  assert.deepEqual(currentQuery(app), expected)
})

test('Catalog last page disables next using response metadata', async () => {
  const app = setup(async (url) => Response.json(response(Number(url.searchParams.get('page')), 20, 21)))
  show(app.auth)
  await loaded()
  click('Trang sau')
  await loaded()
  assert.ok(screen.getByText('Trang 2 / 2 · 21 đề bài'))
  assert.equal((screen.getByRole('button', { name: 'Trang sau' }) as HTMLButtonElement).disabled, true)
  const count = app.queries.length
  click('Trang sau')
  assert.equal(app.queries.length, count)
})

test('Catalog empty results show zero total pages and disable both navigation actions', async () => {
  const app = setup(async () => Response.json(response(1, 20, 0)))
  show(app.auth)
  await screen.findByRole('heading', { name: 'Chưa có đề bài để hiển thị' })
  assert.ok(screen.getByText('Trang 0 / 0 · 0 đề bài'))
  for (const name of ['Trang trước', 'Trang sau']) assert.equal((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, true)
  click('Trang trước')
  click('Trang sau')
  assert.equal(app.queries.length, 1)
  assert.equal(currentQuery(app).page, '1')
  click('Làm mới')
  await screen.findByRole('heading', { name: 'Chưa có đề bài để hiển thị' })
  assert.ok(screen.getByText('Trang 0 / 0 · 0 đề bài'))
  assert.equal(app.queries.length, 2)
  assert.ok(app.queries.every((query) => query.get('page') === '1'))
})

test('Catalog out-of-range page offers explicit recovery without automatic retry loops', async () => {
  let shrink = false
  const app = setup(async (url) => Response.json(response(Number(url.searchParams.get('page')), 20, shrink ? 1 : 45)))
  show(app.auth)
  await loaded()
  shrink = true
  click('Trang sau')
  await screen.findByRole('heading', { name: 'Trang này không còn đề bài' })
  assert.ok(screen.getByText('Trang 2 / 1 · 1 đề bài'))
  assert.equal(app.queries.length, 2)
  assert.equal((screen.getByRole('button', { name: 'Trang trước' }) as HTMLButtonElement).disabled, true)
  click('Về trang đầu')
  await loaded()
  assert.equal(app.queries.length, 3)
  assert.equal(currentQuery(app).page, '1')
})

test('Catalog superseded HTTP request is aborted, old rows hidden and late success ignored', async () => {
  const old = deferred<Response>()
  const app = setup(async (url) => url.searchParams.has('difficulty') ? Response.json(response(1, 20, 1, 'Kết quả mới')) : old.promise)
  show(app.auth)
  change('Độ khó chính xác', '1601')
  click('Áp dụng bộ lọc')
  await loaded('Kết quả mới')
  assert.equal(app.signals[0]?.aborted, true)
  await act(async () => old.resolve(Response.json(response(1, 20, 1, 'Kết quả cũ'))))
  assert.equal(screen.queryByRole('heading', { name: 'Kết quả cũ' }), null)
  assert.ok(screen.getByRole('heading', { name: 'Kết quả mới' }))
})

test('Catalog hides previous results immediately while a new filter request is pending', async () => {
  const pending = deferred<Response>()
  const app = setup(async (url) => url.searchParams.has('difficulty') ? pending.promise : Response.json(response()))
  show(app.auth)
  await loaded()
  change('Độ khó chính xác', '1601')
  click('Áp dụng bộ lọc')
  assert.equal(screen.queryByRole('heading', { name: 'Đề bài kiểm thử' }), null)
  assert.ok(screen.getByText('Đang tải danh sách đề bài…'))
  assert.equal(screen.queryByRole('button', { name: 'Trang sau' }), null)
  await act(async () => pending.resolve(Response.json(response())))
  await loaded()
})

for (const lateError of [false, true]) {
  test(`Catalog hook ignores stale ${lateError ? 'error' : 'success'} even when API ignores cancellation`, async () => {
    const old = deferred<ProblemListResponse>()
    const signals: (AbortSignal | undefined)[] = []
    let calls = 0
    const api: ReturnType<typeof createCatalogApi> = { listProblems: async (_query, signal) => {
      signals.push(signal)
      return ++calls === 1 ? old.promise : response(1, 20, 1, 'Newest')
    } }
    const hook = renderHook(() => useCatalog(api))
    act(() => hook.result.current.apply({ difficulty: 1601 }))
    await waitFor(() => assert.equal(hook.result.current.state.status, 'success'))
    assert.equal(signals[0]?.aborted, true)
    await act(async () => { if (lateError) old.reject(new Error('Late failure')); else old.resolve(response()) })
    assert.equal(hook.result.current.state.status, 'success')
    const state = hook.result.current.state
    if (state.status === 'success') assert.equal(state.data.data[0].title, 'Newest')
    hook.unmount()
    assert.equal(signals[1]?.aborted, true)
  })
}

test('Catalog unmount aborts both problem and tag requests', async () => {
  const problems = deferred<Response>()
  const tags = deferred<Response>()
  const signals: (AbortSignal | null | undefined)[] = []
  const app = setup(() => problems.promise, () => tags.promise)
  const client = app.auth.apiClient
  const original = client.request
  client.request = async (path, options) => {
    signals.push(options?.signal)
    return original(path, options)
  }
  // Use the common request wrapper to observe both endpoint signals.
  const view = show(app.auth)
  view.unmount()
  assert.equal(signals.length, 2)
  assert.ok(signals.every((signal) => signal?.aborted))
  await act(async () => { problems.resolve(Response.json(response())); tags.resolve(Response.json({ data: [], total: 0 })) })
})

test('Catalog StrictMode cleanup aborts first setup and renders the current request', async () => {
  const app = setup()
  render(<StrictMode><CatalogPage auth={app.auth} onLogout={() => {}} /></StrictMode>)
  await loaded()
  assert.equal(app.queries.length, 2)
  assert.equal(app.signals[0]?.aborted, true)
  assert.equal(app.signals[1]?.aborted, false)
})

test('Catalog tag failure is independent, recoverable and does not refetch problems', async () => {
  let failed = true
  const app = setup(undefined, async () => failed ? Response.json({}, { status: 503 }) : Response.json({ data: [tag], total: 1 }))
  show(app.auth)
  await loaded()
  await screen.findByText(/Không tải được danh mục nhãn/)
  assert.equal((screen.getByRole('button', { name: /Nhãn thuật toán/ }) as HTMLButtonElement).disabled, true)
  failed = false
  click('Thử lại danh mục nhãn')
  await waitFor(() => assert.equal((screen.getByRole('button', { name: /Nhãn thuật toán/ }) as HTMLButtonElement).disabled, false))
  assert.equal(app.queries.length, 1)
  assert.equal(app.tagCalls(), 2)
})

test('Catalog ordinary rerenders and token rotation preserve draft, applied query and active requests', async () => {
  const app = setup()
  const view = show(app.auth)
  await loaded()
  change('Độ khó chính xác', '1601')
  await apply()
  change('Độ khó chính xác', '2400')
  const count = app.queries.length
  const signal = app.signals.at(-1)
  const before = app.auth.store.getSession()!
  act(() => { app.auth.store.updateTokens({ ...session, access_token: 'rotated' }, before) })
  view.rerender(<CatalogPage auth={app.auth} onLogout={() => {}} />)
  assert.equal(app.queries.length, count)
  assert.equal(signal?.aborted, false)
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '2400')
  click('Làm mới')
  await loaded()
  assert.equal(currentQuery(app).difficulty, '1601')
})

test('Catalog session generation change resets filters and prevents previous session results', async () => {
  const old = deferred<Response>()
  let initial = true
  const app = setup(async () => initial ? old.promise : Response.json(response(1, 20, 1, 'Phiên mới')))
  show(app.auth)
  change('Độ khó chính xác', '1601')
  initial = false
  act(() => { app.auth.store.setSession({ ...session, access_token: 'another-login' }) })
  await loaded('Phiên mới')
  assert.equal(app.signals[0]?.aborted, true)
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '')
  assert.equal(currentQuery(app).difficulty, undefined)
  await act(async () => old.resolve(Response.json(response(1, 20, 1, 'Phiên cũ'))))
  assert.equal(screen.queryByRole('heading', { name: 'Phiên cũ' }), null)
  act(() => app.auth.store.logout())
  assert.equal(screen.queryByRole('heading', { name: 'Danh sách đề bài' }), null)
})

test('Catalog isolates different Auth clients/stores with equal server and session generation', async () => {
  const oldTags = deferred<Response>()
  const first = setup(undefined, () => oldTags.promise)
  const view = show(first.auth)
  await loaded()
  change('Độ khó chính xác', '1601')
  await apply()
  change('Độ khó chính xác', '2400')
  const nextProblem = deferred<Response>()
  const second = setup(() => nextProblem.promise, async () => Response.json({ data: [binary], total: 1 }))
  assert.equal(first.auth.store.getGeneration(), second.auth.store.getGeneration())
  view.rerender(<CatalogPage auth={second.auth} onLogout={() => {}} />)
  assert.equal(screen.queryByRole('heading', { name: 'Đề bài kiểm thử' }), null)
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '')
  assert.equal(first.signals.at(-1)?.aborted, true)
  assert.equal(currentQuery(second).difficulty, undefined)
  await act(async () => {
    oldTags.resolve(Response.json({ data: [tag], total: 1 }))
    nextProblem.resolve(Response.json(response(1, 20, 1, 'Máy khách mới')))
  })
  await loaded('Máy khách mới')
  fireEvent.click(screen.getByRole('button', { name: /Nhãn thuật toán/ }))
  assert.equal(screen.queryByRole('checkbox', { name: /Dynamic Programming/ }), null)
  assert.ok(screen.getByRole('checkbox', { name: /Binary Search/ }))
})

test('Catalog keeps a pending request and drafts during same-session token rotation', async () => {
  const pending = deferred<Response>()
  const app = setup(() => pending.promise)
  const view = show(app.auth)
  change('Độ khó chính xác', '1601')
  const generation = app.auth.store.getGeneration()
  const before = app.auth.store.getSession()!
  act(() => { app.auth.store.updateTokens({ ...session, access_token: 'rotated' }, before) })
  view.rerender(<CatalogPage auth={app.auth} onLogout={() => {}} />)
  assert.equal(app.auth.store.getGeneration(), generation)
  assert.equal(app.queries.length, 1)
  assert.equal(app.signals[0]?.aborted, false)
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '1601')
  await act(async () => pending.resolve(Response.json(response())))
  await loaded()
})

test('Catalog reuses Auth-aware 401 refresh without resetting draft or changing query', async () => {
  const store = createSessionStore('http://localhost:4010', dom.window.sessionStorage)
  store.setSession(session)
  const requests: URLSearchParams[] = []
  const tokens: (string | null)[] = []
  let refreshCalls = 0
  const rotated = deferred<Response>()
  const auth = createAuthSession({ baseUrl: 'http://localhost:4010', store, fetch: async (input, init) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/tags')) return Response.json({ data: [tag], total: 1 })
    if (url.pathname.endsWith('/auth/refresh')) { refreshCalls++; return rotated.promise }
    requests.push(url.searchParams)
    tokens.push(new Headers(init?.headers).get('Authorization'))
    return tokens.at(-1) === 'Bearer access' ? Response.json({}, { status: 401 }) : Response.json(response())
  } })
  show(auth)
  change('Độ khó chính xác', '1601')
  await waitFor(() => assert.equal(refreshCalls, 1))
  await act(async () => rotated.resolve(Response.json({ ...session, access_token: 'new-access', refresh_token: 'new-refresh' })))
  await loaded()
  assert.equal(store.getGeneration(), 1)
  assert.deepEqual(tokens, ['Bearer access', 'Bearer new-access'])
  assert.deepEqual(Object.fromEntries(requests[0]), Object.fromEntries(requests[1]))
  assert.equal((screen.getByLabelText('Độ khó chính xác') as HTMLInputElement).value, '1601')
})
