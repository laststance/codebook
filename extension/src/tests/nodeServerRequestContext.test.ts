import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { NodeServerHistorySink } from '../nodeServerHistorySink'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { requestContextVerdict } from '../utils/requestContextVerdict'

import {
  readyHarness,
  RESPONSE_200,
  sendRequest,
  until,
  type Harness,
} from './utils/nodeServerRunHarness'

/** The declared stop's place in the harness's file. */
const DECLARED_STOP = {
  declaredStopIndex: 0,
  location: { path: 'src/routes/users.ts', line: 14 },
}

/** The run's sign-in, whose password the learner types. */
const SIGN_IN = {
  path: '/login',
  fields: { email: 'learner@example.test' },
  secretField: 'password',
  secret: 'ask-learner' as const,
}

/** The dummy Set-Cookie header the sign-in answers with; it signs nobody in. */
const SIGN_IN_ANSWER_HEADER = 'sid=fixture; Path=/; HttpOnly'

/** The words the learner types into the password box of these tests. */
const LEARNER_TYPED_WORDS = 'typed-words-of-the-learner'

/** Sends the declared request of a run with sign-in: the sign-in answers with a session, and the declared request is written. */
async function declaredRequestOutAfterSignIn(): Promise<Harness> {
  const harness = await readyHarness({ signIn: SIGN_IN })
  await harness.run.sendRequest('key-1', { secret: LEARNER_TYPED_WORDS })
  const [signInExchange] = harness.sender.exchanges
  signInExchange?.onSetCookie?.([SIGN_IN_ANSWER_HEADER])
  signInExchange?.response.resolve(RESPONSE_200)
  // The run tells its listeners before it hands the declared request to the sender, so the sender is polled.
  await waitUntil(
    () => harness.sender.exchanges.length === 2,
    'the declared request was handed to the sender',
  )
  await harness.sender.exchanges[1]?.written.promise
  return harness
}

/** A history sink that keeps the declared stop index of every stop the run writes, and ignores every other entry. */
function stopRecordingHistory(
  stopsWritten: Array<number | undefined>,
): NodeServerHistorySink {
  return {
    signIn: () => undefined,
    openRequest: () => undefined,
    withdrawRequest: () => undefined,
    markRequestSent: () => undefined,
    output: () => undefined,
    cutOutput: () => undefined,
    stop: (_elapsedMs, pause): void => {
      stopsWritten.push(pause.declaredStopIndex)
    },
    stopHeld: () => undefined,
    whenWritten: (): Promise<void> => Promise.resolve(),
    takesNothing: () => false,
    startResponse: () => undefined,
    response: () => undefined,
    failRequest: () => undefined,
    markCaptureBudgetExhausted: () => undefined,
  }
}

// Value: protects=the run names each of its requests in x-codebook-request: the sign-in as sign-in, the declared request after it as declared, so the server's request context can tell their work apart; fails_when=both requests go out as one role (or none), so the sign-in's timer reads as the declared request's work again (D7); why_new=Issue 388 task 1 (O1 step 1): both requests carried only the same x-codebook-run; seam=the run harness's fake sender, which records the role the run gave each request; no_claim=the header on the wire (sendDeclaredRequest.test.ts)
test('the sign-in and the declared request after it go out under their own roles', async () => {
  // Arrange / Act
  const harness = await declaredRequestOutAfterSignIn()
  // Assert
  assert.deepEqual(
    harness.sender.exchanges.map((exchange) => exchange.requestRole),
    ['sign-in', 'declared'],
  )
})

// Value: protects=a declared stop the declared request's own handling reached is captured as its stop with attribution request; fails_when=the request's own context is ignored, so the capture still reads attribution timing, or the stop is not captured; why_new=D7 of Cycle 0153 (Issue 388 task 1, the testing plan's classify case "declared"); seam=the run harness's fake debugger reporting the context answer it read on the paused frame; no_claim=that a real server's preload gives that answer (the real-process tests do)
test('a declared stop whose work runs in the declared request context is captured with attribution request', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: {
      kind: 'read',
      context: 'run-1/declared',
      seen: ['run-1/declared'],
    },
  })
  const view = await until(harness, (current) => current.state === 'paused')
  // Assert
  assert.equal(view.captures.length, 1)
  assert.equal(view.captures[0]?.attribution, 'request')
  assert.deepEqual(view.stopsReached, [0])
})

// Value: protects=a declared stop that work the sign-in started reaches while the declared request is out (a timer the sign-in handler set) is resumed and listed among the sign-in's stops, never captured as the declared request's; fails_when=the open window of the declared request decides, so the sign-in's work is captured and explained as the request's (D7); why_new=Issue 388 task 1, the testing plan's classify case "sign-in"; seam=the run harness's fake debugger and sender for a run with sign-in; no_claim=the real timer's context (the real-process test covers it)
test('a declared stop whose work runs in the sign-in context while the declared request is out is resumed and listed with the sign-in stops', async () => {
  // Arrange
  const harness = await declaredRequestOutAfterSignIn()
  // Act
  const token = harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: {
      kind: 'read',
      context: 'run-1/sign-in',
      seen: ['run-1/sign-in', 'run-1/declared'],
    },
  })
  // Either the stop is resumed as the sign-in's or the run pauses at it as the request's.
  const view = await until(
    harness,
    (current) =>
      current.stopsHitDuringSignIn?.length === 1 || current.state === 'paused',
  )
  // Assert
  assert.equal(view.state, 'request-in-flight')
  assert.deepEqual(harness.debug.resumed, [token])
  assert.deepEqual(view.stopsHitDuringSignIn, [0])
  assert.deepEqual(view.captures, [])
  assert.deepEqual(view.stopsReached, [])
})

// Value: protects=a declared stop that work no request of the run started reaches while the declared request is out (a background job, a setInterval from boot) is held and reported as outside the request, never captured; fails_when=the open window decides and the background work is captured and explained as the request's (D7), or Codebook resumes the held stop; why_new=Issue 388 task 1, the testing plan's classify case "null with this run seen"; seam=the run harness's fake debugger; no_claim=a real interval's context (the real-process test covers it)
test('a declared stop whose work runs in no request of the run while the declared request is out is held as outside the request', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: { kind: 'read', context: null, seen: ['run-1/declared'] },
  })
  // Either the run holds the stop outside the request or it pauses at it as the request's.
  const view = await until(
    harness,
    (current) => current.state === 'unattributed' || current.state === 'paused',
  )
  // Assert
  assert.equal(view.state, 'unattributed')
  assert.equal(view.heldPause?.kind, 'unattributed')
  assert.deepEqual(view.captures, [])
  assert.deepEqual(harness.debug.resumed, [])
})

// Value: protects=a stop held as outside the request while the declared request is still out (its work runs in no request of the run) leaves the request able to capture its own stop: once the learner continues the held stop, the next declared stop that runs in the declared request's context is captured with attribution request, the run reads paused, and no held pause remains; fails_when=the hold outlives the learner's Continue (a held pause stays behind), so the run keeps reading unattributed at the request's own stop, or that stop is held, refused or tied by timing; why_new=Cycle 0155 ship pass 1: an outside verdict now starts an unattributed hold while the declared request is out, a state no earlier code reached, and the tests above only check that the hold starts; seam=the run harness's fake debugger reporting both context answers and the learner's Continue of the held stop; no_claim=a real server's order of the two stops
test('a stop held outside the request while the declared request is out leaves the request own stop to be captured once the learner continues it', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  const heldToken = harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: { kind: 'read', context: null, seen: ['run-1/declared'] },
  })
  await until(harness, (current) => current.state === 'unattributed')
  // Act
  harness.debug.nativeContinue(heldToken)
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: {
      kind: 'read',
      context: 'run-1/declared',
      seen: ['run-1/declared'],
    },
  })
  // Either the run pauses at the request's own stop or a held pause is still in the way.
  const view = await until(
    harness,
    (current) => current.state === 'paused' || current.heldPause !== undefined,
  )
  // Assert
  assert.equal(view.state, 'paused')
  assert.equal(view.heldPause, undefined)
  assert.equal(view.captures.length, 1)
  assert.equal(view.captures[0]?.attribution, 'request')
  assert.deepEqual(view.stopsReached, [0])
  assert.deepEqual(harness.debug.resumed, [])
})

// Value: protects=a declared stop that work no request of the run started (a boot job) reaches while the sign-in is out is held as outside the request, never resumed; fails_when=the sign-in phase decides before the request context, so background work is resumed and listed in stopsHitDuringSignIn as the sign-in's, against the help; why_new=the context also decides inside the sign-in's window (Issue 388), and the test above covers the outside verdict only while the declared request is out; seam=the run harness's fake debugger and sender for a run with sign-in; no_claim=a real boot job's context (the real-process test covers it, without sign-in)
test('a declared stop whose work runs in no request of the run while the sign-in is out is held as outside the request, not resumed as a sign-in stop', async () => {
  // Arrange
  const harness = await readyHarness({ signIn: SIGN_IN })
  await harness.run.sendRequest('key-1', { secret: LEARNER_TYPED_WORDS })
  // The sign-in is written and unanswered: its window is the one open.
  await harness.sender.exchanges[0]?.written.promise
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: true,
    requestContext: { kind: 'read', context: null, seen: ['run-1/sign-in'] },
  })
  // Either the run holds the stop outside the request or it resumes it as the sign-in's.
  const view = await until(
    harness,
    (current) =>
      current.state === 'unattributed' ||
      (current.stopsHitDuringSignIn?.length ?? 0) > 0,
  )
  // Assert
  assert.equal(view.state, 'unattributed')
  assert.equal(view.heldPause?.kind, 'unattributed')
  assert.deepEqual(view.stopsHitDuringSignIn, [])
  assert.deepEqual(view.captures, [])
  assert.deepEqual(harness.debug.resumed, [])
})

// Value: protects=a declared stop that arrives while the sign-in request is out is never captured, even when its context reads as the declared request's: Codebook has not sent the declared request then, so the stop is held and reported as outside the request, and no stop reaches the history before the sign-in's response gave the masker the session cookie; fails_when=the declared context decides before the sign-in phase, so the stop is captured with attribution request and its frame values are published and written before the session cookie can be masked; why_new=Cycle 0155 ship pass 1 (Codex, both passes): classify accepted a declared verdict before it checked inSignInAtStop; seam=the run harness's fake debugger and sender for a run with sign-in, and a history sink that records the stops it is told of; no_claim=how a real server could give that context during the sign-in
test('a declared stop that arrives while the sign-in is out is held outside the request even in the declared request context, and no stop is written to the history', async () => {
  // Arrange
  const stopsWritten: Array<number | undefined> = []
  const harness = await readyHarness({
    signIn: SIGN_IN,
    history: stopRecordingHistory(stopsWritten),
  })
  await harness.run.sendRequest('key-1', { secret: LEARNER_TYPED_WORDS })
  // The sign-in is written and unanswered: its window is the one open.
  await harness.sender.exchanges[0]?.written.promise
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: true,
    requestContext: {
      kind: 'read',
      context: 'run-1/declared',
      seen: ['run-1/sign-in', 'run-1/declared'],
    },
  })
  // Either the run holds the stop outside the request or it pauses at it as the request's.
  const view = await until(
    harness,
    (current) => current.state === 'unattributed' || current.state === 'paused',
  )
  // Assert
  assert.equal(view.state, 'unattributed')
  assert.equal(view.heldPause?.kind, 'unattributed')
  assert.deepEqual(view.captures, [])
  assert.deepEqual(view.stopsReached, [])
  assert.deepEqual(view.stopsHitDuringSignIn, [])
  assert.deepEqual(harness.debug.resumed, [])
  assert.deepEqual(stopsWritten, [])
})

// Value: protects=a declared stop whose work runs in a request of another Codebook run (a value of the shape Codebook sends, with another run id) is held and reported as outside the request while the declared request is out, never captured; fails_when=a context of another run decides nothing while the process met no request of this run, so the request window ties that run's work to the declared request by timing and captures it; why_new=Cycle 0155 ship pass 1 (Codex): the verdict left another run's context to the request window; seam=the run harness's fake debugger reporting another run's context on the paused frame; no_claim=how another run's request reaches this server
test('a declared stop whose work runs in another run request context while the declared request is out is held as outside the request', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: {
      kind: 'read',
      context: 'run-0/declared',
      seen: ['run-0/declared'],
    },
  })
  // Either the run holds the stop outside the request or it pauses at it as the request's.
  const view = await until(
    harness,
    (current) => current.state === 'unattributed' || current.state === 'paused',
  )
  // Assert
  assert.equal(view.state, 'unattributed')
  assert.equal(view.heldPause?.kind, 'unattributed')
  assert.deepEqual(view.captures, [])
  assert.deepEqual(harness.debug.resumed, [])
})

// Value: protects=the verdict falls back to the requests the process met only for work that runs in no request: such work is outside once a request of this run was met, and left to the request window while only another run's request was, and a context of no shape Codebook sends decides nothing even after this run's request was met; fails_when=the fallback over the met requests decides a context that is present, so text no Codebook request carries is held as outside the request, or another run's request alone makes work in no request outside; why_new=Cycle 0155 ship pass 1 (Codex): the fallback applied to every context that was not this run's own; seam=the verdict over hand-written answers; no_claim=which server keeps a foreign value under the holder's name
test('the request context verdict judges by the requests the process met only for work that runs in no request', () => {
  // Arrange
  const runId = 'run-1'
  // Act
  const verdicts = {
    noRequestAfterThisRun: requestContextVerdict(
      { kind: 'read', context: null, seen: ['run-1/declared'] },
      runId,
    ),
    noRequestAfterAnotherRunOnly: requestContextVerdict(
      { kind: 'read', context: null, seen: ['run-0/declared'] },
      runId,
    ),
    textOfNoCodebookShape: requestContextVerdict(
      { kind: 'read', context: 'job:nightly', seen: ['run-1/declared'] },
      runId,
    ),
  }
  // Assert
  assert.deepEqual(verdicts, {
    noRequestAfterThisRun: 'outside',
    noRequestAfterAnotherRunOnly: undefined,
    textOfNoCodebookShape: undefined,
  })
})

// Value: protects=a server whose requests never reached the preload (another HTTP stack, or a stop before the declared request's headers were read) keeps today's timing: the stop inside the window is captured with attribution timing; fails_when=a context of null alone holds the request's own stops as outside the request, so a server the preload cannot see loses every capture; why_new=Issue 388 task 1, the testing plan's classify case "null with nothing seen" (the seen rule of O1); seam=the run harness's fake debugger; no_claim=which servers bypass the preload
test('a declared stop of a process that met no request of the run is captured by the request window with attribution timing', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: { kind: 'read', context: null, seen: [] },
  })
  const view = await until(harness, (current) => current.state === 'paused')
  // Assert
  assert.equal(view.captures.length, 1)
  assert.equal(view.captures[0]?.attribution, 'timing')
})

// Value: protects=a server process without Codebook's request context (the preload absent) keeps today's timing: the stop inside the window is captured with attribution timing; fails_when=an answer of no-store is read as a context, so the stop is held or attributed to the request's own context; why_new=Issue 388 task 1, the testing plan's classify case "no-store"; seam=the run harness's fake debugger; no_claim=a real process without the preload (the real-process test covers it)
test('a declared stop of a process without the request context is captured by the request window with attribution timing', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
    requestContext: { kind: 'no-store' },
  })
  const view = await until(harness, (current) => current.state === 'paused')
  // Assert
  assert.equal(view.captures.length, 1)
  assert.equal(view.captures[0]?.attribution, 'timing')
})

// Value: protects=a runtime that refuses or does not answer the frame read keeps today's timing: the stop inside the window is captured with attribution timing; fails_when=a missing answer holds the stop or drops the capture; why_new=Issue 388 task 1, the testing plan's classify case "no answer"; seam=the run harness's fake debugger, which reports the stop without an answer; no_claim=which runtimes refuse the read
test('a declared stop whose request context gave no answer is captured by the request window with attribution timing', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: true,
    inSignInAtStop: false,
  })
  const view = await until(harness, (current) => current.state === 'paused')
  // Assert
  assert.equal(view.captures.length, 1)
  assert.equal(view.captures[0]?.attribution, 'timing')
})

// Value: protects=a stop that arrived after the request's window closed stays outside the request whatever its context says, so no capture follows the request's end (the saved history accepts no stop after its response); fails_when=the declared request's context alone captures work its handler left running after the response; why_new=Issue 388 task 1: the context decides inside a window of the run only; seam=the run harness's fake debugger reporting the arrival window as closed; no_claim=real post-response work
test('a declared stop that arrived after the request window closed stays outside the request even in the declared request context', async () => {
  // Arrange
  const harness = await readyHarness()
  await sendRequest(harness)
  harness.sender.response.resolve(RESPONSE_200)
  await until(harness, (current) => current.state === 'responded')
  // Act
  harness.debug.pause({
    ...DECLARED_STOP,
    inRequestWindowAtStop: false,
    inSignInAtStop: false,
    requestContext: {
      kind: 'read',
      context: 'run-1/declared',
      seen: ['run-1/declared'],
    },
  })
  const view = await until(
    harness,
    (current) => current.state === 'unattributed',
  )
  // Assert
  assert.equal(view.heldPause?.kind, 'unattributed')
  assert.deepEqual(view.captures, [])
})
