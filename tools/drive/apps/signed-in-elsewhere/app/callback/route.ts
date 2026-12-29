import { NextResponse } from 'next/server'

import { SESSION, sessionFor } from '../../lib/session'

/** Takes the visitor back from the other site and signs them in. */
function welcome(request: Request, proof: string | null) {
  const visitor = sessionFor(proof)
  const answer = NextResponse.redirect(new URL('/orders', request.url), 303)
  answer.cookies.set(SESSION, visitor, { httpOnly: true })
  return answer
}

export function GET(request: Request) {
  const proof = new URL(request.url).searchParams.get('code')
  return welcome(request, proof)
}

export async function POST(request: Request) {
  const form = await request.formData()
  const posted = String(form.get('code'))
  return welcome(request, posted)
}
