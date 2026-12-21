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
const FRAME = 1.7, DEPTH = 2.4 // cm of oak: its face, and how far it stands off the wall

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

// Oak: long streaks along each side of the frame, mitred at the corners. In cm from its top left.
const rnd0 = random(), streaks = Array.from({ length: 4 }, () => Array.from({ length: 24 }, () => rnd0() - 0.5))
function oak(x, y, w, h) {
  const d = [y, w - x, h - y, x], side = d.indexOf(Math.min(...d)), into = Math.max(0, d[side]), along = side % 2 ? y : x
  const grain = streaks[side][Math.min(23, Math.floor((into / FRAME) * 14))] * 0.15 + Math.sin(along / 6 + side * 3 + into) * 0.03
  const edge = into < 0.18 ? 0.09 : into > FRAME - 0.18 ? -0.22 : 0
  return 1 + grain + edge + [0.05, 0.02, -0.05, -0.02][side]
}
const OAK = [toLight[202], toLight[164], toLight[118]]

export async function hang(mapFile, room, size, out) {
  const photo = sharp(join(photos, `${room.slug}.jpg`)).removeAlpha()
  const { width: W, height: H } = await photo.metadata()
  const map = await sharp(mapFile).metadata()
  const [short, long] = SIZES[size], [mw, mh] = map.width > map.height ? [long, short] : [short, long]
  const w = mw + 2 * FRAME, h = mh + 2 * FRAME
  const low = (w > 100 && room.lowWide) || room.low || Infinity
  const cu = room.at[0], cv = Math.min(room.at[1], low - h / 2)

  // A pixel's line of sight, and where it meets the wall or anything standing `off` cm in front of it.
  const cos = Math.cos((room.turn * Math.PI) / 180), sin = Math.sin((room.turn * Math.PI) / 180)
  const meet = (x, y, off) => {
    const rx = (x - room.eye[0]) / room.f, ry = (y - room.eye[1]) / room.f
    const t = (room.away - off) / (cos - rx * sin)
    return [t * (rx * cos + sin) - cu, t * ry - cv, t]
  }
  const project = (u, v, off = 0) => {
    const z = (room.away - off) * cos + u * sin
    return [room.eye[0] + (room.f * (u * cos - (room.away - off) * sin)) / z, room.eye[1] + (room.f * v) / z, z]
  }

  const [wall, light] = await Promise.all([photo.clone().raw().toBuffer(), photo.clone().blur(9).raw().toBuffer()])
  const ppc = room.f / project(cu, cv)[2], pw = Math.round(mw * ppc), ph = Math.round(mh * ppc)
  const print = await sharp(mapFile).removeAlpha().resize(pw, ph, { fit: 'fill' }).raw().toBuffer()
  const white = room.white.map(v => toLight[v]), [dx, dy] = room.throws, rnd = random(11)

  // Only the part of the photo the map or its shadow can reach needs work.
  const reach = 14, corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => project(cu + a * (w / 2 + reach), cv + b * (h / 2 + reach)))
  const x0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[0])))), x1 = Math.min(W, Math.ceil(Math.max(...corners.map(c => c[0]))))
  const y0 = Math.max(0, Math.floor(Math.min(...corners.map(c => c[1])))), y1 = Math.min(H, Math.ceil(Math.max(...corners.map(c => c[1]))))

  const inside = ([u, v]) => Math.abs(u) <= w / 2 && Math.abs(v) <= h / 2
  const px = Buffer.from(wall), sum = [0, 0, 0]
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = (y * W + x) * 3
    const lit = [0, 1, 2].map(c => toLight[light[p + c]] / white[c]), mean = (lit[0] + lit[1] + lit[2]) / 3
    const sun = 1 + Math.max(0, light[p] - 246) * 0.05 // sunlight too bright for the camera to have recorded
    sum.fill(0)
    let onMap = false
    for (let k = 0; k < 4; k++) {
      const sx = x + 0.25 + 0.5 * (k & 1), sy = y + 0.25 + 0.5 * (k >> 1)
      const front = meet(sx, sy, DEPTH)
      let colour, tone = 1
      if (inside(front)) {
        const mx = front[0] + mw / 2, my = front[1] + mh / 2
        if (mx >= 0 && my >= 0 && mx < mw && my < mh) {
          const fx = Math.min(pw - 1.001, Math.max(0, (mx / mw) * pw - 0.5)), fy = Math.min(ph - 1.001, Math.max(0, (my / mh) * ph - 0.5))
          const ix = Math.floor(fx), iy = Math.floor(fy), ax = fx - ix, ay = fy - iy, q = (iy * pw + ix) * 3, r = q + pw * 3
          colour = [0, 1, 2].map(c => 0.018 + 0.86 * toLight[Math.round((print[q + c] * (1 - ax) + print[q + 3 + c] * ax) * (1 - ay) + (print[r + c] * (1 - ax) + print[r + 3 + c] * ax) * ay)])
          // The frame stands proud of the paper, so it shades the edges nearest the light.
          const near = dx < 0 ? mw - mx : mx, far = Math.min(mw - near, mh - my)
          tone = Math.max(0.2, 1 - 0.42 * Math.exp(-near / 0.55) - 0.36 * Math.exp(-my / 0.5) - 0.14 * Math.exp(-far / 0.25))
        } else { colour = OAK; tone = 0.95 * oak(front[0] + w / 2, front[1] + h / 2, w, h) }
      } else if ([0, 0.6, 1.2, 1.8].some(off => inside(meet(sx, sy, off)))) { colour = OAK; tone = 0.72 } // the side of the frame
      if (colour) {
        onMap = true
        for (let c = 0; c < 3; c++) sum[c] += colour[c] * tone * (mean + (lit[c] - mean) * 0.4) * sun
      } else {
        const [u, v] = meet(sx, sy, 0), at = (ox, oy, grow, blur) => soft(u - ox, w / 2 + grow, blur) * soft(v - oy, h / 2 + grow, blur)
        const dark = (1 - room.shadow * 0.6 * at(dx * 1.6, dy * 1.6, 0, 6.5)) * (1 - room.shadow * at(dx, dy, 0, 1.6)) * (1 - 0.45 * at(0, 0.1, 0.15, 0.5))
        for (let c = 0; c < 3; c++) sum[c] += toLight[wall[p + c]] * dark ** 1.6
      }
    }
    const noise = onMap ? (rnd() + rnd() - 1) * 2.2 : 0
    for (let c = 0; c < 3; c++) px[p + c] = Math.round(Math.min(255, Math.max(0, toPixel(sum[c] / 4) + noise)))
  }
  await sharp(px, { raw: { width: W, height: H, channels: 3 } }).resize({ width: 1500 }).webp({ quality: 80 }).toFile(out)
}
