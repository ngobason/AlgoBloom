import { useEffect, useState } from 'react'

import { ApiError } from '../../lib/api/errors.ts'
import type { createCatalogApi } from './api.ts'
import type { ProblemListResponse } from './types.ts'
import type { CatalogQuery } from './types.ts'
import { normalizeCatalogQuery } from './query.ts'

type CatalogApi = ReturnType<typeof createCatalogApi>

export type CatalogState =
  | { status: 'loading' }
  | { status: 'success'; data: ProblemListResponse }
  | { status: 'error'; message: string }

function catalogErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    switch (error.status) {
      case 401:
        return 'Phiên đăng nhập không còn hợp lệ.'
      case 403:
        return 'Bạn không có quyền xem danh sách đề bài.'
      case 429:
        return 'Có quá nhiều yêu cầu. Vui lòng thử lại sau.'
    }
  }

  return 'Không tải được danh sách đề bài. Vui lòng thử lại.'
}

export function useCatalog(api: CatalogApi) {
  const [request, setRequest] = useState(() => ({ query: normalizeCatalogQuery(), revision: 0 }))
  const [result, setResult] = useState<{ request: typeof request; api: CatalogApi; state: CatalogState }>()
  // A query change hides previous rows immediately, before effect cleanup/setup.
  const state: CatalogState = result?.request === request && result.api === api ? result.state : { status: 'loading' }

  useEffect(() => {
    const controller = new AbortController()
    let active = true

    void api.listProblems(request.query, controller.signal)
      .then((data) => {
        if (!active || controller.signal.aborted) return

        setResult({ request, api, state: { status: 'success', data } })
      })
      .catch((error: unknown) => {
        if (!active || controller.signal.aborted) return

        setResult({ request, api, state: { status: 'error', message: catalogErrorMessage(error) } })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [api, request])

  function reload() {
    setRequest((current) => ({ ...current, revision: current.revision + 1 }))
  }

  function apply(query: CatalogQuery) {
    const normalized = normalizeCatalogQuery({ ...query, page: 1 })
    setRequest((current) => ({ query: normalized, revision: current.revision + 1 }))
  }

  function goToPage(page: number) {
    if (state.status !== 'success' || !Number.isSafeInteger(page) || page < 1 ||
      page > state.data.pagination.total_pages || page === state.data.pagination.page) return
    setRequest((current) => ({ query: { ...current.query, page }, revision: current.revision + 1 }))
  }

  return {
    state,
    reload,
    applied: request.query,
    apply,
    goToPage,
  }
}
