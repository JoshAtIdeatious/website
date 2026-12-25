import type { Order } from './orders.ts'
import { sendMail } from './mail.ts'
import { MATERIALS } from './products.ts'

/** Hands a paid order over for printing. Throws if nobody was told, so Stripe tries again. */
export async function sendToPrinter(o: Order, env = process.env): Promise<string> {
  let gelato = '', problem = ''
  if (env.PRINTER === 'gelato') {
    try { gelato = await gelatoDraft(o, env) } catch (e) { problem = `Not sent to Gelato: ${(e as Error).message}` }
  }
  await sendMail({
    subject: `${problem ? 'Action needed: ' : ''}New order, ${o.map.name} ${o.size} ${MATERIALS[o.material].order}${o.quantity > 1 ? ` × ${o.quantity}` : ''}`,
    replyTo: o.email,
    key: o.id,
    text: orderText(o, gelato, problem),
    attachment: o.design && { filename: 'design.json', content: Buffer.from(o.design.json).toString('base64') },
  }, env)
  return gelato ? `gelato:${gelato}` : 'email'
}

export function orderText(o: Order, gelato: string, problem: string) {
  const a = o.address
  return [
    problem || (gelato && `Waiting for your approval in Gelato as draft ${gelato}.`),
    `${o.map.name}, ${o.size} ${o.map.orientation}, ${MATERIALS[o.material].order}, quantity ${o.quantity}`,
    `Paid ${o.paid}. Came from: ${o.from}`,
    o.design
      ? `Look at the design: ${o.design.link}\n\nMake its print file from the attached design.json, then check it closely before it goes to print:\nnode trail-maps/tools/render-design.cjs design.json map.pdf ${o.size} 300${o.material === 'canvas' ? ' 40' : ''}`
      : `Print file: ${o.printFile ?? 'none saved yet for this size and material, so render it from Trail Map Studio'}`,
    `Send to:\n${[o.name, a.line1, a.line2, `${a.city} ${a.postcode}`.trim(), a.country].filter(Boolean).join('\n')}`,
    `Contact: ${[o.email, o.phone].filter(Boolean).join(', ')}`,
    `Stripe order: ${o.id}`,
  ].filter(Boolean).join('\n\n')
}

async function gelatoDraft(o: Order, env: NodeJS.ProcessEnv): Promise<string> {
  const product = JSON.parse(env.GELATO_PRODUCTS || '{}')[`${o.size}-${o.map.orientation}${o.material === 'paper' ? '' : `-${o.material}`}`]
  if (!env.GELATO_API_KEY || !product) throw new Error(`no key or product set for ${o.size} ${o.map.orientation} ${o.material}`)
  if (!o.printFile) throw new Error('no print file for this size')
  const [firstName, ...rest] = o.name.trim().split(/\s+/)
  const res = await fetch('https://order.gelatoapis.com/v4/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-KEY': env.GELATO_API_KEY },
    body: JSON.stringify({
      orderType: 'draft',                               // nothing prints until it's approved in Gelato
      orderReferenceId: o.id,
      customerReferenceId: o.email,
      currency: 'NZD',
      items: [{ itemReferenceId: `${o.map.file}-${o.size}-${o.material}`, productUid: product, quantity: o.quantity, files: [{ type: 'default', url: o.printFile }] }],
      shippingAddress: {
        firstName, lastName: rest.join(' ') || firstName, addressLine1: o.address.line1, addressLine2: o.address.line2,
        city: o.address.city, state: o.address.state, postCode: o.address.postcode, country: o.address.country, email: o.email, phone: o.phone,
      },
    }),
  })
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 200)}`)
  return (await res.json()).id
}
