import type Stripe from 'stripe'
import type { MapItem } from './catalogue.ts'
import { MATERIALS, SIZES, type Material, type Price } from './products.ts'

/** Where the visitor came from, e.g. trailmap.nz/queenstown?from=cafe-name */
export const cleanFrom = (v: unknown) => (typeof v === 'string' ? v.toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 60) : '') || 'direct'

/** What a printer needs to know of a map: one of the shop's, or a customer's own design (custom.ts). */
export type Printable = Pick<MapItem, 'name' | 'file' | 'orientation'>
export type ForSale = Printable & Pick<MapItem, 'region' | 'slug' | 'season' | 'status' | 'href'> & {
  style: MapItem['style'] | 'blank'
  image?: string
  /** more to keep with the order, on top of the usual */
  extra?: Record<string, string>
}

/** Why this can't be sold for real money yet, or null when it can. */
export function notForSale(map: Pick<ForSale, 'name' | 'status'>, price: Price, secretKey: string): string | null {
  if (!/^(sk|rk)_live_/.test(secretKey)) return null
  if (map.status !== 'live') return `${map.name} hasn’t been checked for sale yet`
  if (!price.confirmed) return `The ${price.size} ${MATERIALS[price.material].order} price hasn’t been confirmed`
  return null
}

export function checkoutParams(map: ForSale, price: Price, from: string, site: string): Stripe.Checkout.SessionCreateParams {
  const { long, short } = SIZES[price.size], what = `${price.size} ${MATERIALS[price.material].order}`
  const metadata = { region: map.region, map: map.slug, style: map.style, season: map.season, size: price.size, material: price.material, from }
  return {
    mode: 'payment',
    line_items: [{
      quantity: 1,
      adjustable_quantity: { enabled: true, minimum: 1, maximum: 10 },
      price_data: {
        currency: 'nzd',
        unit_amount: price.cents,
        product_data: {
          name: `${map.name}, ${what}`,
          description: `${long} × ${short} cm. ${MATERIALS[price.material].line}. Made to order, delivery in New Zealand included.`,
          ...(map.image && site.startsWith('https://') ? { images: [`${site}${map.image}`] } : {}),
        },
      },
    }],
    shipping_address_collection: { allowed_countries: ['NZ'] },
    phone_number_collection: { enabled: true },         // couriers want one
    metadata: { ...metadata, ...map.extra },
    payment_intent_data: { metadata, description: `${map.name} (${what})` },
    success_url: `${site}/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}${map.href}&size=${price.size}&material=${price.material}`,
  }
}

export type Order = {
  id: string
  map: Printable
  size: Price['size']
  material: Material
  quantity: number
  paid: string
  from: string
  email: string
  phone: string
  name: string
  address: { line1: string; line2: string; city: string; state: string; postcode: string; country: string }
  printFile: string | null
  /** a customer's own design, to print from */
  design?: { json: string; link: string }
}

export function toOrder(s: Stripe.Checkout.Session, map: Printable, printFiles: Record<string, string>): Order {
  const ship = s.collected_information?.shipping_details
  if (!ship?.address) throw new Error(`Order ${s.id} has no delivery address`)
  const a = ship.address, size = s.metadata!.size as Price['size'], material = (s.metadata!.material ?? 'paper') as Material
  return {
    id: s.id, map, size, material,
    quantity: s.line_items?.data[0]?.quantity ?? 1,
    paid: `$${((s.amount_total ?? 0) / 100).toFixed(2)} ${(s.currency ?? 'nzd').toUpperCase()}`,
    from: s.metadata?.from ?? 'direct',
    email: s.customer_details?.email ?? '', phone: s.customer_details?.phone ?? '', name: ship.name,
    address: { line1: a.line1 ?? '', line2: a.line2 ?? '', city: a.city ?? '', state: a.state ?? '', postcode: a.postal_code ?? '', country: a.country ?? 'NZ' },
    printFile: printFiles[`${map.file}-${size}${material === 'canvas' ? '-canvas' : ''}`] ?? null,        // a canvas file carries extra map for its sides
  }
}
