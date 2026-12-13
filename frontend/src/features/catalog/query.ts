import { catalogSorts, defaultCatalogQuery } from './types.ts'
import type { AppliedCatalogQuery, CatalogQuery } from './types.ts'

/** Whitelist fields and validate before the transport can issue a request. */
export function normalizeCatalogQuery(input: CatalogQuery = {}): AppliedCatalogQuery {
  const page = input.page === undefined ? defaultCatalogQuery.page : input.page
  const limit = input.limit === undefined ? defaultCatalogQuery.limit : input.limit
  const sort = input.sort === undefined ? defaultCatalogQuery.sort : input.sort
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('Trang phải là số nguyên từ 1 trở lên.')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('Số đề mỗi trang phải là số nguyên từ 1 đến 100.')
  if (!catalogSorts.includes(sort)) throw new Error('Cách sắp xếp không hợp lệ.')
  if (input.difficulty !== undefined && (!Number.isInteger(input.difficulty) || input.difficulty < 800 || input.difficulty > 3500)) {
    throw new Error('Độ khó phải là số nguyên từ 800 đến 3500.')
  }
  // Gateway accepts trimmed non-empty slugs, with no Catalog selection-count limit.
  if (input.tags !== undefined && (!Array.isArray(input.tags) || input.tags.some((tag) =>
    typeof tag !== 'string' || !tag.trim() || tag.includes(',')))) throw new Error('Nhãn thuật toán không hợp lệ.')
  const query: AppliedCatalogQuery = { page, limit, sort, tags: [...new Set(input.tags?.map((tag) => tag.trim()) ?? [])] }
  if (input.difficulty !== undefined) query.difficulty = input.difficulty
  return query
}

export function serializeCatalogQuery(input: CatalogQuery): Record<string, string | number> {
  const query = normalizeCatalogQuery(input)
  const result: Record<string, string | number> = { page: query.page, limit: query.limit, sort: query.sort }
  if (query.tags.length) result.tags = query.tags.join(',')
  if (query.difficulty !== undefined) result.difficulty = query.difficulty
  return result
}
