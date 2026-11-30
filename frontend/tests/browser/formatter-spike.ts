import { createClientFormatter } from '../../src/features/workspace/formatter/client-formatter.ts'
import { runFormatterCases } from './formatter-cases.ts'

const formatter = createClientFormatter()
const button = document.querySelector<HTMLButtonElement>('#run')!
const result = document.querySelector<HTMLElement>('#result')!
button.addEventListener('click', async () => {
  button.disabled = true
  result.dataset.state = 'running'
  try {
    const report = await runFormatterCases(formatter)
    result.textContent = JSON.stringify(report, null, 2)
    result.dataset.state = 'passed'
  } catch (error) {
    result.textContent = error instanceof Error ? error.message : 'Formatter failed'
    result.dataset.state = 'failed'
  } finally { button.disabled = false }
})
window.addEventListener('pagehide', () => formatter.dispose(), { once: true })
