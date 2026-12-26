import Link from 'next/link'

/** The short credit that every page showing a map needs. OpenStreetMap asks for its name in plain sight; the rest of what the licences ask for is on /credits. */
export function MapCredit() {
  return <>Maps © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, LINZ, DOC, EOX and Copernicus. <Link href="/credits">Full credits</Link></>
}
