'use client'
import { useEffect, useState, type ReactNode } from 'react'

/** The menu. Over the flyover it is see-through until the page is scrolled; everywhere else it is plain white. The looks are in globals.css. */
export function TopBar({ children }: { children: ReactNode }) {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const look = () => setScrolled(scrollY > 8)
    look()
    addEventListener('scroll', look, { passive: true })
    return () => removeEventListener('scroll', look)
  }, [])
  return <header className="top" data-scrolled={scrolled || undefined}>{children}</header>
}
