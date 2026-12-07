import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { act, StrictMode } from 'react'
import { JSDOM } from 'jsdom'
import App from '../src/app/App.tsx'
import { createAuthSession } from '../src/features/auth/auth-client.ts'
import { createSessionStore, sessionStorageKeys } from '../src/features/auth/session.ts'
import { validateAuthForm } from '../src/features/auth/form.ts'
import type { AuthFields } from '../src/features/auth/form.ts'
import type { AuthResponse } from '../src/features/auth/types.ts'

const prismUrl = 'http://localhost:4010'
const { sessionKey, expiryKey } = sessionStorageKeys(prismUrl)
const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({
  window: dom.window, document: dom.window.document, navigator: dom.window.navigator,
  HTMLElement: dom.window.HTMLElement, HashChangeEvent: dom.window.HashChangeEvent,
  IS_REACT_ACT_ENVIRONMENT: true,
})) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
// React DOM must be loaded after the DOM environment is ready.
const { render, screen, fireEvent, waitFor, cleanup } = await import('@testing-library/react')

beforeEach(() => {
  dom.window.history.replaceState(null, '', '/')
  dom.window.sessionStorage.clear()
})
afterEach(() => { cleanup() })

function fixture(role: 'TEACHER' | 'STUDENT' = 'STUDENT'): AuthResponse {
  return {
    access_token: 'unit-test-access', refresh_token: 'unit-test-refresh', token_type: 'Bearer', expires_in: 3600,
    user: { id: '11111111-1111-4111-8111-111111111112', email: 'test@example.test', full_name: 'Test User', role, created_at: '2026-11-24T08:00:00Z' },
  }
}
function createAuth(fetch: typeof globalThis.fetch) {
  return createAuthSession({ baseUrl: prismUrl, store: createSessionStore(prismUrl, dom.window.sessionStorage), fetch })
}
function loginRoute() { dom.window.history.replaceState(null, '', '/#/login') }
function registerRoute() { dom.window.history.replaceState(null, '', '/#/register') }
function fillLogin() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'test@example.test' } })
  fireEvent.change(screen.getByLabelText('Mật khẩu'), { target: { value: 'test-password' } })
}
function fillRegister() {
  fillLogin()
  fireEvent.change(screen.getByLabelText('Họ tên'), { target: { value: 'Test User' } })
}
function submitForm() {
  const form = document.querySelector('form')
  assert.ok(form)
  fireEvent.submit(form)
}

test('form validation follows LoginRequest and RegisterRequest bounds', () => {
  const valid: AuthFields = { email: 'user@example.test', password: '12345678', full_name: 'AB', role: 'STUDENT' }
  assert.deepEqual(validateAuthForm('register', valid), {})
  assert.deepEqual(validateAuthForm('login', { ...valid, password: 'x', full_name: '' }), {})
  assert.ok(validateAuthForm('login', { ...valid, email: '', password: '' }).email)
  assert.ok(validateAuthForm('login', { ...valid, email: 'invalid' }).email)
  for (const password of ['1234567', 'x'.repeat(129)]) assert.ok(validateAuthForm('register', { ...valid, password }).password)
  for (const full_name of ['A', 'x'.repeat(121)]) assert.ok(validateAuthForm('register', { ...valid, full_name }).full_name)
  assert.ok(validateAuthForm('register', { ...valid, role: 'ADMIN' } as unknown as AuthFields).role)
})

test('start page and navigation render without calling API', async () => {
  let calls = 0
  render(<App auth={createAuth(async () => { calls++; throw new Error('Unexpected request') })} />)
  assert.ok(screen.getByRole('heading', { name: /Từng bước/ }))
  fireEvent.click(screen.getByRole('link', { name: 'Đăng nhập' }))
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  fireEvent.click(screen.getByRole('button', { name: 'Đăng ký' }))
  await screen.findByRole('heading', { name: 'Tạo tài khoản' })
  assert.equal(calls, 0)
})

test('invalid login/register show field errors and never send requests', () => {
  let calls = 0
  const auth = createAuth(async () => { calls++; throw new Error('Unexpected request') })
  loginRoute()
  const view = render(<App auth={auth} />)
  submitForm()
  assert.ok(screen.getByText('Vui lòng nhập email.'))
  assert.ok(screen.getByText('Vui lòng nhập mật khẩu.'))
  view.unmount()
  registerRoute()
  render(<App auth={auth} />)
  submitForm()
  assert.ok(screen.getByText('Họ tên cần từ 2 đến 120 ký tự.'))
  assert.ok(screen.getByText('Mật khẩu cần từ 8 đến 128 ký tự.'))
  assert.equal(calls, 0)
})

for (const role of ['TEACHER', 'STUDENT'] as const) {
  test(`login success uses validated ${role} role and real logout returns to Login`, async () => {
    loginRoute()
    const auth = createAuth(async (url) => String(url).endsWith('/logout')
      ? new Response(null, { status: 204 }) : Response.json(fixture(role)))
    render(<App auth={auth} />)
    fillLogin()
    submitForm()
    await screen.findByRole('heading', { name: role === 'TEACHER' ? 'Tổng quan giáo viên' : 'Tổng quan học sinh' })
    assert.ok(screen.getByRole('status'))
    assert.equal(document.body.textContent?.includes('unit-test-access'), false)
    assert.equal(window.location.hash, role === 'TEACHER' ? '#/teacher' : '#/student')
    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
    await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
    assert.equal(auth.store.getSession(), null)
    assert.equal(dom.window.sessionStorage.getItem(sessionKey), null)
    await waitFor(() => assert.equal(screen.queryByText(/Đang xác nhận thu hồi phiên/), null))
    assert.equal(screen.queryByRole('alert'), null)
  })
}

test('logout shows pending and unconfirmed revocation on Login without exposing API error data', async () => {
  let finish!: (response: Response) => void
  const auth = createAuth(async () => new Promise((resolve) => { finish = resolve }))
  auth.store.setSession(fixture('STUDENT'))
  dom.window.history.replaceState(null, '', '/#/student')
  render(<App auth={auth} />)
  fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(window.location.hash, '#/login')
  assert.match(screen.getByRole('status').textContent!, /Đang xác nhận thu hồi phiên/)
  assert.equal(screen.getByRole<HTMLButtonElement>('button', { name: 'Đăng nhập' }).disabled, false)
  await act(async () => finish(Response.json({ error: { message: 'sensitive-server-data' } }, { status: 500 })))
  assert.match(screen.getByRole('alert').textContent!, /Đã đăng xuất trên trình duyệt, nhưng chưa xác nhận/)
  assert.equal(document.body.textContent?.includes('sensitive-server-data'), false)
  assert.equal(auth.store.getSession(), null)
})

test('Login stays usable while logout is pending and a late failure leaves the new dashboard intact', async () => {
  let finishLogout!: (response: Response) => void
  const auth = createAuth(async (url) => String(url).endsWith('/logout')
    ? new Promise((resolve) => { finishLogout = resolve }) : Response.json(fixture('TEACHER')))
  auth.store.setSession(fixture())
  dom.window.history.replaceState(null, '', '/#/student')
  render(<App auth={auth} />)
  fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }))
  await screen.findByText(/Đang xác nhận thu hồi phiên/)
  fillLogin()
  submitForm()
  await screen.findByRole('heading', { name: 'Tổng quan giáo viên' })
  await act(async () => finishLogout(new Response(null, { status: 500 })))
  assert.equal(screen.queryByText(/chưa xác nhận được việc thu hồi phiên/), null)
  assert.equal(window.location.hash, '#/teacher')
  assert.equal(auth.store.getSession()?.user.role, 'TEACHER')
})

test('failed login shows a safe authentication message and stays signed out', async () => {
  loginRoute()
  const auth = createAuth(async () => Response.json({ error: {
    code: 'UNAUTHORIZED', message: 'sensitive-server-data', details: [], request_id: 'test',
  } }, { status: 401 }))
  render(<App auth={auth} />)
  fillLogin()
  submitForm()
  await screen.findByRole('alert')
  assert.match(screen.getByRole('alert').textContent!, /Email hoặc mật khẩu không đúng/)
  assert.equal(document.body.textContent?.includes('sensitive-server-data'), false)
  assert.equal(auth.store.getSession(), null)
})

test('register sends selected role but navigates using response role', async () => {
  registerRoute()
  let body: unknown
  const auth = createAuth(async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/api/v1/auth/register')
    body = JSON.parse(String(init?.body))
    return Response.json(fixture('STUDENT'), { status: 201 })
  })
  render(<App auth={auth} />)
  fillRegister()
  fireEvent.change(screen.getByLabelText('Vai trò'), { target: { value: 'TEACHER' } })
  submitForm()
  await screen.findByRole('heading', { name: 'Tổng quan học sinh' })
  assert.deepEqual(body, { email: 'test@example.test', password: 'test-password', full_name: 'Test User', role: 'TEACHER' })
})

test('failed register displays an API error without creating a session', async () => {
  registerRoute()
  const auth = createAuth(async () => new Response(null, { status: 422 }))
  render(<App auth={auth} />)
  fillRegister()
  submitForm()
  await screen.findByRole('alert')
  assert.match(screen.getByRole('alert').textContent!, /Thông tin chưa hợp lệ/)
  assert.equal(auth.store.getSession(), null)
})

test('repeated submit is locked while pending and loading is visible', async () => {
  loginRoute()
  let finish!: (response: Response) => void
  let calls = 0
  const auth = createAuth(async () => { calls++; return new Promise<Response>((resolve) => { finish = resolve }) })
  render(<App auth={auth} />)
  fillLogin()
  submitForm()
  submitForm()
  assert.ok(screen.getByRole('status'))
  assert.equal((screen.getByRole('button', { name: 'Đang xử lý…' }) as HTMLButtonElement).disabled || document.querySelector('fieldset')?.disabled, true)
  assert.equal(calls, 1)
  await act(async () => { finish(Response.json(fixture())) })
  await screen.findByRole('heading', { name: 'Tổng quan học sinh' })
})

test('reload restores session with original expiry; store changes immediately update the UI', async () => {
  let calls = 0
  const auth = createAuth(async () => { calls++; return Response.json(fixture()) })
  auth.store.setSession(fixture('TEACHER'))
  const expiry = auth.store.getExpiresAt()
  const restored = createAuth(async () => { calls++; return Response.json(fixture()) })
  assert.equal(restored.store.getExpiresAt(), expiry)
  render(<App auth={restored} />)
  assert.ok(screen.getByRole('heading', { name: 'Tổng quan giáo viên' }))
  act(() => restored.store.setSession(fixture('STUDENT')))
  await screen.findByRole('heading', { name: 'Tổng quan học sinh' })
  act(() => restored.store.logout())
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(calls, 0)
})

test('expired restored access token refresh failure switches dashboard to Login', async () => {
  const store = createSessionStore(prismUrl, dom.window.sessionStorage)
  store.setSession(fixture())
  dom.window.sessionStorage.setItem(expiryKey, String(Date.now() - 1000))
  let calls = 0
  const auth = createAuth(async (url) => {
    calls++
    assert.equal(new URL(String(url)).pathname, '/api/v1/auth/refresh')
    return new Response(null, { status: 401 })
  })
  render(<App auth={auth} />)
  await screen.findByRole('heading', { name: 'Chào mừng trở lại' })
  assert.equal(calls, 1)
  assert.equal(auth.store.getSession(), null)
  assert.equal(dom.window.sessionStorage.getItem(expiryKey), null)
})

test('expired session refresh succeeds once in StrictMode and keeps the UI signed in', async () => {
  const store = createSessionStore(prismUrl, dom.window.sessionStorage)
  store.setSession(fixture())
  dom.window.sessionStorage.setItem(expiryKey, String(Date.now() - 1000))
  let calls = 0
  const auth = createAuth(async () => {
    calls++
    return Response.json({ ...fixture(), access_token: 'unit-test-rotated' })
  })
  render(<StrictMode><App auth={auth} /></StrictMode>)
  await waitFor(() => assert.equal(auth.store.getSession()?.access_token, 'unit-test-rotated'))
  assert.ok(screen.getByRole('heading', { name: 'Tổng quan học sinh' }))
  assert.equal(calls, 1)
  assert.ok(auth.store.getExpiresAt()! > Date.now())
})

test('protected URL without session presents Login instead of a role dashboard', () => {
  dom.window.history.replaceState(null, '', '/#/teacher')
  render(<App auth={createAuth(async () => { throw new Error('Unexpected API') })} />)
  assert.ok(screen.getByRole('heading', { name: 'Chào mừng trở lại' }))
  assert.equal(screen.queryByRole('heading', { name: 'Tổng quan giáo viên' }), null)
})
