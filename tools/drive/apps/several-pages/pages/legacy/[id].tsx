import { useState } from 'react'

import { listOrders, type Order } from '../../lib/orders'

export async function getServerSideProps({
  params,
}: {
  params: { id: string }
}) {
  const wanted = Number(params.id)
  const order = listOrders().find(({ id }) => id === wanted) ?? null
  return { props: { wanted, order } }
}

export default function OldOrder({
  wanted,
  order,
}: {
  wanted: number
  order: Order | null
}) {
  const [isOpen, setOpen] = useState(false)
  const toggle = () => {
    const next = !isOpen
    setOpen(next)
  }
  return (
    <main>
      <h1>Old order {wanted}</h1>
      <button id="toggle" onClick={toggle}>
        {isOpen ? 'Close' : 'Open'}
      </button>
      {isOpen && <p>{order?.title ?? 'There is none'}</p>}
    </main>
  )
}
