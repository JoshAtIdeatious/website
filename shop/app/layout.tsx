import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import '@fontsource-variable/overpass'
import './globals.css'
import { FromTracker } from './from-tracker.tsx'

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || 'http://localhost:3000'),
  title: { default: 'trailmap.nz: printed trail maps of New Zealand', template: '%s | trailmap.nz' },
  description: 'High resolution trail maps of your part of New Zealand, printed to order for your wall.',
  robots: process.env.PUBLIC ? undefined : { index: false },
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-NZ">
      <body>
        <FromTracker />
        <header className="top">
          <Link href="/" className="wordmark"><Marker />trailmap.nz</Link>
          <nav><Link href="/#regions">Regions</Link><Link href="/request">Custom map</Link></nav>
        </header>
        <main>{children}</main>
        <footer className="foot">
          <p>Maps made from Toitū Te Whenua LINZ imagery and topographic data (CC BY 4.0), Department of Conservation tracks and huts (CC BY 4.0) and trails © OpenStreetMap contributors (ODbL). None of them endorse these maps.</p>
          <p>trailmap.nz is made and sold by <a href="https://ideatious.com">Ideatious</a>.</p>
          <p>Made for walls. Take a proper topo map into the hills.</p>
        </footer>
      </body>
    </html>
  )
}

/** The orange triangle nailed to trees along New Zealand tracks. */
export function Marker() {
  return <svg className="marker" viewBox="0 0 20 22" aria-hidden="true"><path d="M2.5 1.5 18 11 2.5 20.5Z" /></svg>
}
