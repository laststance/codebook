import { NextResponse, type NextRequest } from 'next/server'

import { maySee } from './lib/session'

export async function GUARD(incoming: NextRequest) {
  const visitor = incoming.cookies.get('visitor')?.value
  const known = await maySee(visitor)
  if (known) return NextResponse.next()
  if (incoming.nextUrl.pathname === '/sign-in') return NextResponse.next()
  const target = new URL('/sign-in', incoming.url)
  return NextResponse.redirect(target)
}

export const config = { matcher: ['/orders/:path*', '/sign-in'] }
