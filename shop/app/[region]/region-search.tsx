'use client'
// Choose a region by name, or by anywhere on it: a town, a track, a peak.
import Image from 'next/image'
import Link from 'next/link'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import type { MapItem } from '../../lib/catalogue.ts'
import { findRegions } from '../../lib/search.ts'

export function RegionSearch({ maps, chosen, onChoose }: { maps: MapItem[]; chosen: MapItem; onChoose: (m: MapItem) => void }) {
  const [typed, setTyped] = useState<string | null>(null)       // null while the list is shut
  const [on, setOn] = useState(0)
  const id = useId(), input = useRef<HTMLInputElement>(null), list = useRef<HTMLUListElement>(null)
  const open = typed !== null, found = open ? findRegions(maps, typed) : []

  function show() { if (!open) { setTyped(''); setOn(maps.indexOf(chosen)) } }
  function choose(m: MapItem) { onChoose(m); setTyped(null) }
  function go(n: number) {
    const next = (n + found.length) % found.length
    setOn(next)
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) show()
      else if (found.length) go(on + (e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Enter' && open) {
      e.preventDefault()
      if (found[on]) choose(found[on].map)
    } else if (e.key === 'Escape' && open) { e.preventDefault(); setTyped(null) }
  }

  return (
    <div className="find" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setTyped(null) }}>
      <label htmlFor={`${id}in`}>Region</label>
      <div className="find__box">
        <span className="find__pic"><Image src={chosen.image} alt="" fill sizes="60px" /></span>
        <input ref={input} id={`${id}in`} type="text" role="combobox" aria-expanded={open} aria-controls={`${id}list`} aria-autocomplete="list" aria-activedescendant={open && found[on] ? `${id}${on}` : undefined}
          autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" placeholder="Search a town, trail or peak"
          value={typed ?? chosen.title} onFocus={show} onClick={show} onKeyDown={key} onChange={e => { setTyped(e.target.value); setOn(0) }} />
        <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 5 5" /></svg>
      </div>
      {open && found.length > 0 && (
        <ul className="find__list" id={`${id}list`} role="listbox" aria-label="Regions" ref={list} onMouseDown={e => e.preventDefault()}>
          {found.map(({ map, place }, i) => (
            <li key={`${map.region}/${map.slug}`} id={`${id}${i}`} role="option" aria-selected={map === chosen} data-on={i === on || undefined} onMouseMove={() => setOn(i)} onClick={() => choose(map)}>
              <span className="find__pic"><Image src={map.image} alt="" fill sizes="60px" /></span>
              <span><b>{map.title}</b>{place ? `Shows ${place}` : map.blurb}</span>
            </li>
          ))}
        </ul>
      )}
      {open && !found.length && (
        <div className="find__list find__none" role="status" onMouseDown={e => e.preventDefault()}>
          <span>We don’t have a map of “{typed.trim()}” yet.</span>
          <Link href={`/request?place=${encodeURIComponent(typed.trim())}`}>Request a custom map</Link>
        </div>
      )}
    </div>
  )
}
