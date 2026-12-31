'use client'

import { PRICES } from '../lib/prices'

/** Draws the first price of a long table. */
export function Prices() {
  const first = PRICES[0]
  return <p id="prices">{first}</p>
}
