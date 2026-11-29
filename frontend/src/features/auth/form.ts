import { ApiError } from '../../lib/api/errors.ts'
import type { RegisterRequest } from './types.ts'

export type AuthMode = 'login' | 'register'
export type AuthFields = RegisterRequest
export type FormErrors = Partial<Record<keyof AuthFields, string>>

export function validateAuthForm(mode: AuthMode, fields: AuthFields): FormErrors {
  const errors: FormErrors = {}
  if (!fields.email.trim()) errors.email = 'Vui lòng nhập email.'
  else if (!/^[^\s@]+@[^\s@]+$/.test(fields.email.trim())) errors.email = 'Email không hợp lệ.'
  if (!fields.password) errors.password = 'Vui lòng nhập mật khẩu.'
  if (mode === 'register') {
    const length = Array.from(fields.password).length
    if (length < 8 || length > 128) errors.password = 'Mật khẩu cần từ 8 đến 128 ký tự.'
    const nameLength = Array.from(fields.full_name.trim()).length
    if (nameLength < 2 || nameLength > 120) errors.full_name = 'Họ tên cần từ 2 đến 120 ký tự.'
    if (fields.role !== 'TEACHER' && fields.role !== 'STUDENT') errors.role = 'Vui lòng chọn vai trò hợp lệ.'
  }
  return errors
}

/** Do not echo server messages/details: they may contain user input or credentials. */
export function authErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'Email hoặc mật khẩu không đúng. Vui lòng thử lại.'
    if (error.status === 403) return 'Bạn không có quyền thực hiện thao tác này.'
    if (error.status === 400 || error.status === 422) return 'Thông tin chưa hợp lệ. Vui lòng kiểm tra lại các trường.'
    if (error.status === 429) return 'Có quá nhiều yêu cầu. Vui lòng thử lại sau.'
    return 'Dịch vụ hiện chưa sẵn sàng. Vui lòng thử lại sau.'
  }
  if (error instanceof TypeError) return 'Không thể kết nối dịch vụ. Vui lòng kiểm tra kết nối và thử lại.'
  return 'Không thể hoàn tất xác thực. Vui lòng thử lại.'
}
