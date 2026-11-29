export type UserRole = 'TEACHER' | 'STUDENT'

export interface User {
  id: string
  email: string
  full_name: string
  role: UserRole
  created_at: string
}

export interface RegisterRequest {
  email: string
  password: string
  full_name: string
  role: UserRole
}

export interface LoginRequest {
  email: string
  password: string
}

export interface RefreshTokenRequest {
  refresh_token: string
}

export interface AuthResponse {
  access_token: string
  refresh_token: string
  token_type: 'Bearer'
  expires_in: number
  user: User
}

export type Session = Readonly<Omit<AuthResponse, 'user'>> & { readonly user: Readonly<User> }

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function nonempty(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

export function isUser(value: unknown): value is User {
  return record(value) && nonempty(value.id) &&
    /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value.id) &&
    nonempty(value.email) && nonempty(value.full_name) &&
    (value.role === 'TEACHER' || value.role === 'STUDENT') &&
    nonempty(value.created_at) && Number.isFinite(Date.parse(value.created_at))
}

export function isAuthResponse(value: unknown): value is AuthResponse {
  return record(value) && nonempty(value.access_token) && nonempty(value.refresh_token) &&
    value.token_type === 'Bearer' && typeof value.expires_in === 'number' &&
    Number.isSafeInteger(value.expires_in) && value.expires_in > 0 && isUser(value.user)
}

export class InvalidAuthResponseError extends Error {
  constructor() {
    super('Invalid authentication response.')
    this.name = 'InvalidAuthResponseError'
  }
}
