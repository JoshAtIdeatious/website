import type { Metadata } from 'next'
import Link from 'next/link'
import type { ReactNode } from 'react'
import '@fontsource-variable/overpass'
import './globals.css'
import { FromTracker } from './from-tracker.tsx'
import { TopBar } from './top-bar.tsx'

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || 'http://localhost:3000'),
  title: { default: 'trailmap.nz: printed trail maps of New Zealand', template: '%s | trailmap.nz' },
  description: 'Printed trail maps of New Zealand, satellite or illustrated. Delivery in New Zealand included.',
  robots: process.env.PUBLIC ? undefined : { index: false },
}

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-NZ">
      <body>
        <FromTracker />
        <TopBar>
          <Link href="/" className="wordmark"><Marker />trailmap.nz</Link>
          <nav><Link href="/#regions">Regions</Link><Link href="/request">Custom map</Link></nav>
        </TopBar>
        <main>{children}</main>
      </body>
    </html>
  )
}

/** The orange triangle nailed to trees along New Zealand tracks. */
export function Marker() {
  return <svg className="marker" viewBox="0 0 20 22" aria-hidden="true"><path d="M2.5 1.5 18 11 2.5 20.5Z" /></svg>
}
