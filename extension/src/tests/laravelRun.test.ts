import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import { configuredObservationSchema } from '../configuredStudySchemas'
import {
  ACTIVE_TIMEOUT_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
} from '../constants'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { isPhpObservedSource } from '../utils/isPhpObservedSource'

import {
  laravelRunHarness,
  pageReachesItsSecondStop,
  pausedAt,
  PHP_FILE,
  PHP_TEXT,
  pressAndLeavePageStop,
  type LaravelRunHarness,
} from './utils/laravelRunHarness'
import { ADD } from './utils/routeHandlerRunHarness'
import { requestsStand } from './utils/standInLaravelServer'

/** Waits until the run ended by itself, with or without its result. */
function runEnded(harness: LaravelRunHarness): Promise<unknown> {
  return waitUntil(
    () => ['completed', 'failed'].includes(harness.run.view().status),
    'the end of the run',
  )
}

/** Copies a value out of the run's own realm, so its shape alone is compared. */
const plain = (value: unknown): unknown => JSON.parse(JSON.stringify(value))

/** A pause in PHP as the run's view shows it. */
type ServerPause = Awaited<ReturnType<typeof pausedAt>>

/** Names each stop the run showed: its place, and the request PHP served. */
function shownStops(harness: LaravelRunHarness): string[] {
  // An array of the run's own realm is never equal to one of the test's.
  return [...harness.run.view().snapshots].map(
    ({ participant, apiRequest }) => {
      const request =
        apiRequest?.state === 'attributed'
          ? ` ${apiRequest.method} ${apiRequest.path}`
          : ''
      return `${participant}${request}`
    },
  )
}

// Value: protects=a learner who asks what a press does sees the page's own code, then the PHP that serves the very request of this press with its values, then the changed page; fails_when=the PHP pause names another request of the page, lacks its values or never becomes the run's current pause; no_claim=a real PHP
test('one press pauses in the page and then in the PHP that serves its request, and the run goes on to its result', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await harness.sent('4', 'GET', '/notifications')
  await pressAndLeavePageStop(harness)
  // Act
  const request = harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/orders?draft=1'),
  )
  const pause = await pausedAt(harness, 'server')
  const shown = harness.run.view()
  await harness.run.continue('server', pause.pause)
  await runEnded(harness)
  // Assert
  assert.deepEqual(plain(pause.apiRequest), {
    state: 'attributed',
    method: 'POST',
    path: '/orders',
    operation: 1,
    basis: 'server-request',
    requestNumber: 1,
    sentence:
      'This PHP code ran for the page\'s POST /orders, sent after operation 1 "Add"; Codebook read the request inside PHP before the application began.',
  })
  assert.deepEqual(
    {
      execution: pause.execution,
      declaredIndex: pause.declaredIndex,
      executionIndex: pause.executionIndex,
      values: plain(pause.values),
      unavailable: pause.unavailableValues.length,
      source: plain(pause.source),
    },
    {
      execution: 'server-action',
      declaredIndex: 1,
      executionIndex: 1,
      values: { "value:$data['title']": "'お茶の時間'" },
      unavailable: 0,
      source: {
        text: PHP_TEXT,
        hash: 'd6b1aa092bddb62a3796c5eb04ececab3b3a923bc53f34397c94605ed22739a6',
        line: 7,
        column: 1,
        language: 'php',
      },
    },
  )
  assert.equal(
    shown.renderMessage,
    'This PHP code ran for the page\'s POST /orders, sent after operation 1 "Add"; Codebook read the request inside PHP before the application began. PHP stands at the page\'s request; continue to let Laravel answer, or stop it with codebook_stop.',
  )
  assert.equal(shown.participants.server?.phase, 'paused')
  assert.equal(shown.participants.server?.sessionId, 'php-session')
  assert.equal(await request, 'continued')
  const ended = harness.run.view()
  assert.deepEqual([...ended.failures], [])
  assert.equal(ended.status, 'completed')
  assert.deepEqual(shownStops(harness), ['browser', 'server POST /orders'])
})

// Value: protects=a poll that was under way before the press and one that comes while the learner reads the pause both run on, and neither is told as the press; fails_when=a hit is judged by its time or its address, or a stop pauses twice; no_claim=a poll that the page sends after the press and that reaches the line first, which is a request of the page after the operation
test('a request from before the press and one during the pause run past the line', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  const earlier = await harness.sent('4', 'POST', '/orders')
  await pressAndLeavePageStop(harness)
  const press = await harness.sent('9', 'POST', '/orders')
  // Act
  const ofPoll = await harness.php.hit(1, earlier)
  const ofPress = harness.php.hit(1, press)
  const pause = await pausedAt(harness, 'server')
  const duringPause = await harness.php.hit(
    1,
    await harness.sent('10', 'GET', '/orders/poll'),
  )
  await harness.run.continue('server', pause.pause)
  // Assert
  assert.equal(ofPoll, 'ran past')
  assert.equal(duringPause, 'ran past')
  assert.equal(await ofPress, 'continued')
  assert.deepEqual(harness.php.passedHits(1), {
    'before-operation': 1,
    'after-retired': 1,
  })
  assert.deepEqual(shownStops(harness), ['browser', 'server POST /orders'])
})

// Value: protects=another tab, a worker of the page or a program of the learner never pauses PHP for the learner's question; fails_when=a hit without a request the page's browser reported becomes a pause matched by time, as in the Vite dev server; no_claim=how PHP's debugger lets a request without a stamp go
test('a request that the browser of the page did not report runs past the line', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const unreported = await harness.sent('9', 'POST', '/orders', {
    report: 'never',
  })
  // Act
  const ends = [
    await harness.php.hit(1, unreported),
    await harness.php.hit(1, 'a stamp this run never gave'),
  ]
  // Assert
  assert.deepEqual(ends, ['ran past', 'ran past'])
  assert.deepEqual(harness.php.passedHits(1), { 'unknown-request': 1 })
  assert.deepEqual(shownStops(harness), ['browser'])
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=the page that a save leads to belongs to the same press: the controller that shows it pauses for the GET behind the redirect; fails_when=a hop of a redirect is not known as a request of its own, or a second stop of one operation is never shown; no_claim=a stop of the page's own code in a file the page loads only then
test('a stop behind the redirect of a save pauses for the request the redirect led to', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'server' }, { participant: 'server' }],
  })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const save = harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  const saved = await pausedAt(harness, 'server')
  await harness.run.continue('server', saved.pause)
  assert.equal(await save, 'continued')
  // Act
  const show = harness.php.hit(
    2,
    await harness.sent('9', 'GET', '/orders/61', { hop: 2 }),
  )
  const opened = await pausedAt(harness, 'server', 3)
  await harness.run.continue('server', opened.pause)
  await show
  await runEnded(harness)
  // Assert
  assert.deepEqual(shownStops(harness), [
    'browser',
    'server POST /orders',
    'server GET /orders/61',
  ])
  assert.equal(harness.run.view().status, 'completed')
})

// Value: protects=a learner whose page asks one address again after a press, by a poll and by a redirect back to it, reads which request each pause belongs to, and a figure takes them for runs of their own; fails_when=two pauses name the same request, a request that has no twin yet is counted as one of several, or a load of the page from before the press is counted; no_claim=which of them the press itself sent
test('several requests with one address after a press are told apart by their place and their number', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [
      { participant: 'server' },
      { participant: 'server' },
      { participant: 'server' },
    ],
  })
  await harness.run.prepare()
  await harness.sent('3', 'GET', '/orders')
  await pressAndLeavePageStop(harness)
  // Act
  const refresh = harness.php.hit(1, await harness.sent('9', 'GET', '/orders'))
  const first = await pausedAt(harness, 'server', 2)
  const poll = await harness.sent('10', 'GET', '/orders')
  await harness.run.continue('server', first.pause)
  await refresh
  const second = harness.php.hit(2, poll)
  const again = await pausedAt(harness, 'server', 3)
  await harness.run.continue('server', again.pause)
  await second
  const redirected = harness.php.hit(
    3,
    await harness.sent('10', 'GET', '/orders', { hop: 2 }),
  )
  const back = await pausedAt(harness, 'server', 4)
  await harness.run.continue('server', back.pause)
  await redirected
  // Assert
  assert.deepEqual(
    [first, again, back].map(({ apiRequest }) => {
      assert.ok(apiRequest?.state === 'attributed')
      return [apiRequest.requestNumber, apiRequest.sentence.split(';')[0]]
    }),
    [
      [
        1,
        'This PHP code ran for the page\'s GET /orders, sent after operation 1 "Add"',
      ],
      [
        2,
        'This PHP code ran for the second GET /orders that the page sent after operation 1 "Add"',
      ],
      [
        3,
        'This PHP code ran for the third GET /orders that the page sent after operation 1 "Add"',
      ],
    ],
  )
})

// Value: protects=a learner who reads the first pause for minutes, while the page polls, still sees the next line of the same request; fails_when=the polls push the standing request out of the run's list of the page's requests, so its next stop reads as never reached; no_claim=a request that no stop paused yet and that waits behind as many polls
test('the request that stands in PHP reaches its next stop however often the page polls meanwhile', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'server' }, { participant: 'server' }],
  })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const press = await harness.sent('9', 'POST', '/orders')
  const first = harness.php.hit(1, press)
  const { pause } = await pausedAt(harness, 'server')
  // Act
  for (let poll = 1; poll <= 260; poll += 1)
    await harness.sent(`poll-${poll}`, 'GET', '/notifications')
  await harness.run.continue('server', pause)
  await first
  const second = harness.php.hit(2, press)
  const next = await pausedAt(harness, 'server', 3)
  await harness.run.continue('server', next.pause)
  // Assert
  assert.equal(await second, 'continued')
  assert.deepEqual(shownStops(harness), [
    'browser',
    'server POST /orders',
    'server POST /orders',
  ])
  assert.equal(
    next.apiRequest?.state === 'attributed' && next.apiRequest.requestNumber,
    1,
  )
})

/** Two workers stand at the stop of one press, `/orders` before `/poll`, and the page sent one more request; their debugger still hides what each of them keeps. */
async function twoWorkersAtOneStop(context: TestContext) {
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  let endHiding = (): void => undefined
  harness.php.hidingHeld = new Promise((resolve) => (endHiding = resolve))
  const isHiding = (count: number) =>
    waitUntil(() => harness.php.hidingCount === count, `${count} hits judged`)
  /** Lets the clock of the machine show the order of what follows. */
  const aMomentLater = (): Promise<void> => delay(20)
  return { harness, endHiding, isHiding, aMomentLater }
}

/** Lists the requests that a pause says the page had sent by then. */
const requestsBefore = ({ pageRequests }: ServerPause): string[] => {
  assert.ok(pageRequests?.available)
  // An array of the run's own realm is never equal to one of the test's.
  return [...pageRequests.requests].map(({ path }) => path)
}

// Value: protects=the learner reads in which order the page sent its requests: a poll that a second PHP worker brings to the same line, after the request that pauses there, is not told as sent before the pause; fails_when=the later hit gives the shown pause its time; no_claim=which of two workers PHP's debugger takes
test('a second worker at the stop does not change what the pause says was sent before it', async (context) => {
  // Arrange
  const { harness, endHiding, isHiding, aMomentLater } =
    await twoWorkersAtOneStop(context)
  const orders = harness.php.hit(1, await harness.sent('9', 'GET', '/orders'))
  await isHiding(1)
  await aMomentLater()
  const poll = harness.php.hit(1, await harness.sent('10', 'GET', '/poll'))
  await isHiding(2)
  // Act
  endHiding()
  const pause = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause.pause)
  // Assert
  assert.equal(await orders, 'continued')
  assert.equal(await poll, 'ran past')
  assert.deepEqual(requestsBefore(pause), ['/orders'])
})

// Value: protects=the pause of the worker that is left keeps its own moment when the other one's request ends before it stood at the stop; fails_when=the end of one request forgets the hit of the other, so what the page sent afterwards reads as sent before the pause; no_claim=how PHP's debugger notices the end
test('a request that ends before its pause leaves the other worker its own moment', async (context) => {
  // Arrange
  const { harness, endHiding, isHiding, aMomentLater } =
    await twoWorkersAtOneStop(context)
  const gone = harness.php.hit(1, await harness.sent('9', 'GET', '/orders'), {
    isGoneMeanwhile: true,
  })
  const left = harness.php.hit(1, await harness.sent('10', 'GET', '/poll'))
  await isHiding(2)
  await aMomentLater()
  await harness.sent('11', 'GET', '/later')
  // Act
  endHiding()
  const pause = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause.pause)
  // Assert
  assert.equal(await gone, 'ran past')
  assert.equal(await left, 'continued')
  assert.deepEqual(requestsBefore(pause), ['/orders', '/poll'])
})

// Value: protects=two stops of one press show in the order PHP reaches them, whatever order they were declared in; fails_when=the run waits for the declared order, so the earlier line stands unseen; no_claim=two stops one request reaches one after the other
test('two stops in PHP pause in the order the requests reach them', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'server' }, { participant: 'server' }],
  })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Act
  const later = harness.php.hit(2, await harness.sent('9', 'POST', '/drafts'))
  const earlier = harness.php.hit(
    1,
    await harness.sent('10', 'POST', '/orders'),
  )
  await requestsStand(harness.php, 2)
  const first = await pausedAt(harness, 'server')
  await harness.run.continue('server', first.pause)
  const second = await pausedAt(harness, 'server', 3)
  await harness.run.continue('server', second.pause)
  // Assert
  assert.deepEqual(await Promise.all([later, earlier]), [
    'continued',
    'continued',
  ])
  assert.deepEqual(
    [...harness.run.view().snapshots].map(({ declaredIndex }) => declaredIndex),
    [0, 2, 1],
  )
  assert.deepEqual(shownStops(harness), [
    'browser',
    'server POST /drafts',
    'server POST /orders',
  ])
})

// Value: protects=PHP serves a page with several workers, and the learner sees one pause for one press; fails_when=the second worker at the line pauses too, or the run takes it for an unexpected stop and ends; no_claim=the claim inside PHP's debugger
test('two requests at the same line give one pause', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const stamps = [
    await harness.sent('9', 'POST', '/orders'),
    await harness.sent('10', 'POST', '/orders'),
  ]
  // Act
  const hits = stamps.map((stamp) => harness.php.hit(1, stamp))
  const pause = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause.pause)
  // Assert
  assert.deepEqual((await Promise.all(hits)).toSorted(), [
    'continued',
    'ran past',
  ])
  assert.deepEqual(shownStops(harness), ['browser', 'server POST /orders'])
  assert.deepEqual([...harness.run.view().failures], [])
})

// Value: protects=a press whose first request the browser gives up, as a page that sends again does, still shows its stop; fails_when=a request that is gone keeps the stop for itself, so the next one runs past; no_claim=how PHP's debugger notices that a request is gone
test('a request that is gone before its pause leaves the stop to the next one', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Act
  const gone = await harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/orders'),
    { isGoneMeanwhile: true },
  )
  const next = harness.php.hit(1, await harness.sent('10', 'POST', '/orders'))
  const pause = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause.pause)
  // Assert
  assert.equal(gone, 'ran past')
  assert.equal(await next, 'continued')
  assert.deepEqual(shownStops(harness), ['browser', 'server POST /orders'])
})

// Value: protects=a chat can save a run with a pause in PHP: the saved study takes the pause as the run committed it; fails_when=the run adds a field that no study knows, or leaves out one it needs; no_claim=the rules between the pauses of a whole study
test('a pause in PHP is one that a saved study takes', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  void harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  await pausedAt(harness, 'server')
  // Act
  const observation = configuredObservationSchema.parse({
    ...(plain(harness.run.view().snapshots.at(-1)) as object),
    snapshotUri: 'codebook://instance/runs/run/snapshots/php-session%3A1',
    interpretations: [],
  })
  // Assert
  assert.equal(observation.participant, 'server')
  assert.equal(observation.operationIndex, undefined)
  assert.equal(isPhpObservedSource(observation.source), true)
  assert.equal(observation.source.column, 1)
  assert.equal(observation.apiRequest?.state, 'attributed')
})

// Value: protects=a stop declared hold "record" in PHP is kept without a word to the learner and the request goes on by itself; fails_when=the run stands at paused-server or never lets PHP go; no_claim=how long PHP stood
test('a stop in PHP that is only recorded goes on by itself and stands in the recording', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'server', hold: 'record' }],
  })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Act
  const request = await harness.php.hit(
    1,
    await harness.sent('9', 'POST', '/orders'),
  )
  await runEnded(harness)
  // Assert
  assert.equal(request, 'continued')
  assert.deepEqual([...(harness.run.view().recordedStops ?? [])], [1])
  assert.deepEqual(shownStops(harness), ['browser', 'server POST /orders'])
  assert.equal(harness.run.view().status, 'completed')
})

// Value: protects=while the learner reads a stop in PHP the page lives on with PHP's other workers, and a stop it reaches waits for its turn; fails_when=the page's pause ends the run as an unexpected stop, or is shown over the PHP pause; no_claim=a page that stands at a breakpoint of the learner's own
test('a stop of the page that is reached while PHP stands is shown after PHP went on', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'browser' }, { participant: 'server' }],
  })
  await harness.run.prepare()
  // The page reaches its second stop only when the test says so.
  harness.suppressNextPause()
  await pressAndLeavePageStop(harness)
  const request = harness.php.hit(2, await harness.sent('9', 'POST', '/orders'))
  const inPhp = await pausedAt(harness, 'server')
  // Act
  pageReachesItsSecondStop(harness)
  const whilePhpStands = harness.run.view().status
  await harness.run.continue('server', inPhp.pause)
  const inPage = await pausedAt(harness, 'browser', 3)
  await harness.run.continue('browser', inPage.pause)
  await runEnded(harness)
  // Assert
  assert.equal(whilePhpStands, 'paused-server')
  assert.equal(await request, 'continued')
  assert.deepEqual([...harness.run.view().failures], [])
  assert.deepEqual(shownStops(harness), [
    'browser',
    'server POST /orders',
    'browser',
  ])
})

// Value: protects=a request that reaches its line while the learner still reads a stop of the page stands there until its turn; fails_when=the PHP pause replaces the page's or ends the run; no_claim=how long the browser waits for the answer
test('a stop in PHP that is reached while the page stands is shown after the page went on', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context, {
    stops: [{ participant: 'browser' }, { participant: 'server' }],
  })
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const inPage = await pausedAt(harness, 'browser', 2)
  // Act
  const request = harness.php.hit(2, await harness.sent('9', 'POST', '/orders'))
  await requestsStand(harness.php, 1)
  const whilePageStands = harness.run.view().status
  await harness.run.continue('browser', inPage.pause)
  const inPhp = await pausedAt(harness, 'server')
  await harness.run.continue('server', inPhp.pause)
  // Assert
  assert.equal(whilePageStands, 'paused-browser')
  assert.equal(await request, 'continued')
  assert.deepEqual(shownStops(harness), [
    'browser',
    'browser',
    'server POST /orders',
  ])
})

// Value: protects=a pause that nobody continues ends the run after five minutes and not the request: PHP is ended where it stands; fails_when=the run waits without end or lets the request write; no_claim=the time a real browser waits
test('a pause in PHP that nobody continues ends the run, and its request never goes on', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  const request = harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  await pausedAt(harness, 'server')
  // Act
  harness.advance(REPOSITORY_PAUSE_HOLD_TIMEOUT_MS)
  // Assert
  assert.equal(await request, 'ended at the stop')
  assert.deepEqual(
    [...harness.run.view().failures],
    ['Repository pause hold deadline exceeded'],
  )
})

// Value: protects=the press's own pause is shown also when the wait for it ends in the moment in which it is judged or read; fails_when=the run gives the stop up while PHP stands at it; no_claim=a reading that takes longer than the three seconds the run then waits
test("the press's own hit is shown also when the wait ends while its values are read", async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  let letReadingEnd = (): void => undefined
  harness.php.readingHeld = new Promise((resolve) => {
    letReadingEnd = resolve
  })
  const request = harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  await waitUntil(
    () => harness.php.isReading,
    "PHP's debugger reads the values",
  )
  // Act
  harness.advance(ACTIVE_TIMEOUT_MS)
  letReadingEnd()
  const pause = await pausedAt(harness, 'server')
  await harness.run.continue('server', pause.pause)
  // Assert
  assert.equal(await request, 'continued')
  assert.deepEqual([...harness.run.view().failures], [])
  assert.equal(harness.run.view().stopsNotReached, undefined)
})

// Value: protects=a run that went on without its stop is not pulled back by a pause that comes too late, and the learner's request is not left standing; fails_when=the late pause becomes a stop or its request stands until the run ends; no_claim=the words of the missing stop
test('a pause that comes after the run went on without its stop is let go at once', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  let letReadingEnd = (): void => undefined
  harness.php.readingHeld = new Promise((resolve) => {
    letReadingEnd = resolve
  })
  const request = harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  await waitUntil(
    () => harness.php.isReading,
    "PHP's debugger reads the values",
  )
  harness.advance(ACTIVE_TIMEOUT_MS)
  await waitUntil(
    () => harness.run.view().stopsNotReached,
    'the run went on without its stop',
  )
  // Act
  letReadingEnd()
  // Assert
  assert.equal(await request, 'continued')
  await runEnded(harness)
  assert.deepEqual(shownStops(harness), ['browser'])
  assert.match(
    harness.run.view().stopsNotReached?.[0]?.reason ?? '',
    /gave no pause within 20 s after operation 1\. A request of this operation did reach the line, but Codebook could not read its values in time\./,
  )
})

// Value: protects=a learner whose browser gave a request up at the very line does not read that Codebook was too slow for its values; fails_when=the hit of the request that is gone still counts as one whose values are being read, and the end of the wait waits for them; no_claim=the 3 s it waited for them
test('a request that is gone at the line is not one whose values could not be read', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  await harness.php.hit(1, await harness.sent('9', 'POST', '/orders'), {
    isGoneMeanwhile: true,
  })
  // Act
  harness.advance(ACTIVE_TIMEOUT_MS)
  await runEnded(harness)
  // Assert
  assert.equal(harness.run.view().status, 'completed')
  assert.match(
    harness.run.view().stopsNotReached?.[0]?.reason ?? '',
    /Codebook saw no request that the page sent after this operation run the line\. /,
  )
})

// Value: protects=a learner whose line did not run reads who did run it and why PHP may not run it for a page's request; fails_when=a poll is left out, or requests that Codebook never follows go unsaid, so "was not reached" reads as "nobody ran it"; no_claim=that one of the reasons is the cause
test('a stop that no request of the press reached names who ran the line all the same, and the run goes on to its result', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  const earlier = await harness.sent('4', 'GET', '/orders/poll')
  await pressAndLeavePageStop(harness)
  await harness.php.hit(1, earlier)
  const unreported = await harness.sent('9', 'GET', '/orders', {
    report: 'never',
  })
  await harness.php.hit(1, unreported)
  // Act
  harness.advance(ACTIVE_TIMEOUT_MS)
  await runEnded(harness)
  // Assert
  const view = harness.run.view()
  assert.deepEqual([...view.failures], [])
  assert.equal(view.status, 'completed')
  assert.deepEqual(plain(view.stopsNotReached), [
    {
      declaredIndex: 1,
      afterOperation: 1,
      stop: `${PHP_FILE}:7`,
      reason: `Declared stop ${PHP_FILE}:7 (PHP code of the application) was not reached within 20 s after operation 1. Codebook saw no request that the page sent after this operation run the line, but 1 request from before this operation ran it, and 1 request of the page ran it for which Codebook did not learn when the page had sent it. Codebook follows only the requests that the page itself sends: one from a worker of the page, another tab or another program runs the line without a pause. A queued job runs in the request only with phpServer: { env: { QUEUE_CONNECTION: "sync" } }; a line behind a check that failed (validation, sign-in, a policy) does not run at all. The inputs were sent and their side effects are unknown: explain what ran, offer the partial replay and do not start again unasked.`,
      serverRender: {
        phase: 'after-operation',
        stop: `${PHP_FILE}:7`,
        pausedStops: ['resources/js/pages/orders/form.tsx:1'],
        notReachedStops: [`${PHP_FILE}:7`],
        php: {
          resumedHits: [
            { reason: 'before-operation', count: 1 },
            { reason: 'unknown-request', count: 1 },
          ],
        },
      },
    },
  ])
})

// Value: protects=a password the learner typed for this run is known to PHP's side before the page gets it, so the request that carries it hides it, and no text of the run shows it; fails_when=PHP's values, the journal or the path of the request keep it; no_claim=how PHP's reader hides it in its own values
test('a password the learner typed is hidden wherever PHP or the run would show it', async (context) => {
  // Arrange
  const password = 'made-up-passphrase'
  const harness = await laravelRunHarness(context, {
    operations: [
      {
        kind: 'text',
        title: 'Password',
        selector: '#password',
        secret: 'ask-learner',
      },
      ADD,
    ],
    operationOptions: {
      stopOperations: [2, 2],
      controls: { '#password': { tagName: 'input', type: 'password' } },
    },
  })
  await harness.run.prepare()
  harness.run.action('op-1', 'repository-operation', {
    learnerSecret: password,
  })
  await waitUntil(
    () => harness.run.view().status === 'ready',
    'the typed password',
  )
  const hiddenBeforeThePress = [...new Set(harness.hidden)]
  await pressAndLeavePageStop(harness, 2)
  // Act
  void harness.php.hit(
    1,
    await harness.sent('9', 'POST', `/login/${password}`),
    {
      facts: [
        {
          path: "$data['title']",
          mode: 'value',
          display: `'${password}'`,
          type: 'string',
        },
      ],
    },
  )
  const pause = await pausedAt(harness, 'server')
  // Assert
  assert.deepEqual(hiddenBeforeThePress, [password])
  assert.deepEqual(plain(pause.values), {
    "value:$data['title']": "'[masked]'",
  })
  assert.equal(
    pause.apiRequest?.state === 'attributed' && pause.apiRequest.path,
    '/[masked]',
  )
  assert.doesNotMatch(JSON.stringify(harness.run.view()), /made-up-passphrase/)
})

// Value: protects=the source of a stop in PHP is the declared file as PHP ran it, also after the run; fails_when=the page's module is served in its place, or a script and a map are invented; no_claim=the saved study
test('the source of a stop in PHP is the declared file, without a script or a map', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  void harness.php.hit(1, await harness.sent('9', 'POST', '/orders'))
  const pause = await pausedAt(harness, 'server')
  // Act
  const source = harness.run.source(pause.itemId, pause.id)
  // Assert
  assert.deepEqual(plain(source), {
    source: PHP_TEXT,
    javascript: '',
    sourceMap: '',
  })
})

// Value: protects=a required value that PHP could not give is named with its reason, and the others stay; fails_when=the pause is lost or the gap is silent; no_claim=why PHP's debugger could not read it
test('a stop in PHP keeps what it read and says which required value is missing', async (context) => {
  // Arrange
  const harness = await laravelRunHarness(context)
  await harness.run.prepare()
  await pressAndLeavePageStop(harness)
  // Act
  void harness.php.hit(1, await harness.sent('9', 'POST', '/orders'), {
    facts: [],
    unavailableFacts: ["value:$data['title']"],
    factsNotSet: ["value:$data['title']"],
  })
  const pause = await pausedAt(harness, 'server')
  // Assert
  assert.deepEqual(plain(pause.unavailableValues), [
    {
      path: "value:$data['title']",
      reason:
        "Required inspection value:$data['title'] was not set at this stop.",
    },
  ])
  assert.deepEqual(
    [...(harness.run.view().unmetDeclarations ?? [])],
    [
      `At ${PHP_FILE}:7: Required inspection value:$data['title'] was not set at this stop.`,
    ],
  )
})
