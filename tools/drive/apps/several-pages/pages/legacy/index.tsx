import Link from 'next/link'

import { listOrders, type Order } from '../../lib/orders'

export async function getServerSideProps() {
  const orders = listOrders()
  return { props: { orders } }
}

export default function Legacy({ orders }: { orders: Order[] }) {
  return (
    <main>
      <h1>Old list</h1>
      <p>{orders.length}</p>
      <Link href="/legacy/2" id="to-two">
        Order two
      </Link>
    </main>
  )
}
