import assert from 'node:assert/strict'
import test from 'node:test'

import { createApiClient } from '../src/lib/api/client.ts'
import { ApiError } from '../src/lib/api/errors.ts'
import { createCatalogApi } from '../src/features/catalog/api.ts'
import { isProblemListResponse } from '../src/features/catalog/validation.ts'
import type { ProblemListResponse } from '../src/features/catalog/types.ts'
import type { CatalogQuery } from '../src/features/catalog/types.ts'

const fixture: ProblemListResponse = {
  data: [
    {
      id: '33333333-3333-4333-8333-333333333301',
      slug: 'longest-increasing-energy-chain',
      title: 'Longest Increasing Energy Chain',
      difficulty: 1600,
      time_limit_ms: 2000,
      memory_limit_mb: 256,
      target_complexity: 'O(N log N)',
      status: 'PUBLISHED',
      tags: [
        {
          id: '22222222-2222-4222-8222-222222222201',
          slug: 'dp',
          name: 'Dynamic Programming',
          category: 'ALGORITHM',
        },
      ],
      created_at: '2026-11-24T08:30:00Z',
    },
  ],
  pagination: {
    page: 1,
    limit: 20,
    total_items: 1,
    total_pages: 1,
  },
}

function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
    },
  })
}

function setup(fetchRequest: typeof fetch) {
  return createCatalogApi(
    createApiClient({
      baseUrl: 'http://localhost:8000',
      getAccessToken: () => 'test-access-token',
      fetch: fetchRequest,
    }),
  )
}

test('Catalog loads published problems through authenticated GET', async () => {
  let calls = 0

  const api = setup(async (input, init) => {
    calls++

    assert.equal(
      String(input),
      'http://localhost:8000/api/v1/problems',
    )

    assert.equal(init?.method, 'GET')

    assert.equal(
      new Headers(init?.headers).get('Authorization'),
      'Bearer test-access-token',
    )

    assert.equal(init?.body, undefined)

    return jsonResponse(fixture)
  })

  assert.deepEqual(await api.listProblems(), fixture)
  assert.equal(calls, 1)
})

test('Catalog accepts an empty problem list', async () => {
  const empty: ProblemListResponse = {
    data: [],
    pagination: {
      page: 1,
      limit: 20,
      total_items: 0,
      total_pages: 0,
    },
  }

  const api = setup(async () => jsonResponse(empty))

  assert.deepEqual(await api.listProblems(), empty)
})

test('Catalog rejects malformed pagination metadata', () => {
  assert.equal(
    isProblemListResponse({
      ...fixture,
      pagination: {
        ...fixture.pagination,
        page: 0,
      },
    }),
    false,
  )

  assert.equal(
    isProblemListResponse({
      ...fixture,
      pagination: {
        ...fixture.pagination,
        total_items: -1,
      },
    }),
    false,
  )

  assert.equal(
    isProblemListResponse({
      ...fixture,
      pagination: {
        ...fixture.pagination,
        total_pages: 1.5,
      },
    }),
    false,
  )
})

test('Catalog rejects an invalid Problem UUID', async () => {
  const api = setup(async () =>
    jsonResponse({
      ...fixture,
      data: [
        {
          ...fixture.data[0],
          id: 'invalid-id',
        },
      ],
    }),
  )

  await assert.rejects(
    api.listProblems(),
    /Invalid Problem Catalog API response/,
  )
})

test('Catalog rejects unpublished problems', () => {
  for (const status of ['DRAFT', 'VERIFYING', 'FAILED']) {
    assert.equal(
      isProblemListResponse({
        ...fixture,
        data: [
          {
            ...fixture.data[0],
            status,
          },
        ],
      }),
      false,
    )
  }
})

test('Catalog rejects an unexpected success status', async () => {
  const api = setup(async () => jsonResponse(fixture, 201))

  await assert.rejects(
    api.listProblems(),
    /Invalid Problem Catalog API response/,
  )
})

test('Catalog preserves HTTP errors without retrying', async () => {
  for (const status of [400, 401, 403, 429, 500]) {
    let calls = 0

    const api = setup(async () => {
      calls++

      return jsonResponse(
        { message: 'Test API error' },
        status,
      )
    })

    await assert.rejects(
      api.listProblems(),
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === status,
    )

    assert.equal(calls, 1)
  }
})

test('Catalog preserves network failures', async () => {
  const api = setup(async () => {
    throw new TypeError('Network failure')
  })

  await assert.rejects(
    api.listProblems(),
    /Network failure/,
  )
})

test('Catalog does not fetch with an already aborted signal', async () => {
  let calls = 0

  const controller = new AbortController()
  controller.abort()

  const api = setup(async () => {
    calls++
    return jsonResponse(fixture)
  })

  await assert.rejects(
    api.listProblems(controller.signal),
    { name: 'AbortError' },
  )

  assert.equal(calls, 0)
})

test('Catalog forwards AbortSignal and rejects a late response', async () => {
  const controller = new AbortController()

  const api = setup(async (_input, init) => {
    assert.equal(init?.signal, controller.signal)

    controller.abort()

    return jsonResponse(fixture)
  })

  await assert.rejects(
    api.listProblems(controller.signal),
    { name: 'AbortError' },
  )
})

test('Catalog explicit default query uses contract defaults and omits optional filters', async () => {
  const api = setup(async (input) => {
    const url = new URL(String(input))
    assert.deepEqual(Object.fromEntries(url.searchParams), { page: '1', limit: '20', sort: 'created_at:desc' })
    return jsonResponse(fixture)
  })
  await api.listProblems({})
})

for (const sort of ['created_at:desc', 'created_at:asc', 'difficulty:asc', 'difficulty:desc'] as const) {
  test(`Catalog serializes supported sort ${sort} and an explicit query`, async () => {
    const api = setup(async (input, init) => {
      const url = new URL(String(input))
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        page: '2', limit: '10', tags: 'dp,binary-search', difficulty: '1601', sort,
      })
      assert.equal(url.searchParams.getAll('tags').length, 1)
      assert.equal(init?.body, undefined)
      return jsonResponse(fixture)
    })
    await api.listProblems({ page: 2, limit: 10, tags: ['dp', 'binary-search'], difficulty: 1601, sort })
  })
}

test('Catalog query whitelist omits UI fields and empty tags; duplicate slugs are normalized', async () => {
  const requests: URL[] = []
  const api = setup(async (input) => { requests.push(new URL(String(input))); return jsonResponse(fixture) })
  await api.listProblems({ tags: [], search: 'must-not-send', target_complexity: 'secret' } as CatalogQuery)
  assert.deepEqual([...requests[0].searchParams.keys()], ['page', 'limit', 'sort'])
  await api.listProblems({ tags: [' dp ', 'dp', 'binary-search'] })
  assert.equal(requests[1].searchParams.get('tags'), 'dp,binary-search')
})

for (const difficulty of [800, 3500]) {
  test(`Catalog accepts difficulty boundary ${difficulty} and pagination boundaries`, async () => {
    const api = setup(async (input) => {
      const url = new URL(String(input))
      assert.equal(url.searchParams.get('difficulty'), String(difficulty))
      return jsonResponse(fixture)
    })
    await api.listProblems({ page: 1, limit: 1, difficulty })
    await api.listProblems({ page: 100000, limit: 100, difficulty })
  })
}

for (const [name, query] of Object.entries({
  'zero page': { page: 0 }, 'negative page': { page: -1 }, 'fractional page': { page: 1.5 },
  'unsafe page': { page: Number.MAX_SAFE_INTEGER + 1 }, 'zero limit': { limit: 0 },
  'excessive limit': { limit: 101 }, 'fractional limit': { limit: 2.2 },
  'low difficulty': { difficulty: 799 }, 'high difficulty': { difficulty: 3501 },
  'fractional difficulty': { difficulty: 1600.5 }, 'NaN difficulty': { difficulty: NaN },
  'invalid sort': { sort: 'title:asc' }, 'blank slug': { tags: [' '] },
  'embedded comma': { tags: ['dp,binary-search'] }, 'non-array tags': { tags: 'dp' },
  'null page': { page: null }, 'null limit': { limit: null }, 'null sort': { sort: null },
})) {
  test(`Catalog rejects ${name} before fetch`, async () => {
    let calls = 0
    const api = setup(async () => { calls++; return jsonResponse(fixture) })
    await assert.rejects(api.listProblems(query as CatalogQuery))
    assert.equal(calls, 0)
  })
}

test('Catalog explicit queries retain AbortSignal and HTTP error behavior', async () => {
  const controller = new AbortController()
  const api = setup(async (_input, init) => {
    assert.equal(init?.signal, controller.signal)
    return jsonResponse({ message: 'Unavailable' }, 503)
  })
  await assert.rejects(api.listProblems({ tags: ['dp'] }, controller.signal), (error: unknown) => error instanceof ApiError && error.status === 503)
})
