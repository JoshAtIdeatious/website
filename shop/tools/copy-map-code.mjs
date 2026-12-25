// Copies the map drawing code the map builder shares with Trail Map Studio, and the two libraries
// it needs, into public/map (not in git). Runs by itself before dev, build and test.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const shop = join(dirname(fileURLToPath(import.meta.url)), '..'), from = join(shop, '../trail-maps/js'), to = join(shop, 'public/map')
if (!existsSync(from)) throw new Error('../trail-maps/js is missing. On Vercel, turn on "Include files outside the root directory in the Build Step".')
for (const d of ['js', 'vendor']) { rmSync(join(to, d), { recursive: true, force: true }); mkdirSync(join(to, d), { recursive: true }) }
for (const f of readdirSync(from)) if (f.endsWith('.js') && f !== 'main.js') cpSync(join(from, f), join(to, 'js', f))
for (const f of ['maplibre-gl/dist/maplibre-gl.js', 'maplibre-gl/dist/maplibre-gl.css', 'pmtiles/dist/pmtiles.js']) cpSync(join(shop, 'node_modules', f), join(to, 'vendor', f.split('/').pop()))
