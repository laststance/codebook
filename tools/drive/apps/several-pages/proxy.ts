import { NextResponse, type NextRequest } from 'next/server'

import { maySeeOrders, SESSION } from './lib/session'

export function proxy(request: NextRequest) {
  const visitor = request.cookies.get(SESSION)?.value
  if (maySeeOrders(visitor)) return NextResponse.next()
  const target = new URL('/sign-in', request.url)
  target.searchParams.set('from', request.nextUrl.pathname)
  return NextResponse.redirect(target)
}

export const config = { matcher: ['/orders/:path*', '/legacy/:path*'] }
