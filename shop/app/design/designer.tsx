'use client'
// Design a map, then see it on a wall and buy it. The designing is public/map/builder.js at work on
// the Workbench; the wall, sizes and materials are the same step every shop map has.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { Price } from '../../lib/products.ts'
import { cameFrom } from '../from-tracker.tsx'
import { dollars, Picker, type Choice } from '../picker/picker.tsx'

type Pictures = { sheet: string; corner: string; whole: string; orientation: 'portrait' | 'landscape' }
type Hung = { design: object; art: Pictures; soft: boolean }
type Builder = { link: () => Promise<string>; stop: () => void }
type Props = { linzKey: string; prices: Omit<Price, 'confirmed'>[]; workbench: ReactNode; credit: ReactNode }

const script = (src: string) => new Promise<void>((done, failed) => {
  const s = Object.assign(document.createElement('script'), { src, onload: () => done(), onerror: () => failed(new Error(src)) })
  document.head.append(s)
})
// These run as they are, not through the shop's bundler: the prints are drawn with the very same files.
let loaded: Promise<{ startBuilder: (root: HTMLElement, o: { onHang: (h: Hung) => void; signal: AbortSignal }) => Promise<Builder | null> }> | undefined
const load = (linzKey: string) => (loaded ??= (async () => {
  Object.assign(globalThis, { TM_CONFIG: { linzKey } })
  await Promise.all([script('/map/vendor/maplibre-gl.js'), script('/map/vendor/pmtiles.js')])
  const at = '/map/builder.js'
  return import(/* webpackIgnore: true */ /* turbopackIgnore: true */ at)
})())

export function Designer({ linzKey, prices, workbench, credit }: Props) {
  const root = useRef<HTMLDivElement>(null), builder = useRef<Builder | null>(null)
  const [hung, setHung] = useState<Hung | null>(null), [broken, setBroken] = useState(false)
  const [choice, setChoice] = useState<Choice>(() => { const { size, material } = prices.find(p => p.size === 'A1') ?? prices[0]; return { size, material } })
  const [state, setState] = useState<{ busy?: boolean; error?: string; said?: string }>({})
  const price = prices.find(p => p.size === choice.size && p.material === choice.material)!

  useEffect(() => {
    const leaving = new AbortController(), asked = new URLSearchParams(location.search)
    const found = prices.find(p => p.size === asked.get('size') && p.material === asked.get('material'))
    if (found) setChoice({ size: found.size, material: found.material })
    const onHang = (h: Hung) => { setHung(h); setState({}); scrollTo(0, 0) }
    load(linzKey).then(m => leaving.signal.aborted ? null : m.startBuilder(root.current!, { onHang, signal: leaving.signal }))
      .then(b => { if (leaving.signal.aborted) b?.stop(); else builder.current = b; Object.assign(globalThis, { __builder: b }) })
      .catch(e => { console.error(e); loaded = undefined; setBroken(true) })
    const back = () => setState({})                      // coming back from Stripe with the Back button
    addEventListener('pageshow', back)
    return () => { leaving.abort(); removeEventListener('pageshow', back); builder.current?.stop(); builder.current = null }
  }, [linzKey, prices])

  // A picture stays until the next one replaces it.
  useEffect(() => () => { if (hung) for (const u of [hung.art.sheet, hung.art.corner, hung.art.whole]) URL.revokeObjectURL(u) }, [hung])

  async function buy() {
    setState({ busy: true })
    try {
      const res = await fetch('/api/custom-checkout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ design: hung!.design, ...choice, from: cameFrom() }) })
      const { url, error } = await res.json()
      if (url) { location.href = url; return }
      setState({ error })
    } catch { setState({ error: 'No connection. Your design is saved. Try again when you’re online.' }) }
  }
  async function share() {
    try { await navigator.clipboard.writeText(await builder.current!.link()); setState({ said: 'Link copied.' }) }
    catch { setState({ said: 'The link couldn’t be copied.' }) }
  }

  return (
    <>
      <div className="maker" ref={root} hidden={hung !== null}>{workbench}</div>
      {broken && <p className="maker__broken error" role="alert">The map builder didn’t load. Check your connection and reload the page.</p>}
      {hung && (
        <div className="hung">
          <Picker art={{ ...hung.art, title: 'Your map' }} prices={prices} choice={choice} onChoose={c => { setChoice(c); setState({}) }}
            whole={<img className="hung__whole" src={hung.art.whole} alt="Your map, the whole sheet" />}
            before={<>
              <button type="button" className="hung__back" onClick={() => setHung(null)}>Edit design</button>
              <h1>Preview and order</h1>
              <p className="lede">Choose a size and material.</p>
              {hung.soft && <p className="hung__soft">The satellite photo you chose will look soft in print at this zoom. For a sharper map, go back and choose an aerial photo or zoom out.</p>}
            </>}>
            <div className="buy">
              <p className="buy__price"><b>{dollars(price.cents)}</b> delivered anywhere in NZ</p>
              <button type="button" className="button" onClick={buy} disabled={state.busy}>{state.busy ? 'Opening payment…' : 'Buy this map'}</button>
            </div>
            {state.error && <p className="error" role="alert">{state.error}</p>}
            <p className="small">Made to order by Ideatious. Pay by card through Stripe, no account needed.</p>
            <div className="hung__share">
              <button type="button" className="button button--quiet" onClick={share}>Copy a link to this design</button>
              <p className="small" role="status">{state.said}</p>
            </div>
          </Picker>
          {credit}
        </div>
      )}
    </>
  )
}
