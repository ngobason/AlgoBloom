import type { createApiClient } from '../../lib/api/client.ts'
import { InvalidAuthResponseError, isAuthResponse, isUser } from './types.ts'
import type { AuthResponse, LoginRequest, RefreshTokenRequest, RegisterRequest, User } from './types.ts'

/** Typed HTTP endpoints only. Session changes are coordinated by auth-client.ts. */
export function createAuthApi(client: ReturnType<typeof createApiClient>) {
  async function authRequest(path: string, json: RegisterRequest | LoginRequest | RefreshTokenRequest, signal?: AbortSignal): Promise<AuthResponse> {
    const { data } = await client.request<unknown>(path, { method: 'POST', json, auth: 'none', signal })
    if (!isAuthResponse(data)) throw new InvalidAuthResponseError()
    return data
  }

  return {
    register: (body: RegisterRequest, signal?: AbortSignal) => authRequest('/auth/register', body, signal),
    login: (body: LoginRequest, signal?: AbortSignal) => authRequest('/auth/login', body, signal),
    refreshToken: (body: RefreshTokenRequest, signal?: AbortSignal) => authRequest('/auth/refresh', body, signal),
    async getCurrentUser(signal?: AbortSignal): Promise<User> {
      const { data } = await client.request<unknown>('/auth/me', { signal })
      if (!isUser(data)) throw new InvalidAuthResponseError()
      return data
    },
  }
}
