import type { ProblemSummary } from '../workspace/types.ts'

export const catalogSorts = ['created_at:desc', 'created_at:asc', 'difficulty:asc', 'difficulty:desc'] as const
export type CatalogSort = typeof catalogSorts[number]

export interface CatalogQuery {
  page?: number
  limit?: number
  tags?: readonly string[]
  difficulty?: number
  sort?: CatalogSort
}

export interface AppliedCatalogQuery {
  page: number
  limit: number
  tags: string[]
  difficulty?: number
  sort: CatalogSort
}

export const defaultCatalogQuery: AppliedCatalogQuery = {
  page: 1, limit: 20, tags: [], sort: 'created_at:desc',
}

export interface PaginationMeta {
  page: number
  limit: number
  total_items: number
  total_pages: number
}

export interface ProblemListResponse {
  data: ProblemSummary[]
  pagination: PaginationMeta
}
