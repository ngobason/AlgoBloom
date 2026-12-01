// Runs against the real Workspace, Monaco models, Syntax Gate and Formatter.
// Only the HTTP boundary is mocked by the CDP runner.
export async function runWorkspaceSubmitCases(monaco) {
  const editor = monaco.editor.getEditors()[0]
  const panel = () => document.querySelector('.submit-panel')
  const phase = () => panel()?.dataset.phase
  const button = () => panel().querySelector('button')
  const expect = (condition, label) => { if (!condition) throw new Error(`Workspace Submit: ${label}`) }
  const until = async (check, label) => {
    const deadline = performance.now() + 15000
    while (performance.now() < deadline) { if (check()) return; await new Promise((resolve) => setTimeout(resolve, 25)) }
    throw new Error(`Workspace Submit timeout: ${label}; ${panel()?.textContent}`)
  }
  const select = async (language) => {
    const field = document.querySelector('select')
    field.value = language
    field.dispatchEvent(new Event('change', { bubbles: true }))
    await until(() => editor.getModel().uri.path.endsWith(`/${language}`), 'language model')
  }
  const write = async (source) => {
    editor.setValue(source)
    await until(() => editor.getValue() === source && phase() === 'idle', 'draft update')
  }
  await select('cpp20')
  await write('int main() { return 0;')
  button().click()
  await until(() => phase() === 'blocked', 'missing token blocks Submit')
  expect(panel().textContent.includes('Dòng 1, cột 23'), 'missing-token position')
  await until(() => document.querySelector('.syntax-status')?.dataset.phase === 'errors', 'editor diagnostics remain active')
  expect(monaco.editor.getModelMarkers({ owner: 'algobloom.syntax-gate', resource: editor.getModel().uri }).length > 0, 'editor markers survived Submit')
  await write('int main(){ @; }')
  button().click()
  await until(() => phase() === 'blocked', 'ERROR node blocks Submit')
  const validCases = []
  for (const [language, source] of [
    ['cpp17', '// keep\nint main(){return 0;}'],
    ['cpp20', 'template<typename T> concept Addable=requires(T a){a+a;};\nint main(){return 0;}'],
    ['python3', '# keep\nif True:\n  print("a  b")\n'],
  ]) {
    await select(language)
    await write(source)
    button().click()
    button().click() // UI plus the store/pipeline must suppress this second click.
    await until(() => phase() === 'accepted', `${language} real Submit pipeline`)
    expect(panel().textContent.includes('44444444-4444-4444-8444-444444444401'), 'real mocked Submission ID')
    expect(panel().textContent.includes('55555555-5555-4555-8555-555555555502'), 'real mocked Job ID')
    expect(button().disabled, 'a fast accepted response must not enable a duplicate click')
    button().click()
    expect(editor.getValue() === source, 'Formatter must not replace Monaco content')
    await until(() => document.querySelector('.submission-result-panel')?.dataset.phase === 'completed', 'validated final Submission result')
    expect(document.querySelector('.submission-verdict').textContent.includes('TLE'), 'verdict comes from result API')
    expect(document.querySelectorAll('.submission-timings tbody tr').length === 1, 'missing tiers are not invented')
    expect(document.querySelectorAll('.submission-timings .subtask-tle').length === 1, 'TLE row highlighted')
    const trigger = [...document.querySelectorAll('button')].find(button => button.textContent === 'Phân tích Big-O')
    trigger.focus(); trigger.click(); trigger.click()
    await until(() => document.querySelector('dialog[open]')?.textContent.includes('Consider sorted tails.'), 'real analysis Drawer')
    const drawer = document.querySelector('dialog[open]')
    expect(drawer.querySelector('script') === null, 'AI text must never execute HTML')
    expect(drawer.textContent.includes('O(N^2)'), 'detected complexity')
    expect(!!drawer.querySelector('.cached-label') === (language === 'cpp20'), 'Cached label follows response only')
    expect(document.activeElement === drawer.querySelector('button'), 'Drawer receives focus')
    drawer.querySelector('button').click()
    await until(() => !document.querySelector('dialog[open]'), 'Drawer close')
    expect(document.activeElement === trigger, 'focus restored to Analyze trigger')
    await until(() => document.querySelector('.syntax-status')?.dataset.phase === 'clean', 'editor diagnostics after Submit')
    validCases.push(language)
  }
  await write('def f():\n  """  doc text\n   extra space\n  """\n  return 1\n')
  button().click()
  await until(() => phase() === 'error', 'unsafe docstring formatting rejected')
  expect(panel().textContent.includes('Không thể định dạng mã nguồn'), 'student Formatter error')
  expect(!button().disabled, 'safe manual retry remains available')
  await write('# lose_response\nprint( 42 )\n')
  button().click()
  await until(() => !!panel().querySelector('.submit-uncertain'), 'connection loss warning')
  expect(button().disabled, 'unknown acceptance blocks resubmission')
  await write('print(43)\n')
  expect(button().disabled, 'edits cannot dismiss unknown acceptance')
  await select('cpp20')
  expect(button().disabled, 'language switch cannot dismiss unknown acceptance')
  expect(!panel().querySelector('input[type="checkbox"]').checked, 'risk must be explicitly acknowledged')
  const acknowledge = async () => {
    panel().querySelector('input[type="checkbox"]').click()
    await until(() => !button().disabled, 'risk acknowledgement')
  }
  const unresolvedAndLocked = () => {
    expect(!!panel().querySelector('.submit-uncertain'), 'old unknown delivery must remain visible')
    expect(!panel().querySelector('input[type="checkbox"]').checked, 'each retry must consume acknowledgement')
    expect(button().disabled, 'another attempt needs fresh acknowledgement')
  }
  await write('int main() { return 0;')
  await acknowledge()
  button().click()
  await until(() => phase() === 'blocked', 'acknowledged retry blocked by missing token')
  unresolvedAndLocked()
  await select('python3')
  await write('def f():\n  """  doc text\n   extra space\n  """\n  return 1\n')
  await acknowledge()
  button().click()
  await until(() => phase() === 'error', 'acknowledged retry fails preservation guard')
  unresolvedAndLocked()
  await write('print(44)\n')
  await acknowledge()
  button().click()
  await until(() => phase() === 'accepted', 'new manually acknowledged request accepted')
  unresolvedAndLocked()
  expect(panel().textContent.includes('Thông tin tiếp nhận bên trên chỉ áp dụng cho lượt nộp mới; kết quả lượt gửi trước vẫn chưa xác định.'), 'new 202 cannot resolve old delivery')
  return { validCases, missingTokenBlocked: true, syntaxErrorBlocked: true, formatterFailureBlocked: true,
    editorSourcePreserved: true, editorMarkersPreserved: true, uncertainDeliveryLocked: true,
    uncertaintySurvivesBlockedRetry: true, uncertaintySurvivesFormatterFailure: true, new202DoesNotResolveOldDelivery: true }
}
