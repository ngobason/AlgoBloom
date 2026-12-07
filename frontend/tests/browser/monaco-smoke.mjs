// Optional real-browser smoke: node tests/browser/monaco-smoke.mjs
// Uses a local Chrome/Edge install, native CDP and test-only mocked Problem API.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { runEditorDiagnosticsCases } from './editor-diagnostics-cases.mjs'
import { runWorkspaceSubmitCases } from './workspace-submit-cases.mjs'
import { createJudgeAcceptanceHttp, runJudgeAcceptance } from './judge-acceptance.mjs'
import { createBigOAcceptanceHttp, runBigOAcceptance } from './big-o-acceptance.mjs'
import { createManualWorkspaceHttp, manualCredentials } from './manual-workspace-http.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const browserPath = process.env.ALGOBLOOM_BROWSER_PATH ?? [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)
assert.ok(browserPath, 'Set ALGOBLOOM_BROWSER_PATH to a local Chromium browser.')
const existingOrigin = process.env.ALGOBLOOM_SMOKE_ORIGIN ?? process.argv.slice(2).find((arg) => !arg.startsWith('--'))
const checkSyntaxWasm = process.argv.includes('--syntax-wasm')
const checkDiagnostics = process.argv.includes('--diagnostics')
const checkSubmit = process.argv.includes('--submit')
const checkBigO = process.argv.includes('--big-o-acceptance')
const manual = process.argv.includes('--manual')
const manualCe = process.argv.includes('--manual-ce')
assert.ok(!manualCe || manual, '--manual-ce requires --manual')
const checkAcceptance = manual || checkBigO || process.argv.includes('--judge-acceptance')
const preview = process.argv.includes('--preview')
const origin = existingOrigin ?? 'http://127.0.0.1:4176'
const mockApiOrigin = 'http://localhost:4010'
const mockApiBaseUrl = `${mockApiOrigin}/api/v1`
const id = '33333333-3333-4333-8333-333333333301'
const nextId = '33333333-3333-4333-8333-333333333302'
const userId = '11111111-1111-4111-8111-111111111112'
const date = '2026-11-24T09:00:00Z'
const auth = { access_token: 'browser-test-access', refresh_token: 'browser-test-refresh', token_type: 'Bearer', expires_in: 3600,
  user: { id: userId, email: 'browser@example.test', full_name: 'Browser Test', role: 'STUDENT', created_at: date } }
const problem = { id, slug: 'browser-smoke', title: 'Browser smoke Problem', difficulty: 1600, time_limit_ms: 2000, memory_limit_mb: 256,
  target_complexity: 'O(N log N)', status: 'PUBLISHED', tags: [], created_at: date, updated_at: date, created_by: userId,
  statement_md: 'Find the **longest chain**.', input_format_md: 'Input', output_format_md: 'Output', constraints_md: 'N <= 100000',
  sample_cases: [{ input: '1', output: '1' }], subtask_tiers: [{ tier: 1, max_n: 100, points: 25, time_limit_ms: 2000 }] }

await mkdir(path.join(root, '.npm-cache'), { recursive: true })
const profile = await mkdtemp(path.join(root, '.npm-cache', 'monaco-browser-'))
const vite = 'node_modules/vite/bin/vite.js'
const viteEnv = { ...process.env, VITE_API_BASE_URL: mockApiOrigin }
const previewArgs = preview ? ['--outDir', path.join(profile, 'mock-dist')] : []
if (preview && !existingOrigin) {
  // Preview serves a bundle with the API URL embedded at build time.
  execFileSync(process.execPath, [vite, 'build', ...previewArgs], { cwd: root, env: viteEnv, windowsHide: true, stdio: 'inherit' })
}
const server = existingOrigin ? null : spawn(process.execPath, [vite, ...(preview ? ['preview', ...previewArgs] : []),
  '--host', '127.0.0.1', '--port', '4176', '--strictPort'], { cwd: root, env: viteEnv, windowsHide: true, stdio: 'pipe' })
let serverOutput = ''
server?.stdout.on('data', (data) => { serverOutput += String(data) })
server?.stderr.on('data', (data) => { serverOutput += String(data) })
const browser = spawn(browserPath, [...(manual ? [] : ['--headless=new']), '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--disable-extensions', 'about:blank'],
{ windowsHide: !manual, stdio: 'pipe' })
let socket
let nextMessageId = 0
const pending = new Map()
const httpContext = { send, origin, problem, userId, date, auth }
const acceptanceHttp = manual ? createManualWorkspaceHttp(httpContext, auth, { scenario: manualCe ? 'ce' : 'tle' })
  : (checkBigO ? createBigOAcceptanceHttp : createJudgeAcceptanceHttp)(httpContext)
const errors = []
const urls = new Set()
const workers = new Set()
let apiReads = 0
let syntaxWasm
let editorDiagnostics
let submissionResults
const submissionRequests = []
let analysisRequests = 0
let grammarFailureInjected = false
let browserOutput = ''
browser.stderr.on('data', (data) => { browserOutput = (browserOutput + String(data)).slice(-3000) })
const watchdog = manual ? undefined : setTimeout(() => { errors.push('Browser smoke exceeded its time budget.'); browser.kill(); socket?.close() }, checkAcceptance ? 90000 : 45000)

async function until(check, label, timeout = 20000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await check()) return
    await delay(100)
  }
  throw new Error(`Timed out: ${label}`)
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextMessageId
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
  return result.result.value
}

try {
  const debuggerUrl = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Browser debugging endpoint did not start.')), 15000)
    browser.on('error', (error) => { clearTimeout(timeout); reject(error) })
    browser.stderr.on('data', (data) => {
      const match = String(data).match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) { clearTimeout(timeout); resolve(match[1]) }
    })
  })
  await until(async () => {
    if (server && server.exitCode !== null) throw new Error(`Vite exited: ${serverOutput}`)
    try { return (await fetch(origin)).ok } catch { return false }
  }, 'Vite startup')
  const debuggerOrigin = debuggerUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/.*$/, '')
  const pages = await (await fetch(`${debuggerOrigin}/json/list`)).json()
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (message.id) {
      const request = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) request?.reject(new Error(message.error.message))
      else request?.resolve(message.result)
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text)
    if (message.method === 'Runtime.consoleAPICalled') {
      const text = message.params.args.map((arg) => arg.value ?? '').join(' ')
      if (text.startsWith('DIAGNOSTICS_SMOKE:')) console.log(text)
    }
    if (message.method === 'Network.requestWillBeSent') urls.add(message.params.request.url)
    if (message.method === 'Target.targetCreated' && message.params.targetInfo.type === 'worker') workers.add(message.params.targetInfo.url)
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params
      const requestUrl = new URL(request.url)
      if (requestUrl.pathname.startsWith('/api/v1/') && requestUrl.origin !== mockApiOrigin) {
        errors.push(`Mock browser tests require VITE_API_BASE_URL=${mockApiOrigin}. Restart Vite or rebuild the preview.`)
        void send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch((error) => errors.push(error.message))
        return
      }
      if (checkAcceptance || requestUrl.pathname === '/api/v1/auth/logout') {
        void acceptanceHttp.handle(requestId, request).catch(async (error) => {
          errors.push(error.message)
          if (manual) {
            console.error(`[HTTP mock error] ${error.message}`)
            await send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {})
          }
        })
        return
      }
      if (request.url.endsWith('/wasm/syntax-gate/tree-sitter-cpp.wasm')) {
        const action = grammarFailureInjected ? send('Fetch.continueRequest', { requestId })
          : send('Fetch.fulfillRequest', { requestId, responseCode: 404, body: '' })
        grammarFailureInjected = true
        void action.catch((error) => { if (error.message !== 'Invalid InterceptionId.') errors.push(error.message) })
        return
      }
      const isOptions = request.method === 'OPTIONS'
      const isSubmission = request.method === 'POST' && new URL(request.url).pathname === '/api/v1/submissions'
      if (isSubmission) {
        const payload = JSON.parse(request.postData)
        submissionRequests.push(payload)
        if (payload.source_code.includes('lose_response')) {
          void send('Fetch.failRequest', { requestId, errorReason: 'ConnectionReset' }).catch((error) => errors.push(error.message))
          return
        }
      }
      if (!isOptions && !isSubmission) apiReads++
      const pathname = new URL(request.url).pathname
      const isJob = request.method === 'GET' && pathname.includes('/api/v1/jobs/')
      const isResult = request.method === 'GET' && pathname.includes('/api/v1/submissions/')
      const isAnalyze = request.method === 'POST' && pathname.endsWith('/analyze')
      if (isAnalyze) analysisRequests++
      const body = isOptions ? '' : JSON.stringify(isAnalyze ? {
        submission_id: '44444444-4444-4444-8444-444444444401', detected_complexity: 'O(N^2)', target_complexity: 'O(N log N)',
        bottleneck_summary: '<script>unsafe</script>', socratic_hint: 'Consider sorted tails.', guiding_questions: ['First question?', 'Second question?'], cached: analysisRequests === 2,
      } : isJob ? {
        id: pathname.split('/').at(-1), type: 'SUBMISSION_JUDGE', status: 'COMPLETED', created_at: date, updated_at: date,
      } : isResult ? {
        id: pathname.split('/').at(-1), problem_id: id, student_id: userId, language: 'cpp20', source_code: '', status: 'TLE', score: 50, created_at: date,
        subtask_timings: [{ tier: 3, max_n: 10000, status: 'TLE', time_ms: 2001, memory_kb: 4096, passed_cases: 0, total_cases: 5 }],
      } : isSubmission
        ? { job_id: '55555555-5555-4555-8555-555555555502', submission_id: '44444444-4444-4444-8444-444444444401',
          type: 'SUBMISSION_JUDGE', status: 'PENDING', poll_url: '/api/v1/jobs/55555555-5555-4555-8555-555555555502' }
        : { ...problem, id: new URL(request.url).pathname.split('/').at(-1) })
      void send('Fetch.fulfillRequest', { requestId, responseCode: isOptions ? 204 : isSubmission ? 202 : 200,
        responseHeaders: [{ name: 'Content-Type', value: 'application/json' }, { name: 'Access-Control-Allow-Origin', value: origin },
          { name: 'Access-Control-Allow-Headers', value: 'Authorization, If-None-Match, Content-Type' }, { name: 'Access-Control-Allow-Methods', value: 'GET, POST, OPTIONS' },
          { name: 'Access-Control-Expose-Headers', value: 'ETag' }, { name: 'ETag', value: 'W/"browser-problem"' }],
        body: Buffer.from(body).toString('base64'),
      }).catch((error) => {
        // StrictMode/route cleanup may cancel an intercepted request before fulfilment.
        if (error.message !== 'Invalid InterceptionId.') errors.push(error.message)
      })
    }
  })
  socket.addEventListener('close', (event) => {
    for (const request of pending.values()) request.reject(new Error(`Browser connection closed (${event.code}): ${browserOutput}`))
    pending.clear()
  })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  await send('Target.setDiscoverTargets', { discover: true })
  await send('Network.setBlockedURLs', { urls: ['*://cdn.jsdelivr.net/*', '*://unpkg.com/*'] })
  await send('Fetch.enable', { patterns: [{ urlPattern: '*://*/api/v1/*' },
    ...(checkDiagnostics ? [{ urlPattern: '*/wasm/syntax-gate/tree-sitter-cpp.wasm' }] : [])] })
  if (!manual) await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    let smokeEnvironment = { globalAPI: true };
    Object.defineProperty(globalThis, 'MonacoEnvironment', { configurable: true, get: () => smokeEnvironment, set: value => {
      smokeEnvironment = { ...value, globalAPI: true };
    } });
    sessionStorage.setItem('algobloom.auth.session:${mockApiBaseUrl}', ${JSON.stringify(JSON.stringify(auth))});
    sessionStorage.setItem('algobloom.auth.expires-at:${mockApiBaseUrl}', String(Date.now() + 3600000));
  ` })
  if (manual) {
    await send('Page.navigate', { url: `${origin}/#/login` })
    await until(() => evaluate(`!!document.querySelector('input[type="email"]') && !!document.querySelector('input[type="password"]')`), 'manual Login page')
    console.log(`Manual scenario: ${manualCe ? 'CE (expected Analyze POSTs: 0)' : 'TLE + Cached Big-O'}; no automatic Submit/Analyze.`)
    console.log(`MANUAL READY (no acceptance executed)\nLogin: ${origin}/#/login\nEmail: ${manualCredentials.email}\nTest password: ${manualCredentials.password}\nProblem UUID: ${id}\nWorkspace after login: ${origin}/#/student/workspace/${id}\nProfile: ${profile}\nUse THIS Chrome tab; keep this terminal running. Close Chrome or press Ctrl+C to stop.`)
    await new Promise((resolve) => {
      const stop = () => { process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop); resolve() }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
      browser.once('exit', stop)
      socket.addEventListener('close', stop, { once: true })
    })
    console.log(JSON.stringify({ manualSessionEnded: true, submissionPosts: acceptanceHttp.counts.post, analyzePosts: acceptanceHttp.analyses.length,
      errors, note: 'Manual observations have not been assessed as PASS/FAIL.' }, null, 2))
  } else {
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await send('Page.navigate', { url: `${origin}/#/student/workspace/${id}` })
  await until(() => evaluate(`!!document.querySelector('.monaco-editor textarea') && !!document.querySelector('.problem-title')`), 'real Monaco and Problem panel')
  await evaluate('globalThis.smokeMonaco = monaco')
  if (checkAcceptance) {
    const acceptance = await (checkBigO ? runBigOAcceptance : runJudgeAcceptance)({ send, evaluate, http: acceptanceHttp, root, nextId, origin, id })
    assert.deepEqual(errors, [])
    const external = [...urls].filter((url) => /^https?:/.test(url) && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname))
    assert.deepEqual(external, [])
    console.log(JSON.stringify({ ...acceptance, externalRequests: external.length, productionBuild: preview }, null, 2))
  } else {
  if (checkDiagnostics) {
    await until(() => evaluate(`document.querySelector('.syntax-status')?.getAttribute('data-phase')==='unavailable'`), 'real grammar failure state')
    assert.equal(await evaluate(`document.querySelector('.syntax-status').textContent.includes('Không phát hiện lỗi')`), false)
    await evaluate(`[...document.querySelectorAll('button')].find(button=>button.textContent==='Thử kiểm tra lại').click()`)
    await until(() => evaluate(`document.querySelector('.syntax-status')?.getAttribute('data-phase')==='clean'`), 'real grammar Retry')
  }
  if (checkSyntaxWasm && !preview) {
    syntaxWasm = await evaluate(`import('/tests/browser/syntax-wasm-cases.ts').then(module => module.runSyntaxWasmCases({checkMissingAsset:true}))`)
    assert.ok([...urls].some((url) => url.includes('/wasm/syntax-gate/tree-sitter-cpp.wasm')))
    assert.ok([...urls].some((url) => url.includes('/wasm/syntax-gate/tree-sitter-python.wasm')))
  }
  const editor = 'smokeMonaco.editor.getEditors()[0]'
  assert.equal(await evaluate('smokeMonaco.editor.getEditors().length'), 1)
  assert.equal(await evaluate(`${editor}.getModel().getLanguageId()`), 'cpp')
  await evaluate(`${editor}.focus()`)
  await send('Input.insertText', { text: 'int main() { return 0; }' })
  await until(() => evaluate(`${editor}.getValue() === 'int main() { return 0; }'`), 'typing in Monaco')
  const editorId = await evaluate(`${editor}.getId()`)
  await evaluate(`document.querySelector('select').value = 'python3'; document.querySelector('select').dispatchEvent(new Event('change', {bubbles:true}))`)
  await until(() => evaluate(`${editor}.getModel().getLanguageId() === 'python'`), 'Python highlighting')
  assert.equal(await evaluate(`${editor}.getValue()`), '')
  await evaluate(`${editor}.focus()`)
  await send('Input.insertText', { text: 'print(42)' })
  await until(() => evaluate(`${editor}.getValue() === 'print(42)'`), 'Python draft')
  await evaluate(`document.querySelector('select').value = 'cpp20'; document.querySelector('select').dispatchEvent(new Event('change', {bubbles:true}))`)
  await until(() => evaluate(`${editor}.getValue() === 'int main() { return 0; }'`), 'restored C++ draft')
  assert.equal(await evaluate(`${editor}.getId()`), editorId)
  await evaluate(`document.querySelector('select').value = 'cpp17'; document.querySelector('select').dispatchEvent(new Event('change', {bubbles:true}))`)
  await until(() => evaluate(`${editor}.getValue() === '' && ${editor}.getModel().uri.toString().endsWith('/cpp17')`), 'separate C++17 model')
  await evaluate(`document.querySelector('select').value = 'cpp20'; document.querySelector('select').dispatchEvent(new Event('change', {bubbles:true}))`)
  await until(() => evaluate(`${editor}.getValue() === 'int main() { return 0; }'`), 'C++20 model restored')
  await until(() => evaluate(`smokeMonaco.editor.tokenize('int main() {}', 'cpp')[0].some(token => token.type.includes('keyword'))`), 'C++ tokenization')
  await until(() => evaluate(`smokeMonaco.editor.tokenize('def f(): pass', 'python')[0].some(token => token.type.includes('keyword'))`), 'Python tokenization')
  const beforeUndo = await evaluate(`${editor}.getValue()`)
  await evaluate(`${editor}.trigger('browser-smoke', 'undo', null)`)
  assert.notEqual(await evaluate(`${editor}.getValue()`), beforeUndo)
  await evaluate(`${editor}.trigger('browser-smoke', 'redo', null)`)
  assert.equal(await evaluate(`${editor}.getValue()`), beforeUndo)
  if (checkDiagnostics) editorDiagnostics = await evaluate(`(${runEditorDiagnosticsCases.toString()})(smokeMonaco, {benchmark:${!process.argv.includes('--no-benchmark')}})`)
  if (checkSubmit) {
    submissionResults = await evaluate(`(${runWorkspaceSubmitCases.toString()})(smokeMonaco)`)
    assert.equal(submissionRequests.length, 5, 'Three initial accepted submissions, one lost response, one explicit acknowledged POST; no automatic retry or blocked POST')
    assert.equal(analysisRequests, 3, 'Only the three explicit Analyze clicks send requests')
    for (const payload of submissionRequests) {
      assert.deepEqual(Object.keys(payload).sort(), ['language', 'problem_id', 'source_code'])
      assert.equal(payload.problem_id, id)
    }
    assert.deepEqual(submissionRequests.slice(0, 3).map(({ language }) => language), ['cpp17', 'cpp20', 'python3'])
    assert.ok(submissionRequests[0].source_code.includes('int main() {'))
    assert.ok(submissionRequests[2].source_code.includes('    print("a  b")'))
    assert.ok([...urls].some((url) => url.includes('/api/v1/jobs/')), 'Job polling observed')
    assert.ok([...urls].some((url) => url.includes('/api/v1/submissions/')), 'Submission result read observed')
  }
  await evaluate(`globalThis.smokeWorker = MonacoEnvironment.getWorker('', 'editorWorkerService')`)
  await until(async () => workers.size > 0, 'local editor worker')
  await evaluate('smokeWorker.terminate()')
  const desktop = await evaluate(`(() => { const p=document.querySelector('.problem-panel').getBoundingClientRect(); const e=document.querySelector('.code-editor-panel').getBoundingClientRect(); return e.left>=p.right && document.documentElement.scrollWidth<=innerWidth })()`)
  assert.equal(desktop, true)
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
  await until(() => evaluate(`(() => { const p=document.querySelector('.problem-panel').getBoundingClientRect(); const e=document.querySelector('.code-editor-panel').getBoundingClientRect(); return e.top>=p.bottom && document.documentElement.scrollWidth<=innerWidth })()`), 'responsive stacked layout')
  await evaluate(`location.hash = '/student/workspace/${nextId}'`)
  await until(() => evaluate(`smokeMonaco.editor.getEditors().length===1 && ${editor}.getModel().uri.toString().includes('${nextId}')`), 'new Problem editor')
  assert.equal(await evaluate(`${editor}.getValue()`), '')
  assert.equal(await evaluate('smokeMonaco.editor.getModels().length'), 1)
  await evaluate(`location.hash = '/student'`)
  await until(() => evaluate('smokeMonaco.editor.getEditors().length===0 && smokeMonaco.editor.getModels().length===0'), 'editor/model disposal')
  assert.ok(apiReads >= 2)
  const external = [...urls].filter((url) => /^https?:/.test(url) && !['127.0.0.1', 'localhost'].includes(new URL(url).hostname))
  assert.deepEqual(external, [])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ result: 'PASS', realMonaco: true, typing: true, languageDrafts: true, undoRedo: true,
    oneEditorInstance: true, syntaxHighlighting: true, responsive: true, modelCleanup: true, externalRequests: external.length,
    workerTargetsObserved: workers.size, api: 'CDP fetch mock; no live Gateway/Judge' }, null, 2))
  if (syntaxWasm) console.log(JSON.stringify({ syntaxWasm }, null, 2))
  if (editorDiagnostics) console.log(JSON.stringify({ editorDiagnostics, grammarFailureRetry: grammarFailureInjected, productionBuild: preview }, null, 2))
  if (submissionResults) console.log(JSON.stringify({ submissionResults, submissionPosts: submissionRequests.length, productionBuild: preview }, null, 2))
  }
  }
} finally {
  clearTimeout(watchdog)
  try { if (socket?.readyState === WebSocket.OPEN) { socket.send(JSON.stringify({ id: ++nextMessageId, method: 'Browser.close' })); await delay(100) } } catch { /* Browser may close before acknowledgement. */ }
  socket?.close()
  browser.kill()
  server?.kill()
  if (manual) {
    // Only remove the isolated profile created by this invocation.
    assert.equal(path.dirname(path.resolve(profile)), path.resolve(root, '.npm-cache'))
    assert.ok(path.basename(profile).startsWith('monaco-browser-'))
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error) => {
      console.error(`Temporary profile remains at ${profile}: ${error.message}`)
    })
  }
}
