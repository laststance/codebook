import { Suspense } from 'react'

import { Board } from '../../components/board'
import { askedFor, untilDrawn } from '../../lib/drawn'
import { seatsOf } from '../../lib/seats'

export async function generateMetadata() {
  const seats = seatsOf('window')
  const title = `Board with ${seats.length} seats`
  return { title }
}

/** A part of the page that the server sends once the browser has drawn the rest. */
async function LateSeats() {
  const asked = await askedFor()
  await untilDrawn()
  const seats = seatsOf('door')
  return (
    <p id="late">
      {seats.length} at the door, for a {asked}
    </p>
  )
}

export default async function BoardPage() {
  const seats = seatsOf('window')
  const free = seats.length
  if (free === 0) {
    return <p id="full">Every seat is taken</p>
  }
  return (
    <main>
      <h1>Board</h1>
      <Board free={free} />
      <Suspense fallback={<p>Counting</p>}>
        <LateSeats />
      </Suspense>
    </main>
  )
}
