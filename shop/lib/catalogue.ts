// The shop's content. Every folder in content/regions is a region page, and every
// saved Trail Map Studio project in it (*.tmap.json) is a map on that page.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Material, Orientation, Price, Size } from './products.ts'

export const MAPS_PER_REGION = 6

export type MapItem = {
  region: string
  slug: string
  title: string
  blurb: string
  order: number
  /** Josh checks each map at full print detail before it goes live. Drafts show on the site but can't be bought with a live Stripe key. */
  status: 'live' | 'draft'
  orientation: Orientation
  scale: number
  image: string
  /** the sheet with MARGIN of extra map all round, and its top left corner in detail (lib/pictures.ts) */
  sheet: string
  corner: string
}
export type Region = { slug: string; name: string; area: string; intro: string; maps: MapItem[] }

const ROOT = join(process.cwd(), 'content')
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

export function prices(): Price[] {
  const { sizes } = read(join(ROOT, 'prices.json'))
  return Object.entries(sizes).flatMap(([size, materials]) => Object.entries(materials as object).map(([material, p]) => ({ size: size as Size, material: material as Material, ...p })))
}

export function regionSlugs(): string[] {
  return readdirSync(join(ROOT, 'regions'), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort()
}

export function getRegion(slug: string): Region | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null
  const dir = join(ROOT, 'regions', slug)
  if (!existsSync(join(dir, 'region.json'))) return null
  const maps = readdirSync(dir).filter(f => f.endsWith('.tmap.json')).map(f => toMap(read(join(dir, f)), slug))
  maps.sort((a, b) => a.order - b.order)
  return { ...read(join(dir, 'region.json')), slug, maps: maps.slice(0, MAPS_PER_REGION) }
}

function toMap({ shop, state }: any, region: string): MapItem {
  return {
    region, slug: shop.slug, title: shop.title, blurb: shop.blurb, order: shop.order ?? 99, status: shop.status ?? 'draft',
    orientation: state.print.orientation, scale: state.print.scale,
    image: `/maps/${region}/${shop.slug}.webp`, sheet: `/maps/${region}/${shop.slug}-sheet.webp`, corner: `/maps/${region}/${shop.slug}-corner.webp`,
  }
}

export function findMap(region: unknown, slug: unknown): MapItem | null {
  if (typeof region !== 'string' || typeof slug !== 'string') return null
  return getRegion(region)?.maps.find(m => m.slug === slug) ?? null
}

/** The maps on the home page, as "region/map" in content/home.json. One that's gone is skipped. */
export function exampleMaps(): MapItem[] {
  const { examples } = read(join(ROOT, 'home.json')) as { examples: string[] }
  return examples.map(e => findMap(...(e.split('/') as [string, string]))).filter(m => m !== null)
}

export const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`
