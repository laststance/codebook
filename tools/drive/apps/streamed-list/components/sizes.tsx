'use client'

import { SIZES } from '../lib/sizes'

/** Draws the first size of a long table. */
export function Sizes() {
  const first = SIZES[0]
  return <p id="sizes">{first}</p>
}
