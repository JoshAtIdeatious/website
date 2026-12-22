// Hangs a map in a real photograph of a room, at true size and in the room's own light.
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

const photos = join(dirname(fileURLToPath(import.meta.url)), 'rooms')

// Each room carries the camera that took its photo: f is the focal length and eye the
// point straight ahead of it (both in pixels), turn how far the wall swings away from
// face-on (degrees), and away how far off the wall is. Distances are in cm, worked out
// from doors, skirtings and furniture of known size.
// at is where the middle of a map hangs on the wall, in cm from eye (right, down).
// low is the furthest down its bottom edge may come: lowWide for maps over 100 cm wide.
// throws is which way shadows fall, in cm. white is how bright white paper would look there.
export const ROOMS = [
  { slug: 'living-room', f: 3500, eye: [1200, 1500], turn: 0, away: 486, at: [-64.6, -97], throws: [-1.7, 1.1], white: [232, 231, 236], shadow: 0.42 },
  { slug: 'fireplace', f: 2057, eye: [1044, 1073], turn: 0, away: 320, at: [0, -52], low: -15.5, lowWide: -49, throws: [0.4, 1.5], white: [197, 198, 192], shadow: 0.4 },
  { slug: 'hallway', f: 5000, eye: [1200, 956], turn: 38.67, away: 367, at: [265, -7], throws: [-1.5, 1.2], white: [211, 208, 204], shadow: 0.4 },
  { slug: 'front-hall', f: 3110, eye: [1000, 800], turn: 0, away: 444, at: [0, -41], throws: [-1.8, 0.9], white: [202, 204, 202], shadow: 0.42 },
]
export const SIZES = { a1: [59.4, 84.1], a0: [84.1, 118.9] }

const toLight = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2)
const toPixel = v => 255 * Math.min(1, Math.max(0, v)) ** (1 / 2.2)
// How much of a soft-edged shadow, half wide and blurred by blur, falls at x.
const soft = (x, half, blur) => 0.5 * (Math.tanh((1.2 * (x + half)) / blur) - Math.tanh((1.2 * (x - half)) / blur))

// Small repeatable random numbers, so the same map always makes the same picture.
const random = (seed = 7) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// A bare sheet never lies dead flat: it stands a hair off the wall, a little more towards the bottom...
const lift = (u, v, w, h) => 0.22 + 0.55 * Math.max(0, v / h + 0.5) ** 3 + 0.25 * Math.max(0, v / h + 0.5) ** 3 * (2 * Math.abs(u) / w) ** 4
// ...and its faint waves catch the light.
const waves = (u, v) => 1 + 0.012 * Math.sin(u / 17 + v / 60 + 1) + 0.009 * Math.sin(u / 7.5 - v / 34)

export async function hang(mapFile, room, size, out) {
  const photo = sharp(join(photos, `${room.slug}.jpg`)).removeAlpha()
  const { width: W, height: H } = await photo.metadata()
  const map = await sharp(mapFile).metadata()
  const [short, long] = SIZES[size], [w, h] = map.width > map.height ? [long, short] : [short, long]
  const low = (w > 100 && room.lowWide) || room.low || Infinity
  const cu = room.at[0], cv = Math.min(room.at[1], low - h / 2)

  // Where a pixel's line of sight meets the wall, and the way back.
  const cos = Math.cos((room.turn * Math.PI) / 180), sin = Math.sin((room.turn * Math.PI) / 180)
  const meet = (x, y) => {
    const rx = (x - room.eye[0]) / room.f, ry = (y - room.eye[1]) / room.f
    const t = room.away / (cos - rx * sin)
    return [t * (rx * cos + sin) - cu, t * ry - cv, t]
  }
  const project = (u, v) => {
    const z = room.away * cos + u * sin
    return [room.eye[0] + (room.f * (u * cos - room.away * sin)) / z, room.eye[1] + (room.f * v) / z, z]
  }

  const [wall, light] = await Promise.all([photo.clone().raw().toBuffer(), photo.clone().blur(9).raw().toBuffer()])
  const ppc = room.f / project(cu, cv)[2], pw = Math.round(w * ppc), ph = Math.round(h * ppc)
  const print = await sharp(mapFile).removeAlpha().resize(pw, ph, { fit: 'fill' }).raw().toBuffer()
  const white = room.white.map(v => toLight[v]), [dx, dy] = room.throws, rnd = random(11)

  // Only the part of the photo the map or its shadow can reach needs work.
  const reach = 6, corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => project(cu + a * (w / 2 + reach), cv + b * (h / 2 + reach)))
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[0])))), x1 = Math.min(W, Math.ceil(Math.max(...corners.map(c => c[0]))))
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[1])))), y1 = Math.min(H, Math.ceil(Math.max(...corners.map(c => c[1]))))

  const px = Buffer.from(wall), sum = [0, 0, 0]
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = (y * W + x) * 3
    const lit = [0, 1, 2].map(c => toLight[light[p + c]] / white[c]), mean = (lit[0] + lit[1] + lit[2]) / 3
    const sun = 1 + Math.max(0, light[p] - 246) * 0.05 // sunlight too bright for the camera to have recorded
    sum.fill(0)
    let onMap = false
    for (let k = 0; k < 4; k++) {
      const sx = x + 0.25 + 0.5 * (k & 1), sy = y + 0.25 + 0.5 * (k >> 1)
      const [u, v] = meet(sx, sy)
      if (Math.abs(u) < w / 2 && Math.abs(v) < h / 2) {
        onMap = true
        const fx = Math.min(pw - 1.001, Math.max(0, (u / w + 0.5) * pw - 0.5)), fy = Math.min(ph - 1.001, Math.max(0, (v / h + 0.5) * ph - 0.5))
        const ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy, q = (iy * pw + ix) * 3, r = q + pw * 3
        const tone = waves(u, v) * sun
        for (let c = 0; c < 3; c++) {
          const ink = (print[q + c] * (1 - ax) + print[q + 3 + c] * ax) * (1 - ay) + (print[r + c] * (1 - ax) + print[r + 3 + c] * ax) * ay
          sum[c] += (0.018 + 0.86 * toLight[Math.round(ink)]) * tone * (mean + (lit[c] - mean) * 0.4)
        }
      } else {
        const off = lift(u, v, w, h), at = (k, blur) => soft(u - dx * k * off, w / 2, blur) * soft(v - dy * k * off, h / 2, blur)
        const dark = (1 - room.shadow * 0.45 * at(1.6, 2.2)) * (1 - room.shadow * at(0.7, 0.35 + 0.7 * off)) * (1 - 0.35 * at(0.1, 0.16))
        for (let c = 0; c < 3; c++) sum[c] += toLight[wall[p + c]] * dark ** 1.6
      }
    }
    const noise = onMap ? (rnd() + rnd() - 1) * 2.2 : 0
    for (let c = 0; c < 3; c++) px[p + c] = Math.round(Math.min(255, Math.max(0, toPixel(sum[c] / 4) + noise)))
  }
  await sharp(px, { raw: { width: W, height: H, channels: 3 } }).resize({ width: 1500 }).webp({ quality: 80 }).toFile(out)
}
