import { findMap, prices } from '../../../lib/catalogue.ts'
import { checkoutParams, cleanFrom, notForSale } from '../../../lib/orders.ts'
import { stripe } from '../../../lib/stripe.ts'

const fail = (status: number, error: string) => Response.json({ error }, { status })

export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const map = findMap(body?.region, body?.map, body?.style, body?.season)
  const price = prices().find(p => p.size === body?.size && p.material === (body?.material ?? 'paper'))
  if (!map || !price) return fail(400, 'We couldn’t find that map. Reload the page and try again.')

  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return fail(503, 'The shop isn’t taking orders yet. Check back soon.')
  const blocked = notForSale(map, price, key)
  if (blocked) return fail(409, `${blocked}, so it can’t be ordered yet.`)

  try {
    const site = process.env.SITE_URL || new URL(request.url).origin
    const session = await stripe().checkout.sessions.create(checkoutParams(map, price, cleanFrom(body.from), site))
    return Response.json({ url: session.url })
  } catch (e) {
    console.error('checkout', e)
    return fail(502, 'The payment page didn’t open. You haven’t been charged. Try again in a minute.')
  }
}
