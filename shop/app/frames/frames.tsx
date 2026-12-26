'use client'
import { useEffect, useRef, useState } from 'react'
import type { Frame } from '../../lib/catalogue.ts'
import { loadMapScript } from '../design/load.ts'

type Script = { startFrames: (root: HTMLElement, o: { maps: Frame[]; signal: AbortSignal }) => Promise<void> }

export function Frames({ linzKey, maps }: { linzKey: string; maps: Frame[] }) {
  const root = useRef<HTMLDivElement>(null), [broken, setBroken] = useState(false)
  useEffect(() => {
    const leaving = new AbortController()
    loadMapScript<Script>(linzKey, '/map/frames.js').then(m => leaving.signal.aborted ? undefined : m.startFrames(root.current!, { maps, signal: leaving.signal }))
      .catch(e => { console.error(e); setBroken(true) })
    return () => leaving.abort()
  }, [linzKey, maps])
  if (broken) return <p className="maker__broken error" role="alert">The map didn’t load. Check your connection and reload the page.</p>
  return (
    <div className="maker frames" ref={root}>
      <section className="bench" id="stage" aria-label="Map">
        <div className="sheet__map" id="map" />
        <div className="was" id="was" hidden />
        <div className="frame" id="frame" tabIndex={0} role="group" aria-label="Print frame. Arrow keys move it, plus and minus resize it.">
          <canvas id="furniture" aria-hidden="true" />
          {[[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, y]) => <i key={`${x},${y}`} data-corner={`${x},${y}`} />)}
          <b data-turn="" title="Turn" />
        </div>
        <div className="sheet__busy" id="busy" role="status"><i />Loading map</div>
        <div className="tools">
          <button type="button" id="zoom-in" aria-label="Zoom in">+</button>
          <button type="button" id="zoom-out" aria-label="Zoom out">−</button>
          <button type="button" id="fit" aria-label="Show the whole frame"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg></button>
        </div>
        <p className="attrib">Map data © <a href="https://www.linz.govt.nz/products-services/data/licensing-and-using-data/attributing-linz-data" target="_blank" rel="noopener">LINZ CC BY 4.0</a> · © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> · <a href="https://cloudless.eox.at" target="_blank" rel="noopener">Sentinel-2 cloudless 2016 by EOX</a></p>
      </section>
      <section className="panel" aria-label="Framing">
        <div className="body">
          <h1>Frame the maps</h1>
          <div className="which">
            <button type="button" className="btn" id="prev" aria-label="Previous map">‹</button>
            <select id="which" aria-label="Map" />
            <button type="button" className="btn" id="next" aria-label="Next map">›</button>
          </div>
          <p className="size" id="size" />
          <p className="aside">Drag the frame to move it, a corner to resize it, or the round handle to turn it. Drag outside the frame to move the map.</p>
          <div id="photo-row">
            <h3>Photo</h3>
            <select id="photo" aria-label="Photo" />
            <p className="photo-note" id="photo-note" role="status" />
            <p className="photo-note" data-state="warn" id="winter-note" hidden>The frame runs past the winter imagery, which goes from Milford Sound to Wānaka. The winter versions of this map can’t be drawn here.</p>
          </div>
          <div className="turn">
            <label htmlFor="angle">Angle</label> <output id="angle-now" htmlFor="angle" />
            <input id="angle" type="range" min={-180} max={180} step={1} defaultValue={0} />
          </div>
          <h3>Shape</h3>
          <div className="seg"><button type="button" data-shape="portrait">Portrait</button><button type="button" data-shape="landscape">Landscape</button></div>
          <h3>Style</h3>
          <div className="seg"><button type="button" data-look="satellite">Satellite</button><button type="button" data-look="illustrated">Illustrated</button></div>
          <div className="checks"><label><input type="checkbox" id="names" defaultChecked /> Place names (not printed)</label></div>
        </div>
        <footer className="foot foot--stack">
          <button type="button" className="btn primary" id="copy" disabled>No changes to copy</button>
          <button type="button" className="link" id="reset" hidden>Put this map back</button>
          <p className="small" id="copied" role="status" />
          <textarea id="text" aria-label="Framings" readOnly rows={4} hidden />
        </footer>
      </section>
    </div>
  )
}
