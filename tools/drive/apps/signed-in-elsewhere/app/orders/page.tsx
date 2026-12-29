import { cookies } from 'next/headers'

import { SESSION } from '../../lib/session'
import { Greeting } from './greeting'

export default async function OrdersPage() {
  const jar = await cookies()
  const visitor = jar.get(SESSION)?.value ?? ''
  const isKnown = visitor.length > 2
  return (
    <main>
      <h1>{isKnown ? 'Orders' : 'Nobody'}</h1>
      <Greeting />
    </main>
  )
}
