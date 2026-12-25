// A map somebody designed themselves in the map builder (app/design). The design travels with its
// payment in Stripe, in pieces, so nothing else has to store it and a paid order can't lose it.
import { cleanDesign, packDesign, unpackDesign } from '../public/map/js/design.js'
import type { ForSale } from './orders.ts'

/** Custom maps can be sold for real once Josh says so. They also need LINZ_KEY, our own permanent key for the imagery. */
const STATUS: 'live' | 'draft' = 'draft'
const PIECE = 500, PIECES = 10                          // Stripe keeps up to 500 letters in each

type Design = { look: 'satellite' | 'illustrated' | 'blank'; tone: 'light' | 'dark'; shape: 'portrait' | 'landscape'; title: string }

export async function customMap(input: unknown): Promise<{ map: ForSale; design: Design }> {
  const design: Design = cleanDesign(input), packed = await packDesign(design)
  if (packed.length > PIECE * PIECES) throw new Error('This design is too big.')
  const extra: Record<string, string> = {}
  for (let i = 0; i * PIECE < packed.length; i++) extra[`design${i}`] = packed.slice(i * PIECE, (i + 1) * PIECE)
  const { name, file } = named(design)
  return { design, map: { region: 'custom', slug: 'custom', style: design.look, season: 'summer', status: process.env.LINZ_KEY ? STATUS : 'draft', name, file, orientation: design.shape, href: '/design?wall=1', extra } }
}
const named = (d: Design) => ({ name: `Your own map, ${d.look === 'blank' ? `blank ${d.tone}` : d.look}`, file: 'custom' })

/** The design an order was for, or null when it was for one of the shop's own maps. */
export async function designOf(metadata: Record<string, string> | null | undefined): Promise<Design | null> {
  if (metadata?.map !== 'custom') return null
  let packed = ''
  for (let i = 0; metadata[`design${i}`]; i++) packed += metadata[`design${i}`]
  return unpackDesign(packed)
}
/** What an order for it needs to know. */
export const customPrint = (d: Design) => ({ ...named(d), orientation: d.shape })
