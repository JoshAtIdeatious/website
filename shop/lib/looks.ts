// How a region's map can be drawn. A look is a style and a season, "illustrated-summer".
// "satellite-summer" is the saved map as it is; the rest are laid over it by content/looks/<look>.json.
import type { Look, MapItem } from './catalogue.ts'

export const STYLES = {
  satellite: { name: 'Satellite', line: 'Satellite and aerial imagery' },
  illustrated: { name: 'Illustrated', line: 'Forest, rock, snow and water as clean shapes' },
}
// Winter in Satellite is a blend (see trail-maps/README.md), so never call it a photograph taken in winter.
export const SEASONS = {
  summer: { name: 'Summer', line: { satellite: '', illustrated: '' } },
  winter: { name: 'Winter', line: { satellite: 'Real winter snow from satellite, sharpened with aerial photos', illustrated: 'The real winter snow line, in white' } },
}
export type Style = keyof typeof STYLES
export type Season = keyof typeof SEASONS
export type LookKey = `${Style}-${Season}`
/** What pictures and print files of a map in this look are called: the usual style and season go without saying. */
export const fileName = (slug: string, look: string) => [slug, ...look.split('-').filter(p => p !== 'satellite' && p !== 'summer')].join('-')

/** The same map, drawn another way. */
export function inLook(map: Omit<MapItem, keyof Look | 'name' | 'href'>, look: Look): MapItem {
  const { title, region, slug, looks } = map, { style, season } = look
  const inSeason = new Set(looks.map(l => l.season)).size > 1 ? ` in ${SEASONS[season].name.toLowerCase()}` : ''
  return { ...map, ...look, name: `${title}, ${STYLES[style].name.toLowerCase()}${inSeason}`, href: `/${region}?${new URLSearchParams({ map: slug, style, season })}` }
}

/** The look of this map nearest to the one asked for: the style matters more than the season. */
export const closest = (map: MapItem, style?: string | null, season?: string | null): Look =>
  map.looks.find(l => l.style === style && l.season === season) ?? map.looks.find(l => l.style === style) ?? map.looks.find(l => l.season === season) ?? map.looks[0]
