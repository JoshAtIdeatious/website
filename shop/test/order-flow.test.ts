// The whole path from "Buy" to the printer, through the real route handlers and the real
// Stripe library, with local stand-ins for Stripe's API, Resend and Gelato.
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import Stripe from 'stripe'

const SECRET = 'whsec_test'
let calls: { method: string; path: string; body: URLSearchParams }[] = []
let outbox: { url: string; body: any }[] = []
let paymentMeta: Record<string, string> = {}
let session: any
let mailStatus = 200
const realRequest = https.request, realFetch = globalThis.fetch

const server = http.createServer(async (req, res) => {
  let raw = ''; for await (const c of req) raw += c
  const body = new URLSearchParams(raw), path = req.url!.split('?')[0]
  calls.push({ method: req.method!, path, body })
  const send = (o: unknown) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(o)) }
  if (req.method === 'POST' && path === '/v1/checkout/sessions') return send({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' })
  if (path === '/v1/checkout/sessions/cs_test_1') return send({ ...session, payment_intent: { id: 'pi_1', metadata: paymentMeta } })
  if (path === '/v1/payment_intents/pi_1') { paymentMeta = { ...paymentMeta, printer: body.get('metadata[printer]')! }; return send({ id: 'pi_1', metadata: paymentMeta }) }
  res.statusCode = 404; send({ error: { message: 'not found' } })
})

before(async () => {
  await new Promise<void>(r => server.listen(0, r))
  const { port } = server.address() as any
  ;(https as any).request = (o: any, cb: any) => { assert.equal(o.host, 'api.stripe.com'); return http.request({ ...o, host: '127.0.0.1', port, agent: undefined, ciphers: undefined }, cb) }
  syncBuiltinESMExports()
  globalThis.fetch = async (url: any, init: any) => {
    outbox.push({ url: String(url), body: JSON.parse(init.body) })
    if (String(url).includes('resend')) return new Response('{"id":"m1"}', { status: mailStatus })
    return Response.json({ id: 'gel_1' })
  }
})
after(() => { https.request = realRequest; syncBuiltinESMExports(); globalThis.fetch = realFetch; server.close() })

beforeEach(() => {
  calls = []; outbox = []; paymentMeta = {}; mailStatus = 200
  Object.assign(process.env, {
    SITE_URL: 'https://shop.test', STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: 're_x', SHOP_EMAIL: 'owner@shop.test',
    MAIL_FROM: 'shop@shop.test', PRINTER: 'email', PRINT_FILES: '{"queenstown-trails-A1":"https://files.test/q.pdf"}',
  })
  session = {
    id: 'cs_test_1', object: 'checkout.session', payment_status: 'paid', amount_total: 15800, currency: 'nzd',
    metadata: { region: 'queenstown', map: 'queenstown-trails', size: 'A1', from: 'cafe-name' },
    line_items: { data: [{ quantity: 2 }] }, customer_details: { email: 'buyer@example.com', phone: '+6421000000' },
    collected_information: { shipping_details: { name: 'Test Buyer', address: { line1: '1 Test St', line2: null, city: 'Queenstown', state: '', postal_code: '9300', country: 'NZ' } } },
  }
})

const { POST: checkout } = await import('../app/api/checkout/route.ts')
const { POST: webhook } = await import('../app/api/stripe-webhook/route.ts')
const { POST: ask } = await import('../app/api/request/route.ts')

const buy = (o = {}) => checkout(new Request('https://shop.test/api/checkout', { method: 'POST', body: JSON.stringify({ region: 'queenstown', map: 'queenstown-trails', size: 'A1', from: 'Cafe-Name', ...o }) }))
const event = (type = 'checkout.session.completed', secret = SECRET) => {
  const payload = JSON.stringify({ id: 'evt_1', object: 'event', type, data: { object: { id: 'cs_test_1' } } })
  return webhook(new Request('https://shop.test/api/stripe-webhook', { method: 'POST', body: payload, headers: { 'stripe-signature': new Stripe('sk_test_x').webhooks.generateTestHeaderString({ payload, secret }) } }))
}

test('Buy opens a Stripe page with the shop’s own price, NZ delivery and the source', async () => {
  const res = await buy({ cents: 1 })
  assert.equal((await res.json()).url, 'https://checkout.stripe.com/c/pay/cs_test_1')
  const b = calls[0].body
  assert.equal(b.get('line_items[0][price_data][unit_amount]'), '7900')
  assert.equal(b.get('line_items[0][price_data][currency]'), 'nzd')
  assert.equal(b.get('shipping_address_collection[allowed_countries][0]'), 'NZ')
  assert.equal(b.get('metadata[from]'), 'cafe-name')
})

test('Each size and material is charged at its own price and named on the payment page', async () => {
  const { prices } = await import('../lib/catalogue.ts')
  for (const p of prices()) {
    calls = []
    assert.equal((await buy({ size: p.size, material: p.material })).status, 200)
    const b = calls[0].body
    assert.equal(b.get('line_items[0][price_data][unit_amount]'), String(p.cents))
    assert.equal(b.get('metadata[material]'), p.material)
    assert.match(b.get('line_items[0][price_data][product_data][name]')!, new RegExp(`${p.size} ${{ paper: 'print', canvas: 'canvas', framed: 'framed print' }[p.material]}$`))
  }
})

test('Unknown maps, sizes and odd paths are refused', async () => {
  for (const o of [{ map: 'nope' }, { size: 'A9' }, { material: 'gold' }, { style: 'watercolour' }, { season: 'autumn' }, { size: 'A0', material: 'framed' }, { region: '../..' }, { map: null }]) assert.equal((await buy(o)).status, 400)
  assert.equal(calls.length, 0)
})

test('A live key can’t sell unchecked maps or unconfirmed prices', async () => {
  const { getRegion, prices } = await import('../lib/catalogue.ts')
  const { notForSale } = await import('../lib/orders.ts')
  const { maps } = getRegion('queenstown')!
  for (const status of ['draft', 'live', undefined] as any[]) for (const confirmed of [true, false])
    assert.equal(notForSale({ ...maps[0], status }, { ...prices()[0], confirmed }, 'sk_live_x') === null, status === 'live' && confirmed)

  process.env.STRIPE_SECRET_KEY = 'sk_live_x'
  for (const m of maps) for (const l of m.looks.filter(l => l.status !== 'live')) assert.equal((await buy({ map: m.slug, style: l.style, season: l.season })).status, 409)
  assert.equal(calls.length, 0)
})

test('A paid order is emailed once with the print file, address and quantity', async () => {
  assert.equal(await (await event()).text(), 'Sent')
  assert.equal(await (await event()).text(), 'Already sent')
  assert.equal(outbox.length, 1)
  const { subject, text, to } = outbox[0].body
  assert.deepEqual(to, ['owner@shop.test'])
  assert.match(subject, /Queenstown and Arrowtown, satellite.* A1 print × 2/)
  for (const s of ['https://files.test/q.pdf', '1 Test St', 'Queenstown 9300', 'cafe-name', '$158.00 NZD']) assert.ok(text.includes(s), s)
})

test('A canvas order says so, and asks for its own print file', async () => {
  session.metadata.material = 'canvas'
  process.env.PRINT_FILES = '{"queenstown-trails-A1":"https://files.test/q.pdf"}'
  await event()
  assert.match(outbox[0].body.subject, /A1 canvas/)
  assert.match(outbox[0].body.text, /none saved yet/)
})

test('An illustrated map is named, linked and printed as itself', async () => {
  await buy({ style: 'illustrated' })
  const b = calls[0].body
  assert.match(b.get('line_items[0][price_data][product_data][name]')!, /, illustrated/)
  assert.match(b.get('line_items[0][price_data][product_data][images][0]')!, /queenstown-trails-illustrated\.webp\?v=/)
  assert.match(b.get('cancel_url')!, /map=queenstown-trails&style=illustrated&season=summer&size=A1/)
  Object.assign(session.metadata, { style: 'illustrated', season: 'summer' })
  await event()
  assert.match(outbox[0].body.subject, /, illustrated/)
  assert.match(outbox[0].body.text, /none saved yet/)              // the satellite file must not go out instead
  process.env.PRINT_FILES = '{"queenstown-trails-illustrated-A1":"https://files.test/i.pdf"}'
  paymentMeta = {}; await event()
  assert.ok(outbox[1].body.text.includes('https://files.test/i.pdf'))
})

test('Every look on sale has its pictures and settings, and old map names still find their map', async () => {
  const { existsSync } = await import('node:fs')
  const { exampleMaps, findMap, getRegion } = await import('../lib/catalogue.ts')
  const { maps, moved } = getRegion('queenstown')!
  for (const m of maps) for (const l of m.looks) {
    for (const f of [l.image, l.sheet, l.corner]) assert.ok(existsSync(`public${f.split('?')[0]}`) && !f.endsWith('undefined'), f)
    if (`${l.style}-${l.season}` !== 'satellite-summer') assert.ok(existsSync(`content/looks/${l.style}-${l.season}.json`))
  }
  for (const old of Object.keys(moved!)) assert.ok(findMap('queenstown', old), old)
  assert.equal(findMap('queenstown', 'wakatipu-illustrated')!.file, 'wakatipu-lake-trails-illustrated')
  assert.equal(exampleMaps().length, 3)
})

test('Regions are found by name or by a place on them', async () => {
  const { getRegion, regionSlugs } = await import('../lib/catalogue.ts')
  const { findRegions } = await import('../lib/search.ts')
  const { maps } = getRegion('queenstown')!, find = (s: string) => findRegions(maps, s).map(f => f.map.slug)
  assert.equal(find('').length, maps.length)
  assert.deepEqual(find('wanaka'), ['queenstown-to-wanaka', 'queenstown-to-milford'])
  assert.deepEqual(find('  Milford '), ['queenstown-to-milford'])
  assert.equal(find('ben lomond')[0], 'queenstown-up-close')
  assert.deepEqual(find('routeburn'), ['queenstown-to-milford'])
  assert.deepEqual(find('Taupō'), [])
  assert.deepEqual(find('?!'), [])
  const all = regionSlugs().flatMap(s => getRegion(s)!.maps), first = (s: string) => findRegions(all, s)[0]?.map.slug
  assert.equal(first('Wanaka'), 'wanaka-and-hawea')
  for (const s of regionSlugs()) assert.equal(findRegions(all, getRegion(s)!.name)[0]?.map.region, s)       // every region's own name finds it
})

test('A collage keeps every picture, in rows that each fill the width', async () => {
  const { ROWS, arrange, shares } = await import('../lib/collage.ts')
  const P = 1271 / 1800, L = 1800 / 1271
  for (const shapes of [[L], [P, L, L], [L, P, P, L, P, L, L, L, P, L, L], Array.from({ length: 24 }, (_, i) => i % 5 ? L : P)]) {
    const list = arrange(shapes, s => s)
    assert.equal(list[0], shapes[0]); assert.deepEqual([...list].sort(), [...shapes].sort())
    const at = shares(list)
    ROWS.forEach((_, n) => {
      for (let i = 0; i < list.length;) {
        const row = at.slice(i, i += at[i][n].gaps + 1).map(s => s[n])
        assert.ok(Math.abs(row.reduce((sum, s) => sum + s.share, 0) - 1) < 1e-9)
      }
    })
  }
})

test('Searches with no map are tidied, counted and hold nothing personal', async () => {
  const { tidy, count } = await import('../lib/searches.ts')
  assert.equal(tidy('  Taupō / Lake '), 'taupō lake')
  assert.equal(tidy('Hawke’s Bay'), "hawke's bay")
  for (const no of ['me@example.com', '021 555 0123', 'ab', '../..', 'x'.repeat(81), 7]) assert.equal(tidy(no), null, String(no))
  assert.deepEqual(count(['searches/2026-12-25/dunedin/a', 'searches/2026-12-27/dunedin/b', 'searches/2026-12-26/taupō/c', 'odd']),
    [{ words: 'dunedin', times: 2, last: '2026-12-27' }, { words: 'taupō', times: 1, last: '2026-12-26' }])
})

test('Forged and unpaid events send nothing', async () => {
  assert.equal((await event(undefined, 'whsec_wrong')).status, 400)
  session.payment_status = 'unpaid'
  await event()
  assert.equal(outbox.length, 0)
})

test('If the email fails, Stripe is told to try again and the order still goes out later', async () => {
  mailStatus = 500
  assert.equal((await event()).status, 500)
  assert.deepEqual(paymentMeta, {})
  mailStatus = 200
  assert.equal(await (await event()).text(), 'Sent')
})

test('Gelato gets a draft, never a live print order', async () => {
  Object.assign(process.env, { PRINTER: 'gelato', GELATO_API_KEY: 'k', GELATO_PRODUCTS: '{"A1-landscape":"poster_uid"}' })
  assert.equal(await (await event()).text(), 'Sent')
  const g = outbox.find(o => o.url.includes('gelato'))!.body
  assert.equal(g.orderType, 'draft')
  assert.equal(g.items[0].files[0].url, 'https://files.test/q.pdf')
  assert.equal(g.items[0].quantity, 2)
  assert.equal(paymentMeta.printer, 'gelato:gel_1')
})

test('With no Gelato product set, the order still reaches the owner, flagged', async () => {
  Object.assign(process.env, { PRINTER: 'gelato', GELATO_API_KEY: 'k', GELATO_PRODUCTS: '{}' })
  await event()
  assert.match(outbox[0].body.subject, /^Action needed/)
})

const { POST: buyCustom } = await import('../app/api/custom-checkout/route.ts')
const { GET: openDesign } = await import('../app/api/custom-design/route.ts')
const { DEFAULT_DESIGN, cleanDesign } = await import('../public/map/js/design.js')
const mine = { ...DEFAULT_DESIGN, title: 'Our Tāhuna', turn: 35.5, shape: 'landscape', look: 'illustrated', marker: [168.66, -45.03] }
const order = (o = {}) => buyCustom(new Request('https://shop.test/api/custom-checkout', { method: 'POST', body: JSON.stringify({ design: mine, size: 'A0', material: 'canvas', from: 'poster', ...o }) }))

test('A design of someone’s own is paid for, kept with its order and emailed ready to print', async () => {
  assert.equal((await order()).status, 200)
  const b = calls[0].body, metadata = Object.fromEntries([...b].flatMap(([k, v]) => { const m = k.match(/^metadata\[(\w+)\]$/); return m ? [[m[1], v]] : [] }))
  assert.equal(b.get('line_items[0][price_data][unit_amount]'), '37900')
  assert.match(b.get('line_items[0][price_data][product_data][name]')!, /^Your own map, illustrated, A0 canvas$/)
  assert.ok(Object.keys(metadata).length <= 50 && Object.values(metadata).every(v => v.length <= 500), 'fits what Stripe keeps')
  assert.ok(![...b.keys()].some(k => k.startsWith('payment_intent_data[metadata][design')))

  session.metadata = metadata
  assert.equal(await (await event()).text(), 'Sent')
  const m = outbox[0].body
  assert.match(m.subject, /Your own map, illustrated A0 canvas/)
  assert.match(m.text, /https:\/\/shop\.test\/design\?order=cs_test_1/)
  assert.match(m.text, /map\.pdf A0 300 40/)
  assert.deepEqual(JSON.parse(Buffer.from(m.attachments[0].content, 'base64').toString()), cleanDesign(mine))

  const opened = await (await openDesign(new Request('https://shop.test/api/custom-design?order=cs_test_1'))).json()
  assert.deepEqual(opened, { design: cleanDesign(mine) })          // and nothing about the buyer
})

test('Broken designs, odd sizes and a live key are refused', async () => {
  for (const o of [{ design: null }, { design: { v: 1 } }, { design: { ...mine, v: 9 } }, { size: 'A9' }, { material: 'framed' }, { material: undefined }]) assert.equal((await order(o)).status, 400)
  process.env.STRIPE_SECRET_KEY = 'sk_live_x'
  assert.equal((await order({ size: 'A1', material: 'paper' })).status, 409)
  assert.equal(calls.length, 0)
})

test('A shop map’s order doesn’t open as a design', async () => {
  for (const id of ['cs_test_1', 'nope', '']) assert.equal((await openDesign(new Request(`https://shop.test/api/custom-design?order=${id}`))).status, 404)
})

const form = (o: Record<string, string | File>) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); return ask(new Request('https://shop.test/api/request', { method: 'POST', body: f })) }

test('A custom request is emailed with its GPX, and replies go to the visitor', async () => {
  const res = await form({ place: 'Moke Lake', email: 'a@b.nz', notes: 'For Mum', from: 'poster', file: new File(['<gpx/>'], 'ride.gpx') })
  assert.equal(res.status, 200)
  const m = outbox[0].body
  assert.equal(m.reply_to, 'a@b.nz')
  assert.match(m.text, /For Mum/)
  assert.equal(Buffer.from(m.attachments[0].content, 'base64').toString(), '<gpx/>')
})

test('Bad requests and failed emails are never reported as sent', async () => {
  assert.equal((await form({ place: '', email: 'a@b.nz' })).status, 400)
  assert.equal((await form({ place: 'x', email: 'nope' })).status, 400)
  assert.equal((await form({ place: 'x', email: 'a@b.nz', file: new File(['x'], 'a.exe') })).status, 400)
  mailStatus = 500
  assert.equal((await form({ place: 'x', email: 'a@b.nz' })).status, 502)
})
