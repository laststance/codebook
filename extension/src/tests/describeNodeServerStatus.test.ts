import assert from 'node:assert/strict'
import { test } from 'node:test'

import { describeNodeServerStatus } from '../utils/describeNodeServerStatus'

/** The run's state words as the status bar item starts with them. */
function stateWords(
  state: string,
  requests?: readonly { state: string }[],
): string {
  const { text } = describeNodeServerStatus(
    {
      state,
      nodeServer: {
        stops: [{}],
        pause: { stopNumber: 1 },
        response: { status: 503 },
        requests,
      },
    },
    { kind: 'unavailable', cause: 'full.' },
  )
  return text.split(' · Learning replay')[0] ?? ''
}

// protects=a learner whose run sends three requests reads at which one it stands; fails_when=the item says only that a response came, or a run with one request changes its words; no_claim=how the status bar draws it
test('the status of a run with several requests names the request it stands at', () => {
  // Arrange
  const requests = [
    { state: 'ended' },
    { state: 'ended' },
    { state: 'not-sent' },
  ]
  // Act
  const words = [
    stateWords('responded', requests),
    stateWords('paused', requests),
    stateWords(
      'ready',
      requests.map(() => ({ state: 'not-sent' })),
    ),
    stateWords('stopped', requests),
    stateWords('responded'),
  ]
  // Assert
  assert.deepEqual(words, [
    'Responded 503 · request 2 of 3',
    'Paused at stop 1 of 1 · request 2 of 3',
    'Listening on :',
    'Stopped',
    'Responded 503',
  ])
})
