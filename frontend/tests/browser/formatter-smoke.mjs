// Production Vite build + actual Chromium WASM. No mocked formatter or backend.
// First run: npm run build:formatter-spike. Then: npm run smoke:formatter.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

const root = fileURLToPath(new URL('../../', import.meta.url))
const browserPath = process.env.ALGOBLOOM_BROWSER_PATH ?? [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)
assert.ok(browserPath, 'Set ALGOBLOOM_BROWSER_PATH to a local Chromium browser.')
const origin = 'http://127.0.0.1:4177'
await mkdir(path.join(root, '.npm-cache'), { recursive: true })
const profile = await mkdtemp(path.join(root, '.npm-cache', 'formatter-browser-'))
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', 'preview', '--config', 'vite.formatter.config.ts',
  '--host', '127.0.0.1', '--port', '4177', '--strictPort'], { cwd: root, windowsHide: true, stdio: 'pipe' })
let serverOutput = ''
server.stdout.on('data', (data) => { serverOutput += String(data) })
server.stderr.on('data', (data) => { serverOutput += String(data) })
const browser = spawn(browserPath, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-sync', '--disable-extensions', 'about:blank'],
{ windowsHide: true, stdio: 'pipe' })
let socket
let nextId = 0
const pending = new Map()
const errors = []
const urls = new Set()
const wasmResponses = []
let failedOnce = false
let browserOutput = ''
browser.stderr.on('data', (data) => { browserOutput = (browserOutput + String(data)).slice(-2000) })
const watchdog = setTimeout(() => { errors.push('Formatter smoke exceeded 60 seconds.'); browser.kill(); socket?.close() }, 60000)
async function until(check, label) {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) { if (await check()) return; await delay(50) }
  throw new Error(`Timed out: ${label}; server=${serverOutput}`)
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId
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
    const timer = setTimeout(() => reject(new Error(`Browser did not start: ${browserOutput}`)), 15000)
    browser.on('error', (error) => { clearTimeout(timer); reject(error) })
    browser.stderr.on('data', (data) => {
      const match = String(data).match(/DevTools listening on (ws:\/\/\S+)/)
      if (match) { clearTimeout(timer); resolve(match[1]) }
    })
  })
  await until(async () => {
    if (server.exitCode !== null) throw new Error(serverOutput)
    try { return (await fetch(`${origin}/formatter-spike.html`)).ok } catch { return false }
  }, 'preview server')
  const debuggerOrigin = debuggerUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/.*$/, '')
  const pages = await (await fetch(`${debuggerOrigin}/json/list`)).json()
  socket = new WebSocket(pages.find((page) => page.type === 'page').webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }) })
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data)
    if (message.id) {
      const request = pending.get(message.id)
      pending.delete(message.id)
      if (message.error) request?.reject(new Error(message.error.message)); else request?.resolve(message.result)
    }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text)
    if (message.method === 'Network.requestWillBeSent') urls.add(message.params.request.url)
    if (message.method === 'Network.responseReceived' && message.params.response.url.endsWith('.wasm')) {
      wasmResponses.push({ url: message.params.response.url, status: message.params.response.status, mime: message.params.response.mimeType })
    }
    if (message.method === 'Fetch.requestPaused') {
      const { requestId } = message.params
      // Real network failure, then Retry with real bytes; never fake a format result.
      const operation = failedOnce ? send('Fetch.continueRequest', { requestId })
        : send('Fetch.fulfillRequest', { requestId, responseCode: 404, body: '' })
      failedOnce = true
      void operation.catch((error) => errors.push(error.message))
    }
  })
  socket.addEventListener('close', () => { for (const request of pending.values()) request.reject(new Error(browserOutput)); pending.clear() })
  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  await send('Network.setBlockedURLs', { urls: ['*://cdn.jsdelivr.net/*', '*://unpkg.com/*'] })
  await send('Fetch.enable', { patterns: [{ urlPattern: '*/assets/clang-format-*.wasm' }] })
  await send('Page.navigate', { url: `${origin}/formatter-spike.html` })
  await until(() => evaluate(`!!document.querySelector('#run')`), 'spike entry')
  await delay(300)
  assert.equal([...urls].some((url) => url.endsWith('.wasm')), false, 'WASM must be lazy')
  assert.equal([...urls].some((url) => /cpp-formatter|python-formatter/.test(url)), false, 'Formatter JS must be lazy')
  await evaluate(`document.querySelector('#run').click()`)
  await until(() => evaluate(`document.querySelector('#result').dataset.state==='failed'`), 'load failure')
  assert.match(await evaluate(`document.querySelector('#result').textContent`), /WebAssembly|empty|404|compile/i)
  assert.equal([...urls].some((url) => /ruff_wasm_bg.*\.wasm$/.test(url)), false, 'Python must not load with C++')
  await evaluate(`document.querySelector('#run').click()`)
  await until(() => evaluate(`['passed','failed'].includes(document.querySelector('#result').dataset.state)`), 'real WASM formatting')
  const state = await evaluate(`document.querySelector('#result').dataset.state`)
  const text = await evaluate(`document.querySelector('#result').textContent`)
  assert.equal(state, 'passed', text)
  assert.ok(wasmResponses.some((response) => /clang-format-.*\.wasm$/.test(response.url) && response.status === 200))
  assert.ok(wasmResponses.some((response) => /ruff_wasm_bg-.*\.wasm$/.test(response.url) && response.status === 200))
  assert.equal([...urls].some((url) => url.includes('/api/v1/')), false)
  const external = [...urls].filter((url) => /^https?:/.test(url) && new URL(url).origin !== origin)
  assert.deepEqual(external, [])
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ result: 'PASS', productionBuild: true, lazyLoad: true, failureRetry: failedOnce,
    externalRequests: external.length, apiRequests: 0, wasmResponses, ...JSON.parse(text) }, null, 2))
} finally {
  clearTimeout(watchdog)
  try { if (socket?.readyState === WebSocket.OPEN) { socket.send(JSON.stringify({ id: ++nextId, method: 'Browser.close' })); await delay(100) } } catch { /* Browser may close before acknowledgement. */ }
  socket?.close()
  browser.kill()
  server.kill()
}
