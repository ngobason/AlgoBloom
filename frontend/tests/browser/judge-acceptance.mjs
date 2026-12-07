import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

export function createJudgeAcceptanceHttp({ send, origin, problem, userId, date, auth }) {
  let mode = 'main'
  const runs = []
  const counts = { post: 0, job: 0, result: 0, problem: 0, options: 0, logout: 0 }
  const timings = [
    { tier: 1, max_n: 100, status: 'AC', time_ms: 4, memory_kb: 3200, passed_cases: 5, total_cases: 5 },
    { tier: 2, max_n: 1000, status: 'AC', time_ms: 48, memory_kb: 3456, passed_cases: 5, total_cases: 5 },
    { tier: 3, max_n: 10000, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0, total_cases: 5 },
    { tier: 4, max_n: 100000, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0, total_cases: 5 },
  ]
  async function handle(requestId, request) {
    const pathname = new URL(request.url).pathname
    let status = 200
    let body
    let etag
    if (request.method === 'OPTIONS') { counts.options++; status = 204 }
    else if (pathname === '/api/v1/auth/logout') {
      assert.equal(request.method, 'POST')
      assert.equal(Object.keys(request.headers).some((name) => name.toLowerCase() === 'authorization'), false)
      const payload = JSON.parse(request.postData)
      assert.deepEqual(Object.keys(payload), ['refresh_token'])
      assert.ok(payload.refresh_token === auth.refresh_token, 'Logout must use the refresh token of the test session')
      counts.logout++
      status = 204
    }
    else if (request.method === 'POST') {
      assert.equal(pathname, '/api/v1/submissions')
      counts.post++
      const payload = JSON.parse(request.postData)
      assert.deepEqual(Object.keys(payload).sort(), ['language', 'problem_id', 'source_code'])
      const suffix = String(counts.post).padStart(12, '0')
      const run = { mode, payload, jobs: [], results: [], resultEtags: [], resultStatuses: [], jobId: `55555555-5555-4555-8555-${suffix}`, submissionId: `44444444-4444-4444-8444-${suffix}` }
      runs.push(run)
      status = 202
      body = { job_id: run.jobId, submission_id: run.submissionId, type: 'SUBMISSION_JUDGE', status: 'PENDING', poll_url: `/api/v1/jobs/${run.jobId}` }
    } else if (pathname.includes('/jobs/')) {
      assert.equal(Object.keys(request.headers).some((name) => name.toLowerCase() === 'if-none-match'), false)
      counts.job++
      const run = runs.find((entry) => pathname.endsWith(entry.jobId))
      assert.ok(run)
      const jobStatus = run.mode === 'failed' ? 'FAILED' : run.mode === 'main' ? ['PENDING', 'RUNNING', 'COMPLETED'][Math.min(run.jobs.length, 2)] : 'COMPLETED'
      run.jobs.push(jobStatus)
      if (run.mode === 'api-error') { status = 403; body = {} }
      else {
        if (['timeout', 'switch', 'logout'].includes(run.mode)) await delay(12000)
        body = { id: run.jobId, type: 'SUBMISSION_JUDGE', status: jobStatus, resource_type: 'SUBMISSION', resource_id: run.submissionId, created_at: date, updated_at: date }
      }
    } else if (pathname.includes('/submissions/')) {
      counts.result++
      const run = runs.find((entry) => pathname.endsWith(entry.submissionId))
      assert.ok(run)
      const conditional = Object.entries(request.headers).find(([name]) => name.toLowerCase() === 'if-none-match')?.[1] ?? null
      run.resultEtags.push(conditional)
      const index = run.results.length
      const verdict = run.mode === 'ce' ? 'CE' : run.mode === 'ie' ? 'IE' : run.mode === 'waiting' ? ['PENDING', 'RUNNING'][Math.min(index, 1)]
        : run.mode === 'pending-result' ? ['PENDING', 'PENDING', 'RUNNING', 'TLE'][Math.min(index, 3)] : 'TLE'
      run.results.push(verdict)
      await delay(200)
      body = { id: run.submissionId, problem_id: run.payload.problem_id, student_id: userId, language: run.payload.language,
        source_code: run.payload.source_code, status: verdict, score: 50, subtask_timings: timings,
        max_time_ms: null, max_memory_kb: null, compiler_output: null, judged_at: null, created_at: date }
      if (run.mode === 'ie' || run.mode === 'missing-timings') body.subtask_timings = []
      if (run.mode === 'ce') {
        body.score = 0
        body.subtask_timings = []
        body.max_time_ms = 0
        body.max_memory_kb = 0
      }
      if (run.mode === 'ie') {
        body.score = 0
        body.compiler_output = 'private-internal-diagnostics'
      }
      if (run.mode === 'pending-result') {
        etag = index < 2 ? 'W/"submission-pending-v1"' : '"submission-running-v2"'
        assert.equal(conditional, index === 0 ? null : index < 3 ? 'W/"submission-pending-v1"' : '"submission-running-v2"')
        if (index === 1) { status = 304; body = undefined }
      }
      run.resultStatuses.push(status)
    } else { counts.problem++; body = { ...problem, id: pathname.split('/').at(-1) } }
    try {
      await send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: [
        { name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: origin },
        { name: 'Access-Control-Allow-Headers', value: 'Authorization, Content-Type, If-None-Match' },
        { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
        { name: 'Access-Control-Expose-Headers', value: 'ETag' },
        { name: 'Cache-Control', value: 'no-store' },
        ...(etag ? [{ name: 'ETag', value: etag }] : []),
      ], body: body === undefined ? '' : Buffer.from(JSON.stringify(body)).toString('base64') })
    } catch (error) { if (error.message !== 'Invalid InterceptionId.') throw error }
  }
  return { handle, runs, counts, setMode(value) { mode = value } }
}

export async function runJudgeAcceptance({ send, evaluate, http, root, nextId }) {
  const reports = []
  async function until(expression, label, timeout = 18000) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) { if (await evaluate(expression)) return; await delay(50) }
    throw new Error(`Acceptance timeout: ${label}`)
  }
  async function launch(mode) {
    http.setMode(mode)
    const before = http.counts.post
    await evaluate(`monaco.editor.getEditors()[0].setValue(${JSON.stringify(`// ${mode}\nint main(){return 0;}`)})`)
    await until(`document.querySelector('.submit-panel')?.dataset.phase==='idle'`, 'draft ready')
    await evaluate(`document.querySelector('.submit-panel button').click();document.querySelector('.submit-panel button').click()`)
    await until(`document.querySelector('.submit-panel')?.dataset.phase==='accepted'`, 'HTTP 202')
    assert.equal(http.counts.post, before + 1)
  }
  const phase = (value) => `document.querySelector('.submission-result-panel')?.dataset.phase===${JSON.stringify(value)}`
  const text = (value) => `document.querySelector('.submission-result-panel')?.textContent.includes(${JSON.stringify(value)})`
  async function record(name, action) {
    const before = { ...http.counts }
    await action()
    reports.push({ scenario: name, result: 'PASS', requests: Object.fromEntries(Object.keys(before).map((key) => [key, http.counts[key] - before[key]])) })
  }
  await record('PENDING -> RUNNING -> COMPLETED -> TLE 50, four tiers', async () => {
    await launch('main')
    await until(text('Đang chờ chấm.'), 'pending')
    await until(text('Đang chấm bài.'), 'running')
    assert.equal(await evaluate(`!!document.querySelector('.submission-verdict')`), false)
    await until(phase('fetching-result'), 'completed Job awaiting result')
    assert.equal(await evaluate(`!!document.querySelector('.submission-verdict')`), false)
    await until(phase('completed'), 'final result')
    assert.equal(await evaluate(text('TLE — Quá thời gian')), true)
    assert.equal(await evaluate(text('Điểm: 50')), true)
    const rows = await evaluate(`Array.from(document.querySelectorAll('.submission-timings tbody tr'), row => ({cells:Array.from(row.cells, cell=>cell.textContent), background:getComputedStyle(row).backgroundColor, tle:row.classList.contains('subtask-tle')}))`)
    assert.deepEqual(rows.map((row) => row.cells), [
      ['1','100','AC — Chấp nhận','4','3200','5/5'], ['2','1000','AC — Chấp nhận','48','3456','5/5'],
      ['3','10000','TLE — Quá thời gian','2001','4096','0/5'], ['4','100000','TLE — Quá thời gian','2001','4096','0/5'],
    ])
    assert.equal(rows.filter((row) => row.tle && row.background === 'rgb(255, 240, 223)').length, 2)
    assert.notEqual(rows[0].background, rows[2].background)
    assert.equal(await evaluate(text('Thời gian (ms)')), true)
    assert.equal(await evaluate(text('Bộ nhớ (KB)')), true)
    assert.equal(await evaluate(text('Thời gian tối đa:')), false)
    assert.equal(await evaluate(text('Bộ nhớ tối đa:')), false)
    const responsiveChecks = []
    for (const width of [1440, 1024, 390, 320]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: width < 600 })
      await delay(100)
      const check = await evaluate(`(()=>{
        const table=document.querySelector('.submission-timings'), header=table.querySelector('thead th'), wrapper=table.parentElement;
        const range=document.createRange(); range.selectNodeContents(header);
        return {oneLine:range.getClientRects().length===1,nowrap:getComputedStyle(header).whiteSpace==='nowrap',
          pageFits:document.documentElement.scrollWidth<=innerWidth,scroll:getComputedStyle(wrapper).overflowX,
          caption:table.caption.textContent,scope:header.getAttribute('scope'),rows:table.tBodies[0].rows.length};
      })()`)
      assert.equal(check.oneLine, true, `Tầng must remain one line at ${width}px`)
      assert.equal(check.nowrap, true)
      assert.equal(check.pageFits, true)
      assert.equal(check.scroll, 'auto')
      assert.equal(check.scope, 'col')
      assert.equal(check.rows, 4)
      responsiveChecks.push({ width, ...check })
    }
    // Exercise overflow explicitly without changing production component styles.
    const canScroll = await evaluate(`(()=>{const w=document.querySelector('.submission-timings').parentElement;const old=w.style.width;
      w.style.width='120px';w.scrollLeft=100;const ok=w.scrollWidth>w.clientWidth && w.scrollLeft>0;w.style.width=old;w.scrollLeft=0;return ok})()`)
    assert.equal(canScroll, true, 'The existing wrapper must retain horizontal scrolling')
    await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
    await delay(100)
    console.log(JSON.stringify({ timingHeaderResponsive: responsiveChecks, horizontalScroll: canScroll }))
    await evaluate(`document.querySelector('.submission-result-panel').scrollIntoView({block:'center'})`)
    const clip = await evaluate(`(()=>{const r=document.querySelector('.submission-result-panel').getBoundingClientRect();return{x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height,scale:1}})()`)
    const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip })
    await mkdir(path.join(root, 'test-results'), { recursive: true })
    await writeFile(path.join(root, 'test-results/judge-tle-four-subtasks.png'), Buffer.from(png.data, 'base64'))
  })
  await record('Job FAILED', async () => { await launch('failed'); await until(phase('failed'), 'failed Job') })
  await record('COMPLETED Job / Submission 200 PENDING -> 304 cached PENDING -> 200 RUNNING -> 200 TLE', async () => {
    await launch('pending-result'); await until(phase('fetching-result'), 'non-final result')
    assert.equal(await evaluate(`!!document.querySelector('.submission-verdict')`), false)
    await until(phase('completed'), 'eventual terminal result')
    const run = http.runs.at(-1)
    assert.deepEqual(run.results, ['PENDING','PENDING','RUNNING','TLE'])
    assert.deepEqual(run.resultStatuses, [200,304,200,200])
    assert.deepEqual(run.resultEtags, [null,'W/"submission-pending-v1"','W/"submission-pending-v1"','"submission-running-v2"'])
    assert.equal(await evaluate(text('TLE — Quá thời gian')), true)
    assert.equal(await evaluate(text('Điểm: 50')), true)
  })
  await record('API 403', async () => { await launch('api-error'); await until(phase('error'), 'HTTP error'); assert.equal(await evaluate(text('Bạn không có quyền')), true) })
  await record('request timeout', async () => { await launch('timeout'); await until(phase('timeout'), 'timeout'); assert.equal(await evaluate(text('chưa kết luận bài chấm thất bại')), true) })
  await record('switch Problem / late response ignored', async () => {
    await launch('switch')
    await evaluate(`location.hash='/student/workspace/${nextId}'`)
    await until(`monaco.editor.getEditors()[0]?.getModel()?.uri.toString().includes('${nextId}')`, 'new Problem')
    await delay(12500)
    assert.equal(await evaluate(`!!document.querySelector('.submission-result-panel')`), false)
  })
  await record('logout / late response ignored', async () => {
    await launch('logout')
    await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Đăng xuất').click()`)
    await delay(12500)
    assert.equal(await evaluate(`!!document.querySelector('.submission-result-panel')`), false)
    assert.equal(await evaluate(`!!document.querySelector('.monaco-editor')`), false)
  })
  assert.equal(http.counts.post, 7)
  assert.equal(http.counts.logout, 1)
  await writeFile(path.join(root, 'test-results/judge-acceptance.json'), JSON.stringify({ result:'PASS', reports, counts:http.counts }, null, 2))
  return { reports, counts: http.counts, screenshot: 'test-results/judge-tle-four-subtasks.png' }
}
