import { useEffect, useId, useRef, useState } from 'react'
import type { Tag } from '../features/studio/types.ts'

interface TagMultiSelectProps {
  label: string
  options: readonly Tag[]
  selected: readonly string[]
  onChange: (slugs: string[]) => void
  disabled?: boolean
  maxSelections?: number
}

/** Controlled slugs; native checkboxes retain standard Tab/Space interaction. */
export default function TagMultiSelect({ label, options, selected, onChange, disabled = false, maxSelections }: TagMultiSelectProps) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const values = [...new Set(selected)]
  const uniqueOptions = [...new Map(options.map((tag) => [tag.slug, tag])).values()]
  const visible = uniqueOptions.filter((tag) => `${tag.name}\n${tag.slug}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
  const expanded = open && !disabled
  const atLimit = maxSelections !== undefined && values.length >= maxSelections

  function close() { setOpen(false); setSearch('') }

  useEffect(() => {
    if (!expanded) return
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !root.current?.contains(event.target)) {
        setOpen(false)
        setSearch('')
      }
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [expanded])

  return <div className="tag-multi-select" ref={root}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) close() }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && expanded) { event.preventDefault(); close(); trigger.current?.focus() }
    }}>
    <button ref={trigger} type="button" className="secondary-button tag-multi-trigger" disabled={disabled}
      aria-expanded={expanded} aria-controls={`${id}-options`}
      onClick={() => { if (open) close(); else { setSearch(''); setOpen(true) } }}>
      {label} · Đã chọn {values.length}
    </button>
    {values.length > 0 && <ul className="tag-multi-chips" aria-label="Nhãn đã chọn">
      {values.map((slug) => {
        const name = uniqueOptions.find((tag) => tag.slug === slug)?.name ?? slug
        return <li key={slug}><span>{name}</span><button type="button" disabled={disabled}
          aria-label={`Bỏ nhãn ${name}`} onClick={() => onChange(values.filter((value) => value !== slug))}>×</button></li>
      })}
    </ul>}
    {expanded && <div id={`${id}-options`} className="tag-multi-dropdown">
      <label htmlFor={`${id}-search`}>Tìm nhãn theo tên hoặc slug</label>
      <input id={`${id}-search`} type="search" value={search} onChange={(event) => setSearch(event.target.value)} />
      {maxSelections !== undefined && <p className="tag-multi-help">Chọn tối đa {maxSelections} nhãn.</p>}
      {visible.length === 0 && <p role="status">{options.length ? 'Không tìm thấy nhãn phù hợp.' : 'Danh mục nhãn đang trống.'}</p>}
      <div className="tag-multi-options">
        {visible.map((tag) => <label key={tag.slug}>
          <input type="checkbox" checked={values.includes(tag.slug)} disabled={atLimit && !values.includes(tag.slug)}
            onChange={(event) => onChange(event.target.checked ? [...new Set([...values, tag.slug])] : values.filter((slug) => slug !== tag.slug))} />
          <span>{tag.name}<small>{tag.slug}</small></span>
        </label>)}
      </div>
      <button type="button" className="text-button" onClick={() => { close(); trigger.current?.focus() }}>Đóng danh mục nhãn</button>
    </div>}
  </div>
}
