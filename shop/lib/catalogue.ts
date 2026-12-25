// The shop's content. Every folder in content/regions is a region page, and every
// saved Trail Map Studio project in it (*.tmap.json) is a map on that page.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export type Size = 'A1' | 'A0'
export const SIZES: Record<Size, { long: number; short: number }> = {
  A1: { long: 84.1, short: 59.4 },
  A0: { long: 118.9, short: 84.1 },
}
export const MAPS_PER_REGION = 6

export type MapItem = {
  region: string
  slug: string
  title: string
  blurb: string
  order: number
  /** draft maps show on the site but can't be bought with a live Stripe key */
  status: 'live' | 'existing' | 'draft'
  orientation: 'portrait' | 'landscape'
  scale: number
  image: string
  detail: string
}
export type Region = { slug: string; name: string; area: string; intro: string; maps: MapItem[] }
export type Price = { size: Size; cents: number; confirmed: boolean }

const ROOT = join(process.cwd(), 'content')
const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))

export function prices(): Price[] {
  const { sizes } = read(join(ROOT, 'prices.json'))
  return Object.entries(sizes).map(([size, p]) => ({ size: size as Size, ...(p as { cents: number; confirmed: boolean }) }))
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
    image: `/maps/${region}/${shop.slug}.webp`, detail: `/maps/${region}/${shop.slug}-detail.webp`,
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
