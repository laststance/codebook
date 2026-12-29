'use client'

import { useState } from 'react'

/** Says hello as often as it is asked to. */
export function Greeting() {
  const [count, setCount] = useState(0)
  const greet = () => {
    const next = count + 1
    setCount(next)
  }
  return (
    <button id="greet" onClick={greet}>
      Hello {count}
    </button>
  )
}
