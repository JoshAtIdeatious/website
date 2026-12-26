'use client'
// Choose a region by name, or by anywhere on it: a town, a track, a peak.
import Image from 'next/image'
import Link from 'next/link'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import type { MapItem } from '../lib/catalogue.ts'
import { findRegions, type Findable } from '../lib/search.ts'

export type Listed = Findable & Pick<MapItem, 'region' | 'slug' | 'blurb' | 'image'>
type Props<M> = { maps: M[]; chosen?: M; onChoose: (m: M) => void; onOpen?: (box: HTMLElement) => void; placeholder?: string; className?: string }

/** With nothing chosen yet, the box starts empty and Enter does nothing until something is typed or picked. */
export function RegionSearch<M extends Listed>({ maps, chosen, onChoose, onOpen, placeholder = 'Search a town, trail or peak', className = '' }: Props<M>) {
  const [typed, setTyped] = useState<string | null>(null)       // null while the list is shut
  const [on, setOn] = useState(0)
  const id = useId(), box = useRef<HTMLDivElement>(null), list = useRef<HTMLUListElement>(null)
  const open = typed !== null, found = open ? findRegions(maps, typed) : []

  function show() { if (!open) { setTyped(''); setOn(chosen ? maps.indexOf(chosen) : -1); onOpen?.(box.current!) } }
  function choose(m: M) { onChoose(m); setTyped(null) }
  function go(n: number) {
    const next = (n + found.length) % found.length
    setOn(next)
    list.current?.children[next]?.scrollIntoView({ block: 'nearest' })
  }
  function key(e: KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) show()
      else if (found.length) go(e.key === 'ArrowDown' ? on + 1 : Math.max(on, 0) - 1)
    } else if (e.key === 'Enter' && open) {
      e.preventDefault()
      if (found[on]) choose(found[on].map)
    } else if (e.key === 'Escape' && open) { e.preventDefault(); setTyped(null) }
  }

  return (
    <div ref={box} className={`find ${className}`} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setTyped(null) }}>
      <label htmlFor={`${id}in`}>Region</label>
      <div className="find__box">
        {chosen && <span className="find__pic"><Image src={chosen.image} alt="" fill sizes="60px" /></span>}
        <input id={`${id}in`} type="text" role="combobox" aria-expanded={open} aria-controls={`${id}list`} aria-autocomplete="list" aria-activedescendant={open && found[on] ? `${id}${on}` : undefined}
          autoComplete="off" autoCorrect="off" spellCheck={false} enterKeyHint="search" placeholder={placeholder}
          value={typed ?? chosen?.title ?? ''} onFocus={show} onClick={show} onKeyDown={key} onChange={e => { setTyped(e.target.value); setOn(e.target.value.trim() || chosen ? 0 : -1) }} />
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
          <Link href="/design">Design your own map</Link>
          <Link href={`/request?place=${encodeURIComponent(typed.trim())}`}>Request a custom map</Link>
        </div>
      )}
    </div>
  )
}
