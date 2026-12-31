import Link from 'next/link'

export default function Start() {
  return (
    <main>
      <h1>Shop</h1>
      <Link href="/orders" id="to-orders">
        Orders
      </Link>
    </main>
  )
}
