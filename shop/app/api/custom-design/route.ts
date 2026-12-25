import { designOf } from '../../../lib/custom.ts'
import { stripe } from '../../../lib/stripe.ts'

// Opens an order's design in the map builder, for the link in the order email. It gives out the design and nothing
// about the buyer, to someone who holds the order's long unguessable id.
export async function GET(request: Request) {
  const id = new URL(request.url).searchParams.get('order') ?? ''
  if (!process.env.STRIPE_SECRET_KEY || !/^cs_\w+$/.test(id)) return Response.json({ error: 'No such order' }, { status: 404 })
  const session = await stripe().checkout.sessions.retrieve(id).catch(() => null)
  const design = await designOf(session?.metadata).catch(() => null)
  return design ? Response.json({ design }) : Response.json({ error: 'No such order' }, { status: 404 })
}
