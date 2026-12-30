import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate as nextTurn } from 'node:timers/promises'

import type { ResolvedExtensionServerStop } from '../chromeExtensionContracts'
import { ExtensionPauseSet, viewOfPause } from '../chromeExtensionPauseSet'
import { StudyError } from '../errors'
import {
  ExtensionApiServer,
  type ExtensionApiServerInput,
} from '../extensionApiServer'
import { StopBoundElsewhereError } from '../nodeServerDebugger'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { ExtensionRequestsFact } from '../utils/extensionRequestsFact'
import { NodeServerResumeRefusedError } from '../utils/nodeServerResumeRefusedError'
import type { ServedRequestFact } from '../utils/servedRequestFact'

import { defer } from './utils/defer'
import {
  createFakeExtensionServer,
  type FakeServerBehaviour,
} from './utils/fakeExtensionServer'
import { removeTestFolder } from './utils/removeTestFolder'

/** A stop in the route that saves a link, of the first press. */
const SAVE_STOP: ResolvedExtensionServerStop = {
  index: 1,
  path: 'server/routes.js',
  absolutePath: '/repo/server/routes.js',
  line: 4,
  context: 'api-server',
  afterClick: 1,
  sha256: 'cc',
  text: 'one\ntwo\nthree\nlinks.push(link)\n',
}

/** The request of the first press. */
const SAVE_REQUEST: ServedRequestFact = {
  state: 'named',
  sentBy: 'service-worker',
  operation: 1,
  method: 'POST',
  path: '/links',
  sentence:
    'The server is answering POST /links, which the service worker sent.',
}

/** What the extension had sent up to the pause. */
const SENT_SO_FAR: ExtensionRequestsFact = {
  operation: 1,
  requests: [],
  omitted: 0,
  resources: 0,
  settled: true,
  sentence: 'In operation 1, Codebook observed no request of the extension.',
}

/**
 * Makes the server of a run over fakes, not started yet.
 * @param options.stops - The declared stops of the server; the one in the route that saves a link unless named.
 * @param options.fake - What differs from a server that starts and ends well.
 * @param options.input - What the run tells the server.
 */
function serverOfRun({
  stops = [SAVE_STOP],
  fake: behaviour = {},
  input = {},
}: {
  stops?: ResolvedExtensionServerStop[]
  fake?: FakeServerBehaviour
  input?: Partial<ExtensionApiServerInput>
} = {}) {
  const log: string[] = []
  const journal: { type: string; detail: unknown }[] = []
  const failures: StudyError[] = []
  const fake = createFakeExtensionServer(log, behaviour)
  const pauses = new ExtensionPauseSet()
  const server = new ExtensionApiServer({
    runId: 'run-1',
    workspace: '/repo',
    server: {
      declaration: { packageRoot: 'server', entry: 'index.js', port: 4100 },
      stops,
    },
    parts: fake.parts,
    pauses,
    extensionStops: () => [],
    readServed: async () => SAVE_REQUEST,
    readRequests: async () => SENT_SO_FAR,
    assertSourcesUnchanged: () => undefined,
    secrets: () => new Set(),
    maskKnown: (text) => text,
    maskText: (text) => text,
    privateRoots: { storage: [] },
    record: (type, detail) => journal.push({ type, detail }),
    onChange: () => undefined,
    onFailure: (error) => failures.push(error),
    ...input,
  })
  return {
    server,
    fake,
    pauses,
    log,
    journal,
    failures,
    start: (): Promise<void> => server.start(new AbortController().signal),
    /** The run's pauses as its resource lists them. */
    shown: () =>
      pauses
        .list()
        .map(({ kind, stopIndex, status }) => ({ kind, stopIndex, status })),
  }
}

/** Starts the server of a run and says that the first press has begun. */
async function serverAfterFirstPress(
  options: Parameters<typeof serverOfRun>[0] = {},
) {
  const run = serverOfRun(options)
  await run.start()
  run.server.noteMoment({ operation: 1, isReady: true })
  return run
}

/** Waits until every stop that arrived was read, as the run does before it goes on. */
function untilRead({
  pauses,
}: Pick<ReturnType<typeof serverOfRun>, 'pauses'>): Promise<void> {
  return pauses.untilArrivalsAreRead(new AbortController().signal)
}

/** The arguments with which the chat continues the open pause. */
function continueArgumentsOf({
  pauses,
}: Pick<ReturnType<typeof serverOfRun>, 'pauses'>) {
  const [pause] = pauses.list()
  assert.ok(pause)
  const { continueArguments } = viewOfPause(pause)
  assert.ok(continueArguments)
  return continueArguments
}

// ------------------------------------------------------------------ stops

// Value: protects=a learner reads one pause of a route with its values, what the extension had sent and whose request it answers, and the same line does not hold every later request; fails_when=a value, the requests or the served request is missing in the finished pause, or a second hit pauses again; seam=the fake debugger and the run's pauses; no_claim=the values of a real frame (tools/drive, extension-server)
test('a stop of the server pauses once with its values and the request it answers, and a second hit runs on', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  const first = run.fake.arrive()
  run.fake.report(first, { declaredStopIndex: 0, answerAtStop: "'none'" })
  await untilRead(run)
  const [pause] = run.pauses.list()
  assert.ok(pause)
  await pause.captureDone
  // Act
  await run.server.resume(
    continueArgumentsOf(run),
    new AbortController().signal,
  )
  const second = run.fake.arrive()
  run.fake.report(second, { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(
    {
      kind: pause.kind,
      stopIndex: pause.stopIndex,
      context: pause.context,
      status: pause.status,
      servesRequest: pause.servesRequest,
      requests: pause.requests,
      path: pause.captured?.path,
      line: pause.captured?.line,
      targetUrl: pause.captured?.targetUrl,
    },
    {
      kind: 'declared',
      stopIndex: 1,
      context: 'api-server',
      status: 'captured',
      servesRequest: SAVE_REQUEST,
      requests: SENT_SO_FAR,
      path: 'server/routes.js',
      line: 4,
      targetUrl: 'http://127.0.0.1:4100/',
    },
  )
  assert.equal(run.fake.isStanding(second), false)
  assert.deepEqual(run.shown(), [])
  assert.deepEqual(
    run.log.filter((entry) => entry.startsWith('serverDebugger.resume')),
    ['serverDebugger.resume 1', 'serverDebugger.resume 2 alone'],
  )
  assert.deepEqual(run.server.stopsNotReached(), [])
})

// Value: protects=a line that the server runs at its own start and again for the popup's first request pauses for the popup; fails_when=the hit of the start takes the stop, so the learner is told of a route that nobody asked for and never sees the one of the opening; seam=the fake debugger, before the extension opens; no_claim=nothing
test('a hit while the server starts does not use up the stop of the opening', async () => {
  // Arrange
  const run = serverOfRun({
    stops: [{ ...SAVE_STOP, afterClick: 0 }],
    fake: {
      onEntryReleased: () =>
        run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 }),
    },
    input: { readServed: () => undefined },
  })
  // Act
  await run.start()
  await untilRead(run)
  const leftAfterStart = run.server.stopsNotReached()
  run.server.noteMoment({ operation: 0, isReady: false })
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(leftAfterStart, [1])
  assert.equal(run.fake.isStanding(1), false)
  assert.equal(run.fake.isStanding(2), true)
  assert.deepEqual(run.server.stopsNotReached(), [])
})

for (const { label, operation, afterClick, reason } of [
  {
    label: 'before its operation',
    operation: 1,
    afterClick: 2,
    reason: 'ran-before-its-operation',
  },
  {
    label: 'after its operation',
    operation: 2,
    afterClick: 1,
    reason: 'ran-after-its-operation',
  },
] as const)
  // Value: protects=a stop that never paused is explained: the route ran, only not in the operation that it names; fails_when=it pauses in the wrong operation, or reads as never seen; seam=the fake debugger; no_claim=the sentence of a replay
  test(`a route that runs ${label} runs on, and the run knows it`, async () => {
    // Arrange
    const run = await serverAfterFirstPress({
      stops: [{ ...SAVE_STOP, afterClick }],
      input: {
        readServed: async () => ({ ...SAVE_REQUEST, operation }),
      },
    })
    run.server.noteMoment({ operation, isReady: true })
    // Act
    const token = run.fake.arrive()
    run.fake.report(token, { declaredStopIndex: 0 })
    await untilRead(run)
    // Assert
    assert.equal(run.fake.isStanding(token), false)
    assert.deepEqual(run.shown(), [])
    assert.deepEqual(run.server.stopsNotReached(), [1])
    assert.equal(run.server.whyMissed(1), reason)
    assert.deepEqual(
      run.journal.filter(({ type }) => type === 'chrome-extension.hit-outside'),
      [
        {
          type: 'chrome-extension.hit-outside',
          detail: {
            stopIndex: 1,
            path: 'server/routes.js',
            line: 4,
            context: 'api-server',
            operation,
          },
        },
      ],
    )
  })

// Value: protects=a slow request of the first press pauses at its stop also when the second press has begun; fails_when=the moment of the pause decides although the server names the request, and the route runs on; seam=the served request that the run reads; no_claim=how the request is found (extensionRequestLogServedBy.test.ts)
test('a request of the first press pauses at its stop although the second press has begun', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  run.server.noteMoment({ operation: 2, isReady: true })
  // Act
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(
    run.shown().map(({ kind, stopIndex }) => [kind, stopIndex]),
    [['declared', 1]],
  )
})

// Value: protects=a hit counts for the operation in which it came, also when reading it takes longer than that; fails_when=the moment is taken once the stack was read, so the stop of the first press is lost to the second; seam=a press between a stop's arrival and its report; no_claim=nothing
test('a hit whose request cannot be told counts for the operation in which it came', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    input: {
      readServed: async () => ({
        state: 'cannot-tell',
        reason: 'outside-a-request',
        sentence: 'This code of the server runs for no request.',
      }),
    },
  })
  // Act
  const token = run.fake.arrive()
  run.server.noteMoment({ operation: 2, isReady: true })
  run.fake.report(token, { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(
    run.shown().map(({ kind, stopIndex }) => [kind, stopIndex]),
    [['declared', 1]],
  )
})

// ------------------------------------------------------------------ whose pause it is

// Value: protects=a learner who presses Pause keeps the server where it stands, also on a line that Codebook watches; fails_when=Codebook takes the pause as its stop or lets it go on; seam=the fake debugger, which says who asked; no_claim=that the editor's Pause is recognized (vscodeNodeServerDebugger.test.ts)
test('a Pause of the learner at a declared line stays the learner’s, and the stop is still to come', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  // Act
  const token = run.fake.arrive()
  run.fake.report(token, {
    declaredStopIndex: 0,
    reason: 'pause',
    learnerRequested: true,
  })
  await untilRead(run)
  // Assert
  assert.equal(run.fake.isStanding(token), true)
  assert.deepEqual(run.shown(), [
    { kind: 'learner', stopIndex: undefined, status: 'not-captured' },
  ])
  assert.deepEqual(run.server.stopsNotReached(), [1])
})

/** The stop of the popup in a file that the server loads as well. */
const SHARED_STOP = { absolutePath: '/repo/shared/names.js', line: 2 }

// Value: protects=a file that both sides load pauses the side that was asked for, and a breakpoint of the learner's own there still pauses the server; fails_when=the server holds at the popup's stop, where the chat has nothing to continue, or runs over the learner's breakpoint; seam=the fake debugger and the editor's breakpoints; no_claim=that both debuggers bind the line (tools/drive, extension-server-shared)
test('the server runs over a stop of the extension in a shared file unless the learner has a breakpoint there', async () => {
  // Arrange
  let hasLearnerBreakpoint = false
  const run = await serverAfterFirstPress({
    input: { extensionStops: () => [SHARED_STOP] },
    fake: {
      hasLearnerBreakpointOn: ({ path, line }) =>
        hasLearnerBreakpoint && path === '/repo/shared/names.js' && line === 2,
    },
  })
  // Act
  const overIt = run.fake.arrive()
  run.fake.report(overIt, { location: { path: 'shared/names.js', line: 2 } })
  await untilRead(run)
  hasLearnerBreakpoint = true
  const atIt = run.fake.arrive()
  run.fake.report(atIt, { location: { path: 'shared/names.js', line: 2 } })
  await untilRead(run)
  // Assert
  assert.equal(run.fake.isStanding(overIt), false)
  assert.equal(run.fake.isStanding(atIt), true)
  assert.deepEqual(run.shown(), [
    { kind: 'learner', stopIndex: undefined, status: 'not-captured' },
  ])
})

// Value: protects=a breakpoint that the learner set in the server pauses it, also when a file of the extension has the same name and a stop on the same line; fails_when=the two files are compared by the end of their paths, and the server runs over the learner's breakpoint; seam=the fake debugger, whose place is relative to the repository; no_claim=links between folders
test('a breakpoint of the learner in a file named like one of the extension stays theirs', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    input: {
      extensionStops: () => [
        { absolutePath: '/repo/extension/index.js', line: 5 },
      ],
    },
  })
  // Act
  const token = run.fake.arrive()
  run.fake.report(token, { location: { path: 'index.js', line: 5 } })
  await untilRead(run)
  // Assert
  assert.equal(run.fake.isStanding(token), true)
  assert.deepEqual(
    run.shown().map(({ kind }) => kind),
    ['learner'],
  )
})

// Value: protects=a stop that the learner let go on first is over; fails_when=Codebook's own refused continue opens a pause at which nothing stands, and the run waits for it forever; seam=the fake debugger's refusal; no_claim=nothing
test('a stop that ran on before Codebook let it go opens no pause', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    fake: {
      resumeFailure: () =>
        new NodeServerResumeRefusedError(
          'superseded',
          'The owned pause is no longer current.',
        ),
    },
    input: { readServed: async () => ({ ...SAVE_REQUEST, operation: 2 }) },
  })
  // Act
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(run.shown(), [])
  assert.equal(run.pauses.isPaused(), false)
})

// Value: protects=a thread that Codebook could not let go on alone is shown, so the learner can continue it; fails_when=the refusal is dropped and the server stands where nobody sees it; seam=the fake debugger's refusal; no_claim=when an adapter refuses
test('a stop that cannot be let go on alone stays as a pause of the learner', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    fake: {
      resumeFailure: () =>
        new NodeServerResumeRefusedError(
          'not-alone',
          'the learner holds or asked for a pause',
        ),
    },
    input: { readServed: async () => ({ ...SAVE_REQUEST, operation: 2 }) },
  })
  // Act
  const token = run.fake.arrive()
  run.fake.report(token, { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(run.shown(), [
    { kind: 'learner', stopIndex: undefined, status: 'not-captured' },
  ])
  assert.ok(
    run.journal.some(
      ({ type, detail }) =>
        type === 'chrome-extension.debugger-error' &&
        Reflect.get(Object(detail), 'message') ===
          'the learner holds or asked for a pause',
    ),
  )
})

// Value: protects=nothing of the run goes on while the server stands and nobody knows why yet; fails_when=the run reads as running between the stop and its reading, presses the next button or takes the result; seam=the run's pauses; no_claim=what the run holds back (ownedChromeExtensionRunServer.test.ts)
test('a stop that is still being read counts as paused, and no longer once it runs on', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  // Act
  const token = run.fake.arrive()
  const whileRead = [run.pauses.isPaused(), run.pauses.list().length]
  run.fake.runOn(token)
  const afterwards = [run.pauses.isPaused(), run.pauses.list().length]
  // Assert
  assert.deepEqual(whileRead, [true, 0])
  assert.deepEqual(afterwards, [false, 0])
})

// ------------------------------------------------------------------ continue

// Value: protects=a chat that repeats a continue, or keeps the arguments of an earlier pause, moves nothing; fails_when=the second continue lets the next stop of the route go before anybody read it; seam=the run's pauses; no_claim=the service's own check of the arguments
test('a continue that comes twice, or for a pause that is over, is refused', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  const { signal } = new AbortController()
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  const continueArguments = continueArgumentsOf(run)
  // Act
  const outcomes = await Promise.allSettled([
    run.server.resume(continueArguments, signal),
    run.server.resume(continueArguments, signal),
  ])
  const late = await run.server.resume(continueArguments, signal).then(
    () => 'continued',
    (error: { code: string }) => error.code,
  )
  // Assert
  assert.deepEqual(
    outcomes.map((outcome) =>
      outcome.status === 'fulfilled' ? 'continued' : outcome.reason.code,
    ),
    ['continued', 'STALE_PAUSE'],
  )
  assert.equal(late, 'STALE_PAUSE')
  assert.deepEqual(
    run.log.filter((entry) => entry.startsWith('serverDebugger.resume')),
    ['serverDebugger.resume 1'],
  )
})

// Value: protects=a stop that nobody continues does not keep a server and a browser for hours; fails_when=the run waits without an end, or a stop that was continued still ends it later; seam=a clock that the test moves; no_claim=the length of the limit
test('a stop of the server that is held past its limit ends the run, and a continued one does not', async (t) => {
  // Arrange
  const held = await serverAfterFirstPress()
  const continued = await serverAfterFirstPress()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const run of [held, continued]) {
    run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
    await untilRead(run)
  }
  await continued.server.resume(
    continueArgumentsOf(continued),
    new AbortController().signal,
  )
  // Act
  t.mock.timers.tick(3_600_000)
  // Assert
  assert.deepEqual(
    held.failures.map(({ code }) => code),
    ['PAUSE_HOLD_EXPIRED'],
  )
  assert.deepEqual(continued.failures, [])
})

// Value: protects=only the learner continues what the learner paused; fails_when=the chat's continue reaches the thread; seam=the run's pauses; no_claim=nothing
test('a continue for a pause of the learner in the server is refused', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  const token = run.fake.arrive()
  run.fake.report(token, { reason: 'exception' })
  await untilRead(run)
  const [pause] = run.pauses.list()
  assert.ok(pause)
  // Act
  const continuing = run.server.resume(
    {
      participant: 'extension',
      sessionId: pause.sessionId,
      threadId: pause.threadId,
      generation: pause.generation,
    },
    new AbortController().signal,
  )
  // Assert
  await assert.rejects(continuing, { code: 'LEARNER_PAUSED' })
  assert.equal(run.fake.isStanding(token), true)
})

// Value: protects=a stop whose values could not be read still stands and says why, and a changed source ends the run; fails_when=an unreadable frame ends the whole run, or the values of an older text are shown; seam=the fake debugger's failure; no_claim=which reads can fail
test('a stop whose values cannot be read says so and stays, while a changed source ends the run', async () => {
  // Arrange
  const unreadable = await serverAfterFirstPress({
    fake: { captureFailure: new Error('The frame is gone.') },
  })
  const changed = await serverAfterFirstPress({
    input: {
      assertSourcesUnchanged: () => {
        throw new StudyError('SOURCE_CHANGED', 'routes.js changed.')
      },
    },
  })
  // Act
  for (const run of [unreadable, changed]) {
    run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
    await untilRead(run)
    await run.pauses.list()[0]?.captureDone
  }
  // Assert
  assert.deepEqual(unreadable.shown(), [
    { kind: 'declared', stopIndex: 1, status: 'capture-failed' },
  ])
  assert.equal(
    unreadable.pauses.list()[0]?.captureFailure,
    'The frame is gone.',
  )
  assert.deepEqual(unreadable.failures, [])
  assert.deepEqual(
    changed.failures.map(({ code }) => code),
    ['SOURCE_CHANGED'],
  )
})

// ------------------------------------------------------------------ start

for (const { label, options } of [
  {
    label: 'as it was set',
    options: {
      fake: {
        armedStops: [
          {
            declaredStopIndex: 0,
            boundLine: 9,
            heldBecause: 'its declared line 4 holds no code.',
          },
        ],
      },
    },
  },
  { label: 'once its file was loaded', options: {} },
])
  // Value: protects=a learner is told before the browser opens that a stop stands on another statement, with the place to declare; fails_when=the start goes on, and the stop is only missing at the end; seam=the debugger's answer and its later news, as the editor's debugger tells them; no_claim=when js-debug moves a breakpoint
  test(`a stop that the debugger put on another statement ${label} refuses the start`, async () => {
    // Arrange
    const run = serverOfRun({
      ...options,
      ...(label === 'once its file was loaded' && {
        fake: {
          onEntryReleased: (): void =>
            run.fake.placeStops([
              {
                declaredStopIndex: 0,
                boundLine: 9,
                heldBecause: 'its declared line 4 holds no code.',
              },
            ]),
        },
      }),
    })
    // Act
    const starting = run.start()
    // Assert
    await assert.rejects(starting, (error: unknown) => {
      assert.ok(error instanceof StudyError)
      assert.deepEqual(
        [error.code, error.message],
        [
          'STOP_NOT_BOUND',
          'Stop 1 could not be set in the server: its declared line 4 holds no code.',
        ],
      )
      return true
    })
  })

// Value: protects=a route that is loaded at its first request and whose stop then stands elsewhere is no false tale of when it ran; fails_when=the hit elsewhere is told as one after its operation; seam=the fake debugger; no_claim=nothing
test('a hit at another statement than the declared one runs on and tells nothing of its operation', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  // Act
  const token = run.fake.arrive()
  run.fake.report(token, {
    declaredStopIndex: 0,
    heldBecause: 'its declared line 4 holds no code.',
  })
  await untilRead(run)
  // Assert
  assert.equal(run.fake.isStanding(token), false)
  assert.equal(run.server.whyMissed(1), undefined)
  assert.deepEqual(run.server.stopsNotReached(), [1])
})

// Value: protects=a learner may look at their own breakpoint in the server's start for as long as they like; fails_when=the 30 s that a server has to listen pass meanwhile and the start fails; seam=the clock that the check is given; no_claim=the wait itself (ownedApiServer.test.ts)
test('the time that the server has to listen stands still at a breakpoint of the learner in its start', async () => {
  // Arrange
  const listening = defer<void>()
  const run = serverOfRun({ fake: { listenGate: listening.promise } })
  const starting = run.start()
  await waitUntil(
    () => run.log.includes('server.waitForListener'),
    'the wait for the listener',
  )
  const now = run.fake.checkInput()?.now
  assert.ok(now)
  // Act
  const token = run.fake.arrive()
  run.fake.report(token, { location: { path: 'server/index.js', line: 3 } })
  await untilRead(run)
  const atPause = now()
  // gstack-timing-ok: a slow runner only waits longer, and the clock must not move at all
  await new Promise((resolve) => setTimeout(resolve, 30))
  const laterAtPause = now()
  run.fake.runOn(token)
  await waitUntil(() => now() > laterAtPause, 'the clock to go on')
  listening.resolve()
  await starting
  // Assert
  assert.equal(laterAtPause, atPause)
  assert.equal(run.server.view().state, 'listening')
})

// Value: protects=a server that ends as it starts is told with its exit, not as a server that is silent; fails_when=the start waits for a port that nobody will open; seam=the fake process; no_claim=the words for the chat (ownedChromeExtensionRunServer.test.ts)
test('a server that ends before it listens fails its start with the exit', async () => {
  // Arrange
  const run = serverOfRun({
    fake: {
      listenGate: new Promise<void>(() => undefined),
      onEntryReleased: () =>
        run.fake.end({ exitCode: 7, outputTail: 'no database' }),
    },
  })
  // Act
  const starting = run.start()
  // Assert
  await assert.rejects(starting, { code: 'SERVER_EXITED' })
  assert.equal(run.server.exitFact?.exitCode, 7)
})

// ------------------------------------------------------------------ end

// Value: protects=a server that crashes at a pause leaves the run going, and its stops say why they never came; fails_when=the pause stays open on a process that is gone, so the run waits forever, or the whole run ends; seam=the fake process; no_claim=what the extension shows (tools/drive, extension-server-ends)
test('a server that ends at a pause closes that pause, and the run goes on without it', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    stops: [SAVE_STOP, { ...SAVE_STOP, index: 2, line: 2 }],
  })
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  assert.equal(run.pauses.isPaused(), true)
  // Act
  run.fake.end({ exitCode: 1, outputTail: 'out of memory' })
  await waitUntil(() => run.server.hasEnded, 'the end of the server')
  // Assert
  assert.equal(run.pauses.isPaused(), false)
  assert.deepEqual(run.failures, [])
  assert.deepEqual(run.server.view(), {
    packageRoot: 'server',
    entry: 'index.js',
    port: 4100,
    state: 'ended',
    exit: { exitCode: 1, signal: null },
    outputTail: 'out of memory',
  })
  assert.deepEqual(run.server.stopsNotReached(), [2])
  assert.equal(run.server.whyMissed(2), 'server-ended')
})

// Value: protects=what a server had started and left behind can still be found by the next window when this one crashes; fails_when=its record goes with the first process, while others of its group may live; seam=the fake process and store; no_claim=how the next window looks for it (reapNodeServerOrphans.test.ts)
test('the record of a server that ended by itself stays until its whole group is known to be gone', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  // Act
  run.fake.end({ exitCode: 1 })
  await waitUntil(() => run.server.hasEnded, 'the end of the server')
  const rememberedAfterExit = [...run.fake.remembered]
  await run.server.end('kill')
  // Assert
  assert.deepEqual(rememberedAfterExit, ['run-1'])
  assert.deepEqual(run.fake.remembered, [])
})

// Value: protects=a server that runs on without a debugger is not taken for one whose stops never came; fails_when=the run goes on and tells its stops as not seen; seam=the fake session and process; no_claim=why a session ends
test('a debug session that ends while the server lives fails the run, and one that ends with its server does not', async () => {
  // Arrange
  const living = await serverAfterFirstPress()
  const ending = await serverAfterFirstPress()
  // Act
  living.fake.endSession()
  ending.fake.endSession()
  ending.fake.end({ exitCode: 0 })
  await waitUntil(() => living.failures.length > 0, 'the failure of the run')
  // Assert
  assert.deepEqual(
    living.failures.map(({ code, message }) => [code, message]),
    [['RUNTIME_FAILED', "The debug session of the extension's server ended."]],
  )
  assert.deepEqual(ending.failures, [])
  assert.equal(ending.server.hasEnded, true)
})

// Value: protects=a route that the learner stopped at never runs on: its process is ended before its debugger lets go; fails_when=the debugger is released first, and the link is saved after Stop; seam=the order of the calls; no_claim=the kill itself (extensionApiServerProcess.test.ts)
test('ending a run at a pause ends the process before the debugger lets go, in either manner', async () => {
  // Arrange
  const stopped = await serverAfterFirstPress()
  const finished = await serverAfterFirstPress()
  for (const run of [stopped, finished]) {
    run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
    await untilRead(run)
    run.log.length = 0
  }
  // Act
  await stopped.server.end('kill')
  await finished.server.end('finish')
  // Assert
  assert.deepEqual(stopped.log.slice(-2), [
    'server.kill',
    'serverDebugger.release',
  ])
  assert.deepEqual(finished.log.slice(-2), [
    'server.kill',
    'serverDebugger.release',
  ])
  assert.equal(stopped.pauses.isPaused(), false)
})

// Value: protects=a server that stands nowhere may end as its author wrote it, with its own cleanup; fails_when=every completed run kills the server; seam=the order of the calls; no_claim=the signal (ownedApiServer.test.ts)
test('a server that stands nowhere is let go and asked to end once the run is complete', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  run.log.length = 0
  // Act
  await run.server.end('finish')
  // Assert
  assert.deepEqual(run.log.slice(0, 2), [
    'server.close',
    'serverDebugger.release',
  ])
  assert.equal(run.log.includes('server.kill'), false)
  assert.deepEqual(run.fake.remembered, [])
})

// Value: protects=a run that has ended does not show a server that still listens; fails_when=the resource keeps saying listening, so the chat tells the learner that the port is taken; seam=the server's view; no_claim=the run's own cleanup words
test('the server reads as ended after the run ended it, and not as one that ended by itself', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  // Act
  await run.server.end('finish')
  // Assert
  assert.equal(run.server.view().state, 'ended')
  assert.equal(run.server.view().exit, undefined)
  assert.equal(run.server.hasEnded, false)
  assert.equal(run.server.whyMissed(1), undefined)
})

// Value: protects=Stop holds the server where it stands, from the moment it is accepted; fails_when=the entry is still let go because the stops were set in the same moment, and the first line runs after Stop; seam=a held answer of the debugger; no_claim=the run's own order (ownedChromeExtensionRunServer.test.ts)
test('an end that comes while the stops are set lets no entry go', async () => {
  // Arrange
  const arming = defer<void>()
  const run = serverOfRun({ fake: { armGate: arming.promise } })
  const starting = run.start()
  starting.catch(() => undefined)
  await waitUntil(
    () => run.log.includes('serverDebugger.armStops'),
    'the stops to be set',
  )
  // Act
  const ending = run.server.end('kill')
  arming.resolve()
  await ending
  // Assert
  await assert.rejects(starting)
  assert.equal(run.log.includes('serverDebugger.releaseEntry'), false)
  assert.deepEqual(run.log.slice(-2), ['server.kill', 'serverDebugger.release'])
})

// Value: protects=a launch that Stop met half-way leaves no process; fails_when=the run ends before the process is there, and nobody ends it; seam=a held launch; no_claim=nothing
test('an end that comes during the launch waits for the process and ends it', async () => {
  // Arrange
  const launching = defer<void>()
  const run = serverOfRun({ fake: { launchGate: launching.promise } })
  const starting = run.start()
  starting.catch(() => undefined)
  await waitUntil(() => run.log.includes('server.launch'), 'the launch')
  // Act
  const ending = run.server.end('kill')
  await nextTurn()
  const beforeProcess = run.log.includes('server.kill')
  launching.resolve()
  await ending
  // Assert
  await assert.rejects(starting)
  assert.equal(beforeProcess, false)
  assert.equal(run.log.at(-1), 'server.kill')
  assert.equal(run.log.includes('serverDebugger.attach'), false)
})

// Value: protects=a server that could not be confirmed gone is held where it stands, and Stop can be pressed again; fails_when=the debugger lets go after a failed kill and the route runs on, or the second Stop answers with the first failure; seam=the fake process; no_claim=when a group cannot be confirmed (ownedApiServer.test.ts)
test('a process that cannot be confirmed gone keeps its debugger, and a second end tries again', async () => {
  // Arrange
  let kills = 0
  const run = await serverAfterFirstPress({
    fake: {
      killFailure: () =>
        ++kills === 1 ? new Error('could not be confirmed') : undefined,
    },
  })
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  // Act
  const first = await run.server.end('kill').then(
    () => 'ended',
    (error: Error) => error.message,
  )
  const heldAfterFirst = !run.log.includes('serverDebugger.release')
  const rememberedAfterFirst = [...run.fake.remembered]
  await run.server.end('kill')
  // Assert
  assert.equal(first, 'could not be confirmed')
  assert.equal(run.server.pid, 4711)
  assert.equal(heldAfterFirst, true)
  // The next window can still end it.
  assert.deepEqual(rememberedAfterFirst, ['run-1'])
  assert.deepEqual(run.log.slice(-2), ['server.kill', 'serverDebugger.release'])
  assert.deepEqual(run.fake.remembered, [])
})

// Value: protects=the next window looks only for servers that were left; fails_when=a record that is written late outlives its server, and a later window looks for a process of that number; seam=a held reading of the process's start; no_claim=how the next window tells processes apart (nodeServerOrphans.test.ts)
test('a server that ended while it was being remembered leaves no record', async () => {
  // Arrange
  const readingStart = defer<void>()
  const run = serverOfRun({
    fake: { processStartGate: readingStart.promise },
  })
  await run.start()
  // Act
  const ending = run.server.end('kill')
  await nextTurn()
  readingStart.resolve()
  await ending
  await nextTurn()
  // Assert
  assert.deepEqual(run.fake.remembered, [])
})

// Value: protects=a stop in the callback of a database pool pauses in the press that reaches it, although the pool keeps the request that opened its connection; fails_when=the server's word for a request it had answered already moves the hit into the operation of that request, so the stop is missed as "ran before"; seam=the fact that the request log gives for such a hit; no_claim=which drivers do that
test('a hit behind a request that was answered already counts for the operation in which it came', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    input: {
      readServed: async () => ({
        state: 'named',
        sentBy: 'surface',
        operation: 0,
        method: 'GET',
        path: '/links',
        isAnswered: true,
        sentence:
          'The server has answered GET /links, which the popup sent, and this code still runs for it.',
      }),
    },
  })
  // Act
  run.fake.report(run.fake.arrive(), { declaredStopIndex: 0 })
  await untilRead(run)
  // Assert
  assert.deepEqual(run.shown(), [
    { kind: 'declared', stopIndex: 1, status: 'capturing' },
  ])
})

// Value: protects=a route that a popup asks every second, or a loop, does not stop the server again after its stop was shown; fails_when=the breakpoint stays once its values are read, or goes before they are; seam=the order of the debugger's calls; no_claim=the adapter's own answer to the removal
test('a stop that was shown is taken out of the server once its values are read, before it goes on', async () => {
  // Arrange
  const run = await serverAfterFirstPress()
  const token = run.fake.arrive()
  run.fake.report(token, { declaredStopIndex: 0 })
  await waitUntil(
    () => run.pauses.list()[0]?.status === 'captured',
    'the values of the stop',
  )
  // Act
  await run.server.resume(
    continueArgumentsOf(run),
    new AbortController().signal,
  )
  // Assert
  assert.deepEqual(
    run.log.filter((entry) => /capture|retireStop|resume/.test(entry)),
    [
      `serverDebugger.capture ${token}`,
      'serverDebugger.retireStop 0',
      `serverDebugger.resume ${token}`,
    ],
  )
})

// Value: protects=a learner is not told that a crash hid a stop whose operation was over long before it; fails_when=every stop that was not shown reads "the server had ended" once it ended; seam=the moment at which the fake process ends; no_claim=why the line did not run
test('a server that ends in the second press is the reason for the stops of that press alone', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    stops: [
      { ...SAVE_STOP, index: 1, afterClick: 1 },
      { ...SAVE_STOP, index: 2, line: 2, afterClick: 2 },
      { ...SAVE_STOP, index: 3, line: 1, afterClick: undefined },
    ],
  })
  run.server.noteMoment({ operation: 2, isReady: true })
  // Act
  run.fake.end({ exitCode: 1 })
  await waitUntil(() => run.server.hasEnded, 'the end of the server')
  // Assert
  assert.deepEqual(
    [1, 2, 3].map((index) => run.server.whyMissed(index)),
    [undefined, 'server-ended', 'server-ended'],
  )
})

// Value: protects=a server that crashes right after it began to listen refuses the start instead of being shown as listening; fails_when=the start overwrites the exit that came while the port was looked at; seam=a fake process that ends in that moment; no_claim=how long the look takes
test('a server that ends while its port is still being looked at fails its start', async () => {
  // Arrange
  let end = (): void => undefined
  const run = serverOfRun({ fake: { onListenerFound: () => end() } })
  end = (): void => void run.fake.end({ exitCode: 1 })
  // Act
  const start = run.start()
  // Assert
  await assert.rejects(start, { code: 'SERVER_EXITED' })
  assert.equal(run.server.view().state, 'ended')
})

// Value: protects=a stop that the debugger puts on another statement is refused as that, with the place to declare instead; fails_when=the chat reads RUNTIME_FAILED and looks for a journal; seam=the debugger's own refusal; no_claim=its wording
test('a stop that the debugger cannot set where it was declared refuses the start as a stop', async () => {
  // Arrange
  const run = serverOfRun({
    fake: {
      armGate: Promise.reject(
        new StopBoundElsewhereError('Declare line 9 instead.'),
      ),
    },
  })
  // Act
  const start = run.start()
  // Assert
  await assert.rejects(start, {
    code: 'STOP_NOT_BOUND',
    message: 'A stop could not be set in the server: Declare line 9 instead.',
  })
})

// Value: protects=nobody is told to look for a process that is gone; fails_when=a debugger or a store that fails after the process ended makes the run name it as left; seam=both failing after the kill; no_claim=a process that lives on
test('a failure after the process is gone leaves no process behind', async () => {
  // Arrange
  const run = serverOfRun({
    fake: {
      releaseFailure: new Error('the session does not answer'),
      forgetFailure: new Error('ENOSPC'),
    },
  })
  await run.start()
  // Act
  await run.server.end('kill')
  // Assert
  assert.equal(run.server.view().state, 'ended')
  assert.equal(
    run.journal.filter(({ type }) => type === 'chrome-extension.debugger-error')
      .length,
    2,
  )
})

/** Makes a server whose shared file is real, since where a debugger puts a stop follows from its text. */
async function serverBesideSharedFile(
  t: TestContext,
  text: string,
  learnersLine?: number,
) {
  // The extension's stop stands on the first line that holds code.
  const line = text.startsWith('//') ? 2 : 1
  const workspace = await realpath(
    await mkdtemp(join(tmpdir(), 'codebook-shared-')),
  )
  t.after(() => removeTestFolder(workspace))
  const absolutePath = join(workspace, 'names.js')
  await writeFile(absolutePath, text)
  return serverAfterFirstPress({
    input: {
      workspace,
      extensionStops: () => [{ absolutePath, line }],
    },
    fake: { hasLearnerBreakpointOn: ({ line }) => line === learnersLine },
  })
}

for (const { place, text, learnersLine, isStanding } of [
  {
    place: 'of the extension that the debugger put on a later line',
    text: 'export const link =\n  String(1)\n',
    learnersLine: undefined,
    isStanding: false,
  },
  {
    place: 'of the learner that moved to the same line from a comment',
    text: 'const link = [\n  // data\n  String(1)]\n',
    learnersLine: 2,
    isStanding: true,
  },
  {
    place: 'of the learner that moved there from a comment above the statement',
    text: '// data\nexport const link =\n  String(1)\n',
    learnersLine: 1,
    isStanding: true,
  },
])
  // Value: protects=a stop of the extension in a file that both sides load holds the server nowhere, and a breakpoint of the learner always does; fails_when=only the declared line counts on either side, while a debugger moves both to where code runs (outside check of Cycle 0214, seen with Node's inspector); seam=a real file and the fake debugger; no_claim=where V8 puts a stop
  test(`the server ${isStanding ? 'stands at' : 'runs over'} a stop ${place}`, async (t) => {
    // Arrange
    const run = await serverBesideSharedFile(t, text, learnersLine)
    const line = text.split('\n').findIndex((one) => one.includes('String')) + 1
    // Act
    const token = run.fake.arrive()
    run.fake.report(token, { location: { path: 'names.js', line } })
    await untilRead(run)
    // Assert
    assert.equal(run.fake.isStanding(token), isStanding)
  })

// Value: protects=a stop of the server that the debugger put on a later line of its statement: the capture names the line whose source and values it holds, and the declared one beside it; fails_when=the capture names the declared line, for which the replay finds no source; seam=the fake debugger, which stands on line 4; no_claim=where js-debug puts a given breakpoint
test('a stop of the server that stands on a later line of its statement is captured with both lines', async () => {
  // Arrange
  const run = await serverAfterFirstPress({
    stops: [
      {
        ...SAVE_STOP,
        line: 3,
        text: 'one\ntwo\nconst saved =\n  links.push(link)\n',
      },
    ],
  })
  const token = run.fake.arrive()

  // Act
  run.fake.report(token, { declaredStopIndex: 0 })
  await untilRead(run)
  const [pause] = run.pauses.list()
  assert.ok(pause)
  await pause.captureDone

  // Assert
  assert.deepEqual([pause.captured?.line, pause.captured?.declaredLine], [4, 3])
})
