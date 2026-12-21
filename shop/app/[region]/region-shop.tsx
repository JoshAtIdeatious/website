'use client'
import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { MapItem, Region, Size } from '../../lib/catalogue.ts'
import { cameFrom } from '../from-tracker.tsx'

const CM: Record<Size, [number, number]> = { A1: [84.1, 59.4], A0: [118.9, 84.1] }
const VIEWS = { wall: 'On the wall', whole: 'Whole map', close: 'Up close' } as const
type View = keyof typeof VIEWS

export function RegionShop({ region, prices }: { region: Region; prices: { size: Size; cents: number }[] }) {
  const [slug, setSlug] = useState(region.maps[0].slug)
  const [size, setSize] = useState<Size>(prices[0].size)
  const [view, setView] = useState<View>('wall')
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({})
  const map = region.maps.find(m => m.slug === slug)!
  const price = prices.find(p => p.size === size)!

  useEffect(() => {
    const asked = new URLSearchParams(location.search).get('map')
    if (region.maps.some(m => m.slug === asked)) setSlug(asked!)
    const back = () => setState({})                      // coming back from Stripe with the Back button
    addEventListener('pageshow', back)
    return () => removeEventListener('pageshow', back)
  }, [region])

  function choose(next: string) {
    setSlug(next); setState({})
    const url = new URL(location.href)
    url.searchParams.set('map', next)
    history.replaceState(null, '', url)
  }

  async function buy() {
    setState({ busy: true })
    try {
      const res = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region: region.slug, map: slug, size, from: cameFrom() }) })
      const { url, error } = await res.json()
      if (url) { location.href = url; return }
      setState({ error })
    } catch { setState({ error: 'You seem to be offline. Try again when you’re back.' }) }
  }

  return (
    <div className="shop">
      <section className="stage" aria-label="Preview">
        <div className={`stage__view stage__view--${view}`}>
          {view === 'wall' && <Wall map={map} size={size} />}
          {view === 'whole' && <Image key={map.slug} src={map.image} alt={`${map.title}, the whole sheet`} fill sizes="(max-width: 900px) 100vw, 58vw" />}
          {view === 'close' && <Image key={map.slug} src={map.detail} alt={`A piece of ${map.title}, up close`} fill sizes="(max-width: 900px) 100vw, 58vw" />}
        </div>
        <div className="tabs" role="group" aria-label="How to look at it">
          {(Object.keys(VIEWS) as View[]).map(v => <button key={v} type="button" aria-pressed={v === view} onClick={() => setView(v)}>{VIEWS[v]}</button>)}
        </div>
        <p className="stage__note">
          {view === 'wall' && `Drawn to scale: ${size} is ${dims(map, size)}.`}
          {view === 'whole' && `Scale 1:${map.scale.toLocaleString('en-NZ')} at A1.`}
          {view === 'close' && 'A 16 cm wide piece of the A1 print. You might even spot your house (no promises).'}
        </p>
      </section>

      <section className="choose">
        <h1>{region.name} trail maps</h1>
        <p className="lede">{region.intro}</p>

        <fieldset className="maps">
          <legend>Choose a map</legend>
          {region.maps.map(m => (
            <label key={m.slug}>
              <input type="radio" name="map" value={m.slug} checked={m.slug === slug} onChange={() => choose(m.slug)} />
              <span className="maps__pic"><Image src={m.image} alt="" fill sizes="200px" /></span>
              <span className="maps__name">{m.title}</span>
            </label>
          ))}
        </fieldset>

        <p className="blurb" aria-live="polite">{map.blurb}</p>

        <fieldset className="sizes">
          <legend>Size</legend>
          {prices.map(p => (
            <label key={p.size}>
              <input type="radio" name="size" checked={p.size === size} onChange={() => setSize(p.size)} />
              <span><b>{p.size}</b> {dims(map, p.size)}</span>
            </label>
          ))}
        </fieldset>

        <div className="buy">
          <p className="buy__price"><b>${price.cents / 100}</b> delivered anywhere in NZ</p>
          <button type="button" className="button" onClick={buy} disabled={state.busy}>{state.busy ? 'Opening payment…' : 'Buy this map'}</button>
        </div>
        {state.error && <p className="error" role="alert">{state.error}</p>}
        <p className="small">Printed to order. Pay by card through Stripe, no account needed. Frame not included.</p>

        <aside className="custom">
          <h2>Not quite your spot?</h2>
          <p>We’ll make one centred on your place, your ride or your hut.</p>
          <Link href={`/request?place=${encodeURIComponent(region.name)}`}>Request a custom map</Link>
        </aside>
      </section>
    </div>
  )
}

function dims(map: MapItem, size: Size) {
  const [long, short] = CM[size]
  return map.orientation === 'portrait' ? `${short} × ${long} cm` : `${long} × ${short} cm`
}

// A wall 190 cm wide and 195 cm high. Everything on it is placed in real centimetres.
function Wall({ map, size }: { map: MapItem; size: Size }) {
  const [long, short] = CM[size]
  const [w, h] = map.orientation === 'portrait' ? [short, long] : [long, short]
  return (
    <div className="wall">
      <svg viewBox="0 0 190 195" aria-hidden="true">
        <rect width="190" height="195" className="wall__paint" />
        <rect y="180" width="190" height="15" className="wall__floor" />
        <rect y="176" width="190" height="4" className="wall__skirting" />
        <g className="wall__bench"><rect x="28" y="146" width="134" height="5" rx="1" /><rect x="36" y="151" width="5" height="37" /><rect x="149" y="151" width="5" height="37" /></g>
        <g className="wall__boots">
          <path d="M126 146v-18h9l1 8c4 2 10 2 11 6v4Z" /><path d="M109 146v-18h9l1 8c4 2 10 2 11 6v4Z" />
        </g>
        <path className="wall__laces" d="M113 131.500h5M113 134.500h5M130 131.500h5M130 134.500h5" />
      </svg>
      <div className="wall__print" style={{ width: `${w / 1.9}%`, height: `${h / 1.95}%`, left: `${50 - w / 3.8}%`, top: `${(63 - h / 2) / 1.95}%` }}>
        <Image key={map.slug} src={map.image} alt={`${map.title} hanging above a bench`} fill sizes="(max-width: 900px) 60vw, 34vw" priority />
      </div>
    </div>
  )
}
