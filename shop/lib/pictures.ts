// Draws a map as it would really look: hanging in a photographed room at true size (hang),
// or close up in its material (closeUp). Plain arithmetic on pixels with nothing from the
// browser or Node in it, so the shop, the build tools and the map builder can all use it.
import type { Room } from './rooms.ts'

export type Pixels = { data: Uint8ClampedArray | Uint8Array; width: number; height: number }  // RGBA
export type Material = 'paper' | 'canvas' | 'framed'
/** Sheet pictures carry this much extra map on every side of an A1, in cm (WRAP in tools/render.cjs). */
export const MARGIN = 5
/** Corner pictures: this many cm of an A1 from the top left, margin included, at perCm pixels each. */
export const CORNER = { width: 53, height: 49, perCm: 40 }
const A1_LONG = 84.1

// How each one is made, in cm. The close-ups in tools/materials/scene.py use the same sizes.
// rim is how far a frame reaches past the print, lip how much of the print it covers and
// back how deep the print sits in it. No printer has confirmed the frame's sizes yet.
export const MADE: Record<Material, { depth: number; rim: number; lip: number; back: number }> = {
  paper: { depth: 0, rim: 0, lip: 0, back: 0 },
  canvas: { depth: 3.2, rim: 0, lip: 0, back: 0 },
  framed: { depth: 3, rim: 1.5, lip: 0.5, back: 0.7 },
}

const toLight = Float32Array.from({ length: 256 }, (_, v) => (v / 255) ** 2.2)
const pixel = Uint8Array.from({ length: 4097 }, (_, v) => Math.round(255 * (v / 4096) ** (1 / 2.2)))
const toPixel = (v: number) => pixel[v <= 0 ? 0 : v >= 1 ? 4096 : (v * 4096) | 0]
// How much of a soft-edged shadow, `half` wide and blurred by `blur`, falls at x.
const soft = (x: number, half: number, blur: number) => 0.5 * (Math.tanh((1.2 * (x + half)) / blur) - Math.tanh((1.2 * (x - half)) / blur))

// Small repeatable random numbers, so the same map always makes the same picture.
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

/** Shrinks a picture by averaging, in light rather than in pixel values. Gives RGB light, 0 to 1. */
function shrink(p: Pixels, w: number, h: number) {
  const out = new Float32Array(w * h * 3), across = new Float32Array(w * p.height * 3)
  const pass = (n: number, m: number, put: (i: number, j: number, k: number) => void) => {
    for (let i = 0; i < n; i++) {
      const a = (i * m) / n, b = Math.max(a + 1e-6, ((i + 1) * m) / n)
      for (let j = Math.floor(a); j < Math.min(m, Math.ceil(b)); j++) put(i, j, (Math.min(b, j + 1) - Math.max(a, j)) / (b - a))
    }
  }
  pass(w, p.width, (x, sx, k) => {
    for (let y = 0; y < p.height; y++) for (let c = 0; c < 3; c++) across[(y * w + x) * 3 + c] += k * toLight[p.data[(y * p.width + sx) * 4 + c]]
  })
  pass(h, p.height, (y, sy, k) => {
    for (let i = y * w * 3, j = sy * w * 3, n = 0; n < w * 3; n++) out[i + n] += k * across[j + n]
  })
  return { data: out, width: w, height: h }
}

// A bare sheet never lies dead flat: it stands a hair off the wall, a little more towards the bottom...
const lift = (u: number, v: number, w: number, h: number) => 0.22 + 0.55 * Math.max(0, v / h + 0.5) ** 3 + 0.25 * Math.max(0, v / h + 0.5) ** 3 * (2 * Math.abs(u) / w) ** 4
// ...and its faint waves catch the light.
const waves = (u: number, v: number) => 1 + 0.012 * Math.sin(u / 17 + v / 60 + 1) + 0.009 * Math.sin(u / 7.5 - v / 34)

/** Where the camera is and where a map of w × h cm hangs, for a photo `width` pixels wide. */
function place(room: Room, width: number, w: number, h: number) {
  const s = width / room.width, f = room.f * s, ex = room.eye[0] * s, ey = room.eye[1] * s
  const cos = Math.cos((room.turn * Math.PI) / 180), sin = Math.sin((room.turn * Math.PI) / 180)
  const low = (w > 100 ? room.lowWide : undefined) ?? room.low ?? Infinity
  const cu = room.at[0], cv = Math.min(room.at[1], low - h / 2)
  // u and v are cm right and down from the middle of the map, n is cm off the wall
  const project = (u: number, v: number, n = 0) => {
    const x = (u + cu) * cos + (n - room.away) * sin, z = (u + cu) * sin - (n - room.away) * cos
    return [ex + (f * x) / z, ey + (f * (v + cv)) / z, z]
  }
  return { f, ex, ey, cos, sin, cu, cv, project }
}

/** Lines to measure a hanging map by, `off` cm outside its top and one side, in pixels of a photo `width` wide. */
export function rulers(room: Room, width: number, [w, h]: [number, number], off = 9) {
  const { project } = place(room, width, w, h), at = (u: number, v: number) => project(u, v).slice(0, 2) as [number, number]
  // Down whichever side the wall comes towards the camera, where there's more room.
  const u = (w / 2 + off) * (room.turn > 0 ? -1 : 1), v = -h / 2 - off
  return { across: [at(-w / 2, v), at(w / 2, v)], down: [at(u, -h / 2), at(u, h / 2)] }
}

/**
 * Hangs a map on the wall. sheet is the map with its margin, [w, h] its trimmed size in cm.
 * Returns only the piece of the photo that changes, and where it goes.
 */
export function hang(photo: Pixels, room: Room, sheet: Pixels, [w, h]: [number, number], material: Material) {
  const { width: W, height: H } = photo, { depth: D, rim, lip, back } = MADE[material]
  const { f, ex, ey, cos, sin, cu, cv, project } = place(room, W, w, h), hw = w / 2 + rim, hh = h / 2 + rim       // half sizes, frame and all
  const edge = (MARGIN * Math.max(w, h)) / A1_LONG, fullW = w + edge * 2, fullH = h + edge * 2

  // The map at the size it's seen, so fine trails average out as a lens would blur them.
  const ppc = f / project(0, 0, D)[2], pw = Math.max(8, Math.round(fullW * ppc)), ph = Math.max(8, Math.round(fullH * ppc))
  const print = shrink(sheet, pw, ph)

  // Only the part of the photo the map or its shadow can reach needs work.
  const reach = 6 + D * 2.5, box = [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([a, b]) => [0, D].map(n => project(a * (hw + reach), b * (hh + reach), n)))
  const x0 = Math.max(0, Math.floor(Math.min(...box.map(c => c[0])))), x1 = Math.min(W, Math.ceil(Math.max(...box.map(c => c[0]))))
  const y0 = Math.max(0, Math.floor(Math.min(...box.map(c => c[1])))), y1 = Math.min(H, Math.ceil(Math.max(...box.map(c => c[1]))))
  const outW = x1 - x0, outH = y1 - y0, out = new Uint8ClampedArray(outW * outH * 4)

  // The light falling on the wall: the photo itself, blurred, against how white paper would look there.
  const cell = Math.max(2, Math.round((8 * W) / 1500)), gw = Math.ceil(outW / cell) + 1, gh = Math.ceil(outH / cell) + 1, glow = new Float32Array(gw * gh * 3)
  for (let j = 0; j < gh; j++) for (let i = 0; i < gw; i++) {
    const cx = x0 + i * cell, cy = y0 + j * cell
    let n = 0
    const g = (j * gw + i) * 3
    for (let y = Math.max(0, cy - cell); y < Math.min(H, cy + cell); y++) for (let x = Math.max(0, cx - cell); x < Math.min(W, cx + cell); x++, n++) for (let c = 0; c < 3; c++) glow[g + c] += photo.data[(y * W + x) * 4 + c]
    for (let c = 0; c < 3; c++) glow[g + c] /= n || 1
  }
  const white = room.white.map(v => toLight[v]), [dx, dy] = room.throws, rnd = random(11), long = Math.hypot(dx, dy)
  const facing = (a: number, b: number) => 0.6 - (0.36 * (a * dx + b * dy)) / long     // sides turned to the light are brighter
  const haze = { paper: 0.018, canvas: 0.012, framed: 0.016 }[material]
  const lit = [0, 0, 0], sum = [0, 0, 0]

  // What one line of sight meets: adds its light to sum, and says what it hit (0 wall, 1 face, 2 side, 3 frame).
  const look = (sx: number, sy: number, p: number, mean: number, sun: number) => {
    const rx = (sx - ex) / f, ry = (sy - ey) / f, du = rx * cos + sin, dn = cos - rx * sin
    let t = (room.away - D) / dn, u = t * du - cu, v = t * ry - cv, hit = 0, tone = 1, wood = false
    if (Math.abs(u) < hw && Math.abs(v) < hh) {
      hit = 1
      if (rim) {
        const inside = () => Math.abs(u) < w / 2 - lip && Math.abs(v) < h / 2 - lip
        if (inside()) { t = (room.away - D + back) / dn; u = t * du - cu; v = t * ry - cv; wood = !inside(); if (wood) tone = 0.5 } else wood = true
        // The frame shades the print along the edges nearest the light.
        if (!wood) { const a = w / 2 - lip + Math.sign(dx) * u, b = h / 2 - lip + Math.sign(dy) * v; tone = 1 - 0.45 * Math.exp(-a / (0.3 + back * Math.abs(dx))) - 0.45 * Math.exp(-b / (0.3 + back * Math.abs(dy))) }
      }
    } else if (D) {
      const su = -Math.sign(cu) * (Math.abs(cu) > hw ? 1 : 0), sv = -Math.sign(cv) * (Math.abs(cv) > hh ? 1 : 0)
      if (su) {
        const ts = (su * hw + cu) / du, n = room.away - ts * dn, vs = ts * ry - cv
        if (ts > 0 && n > 0 && n < D && Math.abs(vs) < hh) { hit = 2; u = su * (hw + D - n); v = vs; tone = facing(su, 0) }
      }
      if (!hit && sv) {
        const ts = (sv * hh + cv) / ry, n = room.away - ts * dn, us = ts * du - cu
        if (ts > 0 && n > 0 && n < D && Math.abs(us) < hw) { hit = 2; u = us; v = sv * (hh + D - n); tone = facing(0, sv) }
      }
      if (hit && rim) wood = true
    }
    if (hit) {
      const fx = Math.min(pw - 1.001, Math.max(0, (u / fullW + 0.5) * pw - 0.5)), fy = Math.min(ph - 1.001, Math.max(0, (v / fullH + 0.5) * ph - 0.5))
      const ix = fx | 0, iy = fy | 0, ax = fx - ix, ay = fy - iy, q = (iy * pw + ix) * 3, r = q + pw * 3, d = print.data
      if (material === 'paper') tone *= waves(u, v)
      for (let c = 0; c < 3; c++) {
        const ink = wood ? 0.022 : (d[q + c] * (1 - ax) + d[q + 3 + c] * ax) * (1 - ay) + (d[r + c] * (1 - ax) + d[r + 3 + c] * ax) * ay
        sum[c] += (haze + 0.86 * ink) * tone * sun * (mean + (lit[c] - mean) * 0.4)
      }
      return wood ? 3 : hit
    }
    // The wall behind, in the map's shadow.
    t = room.away / dn; u = t * du - cu; v = t * ry - cv
    let dark = 1
    if (Math.abs(u) < hw + reach && Math.abs(v) < hh + reach) {
      const at = (off: number, blur: number) => soft(u - dx * off, hw, blur) * soft(v - dy * off, hh, blur)
      if (material === 'paper') {
        const off = lift(u, v, w, h)
        dark = (1 - room.shadow * 0.45 * at(1.6 * off, 2.2)) * (1 - room.shadow * at(0.7 * off, 0.35 + 0.7 * off)) * (1 - 0.35 * at(0.1 * off, 0.16))
      } else {
        // Something with depth: soft and wide from its front, tight where it meets the wall.
        dark = (1 - room.shadow * 0.75 * at(D * 0.8, 0.8 + D * 1.0)) * (1 - room.shadow * 0.6 * at(D * 0.35, 0.4 + D * 0.45)) * (1 - room.shadow * 0.35 * at(0, 1 + D * 1.3)) * (1 - 0.4 * at(0.1, 0.25))
      }
      dark = dark ** 1.6
    }
    for (let c = 0; c < 3; c++) sum[c] += toLight[photo.data[p + c]] * dark
    return 0
  }

  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const p = (y * W + x) * 4, o = ((y - y0) * outW + (x - x0)) * 4
    const gx = (x - x0) / cell, gy = (y - y0) / cell, i = gx | 0, j = gy | 0, ax = gx - i, ay = gy - j, g = (j * gw + i) * 3, k = g + gw * 3
    let bright = 0
    for (let c = 0; c < 3; c++) {
      const v = (glow[g + c] * (1 - ax) + glow[g + 3 + c] * ax) * (1 - ay) + (glow[k + c] * (1 - ax) + glow[k + 3 + c] * ax) * ay
      if (!c) bright = v
      lit[c] = toLight[v | 0] / white[c]
    }
    const mean = (lit[0] + lit[1] + lit[2]) / 3, sun = 1 + Math.max(0, bright - 246) * 0.05     // sunlight too bright for the camera to have recorded
    sum[0] = sum[1] = sum[2] = 0
    // Four looks at each pixel; two are enough to tell the inside of the map from its edges.
    const a = look(x + 0.25, y + 0.25, p, mean, sun), b = look(x + 0.75, y + 0.75, p, mean, sun)
    let n = 2, hits = +!!a + +!!b
    if (a !== b || a > 1) { hits += +!!look(x + 0.75, y + 0.25, p, mean, sun) + +!!look(x + 0.25, y + 0.75, p, mean, sun); n = 4 }
    const noise = hits ? (rnd() + rnd() - 1) * 2.4 : 0
    for (let c = 0; c < 3; c++) out[o + c] = toPixel(sum[c] / n) + noise
    out[o + 3] = 255
  }
  return { x: x0, y: y0, width: outW, height: outH, data: out }
}

/** The render of a material with no map on it yet, made by tools/materials. seen is map cm (u, v) for each of cols × rows points. */
export type Blank = { shine: Pixels; light: Pixels; seen: Float32Array; cols: number; rows: number }

/** Unpacks the seen file: cols, rows, then u and v in 1/200 cm as the change from the pixel before. */
export function unpack(buffer: ArrayBuffer): Pick<Blank, 'seen' | 'cols' | 'rows'> {
  const d = new Int16Array(buffer), [cols, rows] = d, seen = new Float32Array(cols * rows * 3), n = cols * rows
  for (let c = 0; c < 2; c++) for (let y = 0; y < rows; y++) for (let x = 0, v = 0; x < cols; x++) { v += d[2 + c * n + y * cols + x]; seen[(y * cols + x) * 3 + c] = v / 200 }
  for (let i = 0; i < n; i++) seen[i * 3 + 2] = d[2 + 2 * n + i]
  return { seen, cols, rows }
}

/**
 * Lays a map into a material's close-up. corner is the top left of the sheet picture, margin
 * included, and perCm its pixels per cm of an A1 (CORNER.perCm at full size). long is the map's long side in cm.
 */
export function closeUp({ shine, light, seen, cols, rows }: Blank, corner: Pixels, perCm: number, long: number): Pixels {
  const { width: W, height: H } = shine, out = new Uint8ClampedArray(W * H * 4), rnd = random(5), k = (perCm * A1_LONG) / long, m = MARGIN * perCm
  const T = corner.data, tw = corner.width, th = corner.height
  // Light the map throws back onto the wall takes its average colour.
  const mean = [0, 0, 0]
  for (let i = 0, n = 0; n < 4000; i += 4 * Math.floor((tw * th) / 4000), n++) for (let c = 0; c < 3; c++) mean[c] += toLight[T[i + c]] / 4000
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const gx = Math.min(cols - 1.001, Math.max(0, ((x + 0.5) * cols) / W - 0.5)), gy = Math.min(rows - 1.001, Math.max(0, ((y + 0.5) * rows) / H - 0.5))
    const i = gx | 0, j = gy | 0, ax = gx - i, ay = gy - j, g = (j * cols + i) * 3, e = g + cols * 3
    const o = (y * W + x) * 4, noise = (rnd() + rnd() - 1) * 1.6, on = seen[g + 2]
    let q = 0, r = 0, bx = 0, by = 0
    if (on) {
      const u = (seen[g] * (1 - ax) + seen[g + 3] * ax) * (1 - ay) + (seen[e] * (1 - ax) + seen[e + 3] * ax) * ay
      const v = (seen[g + 1] * (1 - ax) + seen[g + 4] * ax) * (1 - ay) + (seen[e + 1] * (1 - ax) + seen[e + 4] * ax) * ay
      const fx = Math.min(tw - 1.001, Math.max(0, u * k + m)), fy = Math.min(th - 1.001, Math.max(0, v * k + m))
      bx = fx - (fx | 0); by = fy - (fy | 0); q = ((fy | 0) * tw + (fx | 0)) * 4; r = q + tw * 4
    }
    for (let c = 0; c < 3; c++) {
      const L = toLight[light.data[o + c]] * 2
      const ink = on ? (toLight[T[q + c]] * (1 - bx) + toLight[T[q + 4 + c]] * bx) * (1 - by) + (toLight[T[r + c]] * (1 - bx) + toLight[T[r + 4 + c]] * bx) * by : mean[c] * 0.7
      let v = toLight[shine.data[o + c]] + L * ink * 0.95
      if (v > 0.7) v = 0.7 + 0.3 * Math.tanh((v - 0.7) / 0.3)      // bright light rolls off as it does on film
      out[o + c] = toPixel(v) + noise
    }
    out[o + 3] = 255
  }
  return { data: out, width: W, height: H }
}
