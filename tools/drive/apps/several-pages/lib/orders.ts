export type Order = { id: number; title: string; count: number }

const holder = globalThis as { orders?: Order[] }

/** Lists the orders of this server. */
export function listOrders(): Order[] {
  holder.orders ??= [{ id: 1, title: 'Tea', count: 2 }]
  return holder.orders
}

/** Adds an order behind the others. */
export function addOrder(title: string, count: number): Order {
  const orders = listOrders()
  const order = { id: orders.length + 1, title, count }
  orders.push(order)
  return order
}
