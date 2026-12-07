import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { authErrorMessage, validateAuthForm } from './form.ts'
import type { AuthFields, AuthMode, FormErrors } from './form.ts'
import { navigate } from './navigation.ts'
import type { LogoutOutcome } from './auth-client.ts'
import type { AuthService } from './use-session.ts'

export default function AuthPage({ mode, auth, logoutStatus }: {
  mode: AuthMode; auth: AuthService; logoutStatus?: 'pending' | LogoutOutcome
}) {
  const register = mode === 'register'
  const [fields, setFields] = useState<AuthFields>({ email: '', password: '', full_name: '', role: 'STUDENT' })
  const [errors, setErrors] = useState<FormErrors>({})
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  const controller = useRef<AbortController | null>(null)
  useEffect(() => () => controller.current?.abort(), [])

  function update(field: keyof AuthFields, value: string) {
    setFields((current) => ({ ...current, [field]: value }))
    setErrors((current) => ({ ...current, [field]: undefined }))
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lock.current) return
    const validation = validateAuthForm(mode, fields)
    setErrors(validation)
    setError('')
    const first = Object.keys(validation)[0]
    if (first) { document.getElementById(`auth-${first}`)?.focus(); return }
    lock.current = true
    setPending(true)
    const request = new AbortController()
    controller.current = request
    try {
      if (register) await auth.register({ ...fields, email: fields.email.trim(), full_name: fields.full_name.trim() }, request.signal)
      else await auth.login({ email: fields.email.trim(), password: fields.password }, request.signal)
      // The session subscription switches to the correct role dashboard.
    } catch (failure) {
      if (!request.signal.aborted) setError(authErrorMessage(failure))
    } finally {
      lock.current = false
      if (!request.signal.aborted) setPending(false)
    }
  }

  const title = register ? 'Tạo tài khoản' : 'Chào mừng trở lại'
  return (
    <main className="auth-layout">
      <section className="auth-intro" aria-labelledby="intro-title">
        <p className="brand">AlgoBloom</p>
        <h1 id="intro-title">Từng bước nuôi dưỡng tư duy thuật toán.</h1>
        <p className="intro">Không gian dạy và học dành cho giáo viên và học sinh.</p>
        <button type="button" className="text-button" disabled={pending} onClick={() => navigate('/')}>← Về giới thiệu</button>
      </section>
      <section className="auth-card" aria-labelledby="auth-title">
        <p className="eyebrow">{register ? 'BẮT ĐẦU CÙNG ALGOBLOOM' : 'TÀI KHOẢN ALGOBLOOM'}</p>
        <h2 id="auth-title">{title}</h2>
        <p className="muted">{register ? 'Điền thông tin và chọn vai trò của bạn.' : 'Đăng nhập để tiếp tục phiên học của bạn.'}</p>
        {logoutStatus === 'pending' && <p className="muted" role="status">Đã đăng xuất trên trình duyệt. Đang xác nhận thu hồi phiên trên máy chủ…</p>}
        {logoutStatus === 'unconfirmed' && <p className="form-error" role="alert">Đã đăng xuất trên trình duyệt, nhưng chưa xác nhận được việc thu hồi phiên trên máy chủ.</p>}
        <form onSubmit={(event) => { void submit(event) }} noValidate aria-busy={pending}>
          <fieldset disabled={pending}>
            {register && <div className="field">
              <label htmlFor="auth-full_name">Họ tên</label>
              <input id="auth-full_name" name="full_name" autoComplete="name" required minLength={2} maxLength={120}
                value={fields.full_name} onChange={(event) => update('full_name', event.target.value)}
                aria-invalid={Boolean(errors.full_name)} aria-describedby={errors.full_name ? 'error-full_name' : undefined} />
              {errors.full_name && <p className="field-error" id="error-full_name">{errors.full_name}</p>}
            </div>}
            <div className="field">
              <label htmlFor="auth-email">Email</label>
              <input id="auth-email" name="email" type="email" autoComplete="email" required
                value={fields.email} onChange={(event) => update('email', event.target.value)}
                aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'error-email' : undefined} />
              {errors.email && <p className="field-error" id="error-email">{errors.email}</p>}
            </div>
            <div className="field">
              <label htmlFor="auth-password">Mật khẩu</label>
              <input id="auth-password" name="password" type="password" autoComplete={register ? 'new-password' : 'current-password'} required
                minLength={register ? 8 : 1} maxLength={register ? 128 : undefined}
                value={fields.password} onChange={(event) => update('password', event.target.value)}
                aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? 'error-password' : register ? 'password-help' : undefined} />
              {errors.password && <p className="field-error" id="error-password">{errors.password}</p>}
              {register && <p id="password-help" className="field-help">Từ 8 đến 128 ký tự.</p>}
            </div>
            {register && <div className="field">
              <label htmlFor="auth-role">Vai trò</label>
              <select id="auth-role" name="role" value={fields.role} onChange={(event) => update('role', event.target.value)}
                aria-invalid={Boolean(errors.role)} aria-describedby={errors.role ? 'error-role' : undefined}>
                <option value="STUDENT">Học sinh</option><option value="TEACHER">Giáo viên</option>
              </select>
              {errors.role && <p className="field-error" id="error-role">{errors.role}</p>}
            </div>}
            {error && <p className="form-error" role="alert">{error}</p>}
            <button className="primary-button" type="submit">{pending ? 'Đang xử lý…' : register ? 'Đăng ký' : 'Đăng nhập'}</button>
          </fieldset>
          {pending && <p role="status" className="field-help">Đang gửi yêu cầu, vui lòng chờ.</p>}
        </form>
        <p className="switch-form">{register ? 'Đã có tài khoản?' : 'Chưa có tài khoản?'}{' '}
          <button type="button" className="text-button" disabled={pending} onClick={() => navigate(register ? '/login' : '/register')}>
            {register ? 'Đăng nhập' : 'Đăng ký'}
          </button>
        </p>
      </section>
    </main>
  )
}
