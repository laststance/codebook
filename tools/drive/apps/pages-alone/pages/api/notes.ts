import type { NextApiRequest, NextApiResponse } from 'next'

import { harbourOf } from '../../lib/harbours'

export default async function handler(
  request: NextApiRequest,
  response: NextApiResponse,
) {
  const { harbour, text } = request.body as { harbour: number; text: string }
  const place = await harbourOf(harbour)
  const note = `${place?.name}: ${text.trim()}`
  response.status(201).json({ note })
}
