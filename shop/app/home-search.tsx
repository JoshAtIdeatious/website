'use client'
import { useRouter } from 'next/navigation'
import { useState } from 'react'
import { RegionSearch, type Listed } from './region-search.tsx'

type Place = Listed & { href: string }

/** The search on the headline card. Choosing a map opens it. */
export function HomeSearch({ maps }: { maps: Place[] }) {
  const router = useRouter()
  const [chosen, setChosen] = useState<Place>()
  // Where the list opens downwards (the same condition as in globals.css), bring the box to the top so an on-screen keyboard doesn't cover it.
  const lift = (box: HTMLElement) => { if (matchMedia('(max-width: 700px), (max-width: 900px) and (orientation: portrait), (pointer: coarse)').matches) setTimeout(() => box.scrollIntoView(), 50) }
  return <RegionSearch className="find--home" maps={maps} chosen={chosen} placeholder="Search region or trail…" onOpen={lift} onChoose={m => { setChosen(m); router.push(m.href) }} />
}
