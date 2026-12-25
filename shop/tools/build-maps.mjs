// Turns saved map configurations into the pictures the shop shows.
// (the map itself, a close-up, and the map hanging in each room at each size).
//   npm run maps            renders what's missing or older than its configuration
//   npm run maps -- --all   renders everything
// TRAIL_DATA=http://localhost:PORT tries a local copy of the trail tiles.
// Needs playwright (npm i -g playwright) and starts its own copy of Trail Map Studio.
import { execFile, spawn } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import sharp from 'sharp'
import { hang, ROOMS, SIZES } from './rooms.mjs'

const shop = join(dirname(fileURLToPath(import.meta.url)), '..')
const run = promisify(execFile), all = process.argv.includes('--all'), PORT = 8766
const stale = (out, src) => all || !existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs

const jobs = [], sheets = []
for (const region of readdirSync(join(shop, 'content/regions'))) {
  const dir = join(shop, 'content/regions', region), to = join(shop, 'public/maps', region)
  mkdirSync(to, { recursive: true })
  for (const f of readdirSync(dir).filter(f => f.endsWith('.tmap.json'))) {
    const src = join(dir, f), { slug } = JSON.parse(readFileSync(src, 'utf8')).shop
    sheets.push(join(to, slug))
    if (stale(join(to, `${slug}.webp`), src)) jobs.push(['preview', src, join(to, slug), 70])
    if (stale(join(to, `${slug}-detail.webp`), src)) jobs.push(['detail', src, join(to, `${slug}-detail`)])
  }
}
console.log(`${jobs.length} pictures to make`)
const server = spawn('python3', ['-m', 'http.server', String(PORT), '-d', join(shop, '../trail-maps')], { stdio: 'ignore' })
let failed = 0
const worker = async () => {
  for (let job; (job = jobs.shift());) {
    const [mode, src, out, dpi] = job, jpg = `${out}.tmp.jpg`
    try {
      await run('node', [join(shop, 'tools/render.cjs'), mode, src, jpg, ...(dpi ? [String(dpi)] : [])], { env: { ...process.env, STUDIO: `http://localhost:${PORT}/${process.env.TRAIL_DATA ? `?data=${process.env.TRAIL_DATA}` : ''}` }, timeout: 400000 })
      await sharp(jpg).resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true }).webp({ quality: 82 }).toFile(`${out}.webp`)
      unlinkSync(jpg)
      console.log('made', out.slice(shop.length + 1))
    } catch (e) { failed++; console.error('failed', out, e.stdout || e.message) }
  }
}
await new Promise(r => setTimeout(r, 800))
await Promise.all([worker(), worker()])
server.kill()

for (const sheet of sheets) for (const room of ROOMS) for (const size of Object.keys(SIZES)) {
  const map = `${sheet}.webp`, out = `${sheet}-${room.slug}-${size}.webp`
  if (!existsSync(map) || !stale(out, map)) continue
  try { await hang(map, room, size, out); console.log('hung', out.slice(shop.length + 1)) }
  catch (e) { failed++; console.error('failed', out, e.message) }
}
process.exit(failed ? 1 : 0)
