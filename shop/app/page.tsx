import Image from 'next/image'
import Link from 'next/link'
import { exampleMaps, getRegion, money, prices, regionSlugs, type MapItem } from '../lib/catalogue.ts'
import { MapCredit } from './credit.tsx'
import { HeroVideo } from './hero-video.tsx'
import { HomeSearch } from './home-search.tsx'
import { Marker } from './layout.tsx'

export default function Home() {
  // Regions with the most maps first, then by name.
  const regions = regionSlugs().map(s => getRegion(s)!).filter(r => r.maps.length).sort((a, b) => b.maps.length - a.maps.length || a.name.localeCompare(b.name, 'en-NZ'))
  const examples = exampleMaps()
  const shown = new Set(examples.map(m => m.image))
  // Show maps the examples haven't, where the region has enough of them.
  const fan = (maps: MapItem[]) => [...maps].sort((a, b) => Number(shown.has(a.image)) - Number(shown.has(b.image))).slice(0, 3)
  const searched = regions.flatMap(r => r.maps).map(({ region, slug, title, blurb, scale, places, image, href }) => ({ region, slug, title, blurb, scale, places, image, href }))
  const from = Math.min(...prices().map(p => p.cents))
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
          <ul>
            {examples.map(m => (
              <li key={m.file} className={`examples__${m.orientation}`}>
                <Link href={m.href}>
                  <Image src={m.image} alt="" width={m.orientation === 'portrait' ? 1271 : 1800} height={m.orientation === 'portrait' ? 1800 : 1271} sizes={m.orientation === 'portrait' ? '(max-width: 700px) 50vw, 25vw' : '(max-width: 700px) 100vw, 50vw'} />
                  <span>{m.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="regions" id="regions">
        <h2>Choose a region</h2>
        <ul>
          {regions.map(r => (
            <li key={r.slug} className={r.maps.length > 1 ? 'regions__big' : undefined}>
              <Link href={`/${r.slug}`}>
                <span className="regions__fan">
                  {fan(r.maps).map(m => <Image key={m.slug} src={m.image} alt="" width={m.orientation === 'portrait' ? 420 : 594} height={m.orientation === 'portrait' ? 594 : 420} sizes="(max-width: 700px) 45vw, 380px" />)}
                </span>
                <strong>{r.name}</strong>
                <span>{r.maps.length > 1 ? `${r.maps.length} maps, satellite or illustrated, from ${money(from)} delivered` : r.area}</span>
              </Link>
            </li>
          ))}
          <li className="regions__ask">
            <strong>Custom map</strong>
            <p>Request a trail map of anywhere else in New Zealand.</p>
            <Link className="button button--quiet" href="/request">Request a custom map</Link>
          </li>
        </ul>
      </section>
    </>
  )
}
