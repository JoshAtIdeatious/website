import type { Metadata } from 'next'
import Link from 'next/link'
import { findMap } from '../../lib/catalogue.ts'
import { MATERIALS, type Material } from '../../lib/products.ts'
import { stripe } from '../../lib/stripe.ts'

export const metadata: Metadata = { title: 'Thank you', robots: { index: false } }

export default async function Thanks({ searchParams }: { searchParams: Promise<{ session_id?: string }> }) {
  const { session_id } = await searchParams
  const session = session_id && process.env.STRIPE_SECRET_KEY ? await stripe().checkout.sessions.retrieve(session_id).catch(() => null) : null
  if (session?.status !== 'complete') return (
    <div className="note"><h1>No order here</h1><p>If you’ve just paid, Stripe will have emailed your receipt. Otherwise nothing has been charged.</p><Link className="button" href="/">Back to the maps</Link></div>
  )
  const custom = session.metadata?.map === 'custom'
  const map = findMap(session.metadata?.region, session.metadata?.map, session.metadata?.style, session.metadata?.season)
  return (
    <div className="note">
      <h1>Thank you. Clear some wall.</h1>
      <p>{map ? `${map.name} (${session.metadata?.size} ${MATERIALS[(session.metadata?.material ?? 'paper') as Material].order})` : custom ? `Your own map (${session.metadata?.size} ${MATERIALS[(session.metadata?.material ?? 'paper') as Material].order})` : 'Your map'} is off to be made{session.customer_details?.email ? `, and we’ll write to ${session.customer_details.email} if we need anything` : ''}.</p>
      <Link className="button" href={map ? `/${map.region}` : '/'}>Back to the maps</Link>
    </div>
  )
}
