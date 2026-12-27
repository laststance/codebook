import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { NodeServerHistorySinkImpl } from '../nodeServerHistorySink'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import {
  nodeServerHistoryHeader,
  openServerRepository,
  SERVER_WORKSPACE_KEY,
} from './utils/nodeServerHistoryFixture'
import {
  readyHarness,
  RESPONSE_200,
  sendRequest,
  until,
} from './utils/nodeServerRunHarness'
import { debuggerCapture } from './utils/serverRunCapture'

/** A run whose stop goes on by itself, over a real saved history, with a clock the test sets. */
async function savedRecordingRun(t: TestContext) {
  const { repository } = await openServerRepository(t)
  const plain = nodeServerHistoryHeader(SERVER_WORKSPACE_KEY)
  const { configuration } = plain
  const writer = await repository.serverHistories.start({
    ...plain,
    configuration: {
      ...configuration,
      source: { ...configuration.source, hold: 'record' },
    },
  })
  const sink = new NodeServerHistorySinkImpl({
    writer,
    sanitize: (text) => text,
  })
  const harness = await readyHarness({
    recording: [true],
    history: sink,
    capture: () => debuggerCapture({ line: 14 }),
  })
  const elapsed = { ms: 100 }
  harness.server.elapsedMs = () => elapsed.ms
  return {
    harness,
    elapsed,
    /** Ends the run and reads the saved entries from the stop on, each as its type and its time. */
    sealAndRead: async (): Promise<string[]> => {
      await harness.run.stop()
      sink.flush()
      await writer.seal({ elapsedMs: elapsed.ms, reason: 'stopped' })
      const { entries } = await repository.serverHistories.read(plain.studyId)
      return entries
        .slice(entries.findIndex(({ type }) => type === 'stop'))
        .map(({ type, elapsedMs }) => `${type} ${elapsedMs}`)
    },
  }
}

// Value: protects=the time of an answer in the replay: a handler that answers right behind a recorded stop does so before the debugger confirms the continue, and the answer was saved with the time of that confirmation; fails_when=the answer waits for the confirmed continue, or the hold is told before the answer that came first; why_new=every run test confirmed the continue before the answer; seam=the run over a real sink and store, a continue whose answer the test holds
test('an answer that comes before the debugger confirms the continue is saved at the time it arrived', async (t) => {
  // Arrange
  const { harness, elapsed, sealAndRead } = await savedRecordingRun(t)
  await sendRequest(harness)
  const confirmed = defer<void>()
  harness.debug.resumeGate = confirmed.promise
  elapsed.ms = 300
  harness.debug.hit(0)
  await waitUntil(
    () => harness.order.includes('resume:1'),
    'the continue was sent',
    5_000,
  )

  // Act
  elapsed.ms = 304
  harness.sender.exchanges[0]?.onHead?.({ status: 200 })
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (view) => view.state === 'responded')
  elapsed.ms = 420
  confirmed.resolve()
  await until(harness, (view) => view.captures[0]?.heldMs !== undefined)
  const saved = await sealAndRead()

  // Assert
  assert.deepEqual(saved, [
    'stop 300',
    'response-started 304',
    'response 304',
    'stop-held 420',
    'end 420',
  ])
})

// Value: protects=the learner and the chat who read why a request was not sent: a breakpoint in the sign-in handler held the sign-in, not the request behind it; fails_when=the failure of a request that never left tells the time of the sign-in, in the run or in its history; why_new=the time after a sign-in was read only for requests that went out; seam=the run with its fake sender, a listener check that refuses
test('a request that is refused before its first byte says nothing of the time that held the sign-in', async () => {
  // Arrange
  const options: Parameters<typeof readyHarness>[0] = {
    signIn: {
      path: '/login',
      fields: { email: 'learner@example.test' },
      secretField: 'password',
      secret: 'ask-learner',
    },
  }
  const harness = await readyHarness(options)
  await harness.run.sendRequest('key-1', { secret: 'hunter2-correct-horse' })
  const breakpoint = harness.debug.learnerPause()
  harness.clock.advance(10_000)
  harness.debug.nativeContinue(breakpoint)

  // Act
  options.connectionHolders = [999]
  const [signIn] = harness.sender.exchanges
  signIn?.onSetCookie?.(['sid=s1234567890abcdef; Path=/'])
  signIn?.response.resolve(RESPONSE_200)
  const { requestFailure } = await until(
    harness,
    (view) => view.state === 'request-failed',
  )

  // Assert
  assert.equal(requestFailure?.code, 'LISTENER_NOT_OWNED')
  assert.equal(requestFailure.heldMs, undefined)
  assert.equal(requestFailure.message.includes('Stops held'), false)
})

// Value: protects=a chat that would start a new run which changes nothing: only the learner's own breakpoint held the request, and no declared stop was reached; fails_when=the sentence offers hold "record" although no declared stop held anything; why_new=the advice was tested with a declared stop that held; seam=the run with its fake debugger, a pause of the learner
test('a failed request that only the learner own breakpoint held is told without the advice about declared stops', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  const breakpoint = harness.debug.learnerPause()
  harness.clock.advance(10_000)
  harness.debug.nativeContinue(breakpoint)

  // Act
  harness.sender.response.resolve({ ...RESPONSE_200, status: 500 })
  const { response } = await until(
    harness,
    (view) => view.state === 'responded',
  )

  // Assert
  assert.equal(
    response?.heldNotice,
    "Stops held the server for 10.0 s of this request, and the application's own limits (timeouts, deadlines) went on meanwhile; Codebook cannot tell whether that changed the outcome.",
  )
})
