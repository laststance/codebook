'use client'

import { useEffect, useState } from 'react'

/** Reads in the page what the other site sent back, as an application without a server of its own does. */
export function Arrival() {
  const [known, setKnown] = useState(false)
  useEffect(() => {
    const proof = new URLSearchParams(window.location.search).get('code')
    setKnown(proof !== null && proof.startsWith('made-up-code-'))
  }, [])
  return <p id="arrived">{known ? 'Known' : 'Nobody'}</p>
}
