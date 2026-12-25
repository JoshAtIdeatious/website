import { findMap, prices } from '../../../lib/catalogue.ts'
import { startCheckout } from '../../../lib/checkout.ts'

export async function POST(request: Request) {
  const body = await request.json().catch(() => null)
  const map = findMap(body?.region, body?.map, body?.style, body?.season)
  const price = prices().find(p => p.size === body?.size && p.material === (body?.material ?? 'paper'))
  if (!map || !price) return Response.json({ error: 'We couldn’t find that map. Reload the page and try again.' }, { status: 400 })
  return startCheckout(request, map, price, body.from)
}
