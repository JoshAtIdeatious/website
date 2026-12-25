import { prices } from '../../../lib/catalogue.ts'

export const dynamic = 'force-static'
// cents is the print on its own; materials has every one.
export function GET() {
  const sizes: Record<string, { cents: number; materials: Record<string, number> }> = {}
  for (const p of prices()) {
    const s = (sizes[p.size] ??= { cents: 0, materials: {} })
    s.materials[p.material] = p.cents
    if (p.material === 'paper') s.cents = p.cents
  }
  return Response.json({ currency: 'nzd', sizes })
}
