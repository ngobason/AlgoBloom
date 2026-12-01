import type { createClientFormatter } from '../../src/features/workspace/formatter/client-formatter.ts'
import type { Language } from '../../src/features/workspace/types.ts'

export const formatterFixtures = [
  { language: 'cpp17', source: '#include "z.h"\r\n#include "a.h"\r\n// keep:  two spaces\r\nint main(){const char*s="😀 a  b\\n"; const char*r=R"(line  one\n  line two)";if(true){return 0;}return 1;}',
    preserved: ['#include "z.h"', '#include "a.h"', '// keep:  two spaces', '"😀 a  b\\n"', 'R"(line  one\n  line two)"'], indent: '    const char *s' },
  { language: 'cpp20', source: '// concept\ntemplate<typename T> concept Addable=requires(T a){a+a;};\nint main(){return 0;}',
    preserved: ['// concept', 'concept Addable', 'requires'], indent: 'int main()' },
  { language: 'python3', source: '# keep:  two spaces\ndef f(x):\n  if x:\n    return \'😀 a  b\\n\' # trailing comment\n  return 0\n',
    preserved: ['# keep:  two spaces', "'😀 a  b\\n'", '# trailing comment'], indent: '        return' },
  { language: 'python3', source: 'def f():\r\n  text = """line  one\n  line two"""\r\n  return text\r\n',
    preserved: ['"""line  one\n  line two"""'], indent: '    return text' },
] satisfies { language: Language; source: string; preserved: string[]; indent: string }[]

function check(value: boolean, message: string): asserts value {
  if (!value) throw new Error(message)
}

export async function runFormatterCases(formatter: ReturnType<typeof createClientFormatter>) {
  const results = []
  for (const fixture of formatterFixtures) {
    const start = performance.now()
    const output = await formatter.format({ language: fixture.language, sourceCode: fixture.source })
    const elapsedMs = performance.now() - start
    check(output !== fixture.source, `${fixture.language}: fixture was not formatted`)
    for (const token of fixture.preserved) check(output.includes(token), `Lost literal/comment: ${token}`)
    check(output.includes(fixture.indent), `${fixture.language}: indentation`)
    check(await formatter.format({ language: fixture.language, sourceCode: output }) === output, 'Formatting must be idempotent')
    if (fixture.language === 'cpp17') check(output.indexOf('"z.h"') < output.indexOf('"a.h"'), 'Include order changed')
    results.push({ language: fixture.language, before: fixture.source, after: output, elapsedMs })
  }
  for (const sourceCode of ['def f(:\n pass', 'if True:\n print(1)\n  print(2)\n']) {
    let failed = false
    try { await formatter.format({ language: 'python3', sourceCode }) } catch { failed = true }
    check(failed, 'Invalid Python must report a Formatter failure')
  }
  // Explicitly verify clang-format's limitation, rather than interpreting a
  // returned string as evidence that the incomplete C++ passed syntax checks.
  const incompleteCpp = await formatter.format({ language: 'cpp17', sourceCode: 'int main( {' })
  check(incompleteCpp.includes('int main'), 'Expected clang-format to accept incomplete C++')
  let docstringRejected = false
  try { await formatter.format({ language: 'python3', sourceCode: 'def f():\n  """  doc text\n   extra space\n  """\n  return 1\n' }) } catch (error) {
    docstringRejected = error instanceof Error && error.message.includes('string literal or comment')
  }
  check(docstringRejected, 'Ruff docstring normalization must not silently change string contents')

  const benchmarks = []
  for (const [language, unit] of [['cpp20', 'int f(){int x=1;return x;}\n'], ['python3', 'def f():\n  x=1\n  return x\n']] as const) {
    const sourceCode = unit.repeat(Math.floor(65536 / unit.length)).padEnd(65536, ' ')
    const start = performance.now()
    const output = await formatter.format({ language, sourceCode })
    const elapsedMs = performance.now() - start
    check(output.length > 0, 'Large source did not format')
    benchmarks.push({ language, inputCharacters: sourceCode.length, outputCharacters: output.length, elapsedMs })
  }
  return { results, benchmarks, invalidPythonRejected: true, incompleteCppAccepted: true, docstringRewriteRejected: docstringRejected }
}
