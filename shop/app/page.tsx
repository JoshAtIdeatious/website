import Image from 'next/image'
import Link from 'next/link'
import { getRegion, money, prices, regionSlugs } from '../lib/catalogue.ts'
import { HeroVideo } from './hero-video.tsx'
import { Marker } from './layout.tsx'

export default function Home() {
  const regions = regionSlugs().map(s => getRegion(s)!).filter(r => r.maps.length)
  const from = Math.min(...prices().map(p => p.cents))
  return (
    <>
      <section className="hero">
        <HeroVideo />
        <div className="hero__card">
          <h1>For your wall, your heart, and your next adventure.</h1>
          <p>Trail maps of your part of New Zealand, printed to order in very high resolution.</p>
          <Link className="button" href="#regions">Find your region<Marker /></Link>
        </div>
      </section>
      <p className="hero__credit"><a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017), CC BY 4.0. Imagery: Toitū Te Whenua LINZ, CC BY 4.0, contains modified Copernicus Sentinel data. Huts: Department of Conservation, CC BY 4.0. Trails © OpenStreetMap contributors.</p>

      <section className="regions" id="regions">
        <h2>Pick your patch</h2>
        <ul>
          {regions.map(r => (
            <li key={r.slug}>
              <Link href={`/${r.slug}`}>
                <span className="regions__fan">
                  {r.maps.slice(0, 3).map(m => <Image key={m.slug} src={m.image} alt="" width={m.orientation === 'portrait' ? 420 : 594} height={m.orientation === 'portrait' ? 594 : 420} sizes="(max-width: 700px) 45vw, 380px" />)}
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
