// Self-contained browser function, evaluated over CDP for dev AND production builds.
export async function runEditorDiagnosticsCases(monaco, { benchmark = true } = {}) {
  console.info('DIAGNOSTICS_SMOKE: starting')
  const owner = 'algobloom.syntax-gate'
  const editor = monaco.editor.getEditors()[0]
  const model = () => editor.getModel()
  const markers = (resource = model()) => monaco.editor.getModelMarkers({ owner, resource: resource.uri })
  const phase = () => document.querySelector('.syntax-status')?.getAttribute('data-phase')
  const expect = (value, label) => { if (!value) throw new Error(`Editor diagnostics: ${label}`) }
  const until = async (check, label) => {
    const deadline = performance.now() + 15000
    while (performance.now() < deadline) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 25)) }
    throw new Error(`Editor diagnostics timeout: ${label}`)
  }
  const select = async (language) => {
    const field = document.querySelector('select')
    field.value = language; field.dispatchEvent(new Event('change', { bubbles: true }))
    await until(() => model().uri.path.endsWith(`/${language}`), 'model change')
  }

  await until(() => phase() === 'clean', 'initial valid source')
  console.info('DIAGNOSTICS_SMOKE: initial valid source')
  editor.setValue('int main() { return 0;')
  await until(() => phase() === 'errors' && markers().length > 0, 'missing C++ brace')
  const missing = markers().find((item) => item.message === 'Thiếu “}”.')
  expect(missing?.startLineNumber === 1 && missing.startColumn === 23 && missing.endColumn === 23, 'zero-width marker stays at insertion position')
  await until(() => !!document.querySelector('.squiggly-error'), 'visible Monaco error decoration')
  console.info('DIAGNOSTICS_SMOKE: missing token marker')
  expect(document.querySelector('.syntax-status').textContent.includes('Dòng 1, cột 23'), 'student error position')
  monaco.editor.setModelMarkers(model(), 'browser.other-feature', [{ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 2, severity: 4, message: 'Other feature' }])
  editor.setValue('int main() { return 0; }')
  await until(() => phase() === 'clean' && markers().length === 0, 'fixed source clears markers')
  expect(monaco.editor.getModelMarkers({ owner: 'browser.other-feature', resource: model().uri }).length === 1, 'other feature markers preserved')
  monaco.editor.setModelMarkers(model(), 'browser.other-feature', [])

  editor.setValue('int main() { @; }')
  const cppModel = model()
  await select('python3')
  await until(() => phase() === 'clean', 'Python draft clean after C++ pending check')
  expect(markers(cppModel).length === 0, 'inactive C++ markers cleared')
  editor.setValue('def f(:\r\n    pass\r\n')
  await until(() => phase() === 'errors', 'Python missing token')
  expect(markers().some((item) => item.startColumn === 7 && item.message === 'Thiếu “)”.'), 'Python marker position')
  editor.setValue('x="😀é"\r\nprint(@)\r\n')
  await until(() => phase() === 'errors' && markers().some((item) => item.startLineNumber === 2), 'Python Unicode/CRLF error')
  expect(markers().some((item) => item.startLineNumber === 2 && item.startColumn === 7 && item.endColumn === 8), 'UTF-16 marker range')
  editor.setValue('def f():\n    return 42\n')
  await until(() => phase() === 'clean', 'valid Python')
  console.info('DIAGNOSTICS_SMOKE: Python diagnostics')

  // Includes debounce, real parse, marker/status update and browser rendering.
  const performanceCases = []
  const cppPrefix = 'int main(){\n'
  const cases = [
    ['cpp20', 'valid', `${cppPrefix}${'int x=0;\n'.repeat(6500)}}\n`],
    ['cpp20', 'invalid', `${cppPrefix}${'x+=;\n'.repeat(10000)}}\n`],
    ['python3', 'valid', 'x=1\n'.repeat(16384)],
    ['python3', 'invalid', 'x = )\n'.repeat(10000)],
  ]
  for (const [language, kind, raw] of benchmark ? cases : []) {
    console.info(`DIAGNOSTICS_SMOKE: benchmark ${language} ${kind}`)
    await select(language)
    const source = raw.padEnd(65536, ' ')
    expect(source.length === 65536, 'Contract-sized input')
    let lastFrame = performance.now()
    let maxFrameGap = 0
    let frame
    const observe = (now) => { maxFrameGap = Math.max(maxFrameGap, now - lastFrame); lastFrame = now; frame = requestAnimationFrame(observe) }
    frame = requestAnimationFrame(observe)
    const started = performance.now()
    editor.setValue(source)
    await until(() => phase() === (kind === 'valid' ? 'clean' : 'errors') || phase() === 'unavailable', `${language} large ${kind} check`)
    await new Promise(requestAnimationFrame)
    cancelAnimationFrame(frame)
    if (phase() === 'unavailable') expect(markers().length === 0, 'timed-out checks are never marked valid')
    const measurement = { language, kind, phase: phase(), characters: source.length, elapsedMs: Math.round(performance.now() - started), maxFrameGapMs: Math.round(maxFrameGap), markers: markers().length }
    performanceCases.push(measurement)
    console.info(`DIAGNOSTICS_SMOKE: ${JSON.stringify(measurement)}`)
  }
  await select('cpp20')
  editor.setValue('int main() { return 0; }')
  await until(() => phase() === 'clean', 'restored source after benchmark')
  return { markers: true, missingTokenRange: true, clearsAfterFix: true, ownerIsolation: true, languageIsolation: true, unicodeAndCRLF: true, performanceCases }
}
