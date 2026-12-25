// How a region's map can be drawn. A look is a style and a season, "illustrated-summer".
// "satellite-summer" is the saved map as it is; the rest are laid over it by content/looks/<look>.json.
export const STYLES = {
  satellite: { name: 'Satellite', line: 'Real photos from above' },
  illustrated: { name: 'Illustrated', line: 'Forest, rock, snow and water as clean shapes' },
}
export const SEASONS = {
  summer: { name: 'Summer' },
  winter: { name: 'Winter' },
}
export type Style = keyof typeof STYLES
export type Season = keyof typeof SEASONS
export type LookKey = `${Style}-${Season}`
export const lookKey = (style: Style, season: Season): LookKey => `${style}-${season}`
/** What pictures and print files of a map in this look are called: the usual style and season go without saying. */
export const fileName = (slug: string, look: string) => [slug, ...look.split('-').filter(p => p !== 'satellite' && p !== 'summer')].join('-')
