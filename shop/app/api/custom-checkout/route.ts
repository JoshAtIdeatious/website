import { prices } from '../../../lib/catalogue.ts'
import { startCheckout } from '../../../lib/checkout.ts'
import { customMap } from '../../../lib/custom.ts'

const fail = (error: string) => Response.json({ error }, { status: 400 })

export async function POST(request: Request) {
  const text = await request.text().catch(() => '')
  if (text.length > 300_000) return fail('This design is too big. Try a shorter or simpler route.')
  let body: any = null
  try { body = JSON.parse(text) } catch { /* answered below */ }
  const price = prices().find(p => p.size === body?.size && p.material === body?.material)
  if (!price) return fail('We couldn’t find that size. Reload the page and try again.')
  let custom
  try { custom = await customMap(body.design) } catch (e) { return fail((e as Error).message) }
  return startCheckout(request, custom.map, price, body.from)
}
