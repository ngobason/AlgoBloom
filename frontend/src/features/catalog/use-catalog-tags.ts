import { useEffect, useMemo, useState } from 'react'
import type { AuthService } from '../auth/use-session.ts'
import { createStudioApi } from '../studio/api.ts'
import type { LoadState, TagListResponse } from '../studio/types.ts'

export function useCatalogTags(auth: AuthService) {
  const api = useMemo(() => createStudioApi(auth.apiClient), [auth.apiClient])
  const [state, setState] = useState<LoadState<TagListResponse>>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    void api.getTags(controller.signal).then(
      (data) => { if (active && !controller.signal.aborted) setState({ status: 'success', data }) },
      () => { if (active && !controller.signal.aborted) setState({ status: 'error', message: 'Không tải được danh mục nhãn. Bạn vẫn có thể xem và lọc đề bài theo độ khó.' }) },
    )
    return () => { active = false; controller.abort() }
  }, [api, attempt])
  return { state, retry: () => { setState({ status: 'loading' }); setAttempt((value) => value + 1) } }
}
