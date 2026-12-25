import type Stripe from 'stripe'
import { findMap } from '../../../lib/catalogue.ts'
import { customPrint, designOf } from '../../../lib/custom.ts'
import { toOrder } from '../../../lib/orders.ts'
import { sendToPrinter } from '../../../lib/printer.ts'
import { stripe } from '../../../lib/stripe.ts'

// Stripe retries for days on any non-2xx answer, so an order is only marked as
// handed over (on its payment in Stripe) once the printer step has worked.
export async function POST(request: Request) {
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) return new Response('Not set up', { status: 503 })
  const client = stripe()
  let event: Stripe.Event
  try {
    event = client.webhooks.constructEvent(await request.text(), request.headers.get('stripe-signature') ?? '', process.env.STRIPE_WEBHOOK_SECRET)
  } catch {
    return new Response('Bad signature', { status: 400 })
  }
  if (event.type !== 'checkout.session.completed' && event.type !== 'checkout.session.async_payment_succeeded') return new Response('Ignored')

  const { id } = event.data.object
  try {
    const session = await client.checkout.sessions.retrieve(id, { expand: ['line_items', 'payment_intent'] })
    if (!session.metadata?.map) return new Response('Not a map order')          // other sales on the same Stripe account
    if (session.payment_status !== 'paid') return new Response('Not paid yet')
    const payment = session.payment_intent as Stripe.PaymentIntent | null
    if (payment?.metadata.printer) return new Response('Already sent')

    const design = await designOf(session.metadata)
    const map = design ? customPrint(design) : findMap(session.metadata.region, session.metadata.map, session.metadata.style, session.metadata.season)
    if (!map) throw new Error(`Paid for a map that’s no longer in the shop: ${session.metadata.map}`)
    const order = toOrder(session, map, JSON.parse(process.env.PRINT_FILES || '{}'))
    if (design) order.design = { json: JSON.stringify(design), link: `${process.env.SITE_URL || new URL(request.url).origin}/design?order=${id}` }
    const printer = await sendToPrinter(order)
    if (payment) await client.paymentIntents.update(payment.id, { metadata: { printer } })
    return new Response('Sent')
  } catch (e) {
    console.error('order', id, e)
    return new Response('Try again', { status: 500 })
  }
}
