import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  ADD,
  publishedPause,
  routeHandlerHit,
  routeHandlerRunHarness,
  sendOperation,
  sendRequest,
} from './utils/routeHandlerRunHarness'

const SECRET = 'typed-by-learner'
const CROSS_ORIGIN_SENTENCE =
  'An image was withheld while a frame from another origin, whose content Codebook cannot read, was on screen after a secret was typed.'

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

// Value: protects=Issue 429 Task 4 (closed by evidence): a server stop whose screenshot the page answered and the secret frame gate withheld (a frame from another origin on screen after a typed secret) commits its observation without pageDrawn, its image reads withheld with the gate's sentence (capture.withheld, no capture.unavailable), and the run ends partial, so no real run saves pageDrawn false beside a withheld absent image; fails_when=the writer sets pageDrawn false on that stop (the decoder would then read a withheld absent image as not drawn), the image reads absent or failed, or the run ends demonstrated; no_claim=a real page, gate observer or screencast (the harness's page answers the screenshot and stands in for the observer's cross-origin report), and the not-drawn path itself (stopImageUnavailable.test.ts)
test('a server stop whose answered screenshot the secret gate withholds commits no pageDrawn, keeps its image withheld, and the run ends partial', async (context) => {
  // Arrange
  const harness = await routeHandlerRunHarness(context, {
    extra: {
      consultSecretFrameGate: true,
      operations: {
        operations: [
          {
            kind: 'text',
            title: 'Password',
            selector: '#password',
            secret: 'ask-learner',
          },
          { ...ADD, title: 'Add' },
        ],
        stopOperations: [2],
        stopParticipants: ['server'],
        controls: { '#password': { tagName: 'input', type: 'password' } },
      },
    },
  })
  await harness.run.prepare()
  harness.run.action('op-1', 'repository-operation', { learnerSecret: SECRET })
  await waitUntil(
    () => harness.run.view().status === 'ready',
    'operation 1 done',
  )
  harness.setCrossOriginFrameDrawn(true)
  await sendOperation(harness, 2)
  // Act
  sendRequest(harness, '9', 'POST', '/api/todos')
  routeHandlerHit(harness)
  const stop = await publishedPause(harness)
  await harness.run.continue('server', stop.pause)
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the result after the server stop',
  )
  await harness.run.stop()
  // Assert
  const view = harness.run.view()
  const committed = view.snapshots.find((snapshot) => snapshot.id === stop.id)
  const imageEvents = view.events
    .filter((event) => event.type.startsWith('capture.'))
    .filter(
      (event) => Reflect.get(Object(event.detail), 'phase') === 'paused-server',
    )
    .map((event) => event.type)
  assert.equal(committed?.participant, 'server')
  assert.equal(committed?.pageDrawn, undefined)
  assert.deepEqual(plain(view.snapshotCaptures?.[stop.id]), {
    status: 'withheld',
    withheldReason: 'cross-origin-frame',
    error: CROSS_ORIGIN_SENTENCE,
  })
  assert.deepEqual(imageEvents, ['capture.requested', 'capture.withheld'])
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.captureOutcome, 'incomplete')
  assert.equal(view.finalOutcome, 'partial')
})
