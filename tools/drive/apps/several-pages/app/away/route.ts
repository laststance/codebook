import { NextResponse } from 'next/server'

/** Leads over another site and back, as a sign-in service does that knows the visitor. */
export function GET(request: Request) {
  const back = new URL('/orders', request.url)
  return NextResponse.redirect(
    `http://127.0.0.1:4555/pass?back=${encodeURIComponent(back.href)}`,
  )
}
