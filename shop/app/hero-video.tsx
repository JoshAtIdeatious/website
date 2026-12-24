'use client'
import { useEffect, useRef, useState } from 'react'

const PHONE = '(max-width: 700px)'
/** Raise the number when the files change, so nobody is shown an old copy. */
const file = (name: string) => `/hero/${name}?v=2`

/** The flyover behind the home page headline. The still shows first, and stays for people who ask for less motion or less data. */
export function HeroVideo() {
  const [shape, setShape] = useState<'wide' | 'tall' | null>(null)
  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const load = () => setShape(matchMedia(PHONE).matches ? 'tall' : 'wide')

  useEffect(() => {
    const saveData = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData
    if (!saveData && !matchMedia('(prefers-reduced-motion: reduce)').matches) load()
  }, [])

  const toggle = () => {
    if (!video.current) load()
    else if (video.current.paused) video.current.play().catch(() => {})
    else video.current.pause()
  }

  return (
    <>
      <picture>
        <source media={PHONE} srcSet={file('tall.webp')} />
        <img className="hero__film" src={file('wide.webp')} alt="" fetchPriority="high" />
      </picture>
      {shape && (
        <video ref={video} className="hero__film" data-started={started || undefined} autoPlay muted loop playsInline aria-hidden="true"
          onPlaying={() => { setPlaying(true); setStarted(true) }} onPause={() => setPlaying(false)}>
          <source src={file(`${shape}.av1.mp4`)} type='video/mp4; codecs="av01.0.08M.08"' />
          <source src={file(`${shape}.h264.mp4`)} type="video/mp4" />
        </video>
      )}
      <button type="button" className="hero__toggle" onClick={toggle} aria-label={playing ? 'Pause the flyover video' : 'Play the flyover video'}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d={playing ? 'M5 3h3.5v14H5zM11.5 3H15v14h-3.5z' : 'M5.5 2.5 17 10 5.5 17.5z'} /></svg>
      </button>
    </>
  )
}
