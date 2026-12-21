import { NextResponse, type NextRequest } from 'next/server'

// trailmap.nz/Queenstown works as well as trailmap.nz/queenstown.
export function proxy(request: NextRequest) {
  const url = request.nextUrl.clone()
  const lower = url.pathname.toLowerCase()
  if (lower === url.pathname) return NextResponse.next()
  url.pathname = lower
  return NextResponse.redirect(url, 308)
}
export const config = { matcher: '/((?!_next|api|maps|.*\\.).*)' }
