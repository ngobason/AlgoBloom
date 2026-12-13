import type {
  PaginationMeta,
  ProblemListResponse,
} from './types.ts'

import { isProblemSummary } from '../workspace/validation.ts'

const record = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value)

const integer = (
  value: unknown,
  min: number,
): value is number =>
  typeof value === 'number' &&
  Number.isSafeInteger(value) &&
  value >= min

export function isPaginationMeta(
  value: unknown,
): value is PaginationMeta {
  return (
    record(value) &&
    integer(value.page, 1) &&
    integer(value.limit, 1) &&
    integer(value.total_items, 0) &&
    integer(value.total_pages, 0)
  )
}

export function isProblemListResponse(
  value: unknown,
): value is ProblemListResponse {
  return (
    record(value) &&
    Array.isArray(value.data) &&
    value.data.every(
      (problem: unknown) =>
        isProblemSummary(problem) &&
        problem.status === 'PUBLISHED',
    ) &&
    isPaginationMeta(value.pagination)
  )
}