import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ResolvedExtensionStop } from '../chromeExtensionContracts'
import { CHROME_EXTENSION_PROFILE } from '../constants'
import { StudyError } from '../errors'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { createHarness } from './helpers'
import {
  createRunHarness,
  resolvedHarnessRun,
  settledReceipt,
  type HarnessBehaviour,
} from './utils/chromeExtensionRunHarness'
import { chromeExtensionConfigurationOf } from './utils/startFakeChromeExtensionRun'

/** The first statement of the popup, as a stop of the opening. */
const OPENING_STOP: ResolvedExtensionStop = {
  index: 1,
  path: 'popup.js',
  absolutePath: '/repo/extension/popup.js',
  line: 1,
  context: 'page',
  afterClick: 0,
  sha256: 'aa',
  text: 'openBookmarks()\n',
}

/** Builds a run whose popup pauses at its first statement as soon as it goes to its own page. */
function runThatPausesWhileOpening(behaviour: HarnessBehaviour = {}) {
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({ stops: [OPENING_STOP] }),
    ...behaviour,
    surfaceAnswers: {
      'Page.navigate': () => {
        harness.openDeclaredPause(1, 'page')
        harness.debuggerState.notReached = []
        return {}
      },
    },
  })
  harness.debuggerState.notReached = [1]
  return harness
}

/** Continues the pause at the first statement, as the chat does. */
async function continueOpening(
  harness: ReturnType<typeof runThatPausesWhileOpening>,
): Promise<void> {
  const [pause] = harness.pauses.list()
  assert.ok(pause)
  await harness.run.continue({
    participant: 'extension',
    sessionId: pause.sessionId,
    threadId: pause.threadId,
    generation: pause.generation,
  })
}

// Value: protects=a learner reads what stands at the first statement for as long as they like: the run holds its start, takes no operation meanwhile, and goes on to `ready` once continued; fails_when=the run becomes ready over the open pause, or a held stop ends the start at its time limit; seam=the harness's debugger and connection; no_claim=that a real first statement pauses (tools/drive, extension-opening)
test('a stop of the opening holds the run before it is ready, past the time a start may take, until it is continued', async () => {
  // Arrange
  const harness = runThatPausesWhileOpening({ timings: { setupMs: 40 } })
  // Act
  const preparing = harness.run.prepare()
  await waitUntil(
    () => harness.run.view().phase === 'paused',
    'the pause at the opening',
  )
  const refusal = await harness.run.click().then(
    () => undefined,
    (error: { code: string }) => error.code,
  )
  // gstack-timing-ok: longer than the start's shortened limit; a slow runner only waits longer
  await new Promise((resolve) => setTimeout(resolve, 80))
  const heldPhase = harness.run.view().phase
  await continueOpening(harness)
  await preparing
  // Assert
  assert.equal(refusal, 'RUN_NOT_READY')
  assert.equal(heldPhase, 'paused')
  assert.equal(harness.run.view().phase, 'ready')
  assert.equal(harness.log.includes('executor.run:1'), false)
  await harness.run.stop()
})

// Value: protects=a learner who saw the opening and stops there keeps what was seen: the run ends as one that was stopped, with the stops it reached; fails_when=the stop reads as a failed start, so the answer is an error and nothing can be saved; seam=the harness's debugger; no_claim=the saved history of such a run (chromeExtensionHistory tests)
test('a stop of the run while the extension opens ends it as stopped, with what it reached', async () => {
  // Arrange
  const harness = runThatPausesWhileOpening()
  const preparing = harness.run.prepare().then(
    () => 'ended',
    (error: unknown) => String(error),
  )
  await waitUntil(
    () => harness.run.view().phase === 'paused',
    'the pause at the opening',
  )
  // Act
  await harness.run.stop()
  // Assert
  assert.equal(await preparing, 'ended')
  const view = harness.run.view()
  assert.deepEqual(
    [view.phase, view.result, view.observed, view.runFailure],
    ['completed', 'partial', null, undefined],
  )
})

// Value: protects=the picture of an extension's page is not cut down to the ordinary size, nor a popup forced to one; fails_when=the view is not told the declared size; seam=the harness's view; no_claim=the page's own size (ownedExtensionBrowser.test.ts)
test('the view shows a page at its declared size and a popup at its own', async () => {
  // Arrange
  const viewport = { width: 390, height: 844 }
  const page = createRunHarness({
    resolved: resolvedHarnessRun({
      surface: { kind: 'page', path: 'options.html' },
      viewport,
    }),
  })
  const popup = createRunHarness()
  // Act
  await page.run.prepare()
  await popup.run.prepare()
  // Assert
  const shownIn = ({ viewportCalls }: typeof page): unknown =>
    viewportCalls.find(([name]) => name === 'attachSurface')?.[1]
  assert.deepEqual(shownIn(page), viewport)
  assert.equal(shownIn(popup), 'popup')
  assert.equal(popup.executorInput.current?.pageSize, undefined)
  await page.run.stop()
  await popup.run.stop()
})

// Value: protects=the replay of an extension's page can say at which size it ran; fails_when=the run keeps the declared size to itself, or tells one that nobody declared; seam=the harness's history starter; no_claim=the saved bytes (chromeExtensionHistoryFormats.test.ts)
test('a run tells its history the declared size of the page, and nothing when none is declared', async () => {
  // Arrange
  const told: { viewport?: object }[] = []
  const pageOf = (size: object): ReturnType<typeof createRunHarness> =>
    createRunHarness({
      resolved: resolvedHarnessRun({
        surface: { kind: 'page', path: 'options.html' },
        ...size,
      }),
      beginHistory: async (identity) => {
        told.push(identity)
        return undefined
      },
    })
  const declared = pageOf({ viewport: { width: 390, height: 844 } })
  const ordinary = pageOf({})
  // Act
  await declared.run.prepare()
  await ordinary.run.prepare()
  // Assert
  assert.deepEqual(
    told.map((identity) => identity.viewport ?? 'none told'),
    [{ width: 390, height: 844 }, 'none told'],
  )
  assert.deepEqual(declared.executorInput.current?.pageSize, {
    width: 390,
    height: 844,
  })
  assert.deepEqual(ordinary.executorInput.current?.pageSize, {
    width: 1280,
    height: 800,
  })
  await declared.run.stop()
  await ordinary.run.stop()
})

// Value: protects=a question about what an extension does as it opens ends whole: the run needs no made-up click, reads its result by itself and says what the opening changed; fails_when=the run waits for a click that nobody declared, the chat has to stop it and the replay reads as partial, or the result is compared with a state after the opening; seam=the harness's document and debugger; no_claim=what a real popup draws
test('a run without a click completes after its opening and tells what the opening changed', async () => {
  // Arrange
  // The popup stands at its own page once the run has sent it there.
  const harness = runThatPausesWhileOpening({
    resolved: resolvedHarnessRun({
      stops: [OPENING_STOP],
      clicks: [],
      observe: { kind: 'text', selector: '#list' },
    }),
    readText: () =>
      harness.surface.methods().includes('Page.navigate')
        ? { text: '3 links' }
        : { missing: true },
  })
  // Act
  const preparing = harness.run.prepare()
  await waitUntil(
    () => harness.run.view().phase === 'paused',
    'the pause at the opening',
  )
  await continueOpening(harness)
  await preparing
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to read its result',
  )
  // Assert
  const { observed, result, runFailure } = harness.run.view()
  assert.deepEqual(
    [observed?.before, observed?.after, observed?.changed],
    [{ missing: true }, { value: '3 links' }, true],
  )
  assert.deepEqual([result, runFailure], ['complete', undefined])
  assert.equal(
    harness.log.some((entry) => entry.startsWith('executor.run')),
    false,
  )
})

// Value: protects=the Application view shows the popup from its own document on, and before it says what is going on: a pause of the worker that starts first gets no picture of the empty page behind it; fails_when=the waiting page is shown or photographed as the extension; seam=the harness's view; no_claim=what a real popup draws before its first statement
test('the view shows the surface once it goes to its own page, and a pause before that gets no picture', async () => {
  // Arrange
  const workerStop: ResolvedExtensionStop = {
    ...OPENING_STOP,
    path: 'worker.js',
    absolutePath: '/repo/extension/worker.js',
    context: 'service-worker',
  }
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({ stops: [workerStop] }),
    onWorkerWait: () => harness.openDeclaredPause(1, 'service-worker'),
  })
  // Act
  const preparing = harness.run.prepare()
  await waitUntil(
    () => harness.run.view().phase === 'paused',
    'the pause of the worker',
  )
  const callsAtPause = harness.viewportCalls.map(([name]) => name)
  const screenshotsAtPause = harness.surface
    .methods()
    .filter((method) => method === 'Page.captureScreenshot').length
  const wasOpen = harness.surface.methods().includes('Page.navigate')
  await continueOpening(harness)
  await preparing
  // Assert
  assert.equal(wasOpen, false)
  assert.equal(callsAtPause.includes('attachSurface'), false)
  assert.equal(screenshotsAtPause, 0)
  assert.equal(
    harness.viewportCalls.some(([name]) => name === 'attachSurface'),
    true,
  )
  await harness.run.stop()
})

// Value: protects=a reader learns why a declared stop shows nothing: its line ran beside its operation, or its operation never came; fails_when=the ended run only lists the numbers of the stops it missed, or names a reason while a stop can still be reached; seam=the harness's debugger; no_claim=when a real debugger notes a side (chromeExtensionDebuggerOperations.test.ts)
test('an ended run says of each stop it missed on which side of its operation the line ran', async () => {
  // Arrange
  const harness = createRunHarness({
    hitsOutside: { 1: 'ran-before-its-operation' },
  })
  await harness.run.prepare()
  const whileRunning = harness.run.view().stopsMissed
  // Act
  await harness.run.stop()
  // Assert
  assert.equal(whileRunning, undefined)
  assert.deepEqual(harness.run.view().stopsMissed, [
    { stop: 1, reason: 'ran-before-its-operation' },
    { stop: 2, reason: 'operation-not-performed' },
  ])
})

// Value: protects=the chat gets the first stop of the opening in the answer of its start and `ready` in the answer of its continuation, so it never polls and never sends an operation too early; fails_when=codebook_start waits for a preparation that the pause holds, answers without the pause, or the continuation ends only at its time limit; seam=the run harness under the real service; no_claim=an MCP client's own limits
test('codebook_start answers with the stop of the opening, and continuing it answers ready', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const runHarness = runThatPausesWhileOpening()
  harness.service.environment.createChromeExtensionRun = async () =>
    runHarness.run
  // Act
  const answer = await harness.service.startOnStoredBook({
    instanceId: harness.service.instanceId,
    profile: CHROME_EXTENSION_PROFILE,
    key: 'start-1',
    configuration: chromeExtensionConfigurationOf(harness),
  })
  const [pause] = answer.state?.chromeExtension?.pauses ?? []
  assert.ok(pause?.continueArguments)
  const continued = await harness.service.continueToNextState({
    ...pause.continueArguments,
    instanceId: harness.service.instanceId,
    runId: answer.runId,
    answer: 'next',
  })
  // Assert
  assert.equal(answer.phase, 'paused')
  assert.equal(answer.extension?.manifest.name, 'Harness extension')
  assert.equal(pause.stopIndex, 1)
  assert.equal('next' in continued && continued.next, 'ready')
})

// Value: protects=a start that the chat sends again while the first one waits answers with the same stop at the same time; fails_when=only the last of them is told of the stop and the others wait for their time limit; seam=the run harness under the real service, whose capture the test ends; no_claim=an MCP client's own repeat
test('two starts of one key both answer with the stop of the opening', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const runHarness = createRunHarness({
    resolved: resolvedHarnessRun({ stops: [OPENING_STOP] }),
    surfaceAnswers: {
      'Page.navigate': () => {
        runHarness.openDeclaredPause(1, 'page', 'capturing')
        return {}
      },
    },
  })
  harness.service.environment.createChromeExtensionRun = async () =>
    runHarness.run
  const start = () =>
    harness.service.startOnStoredBook({
      instanceId: harness.service.instanceId,
      profile: CHROME_EXTENSION_PROFILE,
      key: 'start-3',
      configuration: chromeExtensionConfigurationOf(harness),
    })
  const answers: (string | undefined)[] = []
  // Act
  const starting = [start(), start()].map((answer) =>
    answer.then(({ phase }) => answers.push(phase)),
  )
  await waitUntil(
    () => runHarness.pauses.list()[0]?.status === 'capturing',
    'the pause to be read',
  )
  // Both starts have to wait before the values arrive.
  await new Promise((resolve) => setImmediate(resolve))
  const [pause] = runHarness.pauses.list()
  if (pause) pause.status = 'captured'
  runHarness.pauses.notify()
  await waitUntil(() => answers.length === 2, 'both starts to answer')
  // Assert
  assert.deepEqual(answers, ['paused', 'paused'])
  await Promise.all(starting)
})

// Value: protects=the result is what the page showed at the end: a stop that came and went while the last requests were gathered let more of the extension run; fails_when=the value read before that stop stays the result; seam=the harness's debugger, connection and document; no_claim=how often a page does so
test('a stop that comes and goes behind the reading of the result has it read again', async () => {
  // Arrange
  let shown = '0'
  let hasPaused = false
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({
      clicks: resolvedHarnessRun().clicks.slice(0, 1),
    }),
    readText: () => ({ text: shown }),
    surfaceAnswers: {
      'Network.enable': () => {
        if (hasPaused || harness.run.view().phase !== 'observing') return {}
        hasPaused = true
        harness.openDeclaredPause(1, 'page')
        shown = '1'
        harness.pauses.close('session-page', 1)
        return {}
      },
    },
  })
  await harness.run.prepare()
  // Act
  await harness.run.click()
  await waitUntil(
    () => harness.run.view().phase === 'completed',
    'the run to end',
  )
  // Assert
  assert.equal(hasPaused, true)
  assert.deepEqual(harness.run.view().observed?.after, { value: '1' })
})

// Value: protects=the chat gets a stop once, with its values: neither the start nor the press of a button answers while the values are still being read; fails_when=an answer names a pause that reads as capturing, so the chat explains it without values or reads it again; seam=the run harness under the real service, whose capture a test ends; no_claim=how long a real capture takes
test('codebook_start and an operation answer a stop only once its values are read', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const answered: string[] = []
  const runHarness = createRunHarness({
    resolved: resolvedHarnessRun({
      stops: [OPENING_STOP, { ...OPENING_STOP, index: 2, line: 2 }],
    }),
    surfaceAnswers: {
      'Page.navigate': () => {
        runHarness.openDeclaredPause(1, 'page', 'capturing')
        return {}
      },
    },
    receipts: {
      1: async () => {
        runHarness.openDeclaredPause(2, 'page', 'capturing')
        return settledReceipt(1, new Promise(() => undefined), 'paused')
      },
    },
  })
  harness.service.environment.createChromeExtensionRun = async () =>
    runHarness.run
  /** Waits for the pause that is being read, and lets its values arrive a moment later. */
  const endCapture = async (): Promise<void> => {
    await waitUntil(
      () => runHarness.pauses.list()[0]?.status === 'capturing',
      'the pause to be read',
    )
    // gstack-timing-ok: a negative check; a slow runner can only miss an early answer, never fail a correct one
    await new Promise((resolve) => setTimeout(resolve, 30))
    answered.push('values read')
    const [pause] = runHarness.pauses.list()
    if (pause) pause.status = 'captured'
    runHarness.pauses.notify()
  }

  // Act
  const starting = harness.service
    .startOnStoredBook({
      instanceId: harness.service.instanceId,
      profile: CHROME_EXTENSION_PROFILE,
      key: 'start-2',
      configuration: chromeExtensionConfigurationOf(harness),
    })
    .finally(() => answered.push('start'))
  await endCapture()
  const answer = await starting
  await continueOpening(runHarness)
  await waitUntil(
    () => runHarness.run.view().phase === 'ready',
    'the run to be ready',
  )
  const pressing = runHarness.run
    .click()
    .finally(() => answered.push('operation'))
  await endCapture()
  await pressing

  // Assert
  assert.deepEqual(answered, [
    'values read',
    'start',
    'values read',
    'operation',
  ])
  assert.equal(answer.state?.chromeExtension?.pauses.at(0)?.status, 'captured')
})

// Value: protects=a popup with a picture that does not come, or a frame that never answers, can be explained: it worked in every run before the opening was followed; fails_when=the start waits for the loaded page and ends the run without it; seam=the harness's document, which stays interactive; no_claim=which pages keep loading
test('a popup that never finishes loading becomes ready without its last picture', async () => {
  // Arrange
  const harness = createRunHarness({
    readyState: () => 'interactive',
    timings: { boundMs: 60 },
  })
  // Act
  await harness.run.prepare()
  // Assert
  assert.equal(harness.run.view().phase, 'ready')
  await harness.run.stop()
})

// Value: protects=a stop of what an extension does with its first answer is reached: the opening goes on while a request of it has no answer; fails_when=the run counts as ready half a second after the page loaded, so the chat clicks and the stop is missed; seam=the harness's connection and debugger; no_claim=how long a server takes
test('the opening goes on until its request is answered, and pauses at the stop behind the answer', async () => {
  // Arrange
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({ stops: [OPENING_STOP] }),
    surfaceAnswers: {
      'Page.navigate': () => {
        harness.surface.emit(
          'Network.requestWillBeSent',
          {
            requestId: '1',
            type: 'Fetch',
            request: { url: 'http://localhost:4230/links', method: 'GET' },
            wallTime: Date.now() / 1_000,
            timestamp: 5,
          },
          'surface-session',
        )
        return {}
      },
    },
  })
  harness.debuggerState.notReached = [1]
  let isPrepared = false
  // Act
  const preparing = harness.run.prepare().then(() => (isPrepared = true))
  // gstack-timing-ok: longer than the quiet time after which an opening without a request has ended; a slow runner only waits longer
  await new Promise((resolve) => setTimeout(resolve, 900))
  const isPreparedWhileWaiting = isPrepared
  harness.surface.emit(
    'Network.responseReceived',
    { requestId: '1', timestamp: 6, response: { status: 200 } },
    'surface-session',
  )
  harness.debuggerState.notReached = []
  harness.openDeclaredPause(1, 'page')
  const phaseAtStop = harness.run.view().phase
  await continueOpening(harness)
  await preparing
  // Assert
  assert.equal(isPreparedWhileWaiting, false)
  assert.equal(phaseAtStop, 'paused')
  assert.equal(harness.run.view().phase, 'ready')
  await harness.run.stop()
})

// Value: protects=a popup that closes just before the run listens ends the start at once with its reason; fails_when=nobody tells the run, and the debugger waits for the popup until the setup time is over; seam=the harness's target list; no_claim=how often Chrome closes one then
test('a popup that is gone before the debugger attaches ends the start at once', async () => {
  // Arrange
  let letAttach: () => void = () => undefined
  const harness = createRunHarness({
    surfaceAnswers: {
      'Target.getTargets': () => ({
        targetInfos: [{ targetId: 'first', type: 'page', url: 'about:blank' }],
      }),
    },
    attachGate: new Promise((resolve) => (letAttach = resolve)),
  })
  // Act
  const preparing = harness.run.prepare().then(
    () => undefined,
    (error: { code: string }) => error.code,
  )
  await waitUntil(
    () => harness.run.view().runFailure !== undefined,
    'the run to hear of it',
  )
  letAttach()
  const failure = await preparing
  // Assert
  assert.equal(failure, 'SURFACE_NOT_ATTACHED')
})

// Value: protects=a stop behind a request is reached also when the request leaves a moment after the page has loaded; fails_when=only requests that were open as the wait began hold the opening, so the run counts as ready with one unanswered; seam=the harness's connection and debugger; no_claim=when a real popup sends
test('a request that leaves while the opening is about to end holds it until it is answered', async () => {
  // Arrange
  let hasSent = false
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({ stops: [OPENING_STOP] }),
    readyState: () => {
      // The quiet time that ends an opening begins as the run reads that the page has loaded: the request leaves right behind that.
      if (!hasSent)
        setImmediate(() =>
          harness.surface.emit(
            'Network.requestWillBeSent',
            {
              requestId: '1',
              type: 'Fetch',
              request: { url: 'http://localhost:4230/links', method: 'GET' },
              wallTime: Date.now() / 1_000,
              timestamp: 5,
            },
            'surface-session',
          ),
        )
      hasSent = true
      return 'complete'
    },
  })
  harness.debuggerState.notReached = [1]
  let isPrepared = false
  const preparing = harness.run.prepare().then(() => (isPrepared = true))
  await waitUntil(() => hasSent, 'the page to have loaded')
  // Act
  // gstack-timing-ok: longer than the quiet time; a slow runner only waits longer
  await new Promise((resolve) => setTimeout(resolve, 900))
  const isPreparedWhileWaiting = isPrepared
  harness.surface.emit(
    'Network.responseReceived',
    { requestId: '1', timestamp: 6, response: { status: 200 } },
    'surface-session',
  )
  await preparing
  // Assert
  assert.equal(isPreparedWhileWaiting, false)
  assert.equal(harness.run.view().phase, 'ready')
  await harness.run.stop()
})

// Value: protects=a run that a learner stopped starts nothing any more, also while it reads the state before the opening; fails_when=the read ends after the stop and the extension opens all the same; seam=the harness's document, whose read is held; no_claim=how long such a read takes
test('a run stopped before its opening never opens the extension', async () => {
  // Arrange
  let answerRead: () => void = () => undefined
  let isReading = false
  const harness = createRunHarness({
    resolved: resolvedHarnessRun({
      stops: [OPENING_STOP],
      clicks: [],
      observe: { kind: 'text', selector: '#list' },
    }),
    readText: () => {
      isReading = true
      return new Promise((resolve) => {
        answerRead = (): void => resolve({ missing: true })
      })
    },
  })
  const preparing = harness.run.prepare().catch(() => undefined)
  await waitUntil(() => isReading, 'the read before the opening')
  // Act
  const stopping = harness.run.stop()
  answerRead()
  await stopping
  await preparing
  // Assert
  assert.equal(harness.surface.methods().includes('Page.navigate'), false)
})

// Value: protects=Stop answers at once while the extension's page is held back, as by a stop in a worker that serves the extension's own files; fails_when=the run waits for Chrome's answer first and leaves the browser unconfirmed; seam=the harness's connection, which never answers the navigation; no_claim=how such a worker behaves in Chrome
test('a stop of the run while its page is held back ends it without waiting for the page', async () => {
  // Arrange
  const harness = createRunHarness({
    surfaceAnswers: { 'Page.navigate': () => new Promise(() => undefined) },
  })
  const preparing = harness.run.prepare().catch(() => undefined)
  await waitUntil(
    () => harness.surface.methods().includes('Page.navigate'),
    'the page to be asked for',
  )
  // Act
  const startedAt = performance.now()
  await harness.run.stop()
  await preparing
  // Assert
  assert.equal(performance.now() - startedAt < 5_000, true)
  assert.deepEqual(harness.run.view().cleanup, {
    profileLeft: false,
    exitConfirmed: true,
  })
})

// Value: protects=a learner hears why an extension that asks a question as it starts cannot be followed; fails_when=the run ends with a page that did not load, or goes on beside a blocked page; seam=the harness's executor, which hears the dialog; no_claim=that Chrome reports it (chromeExtensionActionExecutor.test.ts)
test('a dialog that the extension opens while it starts ends the run with that reason', async () => {
  // Arrange
  const refusal = new StudyError(
    'DIALOG_UNDECLARED',
    'The extension opened its own confirm dialog before any click.',
  )
  const harness = createRunHarness({
    readyState: () => 'loading',
    surfaceAnswers: {
      'Page.navigate': () => {
        harness.executorInput.current?.onDialogBeforeAnyClick?.(refusal)
        return {}
      },
    },
  })
  // Act
  const failure = await harness.run.prepare().then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.equal(failure instanceof Error && failure.message, refusal.message)
  assert.equal(harness.run.view().runFailure?.code, 'DIALOG_UNDECLARED')
})

/** Starts a run with a stop at the opening under the real service, and answers with what the chat got. */
async function startedAtOpening(
  harness: Awaited<ReturnType<typeof createHarness>>,
  runHarness: ReturnType<typeof createRunHarness>,
) {
  harness.service.environment.createChromeExtensionRun = async () =>
    runHarness.run
  const input = {
    instanceId: harness.service.instanceId,
    profile: CHROME_EXTENSION_PROFILE,
    key: 'start-3',
    configuration: chromeExtensionConfigurationOf(harness),
  }
  return { input, answer: await harness.service.startOnStoredBook(input) }
}

// Value: protects=a chat that sends a click, or its start again, while the extension stands at a stop of its opening learns what to do: continue; fails_when=the click tells it to wait for a run that only the continuation makes ready, or the repeated start waits its full time; seam=the run harness under the real service; no_claim=what a chat does with the answer
test('a click at a stop of the opening asks for the continuation, and the same start answers the stop again', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  const runHarness = runThatPausesWhileOpening()
  const { input, answer } = await startedAtOpening(harness, runHarness)
  // Act
  const refusal = await Promise.resolve()
    .then(() =>
      harness.service.performAction({
        instanceId: harness.service.instanceId,
        runId: answer.runId,
        key: 'click-1',
        action: 'extension-click',
      }),
    )
    .then(
      () => undefined,
      (error: { code: string }) => error.code,
    )
  const startedAt = performance.now()
  const again = await harness.service.startOnStoredBook(input)
  // Assert
  assert.equal(refusal, 'RUN_PAUSED')
  assert.equal(performance.now() - startedAt < 5_000, true)
  assert.equal(again.runId, answer.runId)
  assert.equal(again.state?.chromeExtension?.pauses.at(0)?.stopIndex, 1)
  assert.equal(again.extension?.manifest.name, 'Harness extension')
})

// Value: protects=the chat goes on from click to click without polling: the continuation of a stop in the first of two clicks answers once the second can be sent; fails_when=it answers only at its time limit, without saying that the run waits for the next click; seam=the run harness under the real service; no_claim=how long a real click's work takes
test('continuing a stop of the first of two clicks answers ready for the second', async (context) => {
  // Arrange
  const harness = await createHarness()
  context.after(() => harness.close())
  let endWork: () => void = () => undefined
  const work = new Promise<void>((resolve) => (endWork = resolve))
  const runHarness = createRunHarness({
    receipts: {
      1: async () => {
        runHarness.openDeclaredPause(1, 'page')
        return settledReceipt(1, work, 'paused')
      },
    },
  })
  const { answer } = await startedAtOpening(harness, runHarness)
  await runHarness.run.click()
  const [pause] = runHarness.pauses.list()
  assert.ok(pause)
  // Act
  const continuing = harness.service.continueToNextState({
    participant: 'extension',
    sessionId: pause.sessionId,
    threadId: pause.threadId,
    generation: pause.generation,
    instanceId: harness.service.instanceId,
    runId: answer.runId,
    answer: 'next',
  })
  setTimeout(endWork, 50)
  const continued = await continuing
  // Assert
  assert.equal('next' in continued && continued.next, 'ready')
})
