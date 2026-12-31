import { noteDrawn } from '../../../lib/drawn'

export function POST() {
  noteDrawn()
  return new Response(null, { status: 204 })
}
