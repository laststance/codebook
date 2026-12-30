import Link from 'next/link'

import { listOrders } from '../../lib/orders'
import { totalInThread } from '../../lib/total-in-thread'

export const dynamic = 'force-dynamic'

export default async function OrdersPage() {
  const orders = listOrders()
  const total = await totalInThread(orders)
  return (
    <main>
      <h1>Orders</h1>
      <p id="total">{total}</p>
      <ul>
        {orders.map(({ id, title, count }) => (
          <li key={id}>
            {title}: {count}
          </li>
        ))}
      </ul>
      <Link href="/orders/new" id="to-new">
        New order
      </Link>
      <a href="/orders/new" id="load-new">
        New order (loads the page)
      </a>
      <Link href="/legacy" id="to-legacy">
        Old list
      </Link>
      <a href="/away" id="away">
        Look at another site
      </a>
    </main>
  )
}
