import Link from 'next/link'

import { harboursFor, type Harbour } from '../lib/harbours'

export async function getServerSideProps() {
  const harbours = harboursFor(5)
  return { props: { harbours } }
}

export default function Harbours({ harbours }: { harbours: Harbour[] }) {
  const names = harbours.map(({ name }) => name)
  return (
    <main>
      <h1>Harbours</h1>
      <p>{names.join(', ')}</p>
      <Link id="to-harbour" href="/harbours/3">
        Ferry pier
      </Link>
    </main>
  )
}
