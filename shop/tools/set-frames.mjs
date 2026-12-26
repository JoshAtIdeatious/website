// Puts framings from Josh's framing page (/frames) into the saved maps:
//   node tools/set-frames.mjs framings.txt       (or paste the text on standard input)
// Then npm run maps redraws the shop's pictures, and render.cjs master the print files.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readFrames } from '../public/map/frame-text.js'

const dir = process.env.REGIONS || join(dirname(fileURLToPath(import.meta.url)), '../content/regions')
const SEAMLESS = 'eox-s2-2016', RAD = Math.PI / 180, MARGIN = 50      // mm of map kept ready past the sheet's edge
const frames = readFrames(readFileSync(process.argv[2] ?? 0, 'utf8'))
if (!frames.length) { console.error('No framings in that text.'); process.exit(1) }

// The overview tiles a blended map plans its photos from (blendRegion in trail-maps/js/blend.js).
globalThis.location ??= new URL('http://localhost/')
const { blendRegion } = await import('../../trail-maps/js/blend.js')
const regionOf = ({ at: [lng, lat], scale, shape, turn }) => {
  const [w, h] = shape === 'portrait' ? [594, 841] : [841, 594], c = Math.abs(Math.cos(turn * RAD)), s = Math.abs(Math.sin(turn * RAD))
  const W = w / 2 + MARGIN, H = h / 2 + MARGIN, deg = scale / 1e6 / 111.2
  const dx = (W * c + H * s) * deg / Math.cos(lat * RAD), dy = (W * s + H * c) * deg
  return blendRegion([lng - dx, lat - dy, lng + dx, lat + dy])
}

for (const f of frames) {
  const file = join(dir, `${f.id}.tmap.json`), raw = readFileSync(file, 'utf8'), saved = JSON.parse(raw), { view, print, imagery } = saved.state
  view.center = f.at
  Object.assign(print, { scale: f.scale, orientation: f.shape, turn: f.turn })
  if (!f.turn) delete print.turn
  const notes = [], old = imagery.base === 'blend' ? imagery.blend.photo : imagery.base, tuned = imagery.fade || imagery.fillPaint
  if (f.photo !== old) for (const k of ['fade', 'fillPaint', 'fill', 'blend', 'brightness']) delete imagery[k]
  if (f.photo === old && tuned) notes.push('its photo joins were set by hand for the old frame, so look them over')
  else if (f.photo === SEAMLESS) Object.assign(imagery, { base: SEAMLESS, fillGaps: false })
  else if (f.joins === 'no') { Object.assign(imagery, { base: f.photo, fillGaps: false }); delete imagery.blend; delete imagery.fill }
  else {
    Object.assign(imagery, { base: 'blend', fillGaps: true, fill: SEAMLESS, blend: { photo: f.photo, region: regionOf(f) } })
    notes.push(f.joins === 'yes' ? 'photos blended' : 'the photos weren’t checked, so they are blended to be safe')
  }
  writeFileSync(file, JSON.stringify(saved, null, /^\{\n( +)/.exec(raw)?.[1].length) + (raw.endsWith('\n') ? '\n' : ''))
  console.log(`${f.id}: set${notes.length ? ` (${notes.join('; ')})` : ''}`)
}
