'use client'
import Image from 'next/image'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import type { Look, MapItem, Region } from '../../lib/catalogue.ts'
import { closest, inLook, SEASONS, STYLES } from '../../lib/looks.ts'
import type { Price } from '../../lib/products.ts'
import { cameFrom } from '../from-tracker.tsx'
import { dollars, Picker, type Choice } from '../picker/picker.tsx'
import { RegionSearch } from '../region-search.tsx'

export function RegionShop({ region, elsewhere, names, prices }: { region: Region; elsewhere: MapItem[]; names: Record<string, string>; prices: Omit<Price, 'confirmed'>[] }) {
  const maps = [...region.maps, ...elsewhere]
  const [at, setAt] = useState(0), [look, setLook] = useState<Look>(maps[0].looks[0])
  const [choice, setChoice] = useState<Choice>(() => {
    const { size, material } = prices.find(p => p.size === 'A1') ?? prices[0]
    return { size, material }
  })
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({})
  // The whole list follows the style and season, so its pictures match what's on the wall.
  const drawn = maps.map(m => inLook(m, closest(m, look.style, look.season))), map = drawn[at], name = names[map.region]   // the list reaches other regions' maps too
  const price = prices.find(p => p.size === choice.size && p.material === choice.material)!
  const styles = [...new Set(map.looks.map(l => l.style))], seasons = [...new Set(map.looks.filter(l => l.style === map.style).map(l => l.season))]

  useEffect(() => {
    // A link can name the map, style, season, size and material. Stripe's back link does.
    const asked = new URLSearchParams(location.search), found = prices.find(p => p.size === asked.get('size') && p.material === (asked.get('material') ?? 'paper'))
    const name = asked.get('map') ?? '', [slug, style] = (region.moved?.[name] ?? name).split('/')
    const i = Math.max(0, region.maps.findIndex(m => m.slug === slug))
    setAt(i)
    setLook(closest(region.maps[i], asked.get('style') ?? style, asked.get('season')))
    if (found) setChoice({ size: found.size, material: found.material })
    const back = () => setState({})                      // coming back from Stripe with the Back button
    addEventListener('pageshow', back)
    return () => removeEventListener('pageshow', back)
  }, [region, prices])

  function draw(m: MapItem, style: string, season: string) {
    const l = closest(m, style, season)
    setAt(maps.findIndex(o => o.region === m.region && o.slug === m.slug)); setLook(l)
    remember({ map: m.slug, style: l.style, season: l.season }, m.region)
  }
  function remember(o: Record<string, string>, on = map.region) {
    setState({})
    const url = new URL(location.href)
    url.pathname = `/${on}`
    for (const [k, v] of Object.entries(o)) url.searchParams.set(k, v)
    history.replaceState(null, '', url)
  }

  async function buy() {
    setState({ busy: true })
    try {
      const res = await fetch('/api/checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ region: map.region, map: map.slug, style: map.style, season: map.season, ...choice, from: cameFrom() }) })
      const { url, error } = await res.json()
      if (url) { location.href = url; return }
      setState({ error })
    } catch { setState({ error: 'Couldn’t connect. Check your internet connection and try again.' }) }
  }

  const before = <>
    <h1>{name} trail maps</h1>
    <p className="lede">{region.intro}</p>
    <RegionSearch maps={drawn} chosen={map} onChoose={m => draw(m, map.style, map.season)} />
    <p className="blurb" aria-live="polite">{map.blurb}</p>
  </>
  const picture = (style: string, season: string) => <span className="looks__pic"><Image src={closest(map, style, season).image} alt="" fill sizes="(max-width: 900px) 50vw, 20vw" /></span>
  const options = <>
    <fieldset className="looks">
      <legend>Style</legend>
      {styles.map(s => (
        <label key={s}>
          <input type="radio" name="style" checked={s === map.style} onChange={() => draw(map, s, map.season)} />
          <span className="looks__card">{picture(s, map.season)}<b>{STYLES[s].name}</b><span className="looks__line">{STYLES[s].line}</span></span>
        </label>
      ))}
    </fieldset>
    {seasons.length > 1 && (
      <fieldset className="looks">
        <legend>Season</legend>
        {seasons.map(s => (
          <label key={s}>
            <input type="radio" name="season" checked={s === map.season} onChange={() => draw(map, map.style, s)} />
            <span className="looks__card">{picture(map.style, s)}<b>{SEASONS[s].name}</b>{SEASONS[s].line[map.style] && <span className="looks__line">{SEASONS[s].line[map.style]}</span>}</span>
          </label>
        ))}
      </fieldset>
    )}
  </>

  return (
    <Picker art={{ ...map, title: map.name }} prices={prices} choice={choice} onChoose={c => { setChoice(c); remember(c) }} before={before} options={options}
      whole={<Image key={map.image} src={map.image} alt={`${map.name}, the whole sheet`} fill sizes="(max-width: 900px) 100vw, 58vw" />}>
      <div className="buy">
        <p className="buy__price"><b>{dollars(price.cents)}</b> delivered anywhere in NZ</p>
        <button type="button" className="button" onClick={buy} disabled={state.busy}>{state.busy ? 'Opening payment…' : 'Buy this map'}</button>
      </div>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <p className="small">Made to order by Ideatious. Pay by card through Stripe, no account needed.</p>
      <aside className="custom">
        <h2>Need a different area?</h2>
        <p>We can make a map of anywhere in New Zealand.</p>
        <Link href={`/request?place=${encodeURIComponent(name)}`}>Request a custom map</Link>
      </aside>
    </Picker>
  )
}
