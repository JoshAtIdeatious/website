// Puts a map saved from Trail Map Studio ("Save project file") into the shop.
//   npm run add-map -- <saved.tmap.json> <Region name> ["One line about the map"]
// A new region gets its own page straight away. Then run: npm run maps
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const [file, name, blurb = ''] = process.argv.slice(2)
const slugify = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
if (!file || !name) { console.error('usage: npm run add-map -- <saved.tmap.json> <Region name> ["One line about the map"]'); process.exit(1) }

const saved = JSON.parse(readFileSync(file, 'utf8'))
const title = saved.state?.print?.title
if (saved.app !== 'trail-map-studio' || !title) { console.error('That isn’t a Trail Map Studio project with a title on it.'); process.exit(1) }
const region = slugify(name), slug = slugify(title)
if (['api', 'request', 'thanks', 'maps', 'design'].includes(region)) { console.error(`“${region}” is already a page on the site.`); process.exit(1) }

const dir = join(dirname(fileURLToPath(import.meta.url)), '../content/regions', region), out = join(dir, `${slug}.tmap.json`)
mkdirSync(dir, { recursive: true })
if (!existsSync(join(dir, 'region.json'))) {
  writeFileSync(join(dir, 'region.json'), JSON.stringify({ name, area: name, intro: `Trail maps of ${name}, printed to order for your wall.` }, null, 1) + '\n')
}
const before = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')).shop : null
const count = readdirSync(dir).filter(f => f.endsWith('.tmap.json')).length
const { print } = saved.state
print.paper = 'A1'
if (print.scaleMode !== 'fixed') console.warn('Tip: use “Lock current scale” in the Studio first, or the print may cover a different area than you saw.')
saved.shop = { region, slug, title, blurb: blurb || before?.blurb || print.subtitle || '', order: before?.order ?? count + 1, looks: before?.looks ?? { 'satellite-summer': 'draft', 'illustrated-summer': 'draft' } }
writeFileSync(out, JSON.stringify(saved, null, 1))
console.log(`${before ? 'Updated' : 'Added'} ${title} at /${region}${count >= 6 && !before ? '. That region already has six, so only the first six by "order" show.' : ''}`)
