import Link from 'next/link'
import { exampleMaps, getRegion, money, prices, regionSlugs } from '../lib/catalogue.ts'
import { arrange } from '../lib/collage.ts'
import { Collage, shapeOf } from './collage.tsx'
import { MapCredit } from './credit.tsx'
import { HeroVideo } from './hero-video.tsx'
import { HomeSearch } from './home-search.tsx'
import { Marker } from './layout.tsx'

export default function Home() {
  // Regions with the most maps first, then by name.
  const regions = regionSlugs().map(s => getRegion(s)!).filter(r => r.maps.length).sort((a, b) => b.maps.length - a.maps.length || a.name.localeCompare(b.name, 'en-NZ'))
  const examples = exampleMaps()
  const shown = new Set(examples.map(m => m.image))
  const from = Math.min(...prices().map(p => p.cents))
  // Each region shows a map the examples haven't, where it has one.
  const tiles = regions.map(r => {
    const { image, orientation } = r.maps.find(m => !shown.has(m.image)) ?? r.maps[0]
    return { href: `/${r.slug}`, image, orientation, title: r.name, line: r.maps.length > 1 ? `${r.maps.length} maps, from ${money(from)} delivered` : r.area }
  })
  const searched = regions.flatMap(r => r.maps).map(({ region, slug, title, blurb, scale, places, image, href }) => ({ region, slug, title, blurb, scale, places, image, href }))
  return (
    <>
      <section className="hero">
        <HeroVideo />
        <div className="hero__card">
          <h1>For planning your next adventure, and remembering every trail.</h1>
          <Link className="button" href="#regions">Get yours<Marker /></Link>
          <HomeSearch maps={searched} />
        </div>
      </section>
      <p className="credit"><MapCredit /></p>

      {examples.length > 0 && (
        <section className="examples">
          <h2>A few of the maps</h2>
          <Collage tiles={examples} />
        </section>
      )}

      <section className="regions" id="regions">
        <h2>Choose a region</h2>
        <Collage tiles={arrange(tiles, t => shapeOf(t.orientation))} />
        <div className="regions__ask">
          <h3>Custom map</h3>
          <p>Request a trail map of anywhere else in New Zealand.</p>
          <Link className="button button--quiet" href="/request">Request a custom map</Link>
        </div>
      </section>
    </>
  )
}
