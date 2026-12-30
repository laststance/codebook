import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import type { ChromeExtensionHistorySink } from '../chromeExtensionHistorySink'
import { StudyError } from '../errors'
import type { ExtensionSource } from '../extensionSource'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import {
  createRepositoryFixture,
  parsedBaseline,
} from './utils/chromeExtensionFixture'
import {
  createRunHarness,
  manualClock,
  resolvedHarnessRun,
  settledReceipt,
  type HarnessBehaviour,
} from './utils/chromeExtensionRunHarness'
import { defer } from './utils/defer'
import {
  createFakeExtensionServer,
  type FakeServerBehaviour,
} from './utils/fakeExtensionServer'
import { within } from './utils/within'

/** The stop in the route that saves a link, in the operation of the first press. */
const SAVE_STOP = {
  path: 'server/routes.js',
  line: 2,
  context: 'api-server',
  afterClick: 1,
}

/** What the paused route says of the request that saves a link, as js-debug renders a string. */
const ANSWERS_SAVE = `'${JSON.stringify({
  method: 'POST',
  path: '/links',
  hash: createHash('sha256').update('/links').digest('hex'),
  origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
  asksFirst: false,
  isAnswered: false,
})}'`

/** What a test of a run with a server changes. */
type ServerRunOptions = Omit<
  HarnessBehaviour,
  'configuration' | 'workspace'
> & {
  fake?: FakeServerBehaviour
  stops?: Record<string, unknown>[]
  /** The adapter of the declaration; an unpacked extension unless named. */
  adapter?: 'chrome-mv3-unpacked' | 'wxt-build'
  /** Runs as the popup's button is pressed. */
  onPress?: () => void
}

/**
 * Makes a run of a popup with one button, `Save`, and a server that keeps the links; the browser, both debuggers and the server's process are fakes, and the declared files are real.
 * @param t - The test, which removes the repository.
 * @param options - What differs from a run in which all goes well.
 */
async function runWithServer(
  t: TestContext,
  {
    fake = {},
    stops = [SAVE_STOP],
    adapter = 'chrome-mv3-unpacked',
    onPress,
    ...behaviour
  }: ServerRunOptions = {},
) {
  const workspace = await createRepositoryFixture(t, {
    'server/index.js': "require('./routes')\n",
    'server/routes.js': 'exports.save = (link) => {\n  links.push(link)\n}\n',
  })
  const harness = createRunHarness({
    workspace,
    configuration: parsedBaseline({
      adapter,
      clicks: [{ title: 'Save', selector: '#save' }],
      stops,
      apiServer: { packageRoot: 'server', entry: 'index.js', port: 4100 },
    }),
    resolved: resolvedHarnessRun({
      stops: [],
      clicks: [
        {
          index: 1,
          title: 'Save',
          selector: '#save',
          kind: 'click',
          inputs: [],
        },
      ],
    }),
    createServerParts: async () => server.parts,
    receipts: {
      1: async () => {
        onPress?.()
        return settledReceipt(1)
      },
    },
    ...behaviour,
  })
  // The extension of these runs has no stop of its own unless a test opens one.
  harness.debuggerState.notReached = []
  const server = createFakeExtensionServer(harness.log, fake)
  return {
    ...harness,
    harness,
    server,
    /** The popup sends a request that its server has not answered. */
    ask: (requestId: string, path = '/links'): void =>
      harness.surface.emit(
        'Network.requestWillBeSent',
        {
          requestId,
          type: 'Fetch',
          request: { url: `http://localhost:4100${path}`, method: 'POST' },
          wallTime: Date.now() / 1_000,
          timestamp: performance.now() / 1_000,
        },
        'surface-session',
      ),
    /** The server's answer reaches the popup, whole unless its body is still to come. */
    answer: (requestId: string, isWhole = true): void => {
      const timestamp = performance.now() / 1_000
      harness.surface.emit(
        'Network.responseReceived',
        { requestId, timestamp, response: { status: 201 } },
        'surface-session',
      )
      if (isWhole)
        harness.surface.emit(
          'Network.loadingFinished',
          { requestId, timestamp },
          'surface-session',
        )
    },
    /** The server pauses at the stop of the route that saves a link. @returns The stop's number. */
    pauseInRoute: (): number => {
      const token = server.arrive()
      server.report(token, {
        declaredStopIndex: 0,
        answerAtStop: ANSWERS_SAVE,
      })
      return token
    },
    /** Waits for the run's own end. */
    untilEnded: () =>
      waitUntil(
        () => ['completed', 'failed'].includes(harness.run.view().phase),
        'the run to end',
      ),
  }
}

/** The arguments with which the chat continues the open pause of a context. */
function continueArgumentsOf(
  { harness }: Awaited<ReturnType<typeof runWithServer>>,
  context: string,
) {
  const pause = harness.run
    .view()
    .pauses.find((open) => open.context === context)
  assert.ok(pause?.continueArguments, `no open pause of ${context}`)
  return pause.continueArguments
}

/** The steps of a log that a test names, in their order. */
const stepsOf = (log: string[], steps: string[]): string[] =>
  log.filter((entry) => steps.includes(entry))

// ------------------------------------------------------------------ start

const BUILT_SOURCE: ExtensionSource = {
  adapter: 'wxt-build',
  repositoryRoot: '/repo',
  projectRoot: '/repo/extension',
  loadRoot: '/tmp/run/wxt-build/chrome-mv3-dev',
  build: { tool: 'wxt', version: '0.21.4', durationMs: 900 },
  resolveStop: async () => {
    throw new Error('not used by the run')
  },
}

// Value: protects=what is wrong with a server costs no build, and the extension opens only once its server answers; fails_when=the server is checked after the build, or the browser runs before the port does, so the popup's first request fails; seam=the order of the run's parts; no_claim=how long each takes
test('a run checks its server before the build, starts it after, and opens the browser once it listens', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    adapter: 'wxt-build',
    prepareSource: async () => {
      run.log.push('build')
      return { source: BUILT_SOURCE, dispose: async () => undefined }
    },
  })
  // Act
  await run.run.prepare()
  // Assert
  assert.deepEqual(
    stepsOf(run.log, [
      'server.check',
      'build',
      'resolve',
      'server.launch',
      'serverDebugger.attach',
      'serverDebugger.armStops',
      'serverDebugger.releaseEntry',
      'server.waitForListener',
      'launch',
    ]),
    [
      'server.check',
      'build',
      'resolve',
      // The port can be taken while the extension is built.
      'server.check',
      'server.launch',
      'serverDebugger.attach',
      'serverDebugger.armStops',
      'serverDebugger.releaseEntry',
      'server.waitForListener',
      'launch',
    ],
  )
  const { apiServer, phase } = run.run.view()
  assert.equal(phase, 'ready')
  assert.deepEqual(apiServer, {
    packageRoot: 'server',
    entry: 'index.js',
    port: 4100,
    state: 'listening',
    outputTail: 'listening on 4100',
  })
  await run.run.stop()
})

for (const { label, failsAt, steps } of [
  {
    label: 'before the build',
    failsAt: 1,
    steps: ['server.check'],
  },
  {
    label: 'while the extension was built',
    failsAt: 2,
    steps: ['server.check', 'build', 'resolve', 'server.check'],
  },
])
  // Value: protects=a port that another program holds is told with the help of this kind of run, and nothing is started on it; fails_when=the build runs first, a browser opens beside a foreign server, or the refusal points at the help of a page run; seam=the check of the server; no_claim=which program holds a port (assertNodeServerPortFree)
  test(`a port that was taken ${label} refuses the start without a server and a browser`, async (t) => {
    // Arrange
    let checks = 0
    const run = await runWithServer(t, {
      adapter: 'wxt-build',
      prepareSource: async () => {
        run.log.push('build')
        return { source: BUILT_SOURCE, dispose: async () => undefined }
      },
      fake: {
        checkFailure: () =>
          ++checks === failsAt
            ? new StudyError('PORT_UNAVAILABLE', 'Port 4100 is taken.')
            : undefined,
      },
    })
    // Act
    const preparing = run.run.prepare()
    // Assert
    await assert.rejects(preparing, (error: unknown) => {
      assert.ok(error instanceof StudyError)
      assert.equal(error.code, 'PORT_UNAVAILABLE')
      assert.match(
        String(error.recoveryOverride),
        /codebook:\/\/help\/chrome-extension#api-server-PORT_UNAVAILABLE/,
      )
      return true
    })
    assert.deepEqual(
      stepsOf(run.log, [
        'server.check',
        'build',
        'resolve',
        'server.launch',
        'launch',
      ]),
      steps,
    )
  })

// Value: protects=a server that crashes at its start is told with its exit and its last lines, and no browser opens; fails_when=the start waits for the port until its limit, or hides why; seam=the fake process; no_claim=the wording of the last lines
test('a server that ends as it starts refuses the start with its exit code', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    fake: {
      listenGate: new Promise<void>(() => undefined),
      onEntryReleased: () =>
        void run.server.end({ exitCode: 7, outputTail: 'no database' }),
    },
  })
  // Act
  const preparing = run.run.prepare()
  // Assert
  await assert.rejects(preparing, (error: unknown) => {
    assert.ok(error instanceof StudyError)
    assert.equal(error.code, 'SERVER_EXITED')
    assert.match(`${error.message} ${error.causeDetail}`, /no database/)
    return true
  })
  assert.equal(run.log.includes('launch'), false)
})

// Value: protects=a learner whose own breakpoint stands in the server's start sees the pause while no browser is there yet; fails_when=the run shows nothing until its debugger of the extension exists, and the start seems to hang; seam=the run's view; no_claim=the editor's own debugger views
test('a breakpoint of the learner in the start of the server shows in the run before the browser opens', async (t) => {
  // Arrange
  const listening = defer<void>()
  const run = await runWithServer(t, {
    fake: { listenGate: listening.promise },
  })
  const preparing = run.run.prepare()
  await waitUntil(
    () => run.log.includes('server.waitForListener'),
    'the wait for the listener',
  )
  let changes = 0
  run.run.onDidChange(() => (changes += 1))
  // Act
  const token = run.server.arrive()
  run.server.report(token, { location: { path: 'server/index.js', line: 1 } })
  await waitUntil(() => run.run.view().pauses.length > 0, 'the pause')
  const { phase, pauses } = run.run.view()
  run.server.runOn(token)
  listening.resolve()
  await preparing
  // Assert
  assert.equal(phase, 'starting-server')
  assert.deepEqual(
    pauses.map(({ context, kind }) => [context, kind]),
    [['api-server', 'learner']],
  )
  assert.ok(changes > 0)
  assert.equal(run.run.view().phase, 'ready')
  await run.run.stop()
})

// ------------------------------------------------------------------ what a stop holds back

// Value: protects=a press never goes out while the server stands and nobody knows why yet; fails_when=the press is dispatched beside a paused server, or refused for a stop that ran on at once; seam=the harness's executor; no_claim=how long the reading takes
test('a press waits for a stop that is still being read, and goes out once that runs on', async (t) => {
  // Arrange
  const run = await runWithServer(t)
  await run.run.prepare()
  const token = run.server.arrive()
  // Act
  const pressing = run.run.click()
  await delay(30)
  const whileRead = run.log.includes('executor.run:1')
  // No press has begun, so the stop of the first press is not due.
  run.server.report(token, { declaredStopIndex: 0 })
  const answer = await pressing
  // Assert
  assert.equal(whileRead, false)
  assert.equal(run.server.isStanding(token), false)
  assert.equal(answer.outcome, 'settled')
  assert.ok(run.log.includes('executor.run:1'))
  await run.run.stop()
})

// Value: protects=a press that waited is refused by name when the stop stays; fails_when=the press goes out over a pause of the learner's in the server; seam=the harness's executor; no_claim=nothing
test('a press that waited for a stop is refused when the server stays paused', async (t) => {
  // Arrange
  const run = await runWithServer(t)
  await run.run.prepare()
  const token = run.server.arrive()
  // Act
  const pressing = run.run.click()
  run.server.report(token, { reason: 'exception' })
  // Assert
  await assert.rejects(pressing, { code: 'RUN_PAUSED' })
  assert.equal(run.log.includes('executor.run:1'), false)
  assert.equal(run.run.view().procedure.clicksPerformed, 0)
  await run.run.stop()
})

// Value: protects=the opening ends when its server has gone on; fails_when=the run is ready, and the first press possible, while a stop of the opening is still being read; seam=the harness's popup; no_claim=how a real popup waits for its first list
test('the opening does not end while a stop of the server is still being read', async (t) => {
  // Arrange
  let token = 0
  const run = await runWithServer(t, {
    surfaceAnswers: {
      'Page.navigate': () => {
        token = run.server.arrive()
        return {}
      },
    },
  })
  // Act
  const preparing = run.run.prepare()
  await waitUntil(() => token > 0, 'the stop')
  await delay(60)
  const phaseWhileRead = run.run.view().phase
  run.server.runOn(token)
  await preparing
  // Assert
  assert.equal(phaseWhileRead, 'opened')
  assert.equal(run.run.view().phase, 'ready')
  await run.run.stop()
})

// Value: protects=a stop of the opening in a slow route pauses in the opening; fails_when=the run is ready while the popup's first request is on its way, and the route then runs over its stop; seam=the popup's request and the fake server, slower than the quiet time of an opening; no_claim=nothing
test('the opening waits for the stop of a slow route', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    stops: [{ ...SAVE_STOP, afterClick: 0 }],
    surfaceAnswers: {
      'Page.navigate': () => {
        run.ask('1')
        // Longer than the opening waits for a stop without a request.
        setTimeout(() => run.pauseInRoute(), 700)
        return {}
      },
    },
  })
  // Act
  const preparing = run.run.prepare()
  await waitUntil(
    () => run.run.view().phase === 'paused',
    'the pause of the opening',
  )
  const pauses = run.run.view().pauses.map(({ stopIndex }) => stopIndex)
  await run.run.continue(continueArgumentsOf(run, 'api-server'))
  run.answer('1')
  await preparing
  // Assert
  assert.deepEqual(pauses, [1])
  assert.deepEqual(run.run.view().stopsNotReached, [])
  assert.equal(run.run.view().phase, 'ready')
  await run.run.stop()
})

// Value: protects=the result is read after the server went on; fails_when=the run ends, and kills the server, at a stop that nobody has read; seam=the harness's document; no_claim=nothing
test('the result is not taken while a stop of the server is still being read', async (t) => {
  // Arrange
  const run = await runWithServer(t)
  await run.run.prepare()
  await run.run.click()
  // Act
  const token = run.server.arrive()
  await delay(150)
  const phaseWhileRead = run.run.view().phase
  run.server.runOn(token)
  await run.untilEnded()
  // Assert
  assert.notEqual(phaseWhileRead, 'completed')
  assert.equal(run.run.view().phase, 'completed')
  assert.ok(run.log.includes('server.close'))
})

// ------------------------------------------------------------------ a slow route

// Value: protects=a chat that presses the button hears of the stop in the route, also when the route takes its time to get there; fails_when=the press answers settled as soon as the popup is quiet, and the chat goes on to the next step over the stop; seam=the popup's request and the fake server; no_claim=how long a route may take
test('a press answers paused when its request reaches the stop of a slow route', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    onPress: () => {
      run.ask('1')
      setTimeout(() => run.pauseInRoute(), 120)
    },
  })
  await run.run.prepare()
  // Act
  const answer = await run.run.click()
  // Assert
  assert.equal(answer.outcome, 'paused')
  const [pause] = run.run.view().pauses
  assert.deepEqual(
    {
      stopIndex: pause?.stopIndex,
      context: pause?.context,
      status: pause?.status,
      sentence: pause?.servesRequest?.sentence,
      requests: pause?.requests?.requests.map(({ path, state }) => [
        path,
        state,
      ]),
    },
    {
      stopIndex: 1,
      context: 'api-server',
      status: 'captured',
      sentence: 'The server is answering POST /links, which the popup sent.',
      requests: [['/links', 'unanswered']],
    },
  )
  assert.equal(run.run.view().phase, 'paused')
  await run.run.stop()
})

// Value: protects=the result shows what the route's answer made of the popup; fails_when=the popup is read while it still says that it saves; seam=the harness's document, which changes with the answer; no_claim=an answer that never comes, which costs ten seconds at most
test('the result is read after a slow route has answered', async (t) => {
  // Arrange
  let text = 'Ready'
  const run = await runWithServer(t, {
    readText: () => ({ text }),
    onPress: () => {
      text = 'Saving…'
      run.ask('1')
      setTimeout(() => {
        text = 'Saved'
        run.answer('1')
      }, 200)
    },
  })
  await run.run.prepare()
  // Act
  await run.run.click()
  await run.untilEnded()
  // Assert
  assert.deepEqual(run.run.view().observed?.after, { value: 'Saved' })
})

// Value: protects=a learner who continued the route sees the result that its answer made; fails_when=the wait for the answer ends with the pause, and the popup is read while it still says that it saves; seam=the harness's document, which changes with the answer; no_claim=nothing
test('the result is read after the answer of a route that was paused and continued', async (t) => {
  // Arrange
  let text = 'Ready'
  const run = await runWithServer(t, {
    readText: () => ({ text }),
    onPress: () => {
      text = 'Saving…'
      run.ask('1')
      run.pauseInRoute()
    },
  })
  await run.run.prepare()
  const answer = await run.run.click()
  // Act
  await run.run.continue(continueArgumentsOf(run, 'api-server'))
  // What the route does after its stop takes a while.
  await delay(200)
  text = 'Saved'
  run.answer('1')
  await run.untilEnded()
  // Assert
  assert.equal(answer.outcome, 'paused')
  assert.deepEqual(run.run.view().observed?.after, { value: 'Saved' })
  assert.equal(run.run.view().result, 'complete')
})

// Value: protects=a popup that saves and then asks for the new list shows the list; fails_when=the second request leaves while the result is read, and the state in between is taken for the result; seam=the harness's document; no_claim=a popup that asks without an end, which costs ten seconds at most
test('the result is read again when the popup asks its server once more meanwhile', async (t) => {
  // Arrange
  let text = 'Ready'
  let hasAskedAgain = false
  const run = await runWithServer(t, {
    readText: () => {
      if (text === 'Saved, loading…' && !hasAskedAgain) {
        hasAskedAgain = true
        run.ask('2', '/links/list')
        setTimeout(() => {
          text = '3 links'
          run.answer('2')
        }, 150)
      }
      return { text }
    },
    onPress: () => {
      text = 'Saved, loading…'
    },
  })
  await run.run.prepare()
  // Act
  await run.run.click()
  await run.untilEnded()
  // Assert
  assert.deepEqual(run.run.view().observed?.after, { value: '3 links' })
})

// Value: protects=a press answers while the learner looks at a breakpoint of their own in the route; fails_when=the press waits for the answer of a request that only the learner can let go on, and the chat hangs; seam=the fake server; no_claim=nothing
test('a press answers while a breakpoint of the learner holds its route', async (t) => {
  // Arrange
  let token = 0
  const run = await runWithServer(t, {
    onPress: () => {
      run.ask('1')
      token = run.server.arrive()
      run.server.report(token, {
        location: { path: 'server/routes.js', line: 1 },
      })
    },
  })
  await run.run.prepare()
  // Act
  const answer = await within(run.run.click(), 5_000)
  const { phase, pauses } = run.run.view()
  run.server.runOn(token)
  run.answer('1')
  await run.untilEnded()
  // Assert
  assert.ok(answer !== 'still waiting')
  assert.equal(answer.outcome, 'settled')
  assert.equal(phase, 'paused')
  assert.deepEqual(
    pauses.map(({ kind }) => kind),
    ['learner'],
  )
  assert.equal(run.run.view().phase, 'completed')
})

// ------------------------------------------------------------------ continue

// Value: protects=a continue moves the side that it names while both stand; fails_when=the popup's debugger is asked for the server's pause and refuses it as stale, or the other side runs on; seam=both fake debuggers; no_claim=nothing
test('a continue reaches the debugger of the pause that it names, while both sides are paused', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    stops: [
      { path: 'popup.js', line: 3, context: 'page', afterClick: 1 },
      SAVE_STOP,
    ],
    onPress: () => {
      run.ask('1')
      run.harness.openDeclaredPause(1, 'page')
      const token = run.server.arrive()
      run.server.report(token, {
        declaredStopIndex: 1,
        answerAtStop: ANSWERS_SAVE,
      })
    },
  })
  await run.run.prepare()
  await run.run.click()
  await waitUntil(() => run.run.view().pauses.length === 2, 'both pauses')
  // Act
  await run.run.continue(continueArgumentsOf(run, 'api-server'))
  const afterServer = run.run.view().pauses.map(({ context }) => context)
  await run.run.continue(continueArgumentsOf(run, 'page'))
  // Assert
  assert.deepEqual(afterServer, ['page'])
  assert.deepEqual(
    run.log.filter((entry) => entry.includes('.resume')),
    ['serverDebugger.resume 1', 'debugger.resume'],
  )
  await run.run.stop()
})

// ------------------------------------------------------------------ the server ends by itself

/** A history that keeps only what it is told beside the result. */
function resultSink() {
  const saved: Parameters<ChromeExtensionHistorySink['resultObserved']>[1][] =
    []
  const sink: ChromeExtensionHistorySink = {
    frameObserver: {
      elapsedMs: () => 0,
      frame: () => undefined,
      gap: () => undefined,
      closed: () => undefined,
    },
    nowMs: () => 0,
    livePartialCode: undefined,
    pauseOpened: () => undefined,
    captured: () => undefined,
    pinned: () => undefined,
    pauseClosed: () => undefined,
    surfaceEnded: () => undefined,
    resultObserved: (_observed, facts) => saved.push(facts),
  }
  return { sink, saved }
}

// Value: protects=a learner sees what the extension does without its server, and why the stops of the server never came; fails_when=the run fails with the server, or its stop reads as a line that did not run; seam=the fake process; no_claim=what a popup shows then (tools/drive, extension-server-ends)
test('a server that ends by itself leaves the run going, and its stops and the saved result say so', async (t) => {
  // Arrange
  const { sink, saved } = resultSink()
  const run = await runWithServer(t, {
    beginHistory: async () => sink,
    onPress: () => {
      run.ask('1')
      run.server.end({ exitCode: 1, outputTail: 'out of memory' })
    },
  })
  await run.run.prepare()
  // Act
  await run.run.click()
  await run.untilEnded()
  // Assert
  const view = run.run.view()
  assert.deepEqual(
    [view.phase, view.result, view.runFailure],
    ['completed', 'partial', undefined],
  )
  assert.deepEqual(view.stopsMissed, [{ stop: 1, reason: 'server-ended' }])
  assert.deepEqual(view.apiServer?.exit, { exitCode: 1, signal: null })
  assert.deepEqual(saved[0]?.serverEnded, { exitCode: 1, signal: null })
  assert.deepEqual(saved[0]?.stopsMissed, [{ stop: 1, reason: 'server-ended' }])
})

// ------------------------------------------------------------------ end

// Value: protects=a complete run closes the browser before its server, so the server hears no request that nobody reads; fails_when=the server goes first and the popup's last request fails in its log; seam=the order of the run's parts; no_claim=nothing
test('a complete run closes the browser first and lets the server end by itself', async (t) => {
  // Arrange
  const run = await runWithServer(t)
  await run.run.prepare()
  // Act
  await run.run.click()
  await run.untilEnded()
  // Assert
  assert.deepEqual(
    stepsOf(run.log, [
      'server.kill',
      'server.close',
      'serverDebugger.release',
      'browser.close',
    ]).slice(0, 3),
    ['browser.close', 'server.close', 'serverDebugger.release'],
  )
  assert.equal(run.run.view().apiServer?.state, 'ended')
  assert.deepEqual(run.server.remembered, [])
})

// Value: protects=Stop at a paused route ends the server before anything lets go of it; fails_when=the browser or a debugger goes first, and the route runs on when its debugger leaves; seam=the order of the run's parts; no_claim=the kill itself (extensionApiServerProcess.test.ts)
test('a stopped run ends its server first, then the debuggers and the browser', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    onPress: () => {
      run.ask('1')
      run.pauseInRoute()
    },
  })
  await run.run.prepare()
  await run.run.click()
  // Act
  await run.run.stop()
  // Assert
  assert.deepEqual(
    stepsOf(run.log, [
      'server.kill',
      'server.close',
      'serverDebugger.release',
      'debugger.release',
      'browser.close',
    ]),
    [
      'server.kill',
      'serverDebugger.release',
      'debugger.release',
      'browser.close',
    ],
  )
  const { phase, cleanup, pauses } = run.run.view()
  assert.equal(phase, 'completed')
  assert.deepEqual(pauses, [])
  assert.deepEqual(cleanup, { profileLeft: false, exitConfirmed: true })
})

// Value: protects=Stop holds the server at its first line in the very moment in which it is accepted; fails_when=an answer of the debugger that is already on its way lets the entry go before the cleanup reaches the server; seam=an answer and a Stop in one turn; no_claim=nothing
test('a Stop that comes with the last answer before the entry lets no line of the server run', async (t) => {
  // Arrange
  const arming = defer<void>()
  const run = await runWithServer(t, { fake: { armGate: arming.promise } })
  const preparing = run.run.prepare()
  preparing.catch(() => undefined)
  await waitUntil(
    () => run.log.includes('serverDebugger.armStops'),
    'the stops to be set',
  )
  // Act
  arming.resolve()
  await run.run.stop()
  // Assert
  await assert.rejects(preparing)
  assert.equal(run.log.includes('serverDebugger.releaseEntry'), false)
  assert.ok(run.log.includes('server.kill'))
  assert.equal(run.log.includes('launch'), false)
})

// Value: protects=a stop that is let go on in the moment of Stop stays where it is; fails_when=Codebook's own continue goes out after Stop and the route writes; seam=an answer and a Stop in one turn; no_claim=nothing
test('a stop that is not due is not let go on once the run was stopped', async (t) => {
  // Arrange
  const run = await runWithServer(t)
  await run.run.prepare()
  const token = run.server.arrive()
  // Act
  run.server.report(token, { declaredStopIndex: 0 })
  await run.run.stop()
  // Assert
  assert.equal(
    run.log.some((entry) => entry.startsWith('serverDebugger.resume')),
    false,
  )
  assert.ok(run.log.includes('server.kill'))
})

// Value: protects=a learner knows of a server that may still hold the port, and can press Stop again; fails_when=the run reads as cleanly ended, or the second Stop only repeats the first answer; seam=the fake process; no_claim=the service's words for it
test('a server that could not be confirmed gone is named, and a second Stop ends it', async (t) => {
  // Arrange
  let kills = 0
  const run = await runWithServer(t, {
    fake: {
      killFailure: () =>
        ++kills === 1 ? new Error('could not be confirmed') : undefined,
    },
  })
  await run.run.prepare()
  // Act
  await run.run.stop()
  const afterFirst = run.run.view().cleanup
  await run.run.stop()
  const afterSecond = run.run.view().cleanup
  // Assert
  assert.deepEqual(afterFirst, {
    profileLeft: false,
    exitConfirmed: true,
    serverLeft: 4711,
  })
  assert.deepEqual(afterSecond, { profileLeft: false, exitConfirmed: true })
  assert.equal(kills, 2)
})

// Value: protects=Stop answers within its ten seconds although the server does not go, and the browser is closed all the same; fails_when=the run hangs on the server, or a server that ends later is still told as left; seam=a clock that the test moves; no_claim=nothing
test('a server that outlives the limit of Stop is named until it is gone, and the browser is closed', async (t) => {
  // Arrange
  const dying = defer<void>()
  const timers = manualClock()
  const run = await runWithServer(t, {
    clock: timers.clock,
    fake: { killGate: dying.promise },
  })
  await run.run.prepare()
  // Act
  const stopping = run.run.stop()
  await waitUntil(() => run.log.includes('server.kill'), 'the kill')
  timers.fire(10_000)
  await stopping
  const afterStop = run.run.view().cleanup?.serverLeft
  dying.resolve()
  await waitUntil(
    () => run.run.view().cleanup?.serverLeft === undefined,
    'the end of the server',
  )
  // Assert
  assert.equal(afterStop, 4711)
  assert.ok(run.log.includes('browser.close'))
})

// ------------------------------------------------------------------ what the run hides, and runs without a server

// Value: protects=a value of the server's .env stays out of what the chat reads; fails_when=an address of the server that holds it is told as it was sent; seam=the values that the parts read; no_claim=which files are read (collectApiEnvFileValues)
test('a value from the server’s .env file is hidden in the request that a pause names', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    fake: { environmentValues: ['tulip-lantern'] },
    onPress: () => run.ask('1', '/hooks/tulip-lantern'),
  })
  await run.run.prepare()
  // Act
  const pressing = run.run.click()
  await delay(20)
  run.answer('1')
  await pressing
  await run.untilEnded()
  // Assert
  assert.deepEqual(
    run.run.view().requests?.map(({ requests }) => requests[0]?.path),
    ['/[masked]'],
  )
  assert.equal(JSON.stringify(run.run.view()).includes('tulip'), false)
})

// Value: protects=a run without a server answers as it did: its press is under way as soon as it is asked for; fails_when=the wait for a server's stop delays every run, and a second reader of the run sees a press that it could still send; seam=the harness without a server; no_claim=nothing
test('a press of a run without a server is under way at once', async () => {
  // Arrange
  const harness = createRunHarness()
  await harness.run.prepare()
  // Act
  const pressing = harness.run.click()
  const { clickInFlight } = harness.run.view().procedure
  await pressing
  // Assert
  assert.equal(clickInFlight, 1)
  assert.equal(harness.run.view().apiServer, undefined)
  await harness.run.stop()
})

// Value: protects=the next press goes out only when the first one's request is answered, so a stop behind that answer still belongs to the first press; fails_when=the run offers the next press as soon as the route is continued; seam=the fake server's answer, which comes 300 ms after the continue; no_claim=nothing
test('the next press is offered once the continued route has answered', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    timings: { settleMs: 50 },
    // Two presses: the harness's own.
    resolved: resolvedHarnessRun({ stops: [] }),
    onPress: () => {
      run.ask('1')
      run.pauseInRoute()
    },
  })
  t.after(() => run.run.stop())
  await run.run.prepare()
  await run.run.click()
  // Act
  await run.run.continue(continueArgumentsOf(run, 'api-server'))
  await delay(200)
  const whileWaiting = run.run.view().procedure.clickWorkPending
  run.answer('1')
  await waitUntil(
    () => run.run.view().procedure.clickWorkPending !== true,
    'the end of the first press',
  )
  // Assert
  assert.equal(whileWaiting, true)
  assert.equal(run.run.view().phase, 'ready')
})

// Value: protects=the time that a request is told with is the extension's own, however long the learner stood at a stop before it; fails_when=the run does not tell its request log of its stops; seam=a route that stands 400 ms before the popup asks again; no_claim=the exact time
test('a request behind a stop is told without the time of that stop', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    onPress: () => {
      run.ask('1')
      run.pauseInRoute()
    },
  })
  t.after(() => run.run.stop())
  await run.run.prepare()
  await run.run.click()
  await delay(400)
  // Act
  await run.run.continue(continueArgumentsOf(run, 'api-server'))
  run.ask('2')
  run.answer('1')
  run.answer('2')
  await run.untilEnded()
  // Assert
  const times = run.run
    .view()
    .requests?.find(({ operation }) => operation === 1)
    ?.requests.map(({ sentAfterMs }) => sentAfterMs)
  assert.equal(times?.length, 2)
  assert.equal((times?.[1] ?? 400) < 300, true)
})

// Value: protects=the result is what the extension makes of the whole answer; fails_when=the run reads the popup once the answer's first line is there, while `await response.json()` still waits for the body; seam=an answer whose body comes 300 ms later, against a quiet time of 50 ms; no_claim=a body that never ends
test('the result is read after the body of the answer has arrived', async (t) => {
  // Arrange
  let text = 'Saving…'
  const run = await runWithServer(t, {
    timings: { settleMs: 50 },
    readText: () => ({ text }),
    onPress: () => run.ask('1'),
  })
  await run.run.prepare()
  await run.run.click()
  // Act
  run.answer('1', false)
  await delay(300)
  text = 'Saved'
  run.answer('1')
  await run.untilEnded()
  // Assert
  assert.deepEqual(run.run.view().observed?.after, { value: 'Saved' })
})

// Value: protects=what the popup shows for a few seconds is seen although an answer of its server never ends; fails_when=the run waits for the body of a stream to the bound of an answer, and reads the popup after it went back; seam=an answer without an end, against the production bounds; no_claim=nothing
test('an answer that never ends does not hold up the result', async (t) => {
  // Arrange
  let text = 'Ready'
  const run = await runWithServer(t, {
    timings: { settleMs: 50 },
    readText: () => ({ text }),
    onPress: () => {
      run.ask('1')
      run.answer('1', false)
      text = 'Saved'
      setTimeout(() => {
        text = 'Ready'
      }, 4_000).unref()
    },
  })
  await run.run.prepare()
  // Act
  await run.run.click()
  await run.untilEnded()
  // Assert
  assert.deepEqual(run.run.view().observed?.after, { value: 'Saved' })
})

// Value: protects=a run whose server is gone ends and names no process, also when the server's debug session never closes; fails_when=the end waits for that session without a bound: the run names a process that has ended, and a second Stop hangs; seam=a release that never settles; no_claim=why js-debug would not answer
test('a debug session that never closes holds up no Stop once the server is gone', async (t) => {
  // Arrange
  const run = await runWithServer(t, {
    fake: { releaseGate: new Promise(() => undefined) },
  })
  await run.run.prepare()
  // Act
  const stopped = await within(
    run.run.stop().then(() => 'stopped'),
    8_000,
  )
  // Assert
  const { cleanup } = run.run.view()
  assert.equal(stopped, 'stopped')
  assert.notEqual(cleanup, undefined)
  assert.equal(cleanup?.serverLeft, undefined)
})
