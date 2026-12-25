import Link from 'next/link'

export default function NotFound() {
  return (
    <div className="note">
      <h1>Page not found</h1>
      <p className="row"><Link className="button" href="/#regions">See the maps</Link> <Link href="/request">Request a custom map</Link></p>
    </div>
  )
}
