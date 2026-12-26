// Josh's own page for framing the shop's maps. Nothing links to it and it can't change anything: it makes text to
// paste into the project chat (README, "Frame a map").
import type { Metadata } from 'next'
import { frames } from '../../lib/catalogue.ts'
import '../design/design.css'
import './frames.css'
import { Frames } from './frames.tsx'

export const metadata: Metadata = { title: 'Frame the maps', robots: { index: false, follow: false } }
const FONTS = 'https://fonts.googleapis.com/css2?family=Barlow:wght@400;500;600;700&family=Barlow+Condensed:wght@600;700&family=Libre+Caslon+Text:wght@700&display=swap'

export default function FramesPage() {
  return (
    <>
      <link rel="stylesheet" href={FONTS} precedence="default" />
      <link rel="stylesheet" href="/map/vendor/maplibre-gl.css" precedence="default" />
      <Frames linzKey={process.env.LINZ_KEY ?? ''} maps={frames()} />
    </>
  )
}
