'use client'
import { useEffect, useRef, useState } from 'react'

/** Seconds into the film when the dark map gives way to the pale living room, so the menu over it can turn dark. */
const ROOM_AT = 13.8
const TALL = '(max-width: 700px), (max-width: 900px) and (orientation: portrait)'
/** Raise the number when the files change, so nobody is shown an old copy. */
const file = (name: string) => `/hero/${name}?v=10`

/** The flyover behind the home page headline. It plays once and stops on its last frame, with a button to replay it. The still shows first, and stays for people who ask for less motion or less data. */
export function HeroVideo() {
  const [shape, setShape] = useState<'wide' | 'tall' | null>(null)
  const [playing, setPlaying] = useState(false)
  const [started, setStarted] = useState(false)
  const [ended, setEnded] = useState(false)
  const [room, setRoom] = useState(false)
  const video = useRef<HTMLVideoElement>(null)
  const load = () => setShape(matchMedia(TALL).matches ? 'tall' : 'wide')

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
        <source media={TALL} srcSet={file('tall.webp')} />
        <img className="hero__film" src={file('wide.webp')} alt="" fetchPriority="high" />
      </picture>
      {shape && (
        <video ref={video} className="hero__film" data-started={started || undefined} data-room={room || undefined} autoPlay muted playsInline aria-hidden="true"
          onTimeUpdate={e => setRoom(e.currentTarget.currentTime >= ROOM_AT)}
          onPlaying={() => { setPlaying(true); setStarted(true); setEnded(false) }} onPause={() => setPlaying(false)} onEnded={() => { setPlaying(false); setEnded(true) }}>
          <source src={file(`${shape}.h264.mp4`)} type="video/mp4" />
        </video>
      )}
      <button type="button" className="hero__toggle" onClick={toggle} aria-label={`${playing ? 'Pause' : ended ? 'Replay' : 'Play'} the flyover video`}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d={playing ? 'M5 3h3.5v14H5zM11.5 3H15v14h-3.5z' : 'M5.5 2.5 17 10 5.5 17.5z'} /></svg>
      </button>
    </>
  )
}
