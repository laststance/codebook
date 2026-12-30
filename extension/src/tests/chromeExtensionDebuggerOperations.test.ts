import assert from 'node:assert/strict'
import { test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { ExtensionRequestsFact } from '../utils/extensionRequestsFact'

import {
  type ConstantOverrides,
  EXTENSION_ID,
  extensionEditorHarness,
  SURFACE_TARGET,
  SURFACE_URL,
  WORKER_URL,
  type TestStop,
} from './utils/chromeExtensionEditorHarness'

const SIGNAL = (): AbortSignal => AbortSignal.timeout(5_000)

/** Copies a value out of the loaded module's realm, so deep equality compares plain data. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

/** Waits until a condition holds; the debugger classifies stops asynchronously. */
async function until(condition: () => boolean): Promise<void> {
  await waitUntil(condition, 'the condition to hold', 1_000, undefined, 2)
}

/** Attaches the debugger to the surface's page, as a run does before the extension's own page opens. */
async function attachedRun(
  stops: TestStop[],
  overrides: Parameters<
    Awaited<ReturnType<typeof extensionEditorHarness>>['createDebugger']
  >[1] = {},
  constants: ConstantOverrides = {},
) {
  const editor = await extensionEditorHarness({ constants })
  const created = editor.createDebugger(stops, overrides)
  const attaching = created.debug.attach(SIGNAL())
  await until(() => editor.started.length > 0)
  const page = await editor.addChild({ kind: 'page', id: 'page-session' })
  await attaching
  /** The page's debugger reports that a line of popup.js was reached. */
  const hitPopup = (line: number): void =>
    editor.adapter.stop(
      page,
      'breakpoint',
      [editor.adapterIdAt(page, 'popup.js', line)],
      { file: editor.path('popup.js'), line },
    )
  return { ...created, editor, page, hitPopup }
}

/** Continues the only open pause, as the chat does. */
async function continueOpenPause(
  debug: Awaited<ReturnType<typeof attachedRun>>['debug'],
): Promise<void> {
  const [pause] = debug.pauses()
  assert.ok(pause?.continueArguments)
  await debug.resume(pause.continueArguments, SIGNAL())
}

// Value: protects=a learner sees what the extension does as it opens: a stop that names the opening pauses before the run takes its first operation; fails_when=every hit before ready is resumed as start-up code; seam=the harness's adapter events; no_claim=that a real debugger pauses at a first statement (tools/drive, extension-opening)
test('a stop of the opening pauses before the run is ready', async () => {
  // Arrange
  const run = await attachedRun([
    { file: 'popup.js', line: 2, context: 'page', afterClick: 0 },
  ])
  await run.debug.registerStops(SIGNAL())
  // Act
  run.hitPopup(2)
  await until(() => run.debug.pauses()[0]?.status === 'captured')
  // Assert
  assert.equal(run.debug.pauses()[0]?.stopIndex, 1)
  assert.deepEqual(plain(run.debug.stopsNotReached()), [])
  assert.deepEqual(plain(run.debug.interventions()), [])
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=a stop shows the operation it was declared for and no other one: a hit too early is let go on and leaves it armed, and one that only comes later is told as such; fails_when=the first hit takes the stop whatever operation runs, or a passed hit is not told, so a reader learns nothing of the line that did run; seam=the harness's adapter events; no_claim=which operation reaches which line in a real extension
test('a stop pauses only in the operation it names, and the run knows on which side its line ran besides', async () => {
  // Arrange
  const run = await attachedRun([
    { file: 'popup.js', line: 2, context: 'page', afterClick: 2 },
    { file: 'popup.js', line: 3, context: 'page', afterClick: 1 },
  ])
  await run.debug.registerStops(SIGNAL())
  await run.debug.armStops(SIGNAL())
  run.debug.markReady()
  // Act: operation 1 reaches the line of the stop for operation 2, and operation 2 reaches both lines.
  run.debug.noteOperation(1)
  run.hitPopup(2)
  await until(() => run.debug.hitOutsideOf(1) !== undefined)
  const earlySide = run.debug.hitOutsideOf(1)
  const pausesInFirst = run.debug.pauses().length
  run.debug.noteOperation(2)
  run.hitPopup(3)
  await until(() => run.debug.hitOutsideOf(2) !== undefined)
  run.hitPopup(2)
  await until(() => run.debug.pauses().length === 1)
  // Assert
  assert.equal(earlySide, 'ran-before-its-operation')
  assert.equal(pausesInFirst, 0)
  assert.equal(run.debug.hitOutsideOf(2), 'ran-after-its-operation')
  assert.equal(run.debug.pauses()[0]?.stopIndex, 1)
  assert.deepEqual(plain(run.debug.stopsNotReached()), [2])
  // Once per stop and side, so a line in a loop does not fill the journal.
  run.hitPopup(3)
  await until(() => run.editor.adapter !== undefined)
  assert.equal(
    run.events.filter(({ type }) => type === 'chrome-extension.hit-outside')
      .length,
    2,
  )
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=a server's stop whose statement begins its value on the next line does not hold the popup there as a pause of the learner; fails_when=only the declared line counts, while both debuggers put such a stop on the next one; seam=the harness's adapter events over the text of the run's stop; no_claim=where V8 puts the stop (Cycle 0214, review: a real inspector)
test('the page runs over a stop of the server on a later line of its statement', async () => {
  // Arrange
  const run = await attachedRun(
    [{ file: 'popup.js', line: 3, context: 'page', afterClick: 1 }],
    {
      serverStops: [
        {
          file: 'popup.js',
          line: 1,
          text: 'const named =\n  String(1)\nconsole.log(named)\n',
        },
      ],
    },
  )
  await run.debug.registerStops(SIGNAL())
  await run.debug.armStops(SIGNAL())
  run.debug.markReady()
  // Act
  run.editor.adapter.stop(run.page, 'breakpoint', [77], {
    file: run.editor.path('popup.js'),
    line: 2,
  })
  await until(() =>
    run.editor.requests.some(({ command }) => command === 'continue'),
  )
  // Assert
  assert.equal(run.debug.pauses().length, 0)
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=a file that the popup and its server both load pauses the popup only where somebody asked for that: at a stop of the popup or a breakpoint of the learner; fails_when=the popup stands at the server's stop, which the chat cannot continue, or runs over the learner's breakpoint there; seam=the harness's adapter events and the editor's breakpoints; no_claim=that the adapter binds the server's breakpoint in the page (tools/drive, extension-server-shared)
test('the page runs over a stop of the server in a file that both load, unless the learner has a breakpoint there', async () => {
  // Arrange
  const run = await attachedRun(
    [{ file: 'popup.js', line: 2, context: 'page', afterClick: 1 }],
    { serverStops: [{ file: 'popup.js', line: 3 }] },
  )
  await run.debug.registerStops(SIGNAL())
  await run.debug.armStops(SIGNAL())
  run.debug.markReady()
  const continues = (): number =>
    run.editor.requests.filter(({ command }) => command === 'continue').length
  const atServerStop = (): void =>
    run.editor.adapter.stop(run.page, 'breakpoint', [77], {
      file: run.editor.path('popup.js'),
      line: 3,
    })
  // Act
  atServerStop()
  await until(() => continues() === 1)
  const pausesOverIt = run.debug.pauses().length
  run.editor.learnerSetsBreakpoint('popup.js', 3)
  atServerStop()
  await until(() => run.debug.pauses().length === 1)
  // Assert
  assert.equal(pausesOverIt, 0)
  assert.deepEqual(
    plain(run.debug.interventions()).map(({ kind }) => kind),
    ['resume-server-stop'],
  )
  assert.equal(run.debug.pauses()[0]?.kind, 'learner')
  assert.equal(continues(), 1)
  assert.deepEqual(plain(run.debug.stopsNotReached()), [1])
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=what the run waits for after the opening is only what is still to come: a stop that the opening took has no breakpoint any more; fails_when=the binding check waits for the taken stop and ends the start with STOP_NOT_BOUND; seam=the harness's adapter answers; no_claim=how long a real debugger takes to place a stop
test('the check that every stop is placed leaves out one that the opening took', async () => {
  // Arrange
  const run = await attachedRun([
    { file: 'popup.js', line: 2, context: 'page', afterClick: 0 },
    { file: 'popup.js', line: 3, context: 'page' },
  ])
  await run.debug.registerStops(SIGNAL())
  run.hitPopup(2)
  await until(() => run.debug.pauses()[0]?.status === 'captured')
  await continueOpenPause(run.debug)
  // Act
  const arming = run.debug.armStops(SIGNAL())
  // Assert
  await assert.doesNotReject(arming)
  assert.deepEqual(plain(run.debug.stopsNotReached()), [2])
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=a stop in the extension's worker is taken by that worker alone, also when another worker pauses at the same file before anybody looked whose it is; fails_when=the hit is judged before the look, so a wrong worker uses the stop up and the real one runs past it; seam=the harness's adapter events and target list; no_claim=which other workers a real page starts
test('a hit in a worker waits until the worker is known to be the extension’s own', async () => {
  // Arrange
  let letAnswer: () => void = () => undefined
  let answer: Promise<void> | undefined
  const run = await attachedRun(
    [
      {
        file: 'service-worker.js',
        line: 3,
        context: 'service-worker',
        afterClick: 0,
      },
    ],
    {
      readTargets: async () => {
        // The attach reads the list too, before anything is held back.
        await answer
        return [
          { targetId: SURFACE_TARGET, type: 'page', url: SURFACE_URL },
          // The worker of another extension, and none of this one.
          {
            targetId: 'other-worker',
            type: 'service_worker',
            url: WORKER_URL.replace(EXTENSION_ID, 'b'.repeat(32)),
          },
        ]
      },
    },
    // How long the look for the extension's own worker may take.
    { EXTENSION_WAKE_BOUND_MS: 200 },
  )
  await run.debug.registerStops(SIGNAL())
  const worker = await run.editor.addChild({
    kind: 'service_worker',
    id: 'other-worker-session',
  })
  answer = new Promise<void>((resolve) => {
    letAnswer = resolve
  })
  // Act
  run.editor.adapter.stop(
    worker,
    'breakpoint',
    [run.editor.adapterIdAt(worker, 'service-worker.js', 3)],
    { file: run.editor.path('service-worker.js'), line: 3 },
  )
  await new Promise((resolve) => setImmediate(resolve))
  const pausesBeforeAnswer = run.debug.pauses().length
  letAnswer()
  await until(() =>
    run.editor.requests.some(
      ({ sessionId, command }) =>
        sessionId === 'other-worker-session' && command === 'continue',
    ),
  )
  // Assert
  assert.equal(pausesBeforeAnswer, 0)
  assert.equal(run.debug.pauses().length, 0)
  assert.deepEqual(plain(run.debug.stopsNotReached()), [1])
  await run.debug.release()
  await run.editor.dispose()
})

/** What a popup had sent up to a pause of its opening. */
const NOTHING_SENT: ExtensionRequestsFact = {
  operation: 0,
  requests: [],
  omitted: 0,
  resources: 0,
  settled: true,
  sentence:
    'No request of the extension was observed between the start of the opening and this pause.',
}

/** A run with a stop at the opening whose requests are read when the test says so. */
async function runWithHeldRequests() {
  const askedFor: number[] = []
  let answer: (fact: ExtensionRequestsFact) => void = () => undefined
  const run = await attachedRun(
    [{ file: 'popup.js', line: 2, context: 'page', afterClick: 0 }],
    {
      readRequests: (pausedAtMs) => {
        askedFor.push(pausedAtMs)
        return new Promise((resolve) => (answer = resolve))
      },
    },
  )
  await run.debug.registerStops(SIGNAL())
  run.hitPopup(2)
  await until(() => run.debug.pauses()[0]?.captured !== undefined)
  return { ...run, askedFor, tellRequests: (): void => answer(NOTHING_SENT) }
}

// Value: protects=the chat reads a stop once, with its values and what the extension had sent up to it; fails_when=the stop reads as captured before the requests are known, so the chat explains it without them, or they are read for another time than the pause's own; seam=the harness's adapter events and a held reading; no_claim=what is listed (extensionRequestLog.test.ts)
test('a stop reads as captured once its values and the requests sent up to it are both known', async () => {
  // Arrange
  const run = await runWithHeldRequests()
  const whileReading = run.debug.pauses()[0]?.status
  // Act
  run.tellRequests()
  await until(() => run.debug.pauses()[0]?.status === 'captured')
  // Assert
  const [pause] = run.debug.pauses()
  assert.equal(whileReading, 'capturing')
  assert.deepEqual(run.askedFor, [pause?.pausedAtMs])
  assert.deepEqual(plain(pause?.requests), NOTHING_SENT)
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=the values of a stop are never lost to a slow answer about its requests: the run hears of them first, so a learner who presses Continue in the editor meanwhile keeps them in the replay; fails_when=the run hears of the values only together with the requests; seam=the harness's adapter events and a held reading; no_claim=how long a busy page takes to answer
test('the values of a stop are told to the run while its requests are still being read', async () => {
  // Arrange
  const run = await runWithHeldRequests()
  // Act
  const toldBefore = run.changes()
  const heard = run.debug.pauses()[0]
  run.editor.adapter.learnerContinues(run.page)
  await until(() => run.debug.pauses().length === 0)
  // Assert
  assert.equal(heard?.captured?.stopIndex, 1)
  assert.equal(toldBefore > 1, true)
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=a stop whose values could not be read still tells what the extension had sent; fails_when=the requests go with the values; seam=a source check that fails, as a changed file makes it; no_claim=which failures a real adapter gives
test('a stop whose values could not be read still tells the requests sent up to it', async () => {
  // Arrange
  let isChanged = false
  const run = await attachedRun(
    [{ file: 'popup.js', line: 2, context: 'page', afterClick: 0 }],
    {
      readRequests: async () => NOTHING_SENT,
      assertSourcesUnchanged: () => {
        if (isChanged) throw new Error('popup.js could not be read.')
      },
    },
  )
  await run.debug.registerStops(SIGNAL())
  isChanged = true
  // Act
  run.hitPopup(2)
  await until(() => run.debug.pauses()[0]?.status === 'capture-failed')
  // Assert
  const [pause] = run.debug.pauses()
  assert.equal(pause?.captured, undefined)
  assert.deepEqual(plain(pause?.requests), NOTHING_SENT)
  await run.debug.release()
  await run.editor.dispose()
})

// Value: protects=a worker that Chrome ends just as it reaches a stop ends the run with its reason, and no pause stands that nobody can continue; fails_when=the pause is opened for a session that is gone, and the run waits until the pause's own limit; seam=the harness's adapter events and target list; no_claim=how often a real worker ends then
test('a worker that ends while it is looked at opens no pause and ends the run as lost', async () => {
  // Arrange
  let answer: Promise<void> | undefined
  let letAnswer: () => void = () => undefined
  const run = await attachedRun(
    [
      {
        file: 'service-worker.js',
        line: 3,
        context: 'service-worker',
        afterClick: 0,
      },
    ],
    {
      readTargets: async () => {
        await answer
        return [
          { targetId: SURFACE_TARGET, type: 'page', url: SURFACE_URL },
          { targetId: 'worker', type: 'service_worker', url: WORKER_URL },
        ]
      },
    },
  )
  await run.debug.registerStops(SIGNAL())
  const worker = await run.editor.addChild({
    kind: 'service_worker',
    id: 'worker-session',
  })
  answer = new Promise<void>((resolve) => {
    letAnswer = resolve
  })
  // Act
  run.editor.adapter.stop(
    worker,
    'breakpoint',
    [run.editor.adapterIdAt(worker, 'service-worker.js', 3)],
    { file: run.editor.path('service-worker.js'), line: 3 },
  )
  run.editor.adapter.end(worker)
  letAnswer()
  await until(() => run.failures.length === 1)
  // Assert
  assert.equal(run.failures[0]?.code, 'SERVICE_WORKER_LOST')
  assert.deepEqual(run.debug.pauses(), [])
  await run.debug.release()
  await run.editor.dispose()
})
