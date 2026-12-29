import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { ResolvedExtensionStop } from '../chromeExtensionContracts'
import { CHROME_EXTENSION_PROFILE } from '../constants'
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

// Value: protects=a reader learns why a declared stop shows nothing: its line ran beside its operation, or was never seen; fails_when=the ended run only lists the numbers of the stops it missed, or names a reason while a stop can still be reached; seam=the harness's debugger; no_claim=when a real debugger notes a side (chromeExtensionDebuggerOperations.test.ts)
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
    { stop: 2, reason: 'not-seen' },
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
