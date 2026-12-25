// Loads pictures and draws previews onto canvases, with lib/pictures.ts doing the sums.
import { CORNER, closeUp, hang, unpack, type Blank, type Material, type Pixels } from '../../lib/pictures.ts'
import type { Room } from '../../lib/rooms.ts'

/** What the previews need of a map: its two pictures from `npm run maps`, or any canvas or blob URL made to match. */
export type Art = { title: string; orientation: 'portrait' | 'landscape'; sheet: string; corner: string }

const kept = new Map<string, Promise<unknown>>()
// Keeps the last few of each thing, so going back to a map or room is instant without filling the memory.
function keep<T>(key: string, make: () => Promise<T>): Promise<T> {
  const old = kept.get(key) as Promise<T> | undefined
  if (old) { kept.delete(key); kept.set(key, old); return old }
  const made = make()
  kept.set(key, made)
  made.catch(() => kept.delete(key))
  if (kept.size > 30) kept.delete(kept.keys().next().value!)
  return made
}

const image = (src: string) => keep(src, async () => {
  const img = new Image()
  img.src = src
  await img.decode()
  return img
})

function read(img: HTMLImageElement, width: number): Pixels {
  const c = document.createElement('canvas'), w = Math.min(width, img.naturalWidth)
  c.width = w; c.height = Math.round((img.naturalHeight * w) / img.naturalWidth)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, c.width, c.height)
  return ctx.getImageData(0, 0, c.width, c.height)
}
const pixels = (src: string, width: number) => keep(`${src} ${width}`, async () => read(await image(src), width))

const blank = (m: Material, width: number): Promise<Blank> => keep(`${m} ${width}`, async () => {
  const [shine, light, seen] = await Promise.all([
    pixels(`/materials/${m}-shine.webp`, width), pixels(`/materials/${m}-light.webp`, width),
    keep(`${m} seen`, async () => { const r = await fetch(`/materials/${m}-seen.bin`); if (!r.ok) throw new Error(`${m}: ${r.status}`); return unpack(await r.arrayBuffer()) }),
  ])
  return { shine, light, ...seen }
})

const put = (c: HTMLCanvasElement, p: Pixels, x: number, y: number) => c.getContext('2d')!.putImageData(new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), x, y)
// Let the page react to the tap before a tenth of a second or so of sums.
const breathe = () => new Promise(r => setTimeout(r, 0))

export async function drawRoom(c: HTMLCanvasElement, art: Art, room: Room, size: [number, number], material: Material, width: number, current: () => boolean) {
  const [photo, sheet] = await Promise.all([pixels(`/rooms/${room.slug}.webp`, width), pixels(art.sheet, width > 600 ? 1400 : 420)])
  await breathe()
  if (!current()) return
  const piece = hang(photo, room, sheet, size, material)
  c.width = photo.width; c.height = photo.height
  put(c, photo, 0, 0); put(c, piece, piece.x, piece.y)
}

export async function drawCloseUp(c: HTMLCanvasElement, art: Art, long: number, material: Material, width: number, current: () => boolean) {
  const wide = Math.round(CORNER.width * CORNER.perCm * Math.min(1, width / 1400))
  const [b, corner] = await Promise.all([blank(material, width), pixels(art.corner, wide)])
  await breathe()
  if (!current()) return
  const out = closeUp(b, corner, corner.width / CORNER.width, long)
  c.width = out.width; c.height = out.height
  put(c, out, 0, 0)
}
