'use client'

import { useEffect, useState } from 'react'

const WORDS = ['Free', 'now']
const GREETING = WORDS.join(' ')

export function Board({ free }: { free: number }) {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    const next = free + 1
    setShown(next)
    void fetch('/board/drawn', { method: 'POST' })
  }, [free])
  const label = `${GREETING}: ${free}`
  const addOne = () => {
    const more = shown + 1
    setShown(more)
  }
  return (
    <button id="add-seat" onClick={addOne}>
      {label}, {shown} shown
    </button>
  )
}
