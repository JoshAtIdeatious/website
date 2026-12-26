import { createHash, timingSafeEqual } from 'node:crypto'
import { wanted } from '../../lib/searches.ts'

export const dynamic = 'force-dynamic'

const same = (a: string, b: string) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest())
const safe = (s: string) => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)
const date = (day: string) => new Date(`${day}T00:00Z`).toLocaleDateString('en-NZ', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

/** The private list of searches that found no map. The browser asks for a password; the user name can be anything. */
export async function GET(request: Request) {
  const password = process.env.SEARCHES_PASSWORD ?? ''
  if (password.length < 12) return new Response('Not found', { status: 404 })
  const given = Buffer.from((request.headers.get('authorization') ?? '').replace(/^Basic /i, ''), 'base64').toString()
  if (!same(given.slice(given.indexOf(':') + 1), password)) return new Response('Password needed', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Searches", charset="UTF-8"', 'Cache-Control': 'no-store' } })

  let body: string
  try {
    const list = await wanted()
    body = !list ? '<p>No storage is connected yet, so searches aren’t being kept.</p>'
      : !list.length ? '<p>No searches yet.</p>'
      : `<table><tr><th>Search<th>Times<th>Last searched</tr>${list.map(w => `<tr><td>${safe(w.words)}<td>${w.times}<td>${date(w.last)}</tr>`).join('')}</table>`
  } catch (e) {
    console.error('searches', e)
    body = '<p>The list didn’t load. Try again in a minute.</p>'
  }
  return new Response(`<!doctype html><html lang="en-NZ"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="robots" content="noindex"><title>Searches with no map</title>
<style>body{margin:0 auto;max-width:44rem;padding:2rem 1rem;font:1.0625rem/1.5 system-ui,sans-serif;color:#22362c;background:#fafcf9}h1{font-size:1.7rem;margin:0 0 1.2rem}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.55rem .8rem .55rem 0;border-bottom:1px solid #d5dfd6;overflow-wrap:anywhere}th:nth-child(2),td:nth-child(2){text-align:right;padding-right:1.6rem}</style>
<h1>Searches with no map</h1>${body}</html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store' } })
}
