'use client'
// Size, then material, with a live picture of each. It knows nothing about regions or
// checkout: give it a map and prices, and it says what was chosen. The map builder can use it too.
import { useState, type ReactNode } from 'react'
import { MATERIALS, sizeCm, type Material, type Price, type Size } from '../../lib/products.ts'
import { ROOMS } from '../../lib/rooms.ts'
import type { Art } from './draw.ts'
import { Preview } from './preview.tsx'

export type Choice = { size: Size; material: Material }
type Props = { art: Art; prices: Omit<Price, 'confirmed'>[]; choice: Choice; onChoose: (c: Choice) => void; whole: ReactNode; before: ReactNode; children: ReactNode }
const dollars = (cents: number) => `$${(cents / 100).toLocaleString('en-NZ', { minimumFractionDigits: cents % 100 ? 2 : 0 })}`

export function Picker({ art, prices, choice, onChoose, whole, before, children }: Props) {
  const { size, material } = choice
  const [room, setRoom] = useState(ROOMS[0]), [view, setView] = useState<'room' | 'close' | 'whole'>('room')
  const sizes = [...new Set(prices.map(p => p.size))], materials = (Object.keys(MATERIALS) as Material[]).filter(m => prices.some(p => p.material === m))
  const price = (s: Size, m: Material) => prices.find(p => p.size === s && p.material === m)?.cents
  const cm = (s: Size) => sizeCm(s, art.orientation).map(v => Math.round(v)).join(' × ') + ' cm'

  function pickSize(s: Size) {
    onChoose({ size: s, material: price(s, material) === undefined ? materials.find(m => price(s, m) !== undefined)! : material })
    setView('room')
  }
  function pickMaterial(m: Material) { onChoose({ size, material: m }); setView('close') }

  const views = [
    ...ROOMS.map(r => ({ key: r.slug, name: r.name, on: view === 'room' && r === room, go: () => { setRoom(r); setView('room') }, pic: <Preview art={art} size={size} material={material} room={r} width={200} quiet /> })),
    { key: 'close', name: 'Up close', on: view === 'close', go: () => setView('close'), pic: <Preview art={art} size={size} material={material} width={240} quiet /> },
    { key: 'whole', name: 'Whole map', on: view === 'whole', go: () => setView('whole'), pic: whole },
  ]

  return (
    <div className="shop">
      <div className="choose choose--map">{before}</div>

      <section className="stage" aria-label="Preview">
        <div className={`stage__view stage__view--${view}`}>
          {/* The room stays mounted, so changing size swaps the map without a flash. */}
          <div hidden={view !== 'room'}><Preview art={art} size={size} material={material} room={room} width={1500} measured /></div>
          {view === 'close' && <Preview art={art} size={size} material={material} width={1600} />}
          {view === 'whole' && whole}
        </div>
        <div className="views" role="group" aria-label="See it another way">
          {views.map(v => <button key={v.key} type="button" aria-pressed={v.on} aria-label={v.name} title={v.name} onClick={v.go}>{v.pic}</button>)}
        </div>
        <p className="stage__note">
          {view === 'room' && `A real room, with the ${size} drawn to scale. Accurate to about 5%.`}
          {view === 'close' && MATERIALS[material].about}
          {view === 'whole' && 'The whole sheet, edge to edge.'}
        </p>
      </section>

      <div className="choose choose--make">
        <fieldset className="sizes">
          <legend>Size</legend>
          {sizes.map(s => (
            <label key={s}>
              <input type="radio" name="size" checked={s === size} onChange={() => pickSize(s)} />
              <span><b>{s}</b> {cm(s)}</span>
            </label>
          ))}
        </fieldset>

        <fieldset className="materials">
          <legend>Material</legend>
          {materials.map(m => {
            const cents = price(size, m)
            return (
              <label key={m}>
                <input type="radio" name="material" checked={m === material} disabled={cents === undefined} onChange={() => pickMaterial(m)} onClick={() => setView('close')} />
                <span className="materials__card">
                  <span className="materials__pic"><Preview art={art} size={size} material={m} width={360} quiet /></span>
                  <b>{MATERIALS[m].name}</b>
                  <span className="materials__line">{MATERIALS[m].line}</span>
                  <span className="materials__price">{cents === undefined ? `Not made in ${size}` : dollars(cents)}</span>
                </span>
              </label>
            )
          })}
        </fieldset>

        <p className="buy__what" aria-live="polite">{art.title}, {size} {MATERIALS[material].order}, {cm(size)}{material === 'framed' ? ' plus the frame' : ''}</p>
        {children}
      </div>
    </div>
  )
}
export { dollars }
