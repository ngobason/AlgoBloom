import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { useState } from 'react'
import { JSDOM } from 'jsdom'
import TagMultiSelect from '../src/components/TagMultiSelect.tsx'
import type { Tag } from '../src/features/studio/types.ts'

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' })
for (const [name, value] of Object.entries({ window: dom.window, document: dom.window.document,
  navigator: dom.window.navigator, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}
const { render, screen, fireEvent, cleanup } = await import('@testing-library/react')
afterEach(cleanup)

const options: Tag[] = [
  { id: '22222222-2222-4222-8222-222222222201', slug: 'dp', name: 'Dynamic Programming', category: 'ALGORITHM' },
  { id: '22222222-2222-4222-8222-222222222202', slug: 'binary-search', name: 'Binary Search', category: 'ALGORITHM' },
  { id: '22222222-2222-4222-8222-222222222203', slug: 'graphs', name: 'Graphs', category: 'ALGORITHM' },
]

function Control({ initial = [], maximum, disabled = false, tags = options }: {
  initial?: string[]; maximum?: number; disabled?: boolean; tags?: Tag[]
}) {
  const [selected, setSelected] = useState(initial)
  return <TagMultiSelect label="Nhãn thuật toán" options={tags} selected={selected} onChange={setSelected}
    maxSelections={maximum} disabled={disabled} />
}
function open() { fireEvent.click(screen.getByRole('button', { name: /Nhãn thuật toán/ })) }
function search(text: string) { fireEvent.change(screen.getByLabelText('Tìm nhãn theo tên hoặc slug'), { target: { value: text } }) }

test('Tag dropdown opens/closes and searches case-insensitively by name and slug', () => {
  render(<Control />)
  const button = screen.getByRole('button', { name: /Nhãn thuật toán/ })
  assert.equal(button.getAttribute('aria-expanded'), 'false')
  open()
  assert.equal(button.getAttribute('aria-expanded'), 'true')
  assert.ok(document.getElementById(button.getAttribute('aria-controls')!))
  search('DYNAMIC')
  assert.equal(screen.getAllByRole('checkbox').length, 1)
  assert.ok(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  search('BINARY-SEARCH')
  assert.ok(screen.getByRole('checkbox', { name: /Binary Search/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Đóng danh mục nhãn' }))
  assert.equal(screen.queryByRole('searchbox'), null)
  open()
  assert.equal((screen.getByRole('searchbox') as HTMLInputElement).value, '')
  assert.equal(screen.getAllByRole('checkbox').length, 3)
})

test('Tag selection survives search changes, supports multiple slugs and removable chips', () => {
  render(<Control />)
  open()
  fireEvent.click(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  search('binary')
  fireEvent.click(screen.getByRole('checkbox', { name: /Binary Search/ }))
  assert.ok(screen.getByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }))
  assert.ok(screen.getByRole('button', { name: 'Bỏ nhãn Binary Search' }))
  search('dp')
  assert.equal((screen.getByRole('checkbox') as HTMLInputElement).checked, true)
  fireEvent.click(screen.getByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }))
  assert.equal((screen.getByRole('checkbox') as HTMLInputElement).checked, false)
  assert.ok(screen.getByRole('button', { name: /Đã chọn 1/ }))
  search('binary')
  fireEvent.click(screen.getByRole('checkbox'))
  assert.equal(screen.queryByRole('list', { name: 'Nhãn đã chọn' }), null)
})

test('Tag duplicate values/options render once and deselect safely', () => {
  render(<Control initial={['dp', 'dp']} tags={[...options, options[0]]} />)
  assert.equal(screen.getAllByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }).length, 1)
  open()
  assert.equal(screen.getAllByRole('checkbox').length, 3)
  fireEvent.click(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  assert.ok(screen.getByRole('button', { name: /Đã chọn 0/ }))
})

test('Tag configurable selection limit disables only unselected options', () => {
  render(<Control maximum={2} />)
  open()
  fireEvent.click(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: /Binary Search/ }))
  assert.equal((screen.getByRole('checkbox', { name: /Graphs/ }) as HTMLInputElement).disabled, true)
  assert.equal((screen.getByRole('checkbox', { name: /Dynamic Programming/ }) as HTMLInputElement).disabled, false)
  fireEvent.click(screen.getByRole('checkbox', { name: /Dynamic Programming/ }))
  assert.equal((screen.getByRole('checkbox', { name: /Graphs/ }) as HTMLInputElement).disabled, false)
})

test('Tag default has no Studio selection limit', () => {
  const more = [...options, ...Array.from({ length: 4 }, (_, index) => ({ ...options[0], slug: `extra-${index}`, name: `Extra ${index}` }))]
  render(<Control tags={more} />)
  open()
  for (const checkbox of screen.getAllByRole('checkbox')) fireEvent.click(checkbox)
  assert.ok(screen.getByRole('button', { name: /Đã chọn 7/ }))
})

test('Tag dropdown reports empty catalog and unmatched search', () => {
  const view = render(<Control tags={[]} />)
  open()
  assert.ok(screen.getByText('Danh mục nhãn đang trống.'))
  view.unmount()
  render(<Control />)
  open()
  search('unmatched')
  assert.ok(screen.getByRole('status', { name: '' }))
  assert.ok(screen.getByText('Không tìm thấy nhãn phù hợp.'))
  assert.equal(screen.queryByRole('checkbox'), null)
})

test('Tag disabled state prevents opening and chip removal', () => {
  render(<Control initial={['dp']} disabled />)
  open()
  assert.equal(screen.queryByRole('searchbox'), null)
  assert.equal((screen.getByRole('button', { name: /Nhãn thuật toán/ }) as HTMLButtonElement).disabled, true)
  const remove = screen.getByRole('button', { name: 'Bỏ nhãn Dynamic Programming' }) as HTMLButtonElement
  assert.equal(remove.disabled, true)
  fireEvent.click(remove)
  assert.ok(screen.getByRole('button', { name: /Đã chọn 1/ }))
})

test('Tag Escape closes from native controls, restores trigger focus and clears search', () => {
  render(<Control />)
  open()
  const searchbox = screen.getByRole('searchbox')
  searchbox.focus()
  search('dp')
  fireEvent.keyDown(searchbox, { key: 'Escape' })
  assert.equal(screen.queryByRole('searchbox'), null)
  assert.equal(document.activeElement, screen.getByRole('button', { name: /Nhãn thuật toán/ }))
  open()
  const checkbox = screen.getByRole('checkbox', { name: /Dynamic Programming/ })
  assert.equal(checkbox.tagName, 'INPUT')
  assert.equal(checkbox.getAttribute('type'), 'checkbox')
  checkbox.focus()
  fireEvent.keyDown(checkbox, { key: 'Escape' })
  assert.equal(screen.queryByRole('checkbox'), null)
})

test('Tag dropdown closes when focus or pointer leaves the component', () => {
  render(<><Control /><button type="button">Bên ngoài</button></>)
  open()
  fireEvent.blur(screen.getByRole('searchbox'), { relatedTarget: screen.getByRole('button', { name: 'Bên ngoài' }) })
  assert.equal(screen.queryByRole('searchbox'), null)
  open()
  fireEvent.pointerDown(document.body)
  assert.equal(screen.queryByRole('searchbox'), null)
})
