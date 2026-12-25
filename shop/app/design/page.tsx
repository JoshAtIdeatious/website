import type { Metadata } from 'next'
import { prices } from '../../lib/catalogue.ts'
import { MapCredit } from '../credit.tsx'
import { Designer } from './designer.tsx'
import { Workbench } from './workbench.tsx'
import './design.css'

export const metadata: Metadata = { title: 'Design your own trail map', description: 'Design a printed trail map of any place in New Zealand. Choose the area, style, trails, size and material.' }

// Lettering for the maps themselves, the same as on the prints.
const FONTS = 'https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700&family=Barlow+Condensed:wght@600;700&family=Libre+Caslon+Text:wght@700&family=Caveat:wght@500;600;700&display=swap'

export default function DesignPage() {
  return (
    <>
      <link rel="stylesheet" href={FONTS} precedence="default" />
      <link rel="stylesheet" href="/map/vendor/maplibre-gl.css" precedence="default" />
      <Designer linzKey={process.env.LINZ_KEY ?? ''} prices={prices().map(({ size, material, cents }) => ({ size, material, cents }))}
        workbench={<Workbench />} credit={<p className="credit credit--end"><MapCredit /></p>} />
    </>
  )
}
