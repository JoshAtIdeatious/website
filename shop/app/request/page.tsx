import type { Metadata } from 'next'
import Link from 'next/link'
import { RequestForm } from './request-form.tsx'

export const metadata: Metadata = { title: 'Request a custom map', description: 'Request a printed trail map of anywhere in New Zealand.' }

export default function RequestPage() {
  return (
    <div className="ask">
      <div>
        <h1>Request a custom map</h1>
        <p className="lede">Tell us the place and what to show. We’ll email you a preview and a price before you pay.</p>
        <p>You can also <Link href="/design">design your own map</Link> online.</p>
      </div>
      <RequestForm />
    </div>
  )
}
