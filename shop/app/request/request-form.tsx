'use client'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { cameFrom } from '../from-tracker.tsx'

export function RequestForm() {
  const form = useRef<HTMLFormElement>(null)
  const [state, setState] = useState<{ busy?: boolean; done?: boolean; error?: string }>({})

  useEffect(() => {
    const place = new URLSearchParams(location.search).get('place')
    const input = form.current?.elements.namedItem('place') as HTMLInputElement | null
    if (place && input && !input.value) input.value = `Near ${place}: `
  }, [])

  async function send(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const data = new FormData(e.currentTarget)
    data.set('from', cameFrom())
    setState({ busy: true })
    try {
      const res = await fetch('/api/request', { method: 'POST', body: data })
      const { error } = await res.json()
      setState(res.ok ? { done: true } : { error })
    } catch { setState({ error: 'You seem to be offline. Your words are still here: try again when you’re back.' }) }
  }

  if (state.done) return <div className="sent" role="status"><h2>Got it.</h2><p>We’ll email you back about your map.</p></div>

  return (
    <form ref={form} onSubmit={send} className="form">
      <label>Which place?<input name="place" required maxLength={200} placeholder="Moke Lake and the Ben Lomond saddle" /></label>
      <label>What should it show? <i>Optional</i><textarea name="notes" rows={4} maxLength={4000} placeholder="Our favourite ride, the hut we stay at, who it’s for" /></label>
      <label>Your route <i>Optional. GPX, KML or GeoJSON, up to 3 MB</i><input type="file" name="file" accept=".gpx,.kml,.geojson" /></label>
      <label>Size<select name="size" defaultValue="Not sure"><option>Not sure</option><option>A1, 84 × 59 cm</option><option>A0, 119 × 84 cm</option></select></label>
      <label>Your name <i>Optional</i><input name="name" autoComplete="name" maxLength={200} /></label>
      <label>Email<input name="email" type="email" required autoComplete="email" maxLength={200} /></label>
      <label className="trap" aria-hidden="true">Website<input name="website" tabIndex={-1} autoComplete="off" /></label>
      {state.error && <p className="error" role="alert">{state.error}</p>}
      <button className="button" disabled={state.busy}>{state.busy ? 'Sending…' : 'Send request'}</button>
    </form>
  )
}
