import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createJudgeAcceptanceHttp } from './judge-acceptance.mjs'

export function createBigOAcceptanceHttp(context) {
  const base = createJudgeAcceptanceHttp(context)
  let mode = 'cached'
  const analyses = []
  let refreshes = 0
  const data = { detected_complexity: 'O(N^2)', target_complexity: 'O(N log N)', bottleneck_summary: 'Hai vòng lặp lồng nhau làm thời gian tăng nhanh ở các tầng lớn.',
    socratic_hint: 'Nếu giữ các giá trị cuối nhỏ nhất theo độ dài, em có thể thay vòng quét bằng thao tác tìm kiếm nào?',
    guiding_questions: ['Vì sao các giá trị cuối có thể giữ thứ tự?', 'Tìm kiếm nhị phân nào phù hợp với dãy tăng nghiêm ngặt?'] }
  async function handle(requestId, request) {
    const pathname = new URL(request.url).pathname
    const refresh = pathname === '/api/v1/auth/refresh'
    if (request.method !== 'POST' || (!pathname.endsWith('/analyze') && !refresh)) return base.handle(requestId, request)
    let body, status = 200
    const selected = mode
    if (refresh) { refreshes++; status = 401; body = {} }
    else {
      assert.equal(request.postData, undefined, 'Analyze must not send hashes/code/body')
      const submissionId = pathname.split('/').at(-2)
      assert.ok(base.runs.some(run => run.submissionId === submissionId))
      analyses.push({ mode: selected, submissionId })
      if (selected === 'network') return context.send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' })
      if (selected === 'delayed') await delay(1000)
      if (/^\d+$/.test(selected)) {
        status = Number(selected)
        body = { error: { code: status === 422 ? 'VALIDATION_ERROR' : status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : status === 429 ? 'RATE_LIMITED' : 'INTERNAL_ERROR',
          message: 'Empirical evidence unavailable', details: [{ field: 'subtask_timings', reason: 'Missing empirical evidence' }], request_id: 'browser-test' } }
      } else body = selected === 'invalid' ? { cached: true } : { ...data, submission_id: submissionId, cached: selected === 'cached' }
    }
    try {
      await context.send('Fetch.fulfillRequest', { requestId, responseCode: status, responseHeaders: [
        { name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: context.origin },
      ], body: Buffer.from(JSON.stringify(body)).toString('base64') })
    } catch (error) { if (error.message !== 'Invalid InterceptionId.') throw error }
  }
  return { ...base, handle, analyses, data, setAnalysisMode(value) { mode = value }, refreshCount: () => refreshes }
}

export async function runBigOAcceptance({ send, evaluate, http, root, nextId, origin, id }) {
  const reports = []
  let navigation = 0
  const trigger = `[...document.querySelectorAll('button')].find(b=>b.textContent==='Phân tích Big-O')`
  const drawer = `document.querySelector('dialog[open]')`
  async function until(expression, label) {
    const deadline = Date.now() + 18000
    while (Date.now() < deadline) { if (await evaluate(expression)) return; await delay(50) }
    throw new Error(`Big-O acceptance timeout: ${label}; ${await evaluate(`location.href+' '+document.querySelector('.submit-panel')?.textContent`)}`)
  }
  async function record(name, action) {
    const before = http.analyses.length, posts = http.counts.post
    await action(); await delay(150)
    reports.push({ scenario: name, result: 'PASS', analyzePosts: http.analyses.length - before, submissionPosts: http.counts.post - posts })
  }
  async function launch(mode, name = mode) {
    http.setMode(mode)
    const draft = JSON.stringify(`// ${name}\nint main(){return 0;}`)
    // A Monaco textarea can appear before the React draft listener is attached.
    await until(`document.querySelector('.syntax-status')?.dataset.phase==='clean'`, 'editor initialized')
    await evaluate(`monaco.editor.getEditors()[0].setValue(${draft})`)
    await until(`monaco.editor.getEditors()[0]?.getValue()===${draft} &&
      document.querySelector('.submit-panel')?.dataset.phase==='idle' &&
      document.querySelector('.syntax-status')?.dataset.phase==='clean'`, 'draft')
    const count = http.counts.post
    await evaluate(`document.querySelector('.submit-panel button').click()`)
    await until(`document.querySelector('.submit-panel')?.dataset.phase==='accepted'`, 'submit')
    assert.equal(http.counts.post, count + 1)
  }
  async function open(mode) {
    http.setAnalysisMode(mode)
    const count = http.analyses.length
    await evaluate(`${trigger}.focus(); ${trigger}.click(); ${trigger}.click()`)
    await until(`!!${drawer}`, 'Drawer open')
    await until(`(${drawer}).textContent.includes('Gợi ý gợi mở') || !!(${drawer}).querySelector('[role="alert"]') || (${drawer}).textContent.includes('Đang phân tích')`, 'Drawer state')
    await until(`document.querySelector('.big-o-drawer') !== null`, 'dialog')
    await delay(100)
    assert.equal(http.analyses.length, count + 1, 'Double click must produce exactly one Analyze')
  }
  async function close(escape = false) {
    if (escape) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    } else await evaluate(`(${drawer}).querySelector('button').click()`)
    await until(`!${drawer}`, 'close')
    assert.equal(await evaluate(`document.activeElement === ${trigger}`), true)
  }
  async function reload() {
    // A hash-only navigation would retain the logged-out SPA. A unique query
    // forces a fresh document and re-runs the harness's test-session injection.
    await send('Page.navigate', { url: `${origin}/?acceptance=${++navigation}#/student/workspace/${id}` })
    await until(`location.search==='?acceptance=${navigation}' && !!document.querySelector('.monaco-editor textarea') && !!document.querySelector('.problem-title')`, 'new Workspace')
  }
  await record('real Submit/poll/result; zero automatic Analyze', async () => {
    await launch('main')
    await until(`document.querySelector('.submission-result-panel')?.dataset.phase==='completed'`, 'TLE result')
    assert.equal(await evaluate(`document.querySelectorAll('.submission-timings tbody tr').length`), 4)
    assert.equal(await evaluate(`document.querySelectorAll('.submission-timings .subtask-tle').length`), 2)
    assert.equal(http.analyses.length, 0)
  })
  for (const cached of [true, false]) await record(`cached=${cached}; content/order; ${cached ? 'Escape' : 'Close'} focus`, async () => {
    await open(cached ? 'cached' : 'uncached')
    await until(`(${drawer}).textContent.includes('Gợi ý gợi mở')`, 'success')
    const contents = await evaluate(`({text:(${drawer}).textContent,questions:Array.from((${drawer}).querySelectorAll('ol li'),e=>e.textContent),cached:!!(${drawer}).querySelector('.cached-label')})`)
    for (const field of ['detected_complexity','target_complexity','bottleneck_summary','socratic_hint']) assert.ok(contents.text.includes(http.data[field]))
    assert.deepEqual(contents.questions, http.data.guiding_questions.slice(0, 1))
    const analyzePosts = http.analyses.length
    await evaluate(`Array.from((${drawer}).querySelectorAll('button')).find(e=>e.textContent==='Gợi ý tiếp').click()`)
    assert.deepEqual(await evaluate(`Array.from((${drawer}).querySelectorAll('ol li'),e=>e.textContent)`), http.data.guiding_questions)
    assert.equal(http.analyses.length, analyzePosts)
    assert.equal(contents.cached, cached)
    assert.equal(await evaluate(`document.activeElement === (${drawer}).querySelector('button')`), true)
    if (cached) {
      await mkdir(path.join(root, 'test-results'), { recursive: true })
      const png = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
      await writeFile(path.join(root, 'test-results/big-o-drawer-cached.png'), Buffer.from(png.data, 'base64'))
    }
    await close(cached)
  })
  for (const mode of ['422','403','404','429','500','503','network','invalid']) await record(`Analyze ${mode}`, async () => {
    await open(mode)
    await until(`!!(${drawer}).querySelector('[role="alert"]')`, 'error')
    if (mode === '422') {
      assert.equal(await evaluate(`(${drawer}).textContent.includes('subtask_timings: Missing empirical evidence')`), true)
      assert.equal(await evaluate(`(${drawer}).textContent.includes('lỗi biên dịch')`), false)
    }
    assert.equal(await evaluate(`!!(${drawer}).querySelector('dl')`), false)
    await close()
  })
  await record('close loading Drawer; discard late response', async () => {
    await open('delayed'); await close(); await delay(1200)
    assert.equal(await evaluate(`!!${drawer}`), false)
  })
  for (const mode of ['ce', 'ie', 'missing-timings', 'waiting']) await record(`${mode}: zero Analyze`, async () => {
    const before = http.analyses.length
    await launch(mode)
    if (mode !== 'waiting') {
      await until(`!!${trigger}`, 'blocked Analyze control')
      assert.equal(await evaluate(`${trigger}.disabled`), true)
      await evaluate(`${trigger}.click()`)
      const message = { ce: 'Bài nộp lỗi biên dịch', ie: 'Hệ thống chấm gặp lỗi nội bộ', 'missing-timings': 'Bài nộp thiếu dữ liệu thời gian chấm' }[mode]
      assert.ok(await evaluate(`document.querySelector('.submission-result-panel').textContent.includes(${JSON.stringify(message)})`))
      assert.equal(await evaluate(`document.querySelector('.submission-result-panel').textContent.includes('private-internal-diagnostics')`), false)
      if (mode === 'ce') {
        assert.equal(await evaluate(`document.querySelector('.submission-verdict strong')?.textContent`), 'CE — Lỗi biên dịch')
        assert.ok(await evaluate(`document.querySelector('.submission-result-panel').textContent.includes('Điểm: 0')`))
        assert.ok(await evaluate(`document.querySelector('.submission-result-panel').textContent.includes('Chưa có dữ liệu thời gian theo từng tầng.')`))
        assert.equal(await evaluate(`!!document.querySelector('.submission-timings')`), false)
        assert.equal(await evaluate(`!!${drawer}`), false)
      }
    } else {
      await until(`document.querySelector('.submission-result-panel')?.textContent.includes('đang chờ kết quả bài nộp cuối cùng')`, 'waiting result')
      await delay(2300)
      assert.deepEqual(http.runs.at(-1).results.slice(0, 2), ['PENDING','RUNNING'])
      assert.equal(await evaluate(`!!${trigger}`), false)
    }
    assert.equal(http.analyses.length, before)
  })
  for (const action of ['problem','logout']) await record(`${action} during Analyze; ignore late hint`, async () => {
    await reload(); await launch('quick', action)
    await until(`document.querySelector('.submission-result-panel')?.dataset.phase==='completed'`, 'terminal result')
    await open('delayed')
    if (action === 'problem') await evaluate(`location.hash='/student/workspace/${nextId}'`)
    else await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='Đăng xuất').click()`)
    await delay(1300)
    assert.equal(await evaluate(`!!${drawer}`), false)
  })
  await record('401 + failed refresh logs out without duplicate Analyze', async () => {
    await reload(); await launch('quick', '401')
    await until(`document.querySelector('.submission-result-panel')?.dataset.phase==='completed'`, 'result')
    http.setAnalysisMode('401')
    const before = http.analyses.length
    await evaluate(`${trigger}.click()`)
    await until(`location.hash==='#/login'`, '401 logout')
    assert.equal(http.analyses.length, before + 1)
    assert.equal(http.refreshCount(), 1)
  })
  assert.equal(http.counts.logout, 1)
  const report = { result: 'PASS', reports, counts: http.counts, analyzePosts: http.analyses.length, authRefreshPosts: http.refreshCount(), screenshot: 'test-results/big-o-drawer-cached.png' }
  await writeFile(path.join(root, 'test-results/big-o-acceptance.json'), JSON.stringify(report, null, 2))
  return report
}
