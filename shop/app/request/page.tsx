import type { Metadata } from 'next'
import Link from 'next/link'
import { RequestForm } from './request-form.tsx'

export const metadata: Metadata = { title: 'Request a custom map', description: 'Tell us the place and we’ll make a printed trail map of it.' }

export default function RequestPage() {
  return (
    <div className="ask">
      <div>
        <h1>A map of your place</h1>
        <p className="lede">Tell us where, and what matters there. We’ll write back with a preview and a price before you pay anything.</p>
        <p>Rather do it yourself? <Link href="/design">Design your own map</Link> and see it on a wall as you go.</p>
      </div>
      <RequestForm />
    </div>
  )
}
