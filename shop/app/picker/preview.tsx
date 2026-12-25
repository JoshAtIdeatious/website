'use client'
// One live picture: a map hanging in a room at true size, or close up in its material.
import { useEffect, useRef, useState } from 'react'
import { rulers } from '../../lib/pictures.ts'
import { MATERIALS, SIZES, sizeCm, type Material, type Size } from '../../lib/products.ts'
import type { Room } from '../../lib/rooms.ts'
import { drawCloseUp, drawRoom, type Art } from './draw.ts'

type Props = { art: Art; size: Size; material: Material; room?: Room; width: number; measured?: boolean; quiet?: boolean }

export function Preview({ art, size, material, room, width, measured, quiet }: Props) {
  const canvas = useRef<HTMLCanvasElement>(null), [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading')
  const cm = sizeCm(size, art.orientation)
  const { sheet, corner, orientation } = art, [w, h] = cm

  useEffect(() => {
    let live = true
    const c = canvas.current!, mine = { title: '', sheet, corner, orientation }, current = () => live
    const job = room ? drawRoom(c, mine, room, [w, h], material, width, current) : drawCloseUp(c, mine, SIZES[size].long, material, width, current)
    setState(s => (s === 'failed' ? 'loading' : s))
    job.then(() => live && setState('ready'), e => { console.error('preview', e); if (live) setState('failed') })
    return () => { live = false }
  }, [sheet, corner, orientation, room, w, h, size, material, width])

  const what = `${art.title}, ${size} ${MATERIALS[material].order}`
  return (
    <span className="preview" data-state={state}>
      <canvas ref={canvas} role={quiet ? undefined : 'img'} aria-hidden={quiet} aria-label={quiet ? undefined : room ? `${what}, on the wall at true size: ${room.name.toLowerCase()}` : `${what}, close up`} />
      {room && measured && state === 'ready' && <Rulers room={room} cm={cm} shape={canvas.current!} />}
      {state === 'loading' && !quiet && <span className="preview__wait" role="status">Hanging your map…</span>}
      {state === 'failed' && !quiet && <span className="preview__wait" role="status">This picture didn’t load. The map itself is fine.</span>}
    </span>
  )
}

function Rulers({ room, cm, shape: { width: W, height: H } }: { room: Room; cm: [number, number]; shape: { width: number; height: number } }) {
  const { across, down } = rulers(room, W, cm)
  return (
    <svg className="rulers" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      {[across, down].map(([[x1, y1], [x2, y2]], i) => {
        const long = Math.hypot(x2 - x1, y2 - y1), nx = (-(y2 - y1) / long) * 13, ny = ((x2 - x1) / long) * 13, mx = (x1 + x2) / 2, my = (y1 + y2) / 2
        const angle = i ? 0 : (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI
        return (
          <g key={i}>
            <path d={`M${x1 - nx} ${y1 - ny}L${x1 + nx} ${y1 + ny}M${x1} ${y1}L${x2} ${y2}M${x2 - nx} ${y2 - ny}L${x2 + nx} ${y2 + ny}`} />
            <g transform={`translate(${mx} ${my}) rotate(${angle})`}><g className="rulers__label"><rect x="-68" y="-25" width="136" height="50" rx="25" /><text textAnchor="middle" y="12">{Math.round(cm[i])} cm</text></g></g>
          </g>
        )
      })}
    </svg>
  )
}
