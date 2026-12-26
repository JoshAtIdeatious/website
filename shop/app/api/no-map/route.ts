import { getRegion, regionSlugs } from '../../../lib/catalogue.ts'
import { findRegions } from '../../../lib/search.ts'
import { keepSearch, tidy } from '../../../lib/searches.ts'

/** Keeps a search that found no map. It always answers the same, as the visitor has nothing to do about it. */
export async function POST(request: Request) {
  const done = new Response(null, { status: 204 })
  const site = request.headers.get('sec-fetch-site')
  if ((site && site !== 'same-origin') || (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production')) return done
  const words = tidy(await request.text().catch(() => ''))
  if (!words || findRegions(regionSlugs().flatMap(s => getRegion(s)!.maps), words).length) return done
  try { await keepSearch(words) } catch (e) { console.error('search not kept', e) }
  return done
}
