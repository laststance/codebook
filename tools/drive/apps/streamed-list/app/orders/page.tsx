import { Suspense } from 'react'

import { Prices } from '../../components/prices'
import { Sizes } from '../../components/sizes'

/** The list comes after the rest of the page, as from a slow database. */
async function List() {
  await new Promise((done) => setTimeout(done, 60))
  const titles = ['Tea', 'Coffee']
  return <p id="list">{titles.join(', ')}</p>
}

export default function Orders() {
  return (
    <main>
      <h1>Orders</h1>
      <Prices />
      <Sizes />
      <Suspense fallback={<p>Loading</p>}>
        <List />
      </Suspense>
    </main>
  )
}
