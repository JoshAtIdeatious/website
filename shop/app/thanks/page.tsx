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
    <div className="note"><h1>Order not found</h1><p>If you’ve paid, check your email for a receipt from Stripe. If you didn’t finish paying, you haven’t been charged.</p><Link className="button" href="/">Back to the maps</Link></div>
  )
  const custom = session.metadata?.map === 'custom'
  const map = findMap(session.metadata?.region, session.metadata?.map, session.metadata?.style, session.metadata?.season)
  return (
    <div className="note">
      <h1>Thank you for your order</h1>
      <p>{map ? `${map.name} (${session.metadata?.size} ${MATERIALS[(session.metadata?.material ?? 'paper') as Material].order})` : custom ? `Your own map (${session.metadata?.size} ${MATERIALS[(session.metadata?.material ?? 'paper') as Material].order})` : 'Your map'} will now be printed{session.customer_details?.email ? `. We’ll email ${session.customer_details.email} if we have any questions` : ''}.</p>
      <Link className="button" href={map ? `/${map.region}` : '/'}>Back to the maps</Link>
    </div>
  )
}
