import Image from 'next/image'
import Link from 'next/link'
import { exampleMaps, getRegion, money, prices, regionSlugs, type MapItem } from '../lib/catalogue.ts'
import { HeroVideo } from './hero-video.tsx'
import { Marker } from './layout.tsx'

export default function Home() {
  const regions = regionSlugs().map(s => getRegion(s)!).filter(r => r.maps.length)
  const examples = exampleMaps()
  const shown = new Set(examples.map(m => m.image))
  // Show maps the examples haven't, where the region has enough of them.
  const fan = (maps: MapItem[]) => [...maps].sort((a, b) => Number(shown.has(a.image)) - Number(shown.has(b.image))).slice(0, 3)
  const from = Math.min(...prices().map(p => p.cents))
  return (
    <>
      <section className="hero">
        <HeroVideo />
        <div className="hero__card">
          <h1>For planning your next adventure, and remembering every trail.</h1>
          <p>Trail maps of your part of New Zealand, printed to order in very high resolution.</p>
          <Link className="button" href="#regions">Find your region<Marker /></Link>
        </div>
      </section>
      <p className="hero__credit"><a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017), CC BY 4.0. Imagery: Toitū Te Whenua LINZ, CC BY 4.0, contains modified Copernicus Sentinel data. Trails © OpenStreetMap contributors.</p>

      {examples.length > 0 && (
        <section className="examples">
          <h2>A few of the maps</h2>
          <ul>
            {examples.map(m => (
              <li key={m.slug} className={`examples__${m.orientation}`}>
                <Link href={`/${m.region}?map=${m.slug}`}>
                  <Image src={m.image} alt="" width={m.orientation === 'portrait' ? 1271 : 1800} height={m.orientation === 'portrait' ? 1800 : 1271} sizes={m.orientation === 'portrait' ? '(max-width: 700px) 50vw, 25vw' : '(max-width: 700px) 100vw, 50vw'} />
                  <span>{m.title}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="regions" id="regions">
        <h2>Pick your patch</h2>
        <ul>
          {regions.map(r => (
            <li key={r.slug}>
              <Link href={`/${r.slug}`}>
                <span className="regions__fan">
                  {fan(r.maps).map(m => <Image key={m.slug} src={m.image} alt="" width={m.orientation === 'portrait' ? 420 : 594} height={m.orientation === 'portrait' ? 594 : 420} sizes="(max-width: 700px) 45vw, 380px" />)}
                </span>
                <strong>{r.name}</strong>
                <span>{r.maps.length} maps, from {money(from)} delivered</span>
              </Link>
            </li>
          ))}
          <li className="regions__ask">
            <strong>Somewhere else?</strong>
            <p>Your valley, your farm, the hut you proposed at. Tell us where and we’ll draw it.</p>
            <Link className="button button--quiet" href="/request">Request a custom map</Link>
          </li>
        </ul>
      </section>
    </>
  )
}
