import type { MapItem } from './catalogue.ts'

// Wanaka finds Wānaka, and "routeburn-track" finds Routeburn Track.
const plain = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f’']/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
/** Every word typed starts a word in the name. */
const matches = (name: string, words: string[]) => { const parts = plain(name).split(' '); return words.every(w => parts.some(p => p.startsWith(w))) }

/** Regions whose name, or a place on them, matches what was typed. Names come first, then the closest look at the place. */
export function findRegions(maps: MapItem[], typed: string): { map: MapItem; place?: string }[] {
  const words = plain(typed).split(' ').filter(Boolean)
  if (!words.length) return typed.trim() ? [] : maps.map(map => ({ map }))
  const named = maps.filter(m => matches(m.title, words)).map(map => ({ map }))
  const showing = maps.filter(m => !matches(m.title, words)).sort((a, b) => a.scale - b.scale)
    .flatMap(map => { const place = map.places.find(p => matches(p, words)); return place ? [{ map, place }] : [] })
  return [...named, ...showing]
}
