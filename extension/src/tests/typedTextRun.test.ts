import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  apiServerHit,
  apiServerRunHarness,
  sendApiRequest,
} from './utils/apiServerRunHarness'
import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  laravelRunHarness,
  pausedAt,
  pressAndLeavePageStop,
} from './utils/laravelRunHarness'
import { ADD, publishedPause } from './utils/routeHandlerRunHarness'

const OPERATION_ACTION = 'repository-operation'
const typeTerm = {
  kind: 'text',
  title: 'Type the term',
  selector: '#search',
  text: 'cats',
  typing: { everyMs: 30 },
} satisfies RepositoryOperation

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. @example plain(run.view().operations) */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** Starts a run whose one operation types `cats` key by key. @example const { run, keys } = await typingRun(context, { pausesAtKey: 3 }) */
async function typingRun(
  context: TestContext,
  typing: {
    pausesAtKey?: number
    pausesFromTimer?: boolean
    losesFocusAfterKey?: number
  },
  others: { failValueCheck?: string[] } = {},
) {
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [typeTerm],
      stopOperations: [1],
      typing,
      ...others,
    },
  })
  await harness.run.prepare()
  return harness
}

// Protects from: a question about what the next key does (a search it cancels) staying without an answer, because the whole text arrives before the page can act on any part of it.
test('a stop that the third key causes pauses the run with three characters typed, no key follows during the pause, and the rest comes after Continue', async (context) => {
  // Arrange
  const { run, keys } = await typingRun(context, { pausesAtKey: 3 })

  // Act
  run.action('type', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the third key',
  )
  // Longer than the pace, so a key that did not wait would have been sent.
  await delay(120)
  const keysDuringPause = plain(keys)
  const operationDuringPause = plain(run.view().operations?.[0])
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')

  // Assert
  assert.equal(stop.typedCharacters, 3)
  assert.deepEqual(keysDuringPause, [
    { type: 'keyDown', key: 'c' },
    { type: 'keyUp', key: 'c' },
    { type: 'keyDown', key: 'a' },
    { type: 'keyUp', key: 'a' },
    { type: 'keyDown', key: 't' },
  ])
  assert.equal(operationDuringPause?.state, 'paused')
  assert.equal(operationDuringPause?.ack, 'pending')
  assert.equal(operationDuringPause?.typedCharacters, 3)
  assert.deepEqual(plain(keys.slice(5)), [
    { type: 'keyUp', key: 't' },
    { type: 'keyDown', key: 's' },
    { type: 'keyUp', key: 's' },
  ])
  assert.deepEqual(plain(run.view().operations?.[0]), {
    index: 1,
    kind: 'text',
    title: 'Type the term',
    state: 'done',
    ack: 'yes',
    valueCheck: 'passed',
    effect: 'after-verified',
    typedCharacters: 4,
  })
})

// Protects from: a character that is missing in the field, or counted as typed, because the page was paused by a timer or an answer just before its key arrived and dropped it.
test('a key that reaches the page while a timer has paused it is not counted, and is typed after Continue', async (context) => {
  // Arrange
  const { run, keys, lostKeys } = await typingRun(context, {
    pausesAtKey: 3,
    pausesFromTimer: true,
  })

  // Act
  run.action('type', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the timer',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')

  // Assert
  assert.equal(stop.typedCharacters, 2)
  assert.deepEqual(plain(lostKeys), [{ type: 'keyDown', key: 't' }])
  assert.deepEqual(
    keys.filter(({ type }) => type === 'keyDown').map(({ key }) => key),
    ['c', 'a', 't', 't', 's'],
  )
  assert.equal(run.view().operations?.[0]?.typedCharacters, 4)
})

// Protects from: keys that still reach the app after the learner pressed Stop, or a record that claims the whole text.
test('Stop in the middle of the typing sends no further key and keeps how much was typed', async (context) => {
  // Arrange
  const { run, keys } = await typingRun(context, { pausesAtKey: 2 })
  run.action('type', OPERATION_ACTION)
  await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the second key',
  )

  // Act
  await run.stop()
  const keysAtStop = keys.length
  await delay(120)

  // Assert
  assert.equal(keys.length, keysAtStop)
  assert.equal(keys.filter(({ type }) => type === 'keyDown').length, 2)
  assert.equal(run.view().operations?.[0]?.typedCharacters, 2)
  assert.notEqual(run.view().operations?.[0]?.state, 'done')
})

// Protects from: the rest of a text landing in another field, which may be a password field, after the app moved the focus.
test('a field that loses the focus while it is typed into ends the operation, which says how much arrived', async (context) => {
  // Arrange
  const { run, keys, suppressInputPause } = await typingRun(context, {
    losesFocusAfterKey: 2,
  })
  suppressInputPause()

  // Act
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().status === 'failed', 'the refusal')

  // Assert
  assert.deepEqual(
    keys.filter(({ type }) => type === 'keyDown').map(({ key }) => key),
    ['c', 'a'],
  )
  assert.equal(run.view().operations?.[0]?.typedCharacters, 2)
  const failure = plain(run.view().operationFailure)
  assert.equal(failure?.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(failure?.path, 'operations[0].typing')
  assert.equal(failure?.sent, 'sent')
  assert.deepEqual(plain(run.view().failures), [
    'INPUT_NOT_ACCEPTED: Operation 1 (Type the term) was typed only in part: the page received 2 of 4 characters for certain, then the field lost the focus. Changes the app made are not undone.',
  ])
})

// Protects from: a whole run lost because a phone mask or a completed word changed the field, although every key arrived and the stops were shown.
test('a field that the app rewrote while it was typed into lets the run reach its result, with a note', async (context) => {
  // Arrange
  const { run } = await typingRun(
    context,
    { pausesAtKey: 4 },
    { failValueCheck: ['#search'] },
  )

  // Act
  run.action('type', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop inside the last key',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')

  // Assert
  assert.equal(run.view().operations?.[0]?.valueCheck, 'failed')
  assert.equal(run.view().operations?.[0]?.effect, 'after-verified')
  assert.deepEqual(plain(run.view().conditionNotes), [
    'Operation 1 (Type the term) typed its whole text, but its field does not read that text afterwards: the app changed the field or left it while the text was typed.',
  ])
})

// Protects from: the next key changing the page (and cancelling the very request) while the learner looks at the server code that the key before it reached.
test('a stop in the server code that a key reached holds the next keys too, and says how much was typed', async (context) => {
  // Arrange
  const harness = await apiServerRunHarness(context, {
    adapter: 'vite-dev',
    proxyPaths: ['/api'],
    extra: {
      operations: {
        operations: [{ ...typeTerm, typing: { everyMs: 150 } }],
        stopOperations: [1],
        stopParticipants: ['server'],
        typing: {},
      },
    },
  })
  const { run, keys } = harness
  await run.prepare()

  // Act: the second key makes the page ask the API, which pauses there.
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => keys.length === 4, 'the second key')
  sendApiRequest(harness, {
    id: '7',
    method: 'GET',
    path: '/api/search?term=ca',
    origin: 'http://localhost:4321',
  })
  await apiServerHit(harness)
  const stop = await publishedPause(harness)
  await delay(400)
  const keysDuringPause = keys.length
  await run.continue('server', stop.pause)
  await waitUntil(
    () => run.view().operations?.[0]?.typedCharacters === 4,
    'the rest of the text',
  )

  // Assert
  assert.equal(stop.typedCharacters, 2)
  assert.equal(keysDuringPause, 4)
  assert.deepEqual(
    keys.filter(({ type }) => type === 'keyDown').map(({ key }) => key),
    ['c', 'a', 't', 's'],
  )
})

/** Types `cats` with a stop or two in PHP behind it, up to the second key, which makes the page ask PHP. */
async function typingToPhp(context: TestContext, phpStops = 1) {
  const harness = await laravelRunHarness(context, {
    operations: [ADD, { ...typeTerm, typing: { everyMs: 150 } }],
    stops: Array.from({ length: phpStops }, () => ({
      participant: 'server' as const,
      after: 2,
    })),
    operationOptions: { typing: {} },
  })
  const { run, keys } = harness
  await run.prepare()
  await pressAndLeavePageStop(harness)
  await waitUntil(() => run.view().status === 'ready', 'the second operation')
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => keys.length === 4, 'the second key')
  return {
    ...harness,
    /** How many keys went out, longer than the pace later: one that did not wait would be among them. */
    keysALittleLater: () => delay(400).then(() => keys.length),
    /** Waits for the last key, less long than a vanished request would hold it. */
    restArrives: () =>
      waitUntil(
        () => run.view().operations?.[1]?.typedCharacters === 4,
        'the rest of the text',
        4_000,
      ),
    typedKeys: () =>
      keys.filter(({ type }) => type === 'keyDown').map(({ key }) => key),
  }
}

/** Lets the clock by which waits are measured go forward at once. @example ageBy(context, 6_000) */
function ageBy(context: TestContext, milliseconds: number): void {
  const now = performance.now.bind(performance)
  context.mock.method(performance, 'now', () => now() + milliseconds)
}

// Value: protects=the page and the request the learner looks at stay as they are from the moment PHP stands at the stop that a key reached, also while its values are read, and the rest of the text comes after Continue; fails_when=the next keys go on before or during the shown pause, where the page shows more than its request asked for and can cancel it, or wait on after Continue for the pause that was shown already; no_claim=a key that was on its way when PHP reached the line
test('a stop in PHP that a key reached holds the next keys too, and says how much was typed', async (context) => {
  // Arrange
  const harness = await typingToPhp(context)
  const { run, php, sent, keysALittleLater } = harness
  let endReading = (): void => undefined
  php.readingHeld = new Promise((resolve) => (endReading = resolve))
  // Act
  const request = php.hit(1, await sent('7', 'GET', '/search?term=ca'))
  const keysWhileRead = await keysALittleLater()
  endReading()
  const stop = await pausedAt(harness, 'server')
  const keysDuringPause = await keysALittleLater()
  await run.continue('server', stop.pause)
  await request
  await harness.restArrives()
  // Assert
  assert.equal(keysWhileRead, 4)
  assert.equal(stop.typedCharacters, 2)
  assert.equal(keysDuringPause, 4)
  assert.deepEqual(harness.typedKeys(), ['c', 'a', 't', 's'])
})

// Value: protects=no key leaves while PHP stands at a line and nobody knows yet for whose request, as on a busy machine; fails_when=the keys wait only from the moment the run is asked; no_claim=how the debugger knows that PHP stands (phpRequestDebugServer.test.ts)
test('the next keys wait as soon as PHP stands anywhere, before the run knows whose request it is', async (context) => {
  // Arrange
  const harness = await typingToPhp(context)
  // Act
  harness.php.isJudgingBreak = true
  const keysMeanwhile = await harness.keysALittleLater()
  harness.php.isJudgingBreak = false
  await harness.restArrives()
  // Assert
  assert.equal(keysMeanwhile, 4)
  assert.deepEqual(harness.typedKeys(), ['c', 'a', 't', 's'])
})

// Value: protects=the page behind a stop whose values take long to read, as those of large objects do on a busy machine, stays as the key left it; fails_when=the typing goes on after a few seconds although PHP still stands, so the next key changes the page or cancels the request before its picture is taken; no_claim=how long the reading takes
test('a stop in PHP holds the next keys as long as its values are read, however long that takes', async (context) => {
  // Arrange
  const harness = await typingToPhp(context)
  const { run, php, sent, keysALittleLater } = harness
  let endReading = (): void => undefined
  php.readingHeld = new Promise((resolve) => (endReading = resolve))
  const request = php.hit(1, await sent('7', 'GET', '/search?term=ca'))
  await waitUntil(() => php.isReading, 'the reading of the values')
  // Act
  ageBy(context, 15_000)
  const keysWhileRead = await keysALittleLater()
  endReading()
  const stop = await pausedAt(harness, 'server')
  await run.continue('server', stop.pause)
  await request
  await harness.restArrives()
  // Assert
  assert.equal(keysWhileRead, 4)
  assert.equal(stop.typedCharacters, 2)
  assert.deepEqual(harness.typedKeys(), ['c', 'a', 't', 's'])
})

// Value: protects=a run whose stop in PHP is never read ends and says so, and the page got no key beside the request that stands; fails_when=the typing waits for ever, goes on beside the request, or the learner reads that no request reached the line; no_claim=why the values did not come
test('values that never come end the run with that reason, and no further key is typed', async (context) => {
  // Arrange
  const harness = await typingToPhp(context)
  const { run, php, sent, keysALittleLater } = harness
  php.readingHeld = new Promise(() => undefined)
  void php.hit(1, await sent('7', 'GET', '/search?term=ca'))
  await waitUntil(() => php.isReading, 'the reading of the values')
  // Act: the time of the operation passes, then the moment a hit under way is given.
  ageBy(context, 20_000)
  await keysALittleLater()
  harness.advance(20_000)
  ageBy(context, 3_000)
  await waitUntil(() => run.view().status === 'failed', 'the end of the run')
  // Assert
  assert.match(
    String([...run.view().failures]),
    /A request of this operation did reach the line, but Codebook could not read its values in time\./,
  )
  assert.equal(await keysALittleLater(), 4)
  assert.deepEqual(harness.typedKeys(), ['c', 'a'])
})

// Value: protects=a text is typed to its end although the page gave up the request that PHP had stopped for; fails_when=such a request holds the keys until the operation fails; no_claim=how PHP's debugger learns of it
test('a request that is gone before its pause lets the typing go on', async (context) => {
  // Arrange
  const harness = await typingToPhp(context)
  const { php, sent, keysALittleLater } = harness
  let endHiding = (): void => undefined
  php.hidingHeld = new Promise((resolve) => (endHiding = resolve))
  const request = php.hit(1, await sent('7', 'GET', '/search?term=ca'), {
    isGoneMeanwhile: true,
  })
  // Act
  const keysAtFirst = await keysALittleLater()
  endHiding()
  await request
  await harness.restArrives()
  // Assert
  assert.equal(keysAtFirst, 4)
  assert.deepEqual(harness.typedKeys(), ['c', 'a', 't', 's'])
})

// Value: protects=the same for a request that waited behind the pause the learner read for minutes: nothing is typed between the two pauses; fails_when=the time it waited counts against it, so the keys go out in the moment after Continue; no_claim=the order in which PHP shows two requests
test('a request that waited behind a shown pause holds the keys once that pause went on', async (context) => {
  // Arrange
  const harness = await typingToPhp(context, 2)
  const { run, php, sent, keysALittleLater } = harness
  const search = php.hit(1, await sent('7', 'GET', '/search?term=ca'))
  const shown = await pausedAt(harness, 'server')
  let endHiding = (): void => undefined
  php.hidingHeld = new Promise((resolve) => (endHiding = resolve))
  const suggest = php.hit(2, await sent('8', 'GET', '/suggest?term=ca'))
  await waitUntil(() => php.hidingCount === 1, 'the second request')
  ageBy(context, 6_000)
  // Act
  await run.continue('server', shown.pause)
  await search
  const keysBetween = await keysALittleLater()
  endHiding()
  const next = await pausedAt(harness, 'server', 3)
  await run.continue('server', next.pause)
  await suggest
  await harness.restArrives()
  // Assert
  assert.equal(keysBetween, 4)
  assert.equal(next.typedCharacters, 2)
  assert.deepEqual(harness.typedKeys(), ['c', 'a', 't', 's'])
})

// Protects from: a number field that takes half a number as its value, so the chat explains values nobody typed.
test('typing into a number field is refused before a key is sent, with the way out', async (context) => {
  // Arrange
  const { run, keys } = await configuredRuntimeHarness(context, undefined, [], {
    operations: {
      operations: [{ ...typeTerm, text: '120' }],
      stopOperations: [1],
      typing: {},
      controls: { '#search': { type: 'number' } },
    },
  })
  await run.prepare()

  // Act
  run.action('type', OPERATION_ACTION)
  await waitUntil(() => run.view().operationFailure, 'the refusal')

  // Assert
  assert.equal(keys.length, 0)
  const failure = plain(run.view().operationFailure)
  assert.equal(failure?.code, 'CONTROL_KIND_NOT_SUPPORTED')
  assert.equal(failure?.sent, 'not-sent')
  assert.deepEqual(plain(run.view().failures), [
    'CONTROL_KIND_NOT_SUPPORTED: Operation 1 (Type the term) was not sent: typing goes into a text field, and #search is a number field. Leave typing out, and its value is set at once.',
  ])
})
