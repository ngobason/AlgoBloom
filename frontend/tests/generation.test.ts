import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createApiClient } from '../src/lib/api/client.ts'
import { createStudioApi } from '../src/features/studio/api.ts'
import { canResumeGeneration, createGenerationTracker } from '../src/features/studio/generation.ts'
import type { PollingOptions } from '../src/features/studio/generation.ts'
import type { AcceptedJobResponse, GenerateProblemRequest, Job, JobStatus } from '../src/features/studio/types.ts'

// Contract examples / synthetic state transitions, never runtime fallback data.
const jobId = '55555555-5555-4555-8555-555555555501'
const nextId = '55555555-5555-4555-8555-555555555503'
const resourceId = '33333333-3333-4333-8333-333333333301'
const request: GenerateProblemRequest = { tags: ['dp', 'binary-search'], difficulty: 1600 }
function accepted(id = jobId): AcceptedJobResponse {
  return { job_id: id, type: 'PROBLEM_GENERATE', status: 'PENDING', poll_url: `/api/v1/jobs/${id}` }
}
function job(status: JobStatus, id = jobId): Job {
  return { id, type: 'PROBLEM_GENERATE', status, created_at: '2026-11-24T08:30:00Z', updated_at: '2026-11-24T08:31:12Z',
    ...(status === 'COMPLETED' ? { resource_type: 'PROBLEM', resource_id: resourceId, result: { verified: true, tiers_passed: 4 } } : {}) }
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
function fakeClock() {
  let time = 0
  let id = 0
  const tasks = new Map<number, { at: number; callback: () => void }>()
  return {
    now: () => time,
    schedule(callback: () => void, delay: number) {
      const key = ++id
      tasks.set(key, { at: time + delay, callback })
      return () => { tasks.delete(key) }
    },
    count: () => tasks.size,
    async advance(ms: number) {
      const until = time + ms
      while (true) {
        const next = [...tasks.entries()].filter(([, task]) => task.at <= until).sort((a, b) => a[1].at - b[1].at)[0]
        if (!next) break
        time = next[1].at
        tasks.delete(next[0])
        next[1].callback()
        await setImmediate()
      }
      time = until
      await setImmediate()
    },
  }
}
function setup(fetch: typeof globalThis.fetch, options: PollingOptions = {}) {
  const clock = fakeClock()
  const api = createStudioApi(createApiClient({ baseUrl: 'http://localhost:4010', fetch }))
  const tracker = createGenerationTracker(api, { now: clock.now, schedule: clock.schedule, ...options })
  return { api, tracker, clock }
}

test('202 acceptance then serial PENDING -> RUNNING -> COMPLETED stops all timers', async () => {
  let gets = 0
  const { tracker, clock } = setup(async (url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    assert.equal(new URL(String(url)).pathname, `/api/v1/jobs/${jobId}`)
    return Response.json(job((['PENDING', 'RUNNING', 'COMPLETED'] as const)[gets++]))
  })
  await tracker.start(request)
  assert.equal(tracker.getSnapshot().accepted?.job_id, jobId)
  assert.equal(tracker.getSnapshot().job?.status, 'PENDING')
  await clock.advance(1999)
  assert.equal(gets, 1)
  await clock.advance(1)
  assert.equal(tracker.getSnapshot().job?.status, 'RUNNING')
  await clock.advance(2000)
  assert.equal(tracker.getSnapshot().phase, 'completed')
  assert.equal(tracker.getSnapshot().job?.resource_id, resourceId)
  await tracker.resume()
  assert.equal(clock.count(), 0)
  await clock.advance(120000)
  assert.equal(gets, 3)
})

test('generation serializes only Contract fields and does not follow untrusted poll_url', async () => {
  const { tracker } = setup(async (url, init) => {
    if (init?.method === 'POST') {
      assert.deepEqual(JSON.parse(String(init.body)), { ...request, time_limit_ms: 2000, memory_limit_mb: 256 })
      return Response.json({ ...accepted(), poll_url: 'https://not-gateway.example/jobs' }, { status: 202 })
    }
    assert.equal(String(url), `http://localhost:4010/api/v1/jobs/${jobId}`)
    return Response.json(job('COMPLETED'))
  })
  await tracker.start({ ...request, time_limit_ms: 2000, memory_limit_mb: 256, uiOnly: 'never-send' } as GenerateProblemRequest)
  assert.equal(tracker.getSnapshot().phase, 'completed')
})

test('duplicate generate while POST is pending issues only one request', async () => {
  const gate = deferred<Response>()
  let posts = 0
  const { tracker } = setup(async (_url, init) => {
    if (init?.method === 'POST') { posts++; return gate.promise }
    return Response.json(job('COMPLETED'))
  })
  const first = tracker.start(request)
  assert.equal(tracker.getSnapshot().phase, 'submitting')
  await tracker.start(request)
  assert.equal(posts, 1)
  gate.resolve(Response.json(accepted(), { status: 202 }))
  await first
  assert.equal(tracker.getSnapshot().phase, 'completed')
})

test('wrong success status or malformed acceptance never starts polling', async () => {
  for (const [body, status] of [
    [accepted(), 200], [accepted(), 201], [{ ...accepted(), job_id: 'bad-id' }, 202],
    [{ ...accepted(), type: 'SUBMISSION_JUDGE' }, 202], [{ job_id: jobId }, 202],
  ] as const) {
    let gets = 0
    const { tracker, clock } = setup(async (_url, init) => {
      if (init?.method !== 'POST') gets++
      return Response.json(body, { status })
    })
    await tracker.start(request)
    await tracker.resume()
    assert.equal(tracker.getSnapshot().phase, 'error')
    assert.equal(gets, 0)
    assert.equal(clock.count(), 0)
  }
})

for (const status of [400, 401, 403, 422, 429, 500]) {
  test(`Generate HTTP ${status} produces a safe error without polling or retry`, async () => {
    let calls = 0
    const { tracker, clock } = setup(async () => { calls++; return new Response('private-server-data', { status }) })
    await tracker.start(request)
    assert.equal(tracker.getSnapshot().phase, 'error')
    assert.ok(tracker.getSnapshot().message)
    assert.equal(tracker.getSnapshot().message?.includes('private-server-data'), false)
    assert.equal(calls, 1)
    assert.equal(clock.count(), 0)
  })
}

test('Generate network failure is not automatically retried', async () => {
  let calls = 0
  const { tracker } = setup(async () => { calls++; throw new TypeError('Network failed') })
  await tracker.start(request)
  await tracker.resume()
  assert.equal(tracker.getSnapshot().phase, 'error')
  assert.equal(calls, 1)
})

test('FAILED is terminal and does not expose raw job error_message', async () => {
  let gets = 0
  const { tracker, clock } = setup(async (_url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    gets++
    return Response.json({ ...job('FAILED'), error_code: 'VERIFY_FAILED', error_message: 'secret-path-and-token' })
  })
  await tracker.start(request)
  assert.equal(tracker.getSnapshot().phase, 'failed')
  assert.equal(tracker.getSnapshot().message?.includes('secret-path-and-token'), false)
  await tracker.resume()
  await clock.advance(120000)
  assert.equal(gets, 1)
  assert.equal(clock.count(), 0)
})

test('poll HTTP errors and malformed/mismatched Job stop monitoring without allowing resume', async () => {
  for (const response of [
    ...[401, 403, 404].map(status => new Response(null, { status })), Response.json({ ...job('RUNNING'), id: nextId }),
    Response.json({ ...job('RUNNING'), type: 'SUBMISSION_JUDGE' }), Response.json({ id: jobId, status: 'RUNNING' }),
  ]) {
    let gets = 0
    const { tracker, clock } = setup(async (_url, init) => {
      if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
      gets++
      return response
    })
    await tracker.start(request)
    assert.equal(tracker.getSnapshot().phase, 'error')
    assert.equal(tracker.getSnapshot().accepted?.job_id, jobId)
    assert.equal(canResumeGeneration(tracker.getSnapshot()), false)
    await tracker.resume()
    assert.equal(gets, 1)
    assert.equal(clock.count(), 0)
  }
})

test('COMPLETED requires PROBLEM resource identity', async () => {
  for (const resource of [{ resource_type: 'SUBMISSION', resource_id: resourceId }, { resource_type: 'PROBLEM', resource_id: null }]) {
    const { tracker } = setup(async (_url, init) => init?.method === 'POST'
      ? Response.json(accepted(), { status: 202 }) : Response.json({ ...job('COMPLETED'), ...resource }))
    await tracker.start(request)
    assert.equal(tracker.getSnapshot().phase, 'error')
    assert.equal(tracker.getSnapshot().job?.status, 'COMPLETED')
    assert.equal(canResumeGeneration(tracker.getSnapshot()), false)
  }
})

test('attempt limit stops tracking and preserves last PENDING status', async () => {
  let gets = 0
  const { tracker, clock } = setup(async (_url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    gets++; return Response.json(job('PENDING'))
  }, { maxAttempts: 3 })
  await tracker.start(request)
  await clock.advance(4000)
  assert.equal(tracker.getSnapshot().phase, 'stopped')
  assert.equal(tracker.getSnapshot().accepted?.job_id, jobId)
  assert.equal(canResumeGeneration(tracker.getSnapshot()), true)
  assert.equal(tracker.getSnapshot().job?.status, 'PENDING')
  assert.equal(gets, 3)
  await clock.advance(120000)
  assert.equal(gets, 3)
  assert.equal(clock.count(), 0)
})

test('deadline aborts a hanging poll and ignores its late COMPLETED response', async () => {
  const response = deferred<Response>()
  let signal: AbortSignal | null | undefined
  const { tracker, clock } = setup(async (_url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    signal = init?.signal
    return response.promise
  }, { maxDurationMs: 5000 })
  const pending = tracker.start(request)
  await setImmediate()
  await clock.advance(5000)
  assert.equal(tracker.getSnapshot().phase, 'stopped')
  assert.equal(tracker.getSnapshot().accepted?.job_id, jobId)
  assert.equal(canResumeGeneration(tracker.getSnapshot()), true)
  assert.equal(signal?.aborted, true)
  response.resolve(Response.json(job('COMPLETED')))
  await pending
  assert.equal(tracker.getSnapshot().phase, 'stopped')
  assert.equal(clock.count(), 0)
})

test('starting a new job aborts old polling and old response cannot overwrite it', async () => {
  const oldResponse = deferred<Response>()
  let posts = 0
  let oldSignal: AbortSignal | null | undefined
  const { tracker } = setup(async (url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(posts++ === 0 ? jobId : nextId), { status: 202 })
    if (String(url).endsWith(jobId)) { oldSignal = init?.signal; return oldResponse.promise }
    return Response.json(job('COMPLETED', nextId))
  })
  const first = tracker.start(request)
  await setImmediate()
  await tracker.start(request)
  assert.equal(oldSignal?.aborted, true)
  oldResponse.resolve(Response.json(job('FAILED')))
  await first
  assert.equal(tracker.getSnapshot().accepted?.job_id, nextId)
  assert.equal(tracker.getSnapshot().phase, 'completed')
})

test('dispose aborts pending Generate; late 202 cannot begin polling', async () => {
  const response = deferred<Response>()
  let gets = 0
  let signal: AbortSignal | null | undefined
  const { tracker, clock } = setup(async (_url, init) => {
    signal = init?.signal
    if (init?.method === 'POST') return response.promise
    gets++; return Response.json(job('COMPLETED'))
  })
  const pending = tracker.start(request)
  tracker.dispose()
  assert.equal(signal?.aborted, true)
  response.resolve(Response.json(accepted(), { status: 202 }))
  await pending
  assert.equal(gets, 0)
  assert.equal(clock.count(), 0)
})

test('manual stop cancels the next timer until explicitly resumed', async () => {
  let gets = 0
  const { tracker, clock } = setup(async (_url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    gets++; return Response.json(job('RUNNING'))
  })
  await tracker.start(request)
  tracker.stop()
  await clock.advance(120000)
  assert.equal(tracker.getSnapshot().phase, 'stopped')
  assert.equal(tracker.getSnapshot().job?.status, 'RUNNING')
  assert.equal(gets, 1)
  assert.equal(clock.count(), 0)
  await tracker.resume()
  assert.equal(gets, 2)
  assert.equal(tracker.getSnapshot().phase, 'tracking')
  tracker.dispose()
})

test('resume after the attempt limit keeps the Job ID and starts the same bounded GET polling again', async () => {
  const paths: string[] = []
  let gets = 0
  const { tracker, clock } = setup(async (url, init) => {
    paths.push(`${init?.method} ${new URL(String(url)).pathname}`)
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    return Response.json(job(++gets === 4 ? 'COMPLETED' : 'RUNNING'))
  }, { maxAttempts: 2 })
  await tracker.start(request)
  await clock.advance(2000)
  assert.equal(tracker.getSnapshot().phase, 'stopped')
  await tracker.resume()
  assert.equal(tracker.getSnapshot().job?.status, 'RUNNING')
  await clock.advance(1999)
  assert.equal(gets, 3)
  await clock.advance(1)
  assert.equal(tracker.getSnapshot().phase, 'completed')
  assert.equal(clock.count(), 0)
  assert.deepEqual(paths, ['POST /api/v1/problems/generate', ...Array(4).fill(`GET /api/v1/jobs/${jobId}`)])
})

for (const failure of ['network', 429, 500, 503] as const) {
  test(`poll ${failure} retains the Job and waits for an explicit resume`, async () => {
    let posts = 0
    let gets = 0
    const { tracker, clock } = setup(async (url, init) => {
      if (init?.method === 'POST') { posts++; return Response.json(accepted(), { status: 202 }) }
      assert.ok(String(url).endsWith(`/jobs/${jobId}`))
      if (++gets === 1) {
        if (failure === 'network') throw new TypeError('Network failed')
        return new Response(null, { status: failure })
      }
      return Response.json(job('COMPLETED'))
    })
    await tracker.start(request)
    const stopped = tracker.getSnapshot()
    assert.equal(canResumeGeneration(stopped), true)
    assert.equal(stopped.accepted?.job_id, jobId)
    assert.match(stopped.message ?? '', /Đã ngừng theo dõi/)
    await clock.advance(120000)
    assert.equal(gets, 1)
    await tracker.resume()
    assert.equal(tracker.getSnapshot().phase, 'completed')
    assert.equal(posts, 1)
    assert.equal(gets, 2)
  })
}

test('simultaneous Resume clicks make one GET and FAILED returned after Resume is terminal', async () => {
  const response = deferred<Response>()
  let gets = 0
  const { tracker, clock } = setup(async (_url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(), { status: 202 })
    return ++gets === 1 ? Response.json(job('PENDING')) : response.promise
  })
  await tracker.start(request)
  tracker.stop()
  const resumed = tracker.resume()
  await tracker.resume()
  assert.equal(tracker.getSnapshot().phase, 'tracking')
  assert.equal(gets, 2)
  assert.equal(clock.count(), 1)
  response.resolve(Response.json(job('FAILED')))
  await resumed
  assert.equal(tracker.getSnapshot().phase, 'failed')
  await tracker.resume()
  assert.equal(gets, 2)
  assert.equal(clock.count(), 0)
})

test('resume after deadline ignores the old response and is aborted when a new job starts', async () => {
  const expiredResponse = deferred<Response>()
  const resumedResponse = deferred<Response>()
  let posts = 0
  let gets = 0
  let resumeSignal: AbortSignal | null | undefined
  const { tracker, clock } = setup(async (url, init) => {
    if (init?.method === 'POST') return Response.json(accepted(++posts === 1 ? jobId : nextId), { status: 202 })
    if (String(url).endsWith(nextId)) return Response.json(job('COMPLETED', nextId))
    if (++gets === 1) return expiredResponse.promise
    resumeSignal = init?.signal
    return resumedResponse.promise
  })
  const first = tracker.start(request)
  await setImmediate()
  await clock.advance(120000)
  const resumed = tracker.resume()
  expiredResponse.resolve(Response.json(job('COMPLETED')))
  await first
  assert.equal(tracker.getSnapshot().phase, 'tracking')
  assert.equal(tracker.getSnapshot().accepted?.job_id, jobId)
  await tracker.start(request)
  assert.equal(resumeSignal?.aborted, true)
  resumedResponse.resolve(Response.json(job('FAILED')))
  await resumed
  assert.equal(tracker.getSnapshot().accepted?.job_id, nextId)
  assert.equal(tracker.getSnapshot().phase, 'completed')
  assert.equal(clock.count(), 0)
})
