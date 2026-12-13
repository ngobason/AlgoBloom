import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act } from 'react'
import { JSDOM } from 'jsdom'
import App from '../src/app/App.tsx'
import { resolveRoute } from '../src/app/routes.ts'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore } from '../src/features/auth/session.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'
import { createStudioApi } from '../src/features/studio/api.ts'
import { validateStudioForm } from '../src/features/studio/form.ts'
import type { StudioFields } from '../src/features/studio/form.ts'
import type { StudentWeakness, TagListResponse } from '../src/features/studio/types.ts'
import type { ProblemDetail } from '../src/features/workspace/types.ts'
import { createApiClient } from '../src/lib/api/client.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, HashChangeEvent: dom.window.HashChangeEvent, IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
const { render, screen, fireEvent, waitFor, within, cleanup } = await import('@testing-library/react')
beforeEach(() => { dom.window.history.replaceState(null, '', '/#/teacher/studio'); dom.window.sessionStorage.clear() })
afterEach(cleanup)

// Contract-shaped fixtures, used only by injected fetch mocks.
const studentId = '11111111-1111-4111-8111-111111111112'
const catalog: TagListResponse = {
  data: ['dp', 'binary-search', 'graphs', 'segment-tree', 'test-tag'].map((slug, index) => ({
    id: `22222222-2222-4222-8222-22222222220${index + 1}`, slug, name: slug === 'dp' ? 'Dynamic Programming' : slug,
    category: 'ALGORITHM',
  })), total: 5,
}
const weaknesses: StudentWeakness = {
  student_id: studentId, recommended_difficulty: 1600, computed_at: '2026-11-24T09:15:00Z',
  weak_tags: [{ tag_slug: 'dp', tag_name: 'Dynamic Programming', attempt_count: 8, ac_count: 2, tle_count: 4, wa_count: 2, mastery_score: 0.25 }],
}
function session(role: 'TEACHER' | 'STUDENT' = 'TEACHER'): AuthResponse {
  return { access_token: 'test-access', refresh_token: 'test-refresh', token_type: 'Bearer', expires_in: 3600,
    user: { id: studentId, email: 'teacher@example.test', full_name: 'Test Teacher', role, created_at: '2026-11-24T08:00:00Z' } }
}
function setup(fetch: typeof globalThis.fetch, role: 'TEACHER' | 'STUDENT' | null = 'TEACHER') {
  const store = createSessionStore('http://localhost:4010', dom.window.sessionStorage)
  if (role) store.setSession(session(role))
  const auth = createAuthSession({ baseUrl: 'http://localhost:4010', store, fetch })
  return auth
}
function gate<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function loaded() {
  const trigger = await screen.findByRole('button', { name: /Nhãn thuật toán/ })
  if (trigger.getAttribute('aria-expanded') !== 'true') fireEvent.click(trigger)
  return screen.findByRole('checkbox', { name: /Dynamic Programming/ })
}
function configure() {
  fireEvent.click(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  fireEvent.change(screen.getByLabelText(/Độ khó/), { target: { value: '1600' } })
}

test('route policy grants only allowed pages and does not redirect an allowed Studio route', () => {
  assert.deepEqual(resolveRoute('/teacher/studio', 'TEACHER'), { page: 'studio' })
  assert.deepEqual(resolveRoute('/teacher', 'TEACHER'), { page: 'dashboard' })
  assert.deepEqual(resolveRoute('/teacher/studio', 'STUDENT'), { page: 'dashboard', redirect: '/student' })
  assert.deepEqual(resolveRoute('/teacher/studio', null), { page: 'login', redirect: '/login' })
  assert.deepEqual(resolveRoute('/student', 'TEACHER'), { page: 'dashboard', redirect: '/teacher' })
  assert.deepEqual(resolveRoute(`/student/workspace/${studentId}`, 'TEACHER'), { page: 'dashboard', redirect: '/teacher' })
  assert.deepEqual(resolveRoute('/missing', 'TEACHER'), { page: 'not-found' })
})

test('form validation enforces Contract bounds, UUID and allowed 1-4 slugs', () => {
  const fields: StudioFields = { tags: ['dp'], difficulty: '1600', target_student_id: '', time_limit_ms: '', memory_limit_mb: '' }
  assert.deepEqual(validateStudioForm(fields, ['dp']).request, { tags: ['dp'], difficulty: 1600 })
  for (const tags of [[], ['dp', 'dp'], ['unknown'], ['a', 'b', 'c', 'd', 'e']]) assert.ok(validateStudioForm({ ...fields, tags }, ['dp']).errors.tags)
  for (const [key, values] of [
    ['difficulty', ['', '799', '3501', '1600.5']], ['time_limit_ms', ['499', '10001', '2000.5']], ['memory_limit_mb', ['63', '1025', '256.5']],
  ] as const) for (const value of values) assert.ok(validateStudioForm({ ...fields, [key]: value }, ['dp']).errors[key])
  assert.ok(validateStudioForm({ ...fields, target_student_id: 'invalid' }, ['dp']).errors.target_student_id)
  for (const [difficulty, time, memory] of [['800', '500', '64'], ['3500', '10000', '1024']]) {
    const result = validateStudioForm({ ...fields, difficulty, time_limit_ms: time, memory_limit_mb: memory, target_student_id: studentId }, ['dp'])
    assert.deepEqual(result.errors, {})
    assert.equal(result.request?.time_limit_ms, Number(time))
    assert.equal(result.request?.memory_limit_mb, Number(memory))
    assert.equal(result.request?.target_student_id, studentId)
  }
})

test('teacher loads Tags through the Auth-aware client and can prepare a form without POST', async () => {
  const requests: string[] = []
  const auth = setup(async (url, init) => {
    requests.push(String(url))
    assert.equal(init?.method, 'GET')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-access')
    return Response.json(catalog)
  })
  render(<App auth={auth} />)
  await loaded()
  assert.ok(screen.getByRole('heading', { name: 'Tag-Combiner Studio' }))
  assert.equal(window.location.hash, '#/teacher/studio')
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra cấu hình' }))
  assert.ok(screen.getByText('Chọn từ 1 đến 4 tag khác nhau.'))
  assert.ok(screen.getByText('Nhập số nguyên từ 800 đến 3500.'))
  configure()
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra cấu hình' }))
  assert.ok(screen.getByText('Cấu hình hợp lệ. Chưa gửi yêu cầu tạo đề.'))
  assert.equal((screen.getByRole('button', { name: /Generate Problem/ }) as HTMLButtonElement).disabled, false)
  assert.deepEqual(requests, ['http://localhost:4010/api/v1/tags'])
})

for (const role of ['STUDENT', null] as const) {
  test(`${role ?? 'anonymous'} cannot render teacher Studio or call its APIs`, async () => {
    let calls = 0
    render(<App auth={setup(async () => { calls++; return Response.json(catalog) }, role)} />)
    await screen.findByRole('heading', { name: role ? 'Tổng quan học sinh' : 'Chào mừng trở lại' })
    assert.equal(screen.queryByRole('heading', { name: 'Tag-Combiner Studio' }), null)
    assert.equal(window.location.hash, role ? '#/student' : '#/login')
    assert.equal(calls, 0)
  })
}

test('teacher can navigate between dashboard and Studio; logout goes to Login', async () => {
  dom.window.history.replaceState(null, '', '/#/teacher')
  render(<App auth={setup(async () => Response.json(catalog))} />)
  fireEvent.click(screen.getByRole('link', { name: 'Mở Studio' }))
  await loaded()
  fireEvent.click(screen.getByRole('link', { name: 'Tổng quan' }))
  await screen.findByRole('heading', { name: 'Tổng quan giáo viên' })
  fireEvent.click(screen.getByRole('link', { name: 'Studio' }))
  await loaded()
  fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(window.location.hash, '#/login')
})

test('session updates and refresh preserve Studio route, selected tags and entered fields', async () => {
  let tagCalls = 0
  const auth = setup(async (url) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) return Response.json({ ...session(), access_token: 'test-rotated', refresh_token: 'test-rotated-refresh' })
    tagCalls++
    return Response.json(catalog)
  })
  render(<App auth={auth} />)
  await loaded()
  configure()
  act(() => auth.store.setSession({ ...session(), user: { ...session().user, full_name: 'Updated Teacher' } }))
  await act(async () => { await auth.refreshToken() })
  assert.equal(window.location.hash, '#/teacher/studio')
  assert.equal((screen.getByLabelText(/Độ khó/) as HTMLInputElement).value, '1600')
  assert.equal((screen.getByRole('checkbox', { name: /Dynamic Programming/ }) as HTMLInputElement).checked, true)
  assert.equal(tagCalls, 1)
  act(() => auth.store.setSession(session('STUDENT')))
  await screen.findByRole('heading', { name: 'Tổng quan học sinh' })
  assert.equal(screen.queryByRole('heading', { name: 'Tag-Combiner Studio' }), null)
})

test('Tags 401 uses the existing refresh/retry flow without leaving Studio', async () => {
  let tags = 0
  let refreshes = 0
  const auth = setup(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/refresh')) {
      refreshes++
      return Response.json({ ...session(), access_token: 'test-refreshed' })
    }
    tags++
    if (tags === 1) return new Response(null, { status: 401 })
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-refreshed')
    return Response.json(catalog)
  })
  render(<App auth={auth} />)
  await loaded()
  assert.equal(window.location.hash, '#/teacher/studio')
  assert.equal(tags, 2)
  assert.equal(refreshes, 1)
})

test('Tags loading is visible; selection is capped at four and can be deselected', async () => {
  const response = gate<Response>()
  render(<App auth={setup(async () => response.promise)} />)
  assert.ok(screen.getByText('Đang tải danh mục tag…'))
  assert.equal((screen.getByRole('button', { name: 'Kiểm tra cấu hình' }) as HTMLButtonElement).disabled, true)
  await act(async () => response.resolve(Response.json(catalog)))
  await loaded()
  const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[]
  boxes.slice(0, 4).forEach((box) => fireEvent.click(box))
  assert.equal(boxes[4].disabled, true)
  assert.equal(boxes[0].disabled, false)
  boxes[4].click()
  assert.equal(boxes.filter((box) => box.checked).length, 4)
  assert.equal(boxes[4].checked, false)
  fireEvent.click(boxes[0])
  assert.equal(boxes[4].disabled, false)
})

test('Tags error can retry and an empty catalog disables preparation', async () => {
  let calls = 0
  render(<App auth={setup(async () => ++calls === 1 ? new Response(null, { status: 500 }) : Response.json({ data: [], total: 0 }))} />)
  await screen.findByRole('alert')
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại danh mục' }))
  await screen.findByText('Danh mục tag đang trống.')
  assert.equal((screen.getByRole('button', { name: 'Kiểm tra cấu hình' }) as HTMLButtonElement).disabled, true)
  assert.equal(calls, 2)
})

test('Studio searchable API tags retain chips and selections without automatic Generate', async () => {
  const paths: string[] = []
  render(<App auth={setup(async (url, init) => {
    paths.push(new URL(String(url)).pathname)
    assert.equal(init?.method, 'GET')
    return Response.json(catalog)
  })} />)
  await loaded()
  const search = (value: string) => fireEvent.change(screen.getByRole('searchbox'), { target: { value } })
  search('DYNAMIC')
  assert.equal(screen.getAllByRole('checkbox').length, 1)
  fireEvent.click(screen.getByRole('checkbox'))
  search('BINARY-SEARCH')
  fireEvent.click(screen.getByRole('checkbox'))
  assert.ok(screen.getByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }))
  search('dp')
  assert.equal((screen.getByRole('checkbox') as HTMLInputElement).checked, true)
  fireEvent.click(screen.getByRole('checkbox'))
  fireEvent.click(screen.getByRole('checkbox'))
  assert.ok(screen.getByText('Chọn 1–4 tag') && screen.getByRole('button', { name: 'Nhãn thuật toán · Đã chọn 2' }))
  fireEvent.click(screen.getByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }))
  assert.equal((screen.getByRole('checkbox') as HTMLInputElement).checked, false)
  assert.ok(screen.getByText('Chọn 1–4 tag') && screen.getByRole('button', { name: 'Nhãn thuật toán · Đã chọn 1' }))
  search('unmatched')
  assert.ok(screen.getByText('Không tìm thấy nhãn phù hợp.'))
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
  assert.equal(document.activeElement, screen.getByRole('button', { name: /Nhãn thuật toán/ }))
  await loaded()
  assert.equal((screen.getByRole('searchbox') as HTMLInputElement).value, '')
  assert.equal((screen.getByRole('checkbox', { name: /binary-search/ }) as HTMLInputElement).checked, true)
  assert.deepEqual(paths, ['/api/v1/tags'])
})

test('Studio duplicate API options do not create duplicate selections and zero tags remain invalid', async () => {
  render(<App auth={setup(async () => Response.json({ data: [...catalog.data, catalog.data[0]], total: 6 }))} />)
  await loaded()
  assert.equal(screen.getAllByRole('checkbox', { name: /Dynamic Programming/ }).length, 1)
  configure()
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra cấu hình' }))
  assert.ok(screen.getByText('Cấu hình hợp lệ. Chưa gửi yêu cầu tạo đề.'))
  assert.equal(screen.getAllByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }).length, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }))
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra cấu hình' }))
  assert.ok(screen.getByText('Chọn từ 1 đến 4 tag khác nhau.'))
  assert.equal((screen.getByRole('button', { name: 'Generate Problem' }) as HTMLButtonElement).disabled, true)
})

test('Studio empty API catalog can retry to real options', async () => {
  let calls = 0
  render(<App auth={setup(async () => Response.json(++calls === 1 ? { data: [], total: 0 } : catalog))} />)
  await screen.findByText('Danh mục tag đang trống.')
  assert.equal((screen.getByRole('button', { name: 'Generate Problem' }) as HTMLButtonElement).disabled, true)
  fireEvent.click(screen.getByRole('button', { name: 'Tải lại danh mục' }))
  await loaded()
  assert.equal(screen.getAllByRole('checkbox').length, catalog.data.length)
  assert.equal(calls, 2)
})

test('Student Weaknesses loads only on explicit request with a valid UUID', async () => {
  const response = gate<Response>()
  const requests: string[] = []
  render(<App auth={setup(async (url) => {
    requests.push(new URL(String(url)).pathname)
    return requests.at(-1) === '/api/v1/tags' ? Response.json(catalog) : response.promise
  })} />)
  await loaded()
  fireEvent.click(screen.getByRole('button', { name: 'Xem điểm yếu' }))
  assert.ok(screen.getByText('Nhập UUID học sinh hợp lệ trước khi xem điểm yếu.'))
  fireEvent.change(screen.getByLabelText(/Học sinh mục tiêu/), { target: { value: studentId } })
  assert.equal(requests.length, 1)
  fireEvent.click(screen.getByRole('button', { name: 'Xem điểm yếu' }))
  assert.ok(screen.getByText('Đang tải điểm yếu học sinh…'))
  await act(async () => response.resolve(Response.json(weaknesses)))
  assert.ok(screen.getByRole('table'))
  assert.ok(screen.getByText('0.25'))
  assert.ok(screen.getByText('1600', { selector: 'strong' }))
  assert.deepEqual(requests, ['/api/v1/tags', `/api/v1/students/${studentId}/weaknesses`])
})

test('weakness 403 has a safe error/retry and empty weak_tags has an empty state', async () => {
  let calls = 0
  render(<App auth={setup(async (url) => {
    if (new URL(String(url)).pathname.endsWith('/tags')) return Response.json(catalog)
    calls++
    return calls === 1 ? new Response(null, { status: 403 }) : Response.json({ ...weaknesses, weak_tags: [] })
  })} />)
  await loaded()
  fireEvent.change(screen.getByLabelText(/Học sinh mục tiêu/), { target: { value: studentId } })
  fireEvent.click(screen.getByRole('button', { name: 'Xem điểm yếu' }))
  await screen.findByText('Bạn không có quyền xem dữ liệu này.')
  fireEvent.click(screen.getByRole('button', { name: 'Thử lại hồ sơ' }))
  await screen.findByText('Chưa có dữ liệu điểm yếu theo tag.')
  assert.equal(calls, 2)
})

test('changing selected student clears results and ignores late responses for the old student', async () => {
  const response = gate<Response>()
  let aborted = false
  render(<App auth={setup(async (url, init) => {
    if (new URL(String(url)).pathname.endsWith('/tags')) return Response.json(catalog)
    init?.signal?.addEventListener('abort', () => { aborted = true })
    return response.promise
  })} />)
  await loaded()
  fireEvent.change(screen.getByLabelText(/Học sinh mục tiêu/), { target: { value: studentId } })
  fireEvent.click(screen.getByRole('button', { name: 'Xem điểm yếu' }))
  fireEvent.change(screen.getByLabelText(/Học sinh mục tiêu/), { target: { value: '' } })
  await act(async () => response.resolve(Response.json(weaknesses)))
  assert.equal(aborted, true)
  assert.equal(screen.queryByRole('table'), null)
  assert.ok(screen.getByText('Chưa yêu cầu hồ sơ học sinh.'))
})

test('read API rejects malformed data and mismatched student profiles', async () => {
  const api = createStudioApi(createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => Response.json({ data: [{ slug: 'dp' }], total: 1 }) }))
  await assert.rejects(api.getTags())
  const other = createStudioApi(createApiClient({ baseUrl: 'http://localhost:4010', fetch: async () => Response.json(weaknesses) }))
  await assert.rejects(other.getStudentWeaknesses('11111111-1111-4111-8111-111111111113'))
  await assert.rejects(other.getStudentWeaknesses('invalid-id'))
})

test('restoring a teacher session at Studio preserves its URL and loads the catalog', async () => {
  const auth = setup(async () => Response.json(catalog))
  const restored = setup(async () => Response.json(catalog), null)
  // The second store restores the saved session even though it does not establish one.
  assert.equal(auth.store.getSession()?.user.role, 'TEACHER')
  render(<App auth={restored} />)
  await loaded()
  await waitFor(() => assert.equal(window.location.hash, '#/teacher/studio'))
})

const generationJobId = '55555555-5555-4555-8555-555555555501'
const problemId = '33333333-3333-4333-8333-333333333301'
const acceptance = { job_id: generationJobId, type: 'PROBLEM_GENERATE', status: 'PENDING', poll_url: `/api/v1/jobs/${generationJobId}` }
function generatedJob(status = 'COMPLETED') {
  return { id: generationJobId, type: 'PROBLEM_GENERATE', status,
    created_at: '2026-11-24T08:30:00Z', updated_at: '2026-11-24T08:31:12Z',
    resource_type: 'PROBLEM', resource_id: problemId, result: { verified: true, tiers_passed: 4 } }
}

test('Generate UI validates before sending, locks repeated clicks and renders real response identity', async () => {
  const response = gate<Response>()
  let posts = 0
  const paths: string[] = []
  const auth = setup(async (url, init) => {
    const path = new URL(String(url)).pathname
    paths.push(path)
    if (path.endsWith('/tags')) return Response.json(catalog)
    if (init?.method === 'POST') {
      posts++
      assert.deepEqual(JSON.parse(String(init.body)), { tags: ['dp', 'binary-search'], difficulty: 1600, target_student_id: studentId })
      return response.promise
    }
    assert.equal(path, `/api/v1/jobs/${generationJobId}`)
    return Response.json(generatedJob())
  })
  render(<App auth={auth} />)
  await loaded()
  const generate = screen.getByRole('button', { name: 'Generate Problem' }) as HTMLButtonElement
  assert.equal(generate.disabled, true)
  fireEvent.click(generate)
  assert.equal(posts, 0)
  configure()
  fireEvent.click(screen.getByRole('checkbox', { name: /binary-search/ }))
  fireEvent.change(screen.getByLabelText(/Thời gian/), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText(/Bộ nhớ/), { target: { value: '' } })
  fireEvent.change(screen.getByLabelText(/Học sinh mục tiêu/), { target: { value: studentId } })
  fireEvent.click(generate)
  fireEvent.click(generate)
  assert.equal(posts, 1)
  assert.ok(screen.getByText('Đang gửi yêu cầu tạo đề…'))
  assert.equal(generate.disabled, true)
  await act(async () => response.resolve(Response.json(acceptance, { status: 202 })))
  await screen.findByText('Job đã hoàn tất.')
  assert.ok(screen.getByText(generationJobId))
  assert.ok(screen.getByText(problemId))
  assert.ok(screen.getByText('COMPLETED', { selector: 'dd' }))
  assert.equal(window.location.hash, '#/teacher/studio')
  assert.deepEqual(paths, ['/api/v1/tags', '/api/v1/problems/generate', `/api/v1/jobs/${generationJobId}`])
})

test('FAILED Job has a safe message and code, not raw error details', async () => {
  render(<App auth={setup(async (url, init) => {
    if (String(url).endsWith('/tags')) return Response.json(catalog)
    if (init?.method === 'POST') return Response.json(acceptance, { status: 202 })
    return Response.json({ ...generatedJob('FAILED'), error_code: 'VERIFY_FAILED', error_message: 'private-token-and-path' })
  })} />)
  await loaded()
  configure()
  fireEvent.click(screen.getByRole('button', { name: 'Generate Problem' }))
  await screen.findByRole('alert')
  assert.ok(screen.getByText('FAILED', { selector: 'dd' }))
  assert.ok(screen.getByText('Mã lỗi từ job: VERIFY_FAILED'))
  assert.equal(screen.queryByRole('button', { name: 'Mở đề bài' }), null)
  assert.equal(document.body.textContent?.includes('private-token-and-path'), false)
})

for (const leave of ['logout', 'navigate']) {
  test(`${leave} aborts pending polling and a late result cannot restore the panel`, async () => {
    const response = gate<Response>()
    let signal: AbortSignal | null | undefined
    const auth = setup(async (url, init) => {
      if (String(url).endsWith('/tags')) return Response.json(catalog)
      if (init?.method === 'POST') return Response.json(acceptance, { status: 202 })
      signal = init?.signal
      return response.promise
    })
    render(<App auth={auth} />)
    await loaded()
    configure()
    fireEvent.click(screen.getByRole('button', { name: 'Generate Problem' }))
    await screen.findByText(generationJobId)
    if (leave === 'logout') fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
    else fireEvent.click(screen.getByRole('link', { name: 'Tổng quan' }))
    await screen.findByRole('heading', { name: leave === 'logout' ? 'Chào mừng trở lại' : 'Tổng quan giáo viên' })
    assert.equal(signal?.aborted, true)
    await act(async () => response.resolve(Response.json(generatedJob())))
    assert.equal(screen.queryByText('Job đã hoàn tất.'), null)
    assert.equal(screen.queryByText(generationJobId), null)
  })
}

const detail: ProblemDetail = {
  id: problemId, slug: 'verified-sequence', title: 'Đề dãy số đã xác minh', status: 'PUBLISHED',
  created_by: studentId, created_at: '2026-11-24T08:30:00Z', updated_at: '2026-11-24T08:31:12Z',
  difficulty: 1600, time_limit_ms: 2000, memory_limit_mb: 256, target_complexity: 'O(N log N)',
  tags: catalog.data.slice(0, 1),
  statement_md: 'Tìm **dãy số dài nhất**.', input_format_md: 'Đọc N số.', output_format_md: 'In độ dài.',
  constraints_md: 'N tối đa 100.', sample_cases: [{ input: '1\n5', output: '1', explanation: 'Chọn số 5.' }],
  subtask_tiers: [{ tier: 1, max_n: 100, points: 25, time_limit_ms: 2000 }],
}
const openLabel = 'Mở đề bài'
const resumeLabel = 'Tiếp tục theo dõi'

function generationFetch(fetchDetail: typeof fetch, job = generatedJob() as Record<string, unknown>): typeof fetch {
  return async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === '/api/v1/tags') return Response.json(catalog)
    if (path === '/api/v1/problems/generate' && init?.method === 'POST') return Response.json(acceptance, { status: 202 })
    if (path === `/api/v1/jobs/${generationJobId}`) return Response.json(job)
    return fetchDetail(url, init)
  }
}

async function generateConfiguredProblem() {
  await loaded()
  configure()
  fireEvent.click(screen.getByRole('button', { name: 'Generate Problem' }))
}

test('Resume reads the accepted Job without another Generate and opens its verified detail', async () => {
  const paths: string[] = []
  let reads = 0
  render(<App auth={setup(async (url, init) => {
    const path = new URL(String(url)).pathname
    paths.push(`${init?.method} ${path}`)
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-access')
    if (path.endsWith('/tags')) return Response.json(catalog)
    if (path.endsWith('/generate')) return Response.json(acceptance, { status: 202 })
    if (path.endsWith(generationJobId)) {
      if (++reads === 1) throw new TypeError('Offline')
      return Response.json(generatedJob())
    }
    assert.equal(path, `/api/v1/problems/${problemId}`)
    return Response.json(detail)
  })} />)
  await generateConfiguredProblem()
  const resume = await screen.findByRole('button', { name: resumeLabel })
  assert.ok(screen.getByText(generationJobId))
  assert.ok(screen.getByText(/Đã ngừng theo dõi; chưa kết luận job thất bại/))
  assert.equal(screen.queryByRole('button', { name: openLabel }), null)
  fireEvent.click(resume)
  fireEvent.click(resume)
  fireEvent.click(await screen.findByRole('button', { name: openLabel }))
  await screen.findByRole('heading', { name: detail.title })
  assert.equal(screen.queryByRole('button', { name: resumeLabel }), null)
  assert.deepEqual(paths, [
    'GET /api/v1/tags', 'POST /api/v1/problems/generate',
    `GET /api/v1/jobs/${generationJobId}`, `GET /api/v1/jobs/${generationJobId}`,
    `GET /api/v1/problems/${problemId}`,
  ])
})

test('leaving Studio cancels a resumed GET and a late result does not reopen the original job', async () => {
  const response = gate<Response>()
  let reads = 0
  let signal: AbortSignal | null | undefined
  render(<App auth={setup(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith('/tags')) return Response.json(catalog)
    if (path.endsWith('/generate')) return Response.json(acceptance, { status: 202 })
    assert.equal(path, `/api/v1/jobs/${generationJobId}`)
    if (++reads === 1) return Response.json(generatedJob('RUNNING'))
    signal = init?.signal
    return response.promise
  })} />)
  await generateConfiguredProblem()
  fireEvent.click(await screen.findByRole('button', { name: 'Ngừng theo dõi' }))
  fireEvent.click(screen.getByRole('button', { name: resumeLabel }))
  await waitFor(() => assert.ok(signal))
  fireEvent.click(screen.getByRole('link', { name: 'Tổng quan' }))
  await screen.findByRole('heading', { name: 'Tổng quan giáo viên' })
  assert.equal(signal?.aborted, true)
  await act(async () => response.resolve(Response.json(generatedJob())))
  fireEvent.click(screen.getByRole('link', { name: 'Studio' }))
  await loaded()
  assert.equal(screen.queryByText(generationJobId), null)
  for (const name of [resumeLabel, openLabel]) assert.equal(screen.queryByRole('button', { name }), null)
  assert.equal(reads, 2)
})

for (const { name, fields, expected } of [
  { name: 'PENDING', fields: { status: 'PENDING' }, expected: 'Đang theo dõi job…' },
  { name: 'RUNNING', fields: { status: 'RUNNING' }, expected: 'Đang theo dõi job…' },
  { name: 'verify failed', fields: { result: { verified: false } }, expected: /Chưa có xác minh thành công/ },
  { name: 'missing verification', fields: { result: null }, expected: /Chưa có xác minh thành công/ },
  { name: 'non-boolean verification', fields: { result: { verified: 'true' } }, expected: /Chưa có xác minh thành công/ },
  { name: 'wrong resource type', fields: { resource_type: 'SUBMISSION' }, expected: /thiếu tài nguyên PROBLEM/ },
  { name: 'missing resource ID', fields: { resource_id: undefined }, expected: /thiếu tài nguyên PROBLEM/ },
  { name: 'invalid resource ID', fields: { resource_id: 'not-a-uuid' }, expected: /Không đọc được trạng thái job/ },
]) {
  test(`${name} does not expose Open Problem or request detail`, async () => {
    let detailReads = 0
    render(<App auth={setup(generationFetch(async () => {
      detailReads++
      return Response.json(detail)
    }, { ...generatedJob(), ...fields }))} />)
    await generateConfiguredProblem()
    await screen.findByText(expected)
    if (fields.status === 'PENDING' || fields.status === 'RUNNING') {
      await screen.findByText(fields.status, { selector: 'dd' })
    }
    assert.equal(screen.queryByRole('button', { name: openLabel }), null)
    assert.equal(detailReads, 0)
  })
}

test('teacher explicitly opens verified public detail within Studio', async () => {
  const response = gate<Response>()
  const reads: string[] = []
  render(<App auth={setup(generationFetch(async (url, init) => {
    reads.push(new URL(String(url)).pathname)
    assert.equal(init?.method, 'GET')
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer test-access')
    return response.promise
  }))} />)
  await generateConfiguredProblem()
  const open = await screen.findByRole('button', { name: openLabel })
  assert.equal(reads.length, 0)
  fireEvent.click(open)
  const panel = within(screen.getByRole('region', { name: 'Đề bài' }))
  assert.ok(panel.getByText('Đang tải đề bài…'))
  assert.equal(document.activeElement, screen.getByRole('group', { name: 'Xem đề đã tạo' }))
  assert.deepEqual(reads, [`/api/v1/problems/${problemId}`])
  await act(async () => response.resolve(Response.json({
    ...detail, generator_code: 'private-generator', reference_solution_cpp: 'private-solution', storage_path: 'private-path',
  })))
  assert.ok(panel.getByRole('heading', { name: detail.title }))
  for (const value of ['Đọc N số.', 'In độ dài.', 'N tối đa 100.', 'Chọn số 5.', 'Dynamic Programming',
    '1600', '256 MB', 'O(N log N)', detail.slug, detail.created_by, detail.updated_at]) assert.ok(panel.getByText(value))
  assert.equal(panel.getByLabelText('Input ví dụ 1').textContent, '1\n5')
  assert.equal(panel.getByLabelText('Output ví dụ 1').textContent, '1')
  assert.ok(panel.getByRole('table'))
  assert.doesNotMatch(document.body.textContent ?? '', /private-generator|private-solution|private-path/)
  assert.equal(window.location.hash, '#/teacher/studio')
  assert.equal(screen.queryByRole('heading', { name: 'Code Workspace' }), null)
})

for (const [failure, message] of [
  [403, 'Bạn không có quyền xem đề bài này.'],
  [404, 'Không tìm thấy đề bài.'],
  [500, 'Không tải được đề bài. Vui lòng thử lại.'],
  ['network', 'Không tải được đề bài. Vui lòng thử lại.'],
] as const) {
  test(`detail ${failure} can retry with GET without generating again`, async () => {
    let posts = 0
    let reads = 0
    const fetch = generationFetch(async (url) => {
      assert.equal(new URL(String(url)).pathname, `/api/v1/problems/${problemId}`)
      if (++reads > 1) return Response.json(detail)
      if (failure === 'network') throw new TypeError('offline')
      return new Response(null, { status: failure })
    })
    render(<App auth={setup((url, init) => {
      if (init?.method === 'POST') posts++
      return fetch(url, init)
    })} />)
    await generateConfiguredProblem()
    fireEvent.click(await screen.findByRole('button', { name: openLabel }))
    await screen.findByText(message)
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }))
    await screen.findByRole('heading', { name: detail.title })
    assert.equal(reads, 2)
    assert.equal(posts, 1)
  })
}

test('detail 401 uses the shared refresh and retries with the rotated access token', async () => {
  const calls: (string | null)[] = []
  let refreshes = 0
  render(<App auth={setup(generationFetch(async (url, init) => {
    if (String(url).endsWith('/auth/refresh')) {
      refreshes++
      return Response.json({ ...session(), access_token: 'test-rotated' })
    }
    calls.push(new Headers(init?.headers).get('Authorization'))
    return calls.length === 1 ? new Response(null, { status: 401 }) : Response.json(detail)
  }))} />)
  await generateConfiguredProblem()
  fireEvent.click(await screen.findByRole('button', { name: openLabel }))
  await screen.findByRole('heading', { name: detail.title })
  assert.deepEqual(calls, ['Bearer test-access', 'Bearer test-rotated'])
  assert.equal(refreshes, 1)
  assert.equal(window.location.hash, '#/teacher/studio')
})

test('leaving Studio aborts the detail request and ignores a late response', async () => {
  const response = gate<Response>()
  let signal: AbortSignal | null | undefined
  render(<App auth={setup(generationFetch(async (_url, init) => {
    signal = init?.signal
    return response.promise
  }))} />)
  await generateConfiguredProblem()
  fireEvent.click(await screen.findByRole('button', { name: openLabel }))
  await waitFor(() => assert.ok(signal))
  fireEvent.click(screen.getByRole('link', { name: 'Tổng quan' }))
  await screen.findByRole('heading', { name: 'Tổng quan giáo viên' })
  assert.equal(signal?.aborted, true)
  await act(async () => response.resolve(Response.json(detail)))
  assert.equal(screen.queryByRole('heading', { name: detail.title }), null)
})

test('opening a new job aborts the old detail and its late response cannot replace the new preview', async () => {
  const response = gate<Response>()
  const secondJob = '55555555-5555-4555-8555-555555555502'
  const secondProblem = '33333333-3333-4333-8333-333333333302'
  const newTitle = 'Đề mới đã xác minh'
  let posts = 0
  let signal: AbortSignal | null | undefined
  render(<App auth={setup(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path.endsWith('/tags')) return Response.json(catalog)
    if (path.endsWith('/generate')) return Response.json({ ...acceptance, job_id: ++posts === 1 ? generationJobId : secondJob }, { status: 202 })
    if (path.endsWith(generationJobId)) return Response.json(generatedJob())
    if (path.endsWith(secondJob)) return Response.json({ ...generatedJob(), id: secondJob, resource_id: secondProblem })
    if (path.endsWith(problemId)) { signal = init?.signal; return response.promise }
    assert.equal(path, `/api/v1/problems/${secondProblem}`)
    return Response.json({ ...detail, id: secondProblem, title: newTitle })
  })} />)
  await generateConfiguredProblem()
  fireEvent.click(await screen.findByRole('button', { name: openLabel }))
  await waitFor(() => assert.ok(signal))
  fireEvent.click(screen.getByRole('button', { name: 'Generate Problem' }))
  assert.equal(screen.queryByRole('region', { name: 'Đề bài' }), null)
  assert.equal(signal?.aborted, true)
  fireEvent.click(await screen.findByRole('button', { name: openLabel }))
  await screen.findByRole('heading', { name: newTitle })
  await act(async () => response.resolve(Response.json(detail)))
  assert.ok(screen.getByRole('heading', { name: newTitle }))
  assert.equal(screen.queryByRole('heading', { name: detail.title }), null)
  assert.equal(posts, 2)
})
