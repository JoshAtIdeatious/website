// Searches that found no map, kept so it's clear which maps to make next. Only the words and
// the date are kept, in the name of a small file in Vercel Blob: searches/2026-12-26/dunedin/<random>.
// Nothing says who typed it. Without a Blob store connected, nothing is kept.
import { list, put } from '@vercel/blob'

const ready = () => Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN)

/** What was typed, tidied, or null when it isn't worth keeping. Anything like an email address or a phone number is dropped. */
export function tidy(typed: unknown): string | null {
  if (typeof typed !== 'string' || typed.length > 80 || typed.includes('@') || typed.replace(/\D/g, '').length > 4) return null
  const words = typed.normalize('NFC').toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}' -]+/gu, ' ').replace(/\s+/g, ' ').trim()
  return words.replace(/[^\p{L}]/gu, '').length >= 3 ? words : null
}

export async function keepSearch(words: string) {
  if (!ready()) return
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format()      // 2026-12-26
  await put(`searches/${day}/${words}/${crypto.randomUUID()}`, words, { access: 'private', contentType: 'text/plain' })
}

export type Wanted = { words: string; times: number; last: string }
/** From the files' names: each search, how often it was made and the last day, most wanted first. */
export function count(names: string[]): Wanted[] {
  const all = new Map<string, Wanted>()
  for (const name of names) {
    const [, day, words] = name.split('/')
    if (!words) continue
    const w = all.get(words)
    if (!w) all.set(words, { words, times: 1, last: day })
    else { w.times++; if (day > w.last) w.last = day }
  }
  return [...all.values()].sort((a, b) => b.times - a.times || b.last.localeCompare(a.last) || a.words.localeCompare(b.words))
}

/** Every search kept, or null when there's nowhere to keep them yet. */
export async function wanted(): Promise<Wanted[] | null> {
  if (!ready()) return null
  const names: string[] = []
  let cursor: string | undefined
  do {
    const page = await list({ prefix: 'searches/', limit: 1000, cursor })
    names.push(...page.blobs.map(b => b.pathname))
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return count(names)
}
