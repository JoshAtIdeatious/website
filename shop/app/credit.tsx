import { getRegion, regionSlugs } from '../lib/catalogue.ts'

/** The credits that the map data's licences ask for, the flyover's included. Every page that shows a map needs them. */
export function MapCredit() {
  const winter = regionSlugs().some(s => getRegion(s)!.maps.some(m => m.looks.some(l => l.season === 'winter')))
  return <><a href="https://cloudless.eox.at">EOxCloudless</a> by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 &amp; 2017), CC BY 4.0. LINZ imagery contains modified Copernicus Sentinel data. {winter && 'Winter maps contain modified Copernicus Sentinel data 2019. '}Maps adapted from Toitū Te Whenua LINZ imagery and topographic data and Department of Conservation tracks and huts, <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>. Trails © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>, ODbL.</>
}
