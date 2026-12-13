import { useMemo, useState, useSyncExternalStore } from 'react'
import type { FormEvent } from 'react'

import AccountHeader from '../../app/AccountHeader.tsx'
import type { AuthService } from '../auth/use-session.ts'

import { createCatalogApi } from './api.ts'
import { useCatalog } from './use-catalog.ts'
import { useCatalogTags } from './use-catalog-tags.ts'
import TagMultiSelect from '../../components/TagMultiSelect.tsx'
import type { CatalogSort } from './types.ts'
import { normalizeCatalogQuery } from './query.ts'

interface CatalogPageProps {
  auth: AuthService
  onLogout: () => void
}

export default function CatalogPage(props: CatalogPageProps) {
  const { auth } = props
  const generation = useSyncExternalStore(auth.store.subscribe, auth.store.getGeneration, auth.store.getGeneration)
  const [scope, setScope] = useState({ client: auth.apiClient, store: auth.store, version: 0 })
  // Separate stores may have equal generation counters, even for the same server/user.
  if (scope.client !== auth.apiClient || scope.store !== auth.store) {
    setScope({ client: auth.apiClient, store: auth.store, version: scope.version + 1 })
  }
  // Token rotation keeps generation stable; login/logout remount all local state.
  if (!auth.store.getSession()) return null
  return <CatalogContent key={`${scope.version}:${auth.baseUrl}:${generation}`} {...props} />
}

const initialDraft = { tags: [] as string[], difficulty: '', limit: '20', sort: 'created_at:desc' as CatalogSort }

function CatalogContent({
  auth,
  onLogout,
}: CatalogPageProps) {
  const api = useMemo(
    () => createCatalogApi(auth.apiClient),
    [auth.apiClient],
  )

  const { state, reload, applied, apply, goToPage } = useCatalog(api)
  const tags = useCatalogTags(auth)
  const [draft, setDraft] = useState(initialDraft)
  const [inputError, setInputError] = useState('')
  const pagination = state.status === 'success' ? state.data.pagination : undefined
  const outOfRange = pagination !== undefined && pagination.page > Math.max(1, pagination.total_pages)

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      const difficulty = draft.difficulty.trim()
      const difficultyInput = event.currentTarget.elements.namedItem('difficulty') as HTMLInputElement | null
      if (difficultyInput?.validity.badInput || (difficulty && !/^\d+$/.test(difficulty))) {
        throw new Error('Độ khó phải là số nguyên từ 800 đến 3500.')
      }
      const query = normalizeCatalogQuery({ page: 1, tags: draft.tags, limit: Number(draft.limit),
        sort: draft.sort, difficulty: difficulty ? Number(difficulty) : undefined })
      setInputError('')
      apply(query)
    } catch (error) {
      setInputError(error instanceof Error ? error.message : 'Bộ lọc không hợp lệ.')
    }
  }

  function resetFilters() {
    setDraft(initialDraft)
    setInputError('')
    apply({})
  }

  return (
    <main className="dashboard catalog-page">
      <AccountHeader
        role="STUDENT"
        catalog
        onLogout={onLogout}
      />

      <section className="catalog-heading" aria-labelledby="catalog-title">
        <div className="catalog-heading-copy">
          <p className="eyebrow">
            KHÔNG GIAN HỌC TẬP
          </p>

          <h1 id="catalog-title">Danh sách đề bài</h1>

          <p className="intro">
            Khám phá các đề bài đã được kiểm chứng
            và xuất bản trên AlgoBloom.
          </p>
        </div>

        <button
          type="button"
          className="secondary-button catalog-refresh"
          onClick={reload}
          disabled={state.status === 'loading'}
        >
          {state.status === 'loading' ? 'Đang tải…' : 'Làm mới'}
        </button>
      </section>

      <section className="catalog-filter-panel" aria-labelledby="catalog-filter-title">
        <h2 id="catalog-filter-title">Bộ lọc đề bài</h2>
        <p className="catalog-filter-help">Chọn bộ lọc rồi nhấn Áp dụng. Đề bài phải có tất cả nhãn đã chọn.</p>
        <form onSubmit={applyFilters} noValidate aria-describedby={inputError ? 'catalog-filter-error' : undefined}>
          <div className="catalog-tag-field">
            <TagMultiSelect label="Nhãn thuật toán" options={tags.state.status === 'success' ? tags.state.data.data : []}
              selected={draft.tags} onChange={(selected) => setDraft((current) => ({ ...current, tags: selected }))}
              disabled={tags.state.status !== 'success'} />
            {(tags.state.status === 'loading' || tags.state.status === 'idle') && <p role="status">Đang tải danh mục nhãn…</p>}
            {tags.state.status === 'error' && <div className="catalog-tag-error">
              <p role="alert">{tags.state.message}</p>
              <button type="button" className="secondary-button" onClick={tags.retry}>Thử lại danh mục nhãn</button>
            </div>}
          </div>
          <div className="catalog-filter-fields">
            <div className="field">
              <label htmlFor="catalog-difficulty">Độ khó chính xác</label>
              <input id="catalog-difficulty" name="difficulty" type="number" min="800" max="3500" step="1" inputMode="numeric"
                value={draft.difficulty} onChange={(event) => setDraft((current) => ({ ...current, difficulty: event.target.value }))}
                aria-invalid={Boolean(inputError)}
                aria-describedby={`catalog-difficulty-help${inputError ? ' catalog-filter-error' : ''}`} />
              <p id="catalog-difficulty-help" className="field-help">Tùy chọn · số nguyên 800–3500.</p>
            </div>
            <div className="field">
              <label htmlFor="catalog-sort">Sắp xếp</label>
              <select id="catalog-sort" value={draft.sort} onChange={(event) => setDraft((current) => ({ ...current, sort: event.target.value as CatalogSort }))}>
                <option value="created_at:desc">Mới nhất</option><option value="created_at:asc">Cũ nhất</option>
                <option value="difficulty:asc">Độ khó tăng dần</option><option value="difficulty:desc">Độ khó giảm dần</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="catalog-limit">Số đề mỗi trang</label>
              <select id="catalog-limit" value={draft.limit} onChange={(event) => setDraft((current) => ({ ...current, limit: event.target.value }))}>
                {Array.from({ length: 100 }, (_, index) => index + 1).map((limit) => <option key={limit} value={limit}>{limit}</option>)}
              </select>
            </div>
          </div>
          {inputError && <p id="catalog-filter-error" className="form-error" role="alert">{inputError}</p>}
          <div className="catalog-filter-actions">
            <button type="submit" className="primary-button">Áp dụng bộ lọc</button>
            <button type="button" className="secondary-button" onClick={resetFilters}>Đặt lại</button>
          </div>
        </form>
      </section>

      <section
        className="catalog-results"
        aria-label="Danh sách đề bài"
        aria-busy={state.status === 'loading'}
      >
        {state.status === 'loading' && (
          <p className="catalog-state" role="status">
            Đang tải danh sách đề bài…
          </p>
        )}

        {state.status === 'error' && (
          <div className="catalog-state catalog-error" role="alert">
            <h2>Chưa thể tải danh sách đề bài</h2>
            <p>{state.message}</p>

            <button
              type="button"
              className="secondary-button"
              onClick={reload}
            >
              Thử lại
            </button>
          </div>
        )}

        {state.status === 'success' && (
          <>
            <p className="catalog-count" role="status">
              Tổng số đề bài:{' '}
              <strong>{state.data.pagination.total_items}</strong>
            </p>

            {state.data.data.length === 0 ? (
              <div className="catalog-state catalog-empty">
                <h2>{outOfRange ? 'Trang này không còn đề bài' : 'Chưa có đề bài để hiển thị'}</h2>
                <p>{outOfRange ? 'Danh sách đã thay đổi. Hãy quay về trang đầu để xem lại.' : 'Bạn có thể thay đổi bộ lọc hoặc làm mới danh sách.'}</p>
              </div>
            ) : (
              <ul className="catalog-list">
                {state.data.data.map((problem) => (
                  <li
                    key={problem.id}
                    className="catalog-item"
                  >
                    <div className="catalog-item-heading">
                      <h2><a href={`#/student/workspace/${problem.id}`}>{problem.title}</a></h2>
                      <p className="catalog-difficulty">
                        Độ khó: <strong>{problem.difficulty}</strong>
                      </p>
                    </div>

                    {problem.tags.length > 0 ? (
                      <ul className="catalog-tags" aria-label="Nhãn thuật toán">
                        {problem.tags.map((tag) => (
                          <li key={tag.id} className="catalog-tag">
                            {tag.name}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="catalog-no-tags">Chưa có nhãn thuật toán.</p>
                    )}

                    <dl className="catalog-limits">
                      <div>
                        <dt>Giới hạn thời gian</dt>
                        <dd>{problem.time_limit_ms} ms</dd>
                      </div>
                      <div>
                        <dt>Giới hạn bộ nhớ</dt>
                        <dd>{problem.memory_limit_mb} MB</dd>
                      </div>
                    </dl>
                  </li>
                ))}
              </ul>
            )}
            <nav className="catalog-pagination" aria-label="Phân trang đề bài">
              <p role="status">Trang {state.data.pagination.total_pages === 0 ? 0 : state.data.pagination.page} / {state.data.pagination.total_pages}
                {' · '}{state.data.pagination.total_items} đề bài</p>
              <div className="catalog-pagination-actions">
                <button type="button" className="secondary-button"
                  disabled={outOfRange || state.data.pagination.page <= 1 || state.data.pagination.total_pages === 0}
                  onClick={() => goToPage(state.data.pagination.page - 1)}>Trang trước</button>
                <button type="button" className="secondary-button"
                  disabled={state.data.pagination.page >= state.data.pagination.total_pages}
                  onClick={() => goToPage(state.data.pagination.page + 1)}>Trang sau</button>
                {outOfRange && <button type="button" className="secondary-button" onClick={() => apply(applied)}>Về trang đầu</button>}
              </div>
            </nav>
          </>
        )}
      </section>
    </main>
  )
}
