import { useEffect, useRef, useState } from 'react'
import type { AuthService } from '../auth/use-session.ts'
import { ApiError } from '../../lib/api/errors.ts'
import { createWorkspaceApi } from './api.ts'
import { createWorkspaceResourceCache } from './resource-cache.ts'
import type { ProblemDetail } from './types.ts'

interface ProblemState {
  owner: AuthService
  problemId: string
  attempt: number
  data?: ProblemDetail
  message?: string
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return 'Không tìm thấy đề bài.'
    if (error.status === 401) return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.'
    if (error.status === 403) return 'Bạn không có quyền xem đề bài này.'
  }
  return 'Không tải được đề bài. Vui lòng thử lại.'
}

export function useProblem(auth: AuthService, problemId: string) {
  const cacheRef = useRef<ReturnType<typeof createWorkspaceResourceCache> | null>(null)
  const [state, setState] = useState<ProblemState | null>(null)
  const [attempt, setAttempt] = useState(0)

  // Create subscriptions only after commit. StrictMode cleanup gets a fresh cache.
  useEffect(() => {
    const cache = createWorkspaceResourceCache({ baseUrl: auth.baseUrl, store: auth.store, api: createWorkspaceApi(auth.apiClient) })
    cacheRef.current = cache
    return () => { cacheRef.current = null; cache.dispose() }
  }, [auth])

  useEffect(() => {
    const cache = cacheRef.current
    if (!cache) return
    const request = new AbortController()
    const generation = auth.store.getGeneration()
    const isCurrent = () => !request.signal.aborted && auth.store.getGeneration() === generation
    void cache.getProblem(problemId, request.signal).then(
      ({ data }) => { if (isCurrent()) setState({ owner: auth, problemId, attempt, data }) },
      (error: unknown) => {
        if (!isCurrent()) return
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) cache.invalidateProblem(problemId)
        const keepPrevious = error instanceof TypeError || (error instanceof ApiError && error.status >= 500 && error.status <= 599)
        setState((current) => ({
          owner: auth, problemId, attempt, message: errorMessage(error),
          data: keepPrevious && current?.owner === auth && current.problemId === problemId ? current.data : undefined,
        }))
      },
    )
    return () => request.abort()
  }, [auth, problemId, attempt])

  const current = state?.owner === auth && state.problemId === problemId ? state : null
  const loading = current === null || current.attempt !== attempt
  return { data: current?.data, loading, message: loading ? undefined : current?.message, reload: () => setAttempt((value) => value + 1) }
}
