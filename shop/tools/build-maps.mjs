// Turns saved map configurations into the pictures the shop needs. From one render of each map in each of its looks
// (<map> is satellite in summer; the others add to the name, like <map>-illustrated):
//   <map>.webp         the whole sheet
//   <map>-sheet.webp   the sheet with 5 cm more map all round, to hang in the rooms
//   <map>-corner.webp  its top left corner in detail, for the material close-ups
// It also sizes the room photos for the web. The browser draws the rest: lib/pictures.ts.
//   npm run maps            renders what's missing or older than its configuration
//   npm run maps -- --all   renders everything
//   npm run maps -- winter  only those with "winter" in their name (it can go with --all)
// TRAIL_DATA=http://localhost:PORT tries a local copy of the trail tiles.
// Needs playwright (npm i -g playwright) and starts its own copy of Trail Map Studio.
import { createHash } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { CORNER, MARGIN } from '../lib/pictures.ts'
import { fileName } from '../lib/looks.ts'
import { ROOMS } from '../lib/rooms.ts'

const shop = join(dirname(fileURLToPath(import.meta.url)), '..')
const run = promisify(execFile), all = process.argv.includes('--all'), only = process.argv.slice(2).find(a => !a.startsWith('--')) ?? '', PORT = 8766, DPI = 120
const stale = (out, src) => all || !existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs

mkdirSync(join(shop, 'public/rooms'), { recursive: true })
for (const { slug } of ROOMS) {
  const src = join(shop, 'tools/rooms', `${slug}.jpg`), out = join(shop, 'public/rooms', `${slug}.webp`)
  if (stale(out, src)) await sharp(src).resize({ width: 1500 }).webp({ quality: 84 }).toFile(out)
}

const jobs = []
for (const region of readdirSync(join(shop, 'content/regions'))) {
  const dir = join(shop, 'content/regions', region), to = join(shop, 'public/maps', region)
  mkdirSync(to, { recursive: true })
  for (const f of readdirSync(dir).filter(f => f.endsWith('.tmap.json'))) {
    const src = join(dir, f), { slug, looks } = JSON.parse(readFileSync(src, 'utf8')).shop
    for (const look of Object.keys(looks)) {
      const name = fileName(slug, look), over = join(shop, 'content/looks', `${look}.json`)
      const old = ['', '-sheet', '-corner'].some(k => [src, over].some(from => existsSync(from) && stale(join(to, `${name}${k}.webp`), from)))
      if (old && name.includes(only)) jobs.push([src, join(to, name), look])
    }
  }
}
console.log(`${jobs.length} maps to draw`)
const server = spawn('python3', ['-m', 'http.server', String(PORT), '-d', join(shop, '../trail-maps')], { stdio: 'ignore' })
let failed = 0
const worker = async () => {
  for (let job; (job = jobs.shift());) {
    const [src, out, look] = job, jpg = `${out}.tmp.jpg`
    try {
      await run('node', [join(shop, 'tools/render.cjs'), 'wrap', src, jpg, String(DPI)], { env: { ...process.env, LOOK: look, STUDIO: `http://localhost:${PORT}/${process.env.TRAIL_DATA ? `?data=${process.env.TRAIL_DATA}` : ''}` }, timeout: 900000 })
      const { width, height } = await sharp(jpg).metadata(), cm = DPI / 2.54, edge = Math.round(MARGIN * cm)
      const box = { left: edge, top: edge, width: width - edge * 2, height: height - edge * 2 }
      await sharp(jpg).extract(box).resize({ width: 1800, height: 1800, fit: 'inside' }).webp({ quality: 82 }).toFile(`${out}.webp`)
      await sharp(jpg).resize({ width: 1400, height: 1400, fit: 'inside' }).webp({ quality: 80 }).toFile(`${out}-sheet.webp`)
      await sharp(jpg).extract({ left: 0, top: 0, width: Math.round(CORNER.width * cm), height: Math.round(CORNER.height * cm) })
        .resize({ width: Math.round(CORNER.width * CORNER.perCm) }).webp({ quality: 74 }).toFile(`${out}-corner.webp`)
      unlinkSync(jpg)
      console.log('made', out.slice(shop.length + 1))
    } catch (e) { failed++; console.error('failed', out, e.stdout || e.message) }
  }
}
await new Promise(r => setTimeout(r, 800))
await Promise.all([worker(), worker(), worker()])
server.kill()

// Each picture's fingerprint goes in its address, so a redrawn one shows straight away.
const drawn = {}
for (const region of readdirSync(join(shop, 'public/maps')).sort())
  for (const f of readdirSync(join(shop, 'public/maps', region)).filter(f => f.endsWith('-sheet.webp')).sort())
    drawn[`${region}/${f.slice(0, -11)}`] = createHash('sha256').update(readFileSync(join(shop, 'public/maps', region, f))).digest('hex').slice(0, 8)
writeFileSync(join(shop, 'content/drawn.json'), JSON.stringify(drawn, null, 1) + '\n')
process.exit(failed ? 1 : 0)
