import { prices } from '../../../lib/catalogue.ts'

export const dynamic = 'force-static'
export const GET = () => Response.json({ currency: 'nzd', sizes: Object.fromEntries(prices().map(p => [p.size, { cents: p.cents }])) })
