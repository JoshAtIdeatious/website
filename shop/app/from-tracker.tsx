'use client'
import { useEffect } from 'react'

// Remembers which link brought someone here (trailmap.nz/queenstown?from=cafe-name) for this visit only.
export function FromTracker() {
  useEffect(() => {
    const from = new URLSearchParams(location.search).get('from')
    if (from) try { sessionStorage.setItem('from', from) } catch { /* private browsing */ }
  }, [])
  return null
}
export const cameFrom = () => { try { return sessionStorage.getItem('from') ?? '' } catch { return '' } }
