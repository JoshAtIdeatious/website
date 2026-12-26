import Image from 'next/image'
import Link from 'next/link'
import type { CSSProperties } from 'react'
import { shares } from '../lib/collage.ts'
import type { Orientation } from '../lib/products.ts'

const LONG = 1800, SHORT = 1271          // the map pictures, A-size sheets
export const shapeOf = (o: Orientation) => o === 'portrait' ? SHORT / LONG : LONG / SHORT

export type Tile = { href: string; image: string; orientation: Orientation; title: string; line?: string }

/** Maps side by side at one height, filling each row, with their names on them. */
export function Collage({ tiles }: { tiles: Tile[] }) {
  const at = shares(tiles.map(t => shapeOf(t.orientation)))
  return (
    <ul className="collage">
      {tiles.map((t, i) => {
        const [phone, tablet, computer, wide] = at[i], vw = (s: { share: number }) => `${Math.ceil(s.share * 100)}vw`
        const style = Object.fromEntries(at[i].flatMap(({ share, gaps }, n) => [[`--share-${n}`, share.toFixed(5)], [`--gaps-${n}`, gaps]]))
        return (
          <li key={t.href} style={style as CSSProperties}>
            <Link href={t.href}>
              <Image src={t.image} alt="" width={t.orientation === 'portrait' ? SHORT : LONG} height={t.orientation === 'portrait' ? LONG : SHORT}
                sizes={`(max-width: 599px) ${vw(phone)}, (max-width: 959px) ${vw(tablet)}, (max-width: 1799px) ${vw(computer)}, ${vw(wide)}`} />
              <span className="collage__name"><strong>{t.title}</strong>{t.line && <span>{t.line}</span>}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}
