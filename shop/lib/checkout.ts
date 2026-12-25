import { checkoutParams, cleanFrom, notForSale, type ForSale } from './orders.ts'
import type { Price } from './products.ts'
import { stripe } from './stripe.ts'

const fail = (status: number, error: string) => Response.json({ error }, { status })

/** Opens Stripe's payment page for a map, or says why it can't. */
export async function startCheckout(request: Request, map: ForSale, price: Price, from: unknown) {
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return fail(503, 'The shop isn’t taking orders yet. Check back soon.')
  const blocked = notForSale(map, price, key)
  if (blocked) return fail(409, `${blocked}, so it can’t be ordered yet.`)

  try {
    const site = process.env.SITE_URL || new URL(request.url).origin
    const session = await stripe().checkout.sessions.create(checkoutParams(map, price, cleanFrom(from), site))
    return Response.json({ url: session.url })
  } catch (e) {
    console.error('checkout', e)
    return fail(502, 'The payment page didn’t open. You haven’t been charged. Try again in a minute.')
  }
}
