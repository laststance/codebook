'use client'

import { useState } from 'react'

import { createOrder } from '../app/orders/new/actions'

const START_COUNT = 1

export function OrderForm() {
  const [count, setCount] = useState(START_COUNT)
  const addOne = () => {
    const next = count + 1
    setCount(next)
  }
  return (
    <form action={createOrder}>
      <input id="title" name="title" />
      <input type="hidden" name="count" value={count} />
      <button type="button" id="more" onClick={addOne}>
        One more ({count})
      </button>
      <button id="create">Create</button>
    </form>
  )
}
