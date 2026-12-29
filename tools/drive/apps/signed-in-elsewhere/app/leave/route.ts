import { NextResponse } from 'next/server'

/** Leads to the other site, which drive.mjs serves, as a sign-in service is asked: by an address of its own that names the way back. */
export function GET(request: Request) {
  const asked = new URL(request.url)
  const service = new URL('http://127.0.0.1:4555/authorize')
  service.searchParams.set('client', 'made-up-shop')
  service.searchParams.set('way', asked.searchParams.get('way') ?? 'script')
  const back = asked.searchParams.get('to') ?? '/callback'
  service.searchParams.set('back', new URL(back, asked).href)
  return NextResponse.redirect(service)
}
