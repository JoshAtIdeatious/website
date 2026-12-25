import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getRegion, prices, regionSlugs } from '../../lib/catalogue.ts'
import { MapCredit } from '../credit.tsx'
import { RegionShop } from './region-shop.tsx'

type Props = { params: Promise<{ region: string }> }

export const generateStaticParams = () => regionSlugs().map(region => ({ region }))

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const region = getRegion((await params).region)
  if (!region) return {}
  return { title: `${region.name} trail maps`, description: `Printed trail maps of ${region.name}, satellite or illustrated. Delivered anywhere in New Zealand.`, openGraph: { images: region.maps[0]?.image } }
}

export default async function RegionPage({ params }: Props) {
  const region = getRegion((await params).region)
  if (!region?.maps.length) notFound()
  const elsewhere = regionSlugs().filter(s => s !== region.slug).flatMap(s => getRegion(s)!.maps)
  return (
    <>
      <RegionShop region={region} elsewhere={elsewhere} prices={prices().map(({ size, material, cents }) => ({ size, material, cents }))} />
      <p className="credit credit--end"><MapCredit /></p>
    </>
  )
}
