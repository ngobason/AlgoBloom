import type { createApiClient } from '../../lib/api/client.ts'

import type { CatalogQuery, ProblemListResponse } from './types.ts'
import { isProblemListResponse } from './validation.ts'
import { serializeCatalogQuery } from './query.ts'

export function createCatalogApi(
  client: ReturnType<typeof createApiClient>,
) {
  return {
    // Keep the existing signal-only call compatible; query callers use (query, signal).
    async listProblems(
      input?: CatalogQuery | AbortSignal,
      requestSignal?: AbortSignal,
    ): Promise<ProblemListResponse> {
      const signalOnly = input !== undefined && 'aborted' in input
      const signal = signalOnly ? input as AbortSignal : requestSignal
      signal?.throwIfAborted()

      const query = input === undefined || signalOnly ? undefined : serializeCatalogQuery(input as CatalogQuery)

      const response = await client.request<unknown>(
        '/problems',
        { signal, query },
      )

      signal?.throwIfAborted()

      if (
        response.status !== 200 ||
        !isProblemListResponse(response.data)
      ) {
        throw new Error('Invalid Problem Catalog API response.')
      }

      return response.data
    },
  }
}
