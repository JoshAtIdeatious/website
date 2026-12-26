import type { Metadata } from 'next'
import { getRegion, regionSlugs } from '../../lib/catalogue.ts'

export const metadata: Metadata = { title: 'Map credits', description: 'The data and imagery used in the maps, and their licences.' }

/** The credits that the licences of the maps' data ask for, the flyover's included. */
export default function Credits() {
  const winter = regionSlugs().some(s => getRegion(s)!.maps.some(m => m.looks.some(l => l.season === 'winter')))
  const ccBy = <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>
  return (
    <div className="note">
      <h1>Map credits</h1>
      <p>The maps are adapted from the data and imagery below.</p>
      <ul className="credits">
        <li><b>Trails</b> © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, <a href="https://opendatacommons.org/licenses/odbl/">ODbL</a>.</li>
        <li><b>Aerial imagery and topographic data</b> Toitū Te Whenua LINZ, {ccBy}. LINZ imagery contains modified Copernicus Sentinel data.</li>
        <li><b>Tracks and huts</b> Department of Conservation, {ccBy}.</li>
        <li><b>Which 4WD tracks are public</b> Herenga ā Nuku Aotearoa, the Outdoor Access Commission, {ccBy}.</li>
        <li><b>Satellite imagery</b> <a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017), {ccBy}.</li>
        {winter && <li><b>Winter maps</b> Contain modified Copernicus Sentinel data 2019.</li>}
      </ul>
    </div>
  )
}
