import Link from 'next/link'

export default function NotFound() {
  return (
    <div className="note">
      <h1>We haven’t mapped this bit yet</h1>
      <p>If you were looking for your region, ask for it. The most wanted places get drawn first.</p>
      <p className="row"><Link className="button" href="/request">Request a map</Link> <Link href="/#regions">See the regions we have</Link></p>
    </div>
  )
}
