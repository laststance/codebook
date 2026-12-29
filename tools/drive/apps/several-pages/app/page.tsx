import Link from 'next/link'

export default function Home() {
  return (
    <main>
      <h1>Shelf</h1>
      <Link href="/orders" id="to-orders">
        Orders
      </Link>
      <Link href="/slow" id="to-slow" prefetch={false}>
        Slow page
      </Link>
    </main>
  )
}
