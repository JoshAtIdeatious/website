'use client'
import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { Region } from '../../lib/catalogue.ts'
import type { Price } from '../../lib/products.ts'
import { cameFrom } from '../from-tracker.tsx'
import { dollars, Picker, type Choice } from '../picker/picker.tsx'

export function RegionShop({ region, prices }: { region: Region; prices: Omit<Price, 'confirmed'>[] }) {
  const [slug, setSlug] = useState(region.maps[0].slug)
  const [choice, setChoice] = useState<Choice>(() => {
    const { size, material } = prices.find(p => p.size === 'A1') ?? prices[0]
    return { size, material }
  })
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({})
  const map = region.maps.find(m => m.slug === slug)!
  const price = prices.find(p => p.size === choice.size && p.material === choice.material)!

  useEffect(() => {
    // A link can name the map, size and material. Stripe's back link does.
    const asked = new URLSearchParams(location.search), found = prices.find(p => p.size === asked.get('size') && p.material === (asked.get('material') ?? 'paper'))
    if (region.maps.some(m => m.slug === asked.get('map'))) setSlug(asked.get('map')!)
    if (found) setChoice({ size: found.size, material: found.material })
    const back = () => setState({})                      // coming back from Stripe with the Back button
    addEventListener('pageshow', back)
    return () => removeEventListener('pageshow', back)
  }, [region, prices])

  function remember(o: Record<string, string>) {
    setState({})
    const url = new URL(location.href)
    for (const [k, v] of Object.entries(o)) url.searchParams.set(k, v)
    history.replaceState(null, '', url)
  }

  async function buy() {
    setState({ busy: true })
    try {
      const res = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region: region.slug, map: slug, ...choice, from: cameFrom() }) })
      const { url, error } = await res.json()
      if (url) { location.href = url; return }
      setState({ error })
    } catch { setState({ error: 'You seem to be offline. Try again when you’re back.' }) }
  }

  const before = <>
    <h1>{region.name} trail maps</h1>
    <p className="lede">{region.intro}</p>
    <fieldset className="maps">
      <legend>Map</legend>
      {region.maps.map(m => (
        <label key={m.slug}>
          <input type="radio" name="map" value={m.slug} checked={m.slug === slug} onChange={() => { setSlug(m.slug); remember({ map: m.slug }) }} />
          <span className="maps__pic"><Image src={m.image} alt="" fill sizes="200px" /></span>
          <span className="maps__name">{m.title}</span>
        </label>
      ))}
    </fieldset>
    <p className="blurb" aria-live="polite">{map.blurb}</p>
  </>

  return (
    <Picker art={map} prices={prices} choice={choice} onChoose={c => { setChoice(c); remember(c) }} before={before}
      whole={<Image key={map.slug} src={map.image} alt={`${map.title}, the whole sheet`} fill sizes="(max-width: 900px) 100vw, 58vw" />}>
      <div className="buy">
        <p className="buy__price"><b>{dollars(price.cents)}</b> delivered anywhere in NZ</p>
        <button type="button" className="button" onClick={buy} disabled={state.busy}>{state.busy ? 'Opening payment…' : 'Buy this map'}</button>
      </div>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <p className="small">Made to order by Ideatious. Pay by card through Stripe, no account needed.</p>
      <aside className="custom">
        <h2>Not quite your spot?</h2>
        <p>We’ll make one centred on your place, your ride or your hut.</p>
        <Link href={`/request?place=${encodeURIComponent(region.name)}`}>Request a custom map</Link>
      </aside>
    </Picker>
  )
}
