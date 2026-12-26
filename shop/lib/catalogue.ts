// The shop's content. Every folder in content/regions is a region page, and every
// saved Trail Map Studio project in it (*.tmap.json) is a map on that page, in one or more looks (looks.ts).
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileName, inLook, type LookKey, type Season, type Style } from './looks.ts'
import type { Material, Orientation, Price, Size } from './products.ts'

export const MAPS_PER_REGION = 6

/** One way a map is drawn. Each is its own print, so each is checked and sold on its own. */
export type Look = {
  style: Style
  season: Season
  /** Josh checks each look of each map at full print detail before it goes live. Drafts show on the site but can't be bought with a live Stripe key. */
  status: 'live' | 'draft'
  /** what its pictures and print files are called */
  file: string
  image: string
  /** the sheet with MARGIN of extra map all round, and its top left corner in detail (lib/pictures.ts) */
  sheet: string
  corner: string
}
/** A map in one of its looks. */
export type MapItem = Look & {
  region: string
  slug: string
  title: string
  /** the title with its style, and its season where there's a choice of them */
  name: string
  blurb: string
  order: number
  orientation: Orientation
  scale: number
  looks: Look[]
  /** towns, tracks and peaks on it, for finding it by */
  places: string[]
  /** its page, with this look chosen */
  href: string
}
export type Region = {
  slug: string; name: string; area: string; intro: string; maps: MapItem[]
  /** maps that were renamed or merged: old slug to "slug" or "slug/style" */
  moved?: Record<string, string>
}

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

/** Where a map's sheet sits on the ground, for the framing page. scale is on an A1. */
export type Frame = { id: string; name: string; at: [number, number]; scale: number; shape: Orientation; turn: number; photo: string; winter: boolean }
export function frames(): Frame[] {
  return regionSlugs().flatMap(region => {
    const dir = join(ROOT, 'regions', region)
    return readdirSync(dir).filter(f => f.endsWith('.tmap.json')).map(f => ({ ...read(join(dir, f)), region })).sort((a, b) => a.shop.order - b.shop.order)
  }).map(({ shop, state, region }) => ({ id: `${region}/${shop.slug}`, name: shop.title, at: state.view.center, scale: state.print.scale, shape: state.print.orientation, turn: state.print.turn ?? 0,
    photo: state.imagery.base === 'blend' ? state.imagery.blend.photo : state.imagery.base, winter: Object.keys(shop.looks).some(l => l.includes('winter')) }))
}

function toMap({ shop, state }: any, region: string): MapItem {
  const drawn = read(join(ROOT, 'drawn.json'))          // changes with the picture, so no cache shows an old one
  const { slug, title, blurb } = shop, { orientation, scale } = state.print
  const looks = Object.entries(shop.looks as Record<LookKey, Look['status']>).map(([key, status]): Look => {
    const [style, season] = key.split('-') as [Style, Season], file = fileName(slug, key), at = `/maps/${region}/${file}`, v = `?v=${drawn[`${region}/${file}`]}`
    return { style, season, status, file, image: `${at}.webp${v}`, sheet: `${at}-sheet.webp${v}`, corner: `${at}-corner.webp${v}` }
  })
  return inLook({ region, slug, title, blurb, order: shop.order ?? 99, places: shop.places ?? [], orientation, scale, looks }, looks[0])
}

/** The map in the look asked for. Asking for none gets its first; asking for one it hasn't gets nothing. */
export function findMap(region: unknown, slug: unknown, style?: unknown, season?: unknown): MapItem | null {
  if (typeof region !== 'string' || typeof slug !== 'string') return null
  const found = getRegion(region), [now, movedStyle] = (found?.moved?.[slug] ?? slug).split('/')
  const map = found?.maps.find(m => m.slug === now), want = style ?? movedStyle
  const look = map?.looks.find(l => (!want || l.style === want) && (!season || l.season === season))
  return map && look ? inLook(map, look) : null
}

/** The maps on the home page, as "region/map" or "region/map/style" in content/home.json. One that's gone is skipped. */
export function exampleMaps(): MapItem[] {
  const { examples } = read(join(ROOT, 'home.json')) as { examples: string[] }
  return examples.map(e => findMap(...(e.split('/') as [string, string, string?]))).filter(m => m !== null)
}

export const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`
