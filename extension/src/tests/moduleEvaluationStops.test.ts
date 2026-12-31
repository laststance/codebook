import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT } from '../constants'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { armedEntry, entryRenderHarness } from './utils/entryRenderHarness'
import { pagesServerRun } from './utils/pagesServerRunHarness'

type Harness = Awaited<ReturnType<typeof entryRenderHarness>>

/** The harness options of a run whose Codebook readiness request stays open, so a module evaluation can pause in it. */
const READINESS_HELD = { holdReadiness: true, realSourceRoot: true }

/** The harness options of a run with the saved session: Codebook's own request is redirected to sign-in, the warm-up load is held like a response a pause holds, and the armed second load is the entry render. */
const SAVED_SESSION: Parameters<typeof entryRenderHarness>[1] = {
  realSourceRoot: true,
  holdNavigation: true,
  savedSession: { admission: 'saved' },
  entryAnswer: { status: 307, location: '/login' },
  navigationLandings: ['/reception', '/reception'],
  documentReadyState: 'complete',
  loadingFromNavigation: 2,
}

/** The stop of a second declaration at column 7 of the same line, a call of the module's function. */
const SECOND_STOP: NonNullable<
  Parameters<typeof entryRenderHarness>[3]
>[number] = {
  line: 1,
  column: 7,
  inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
}

/** Lists the journal event types of a run, in order. @example journalTypes(harness) // ['run.session', …] */
function journalTypes(harness: Harness): string[] {
  return harness.run.view().events.map((event) => event.type)
}

/**
 * Sends the hit of a module's first evaluation: the script carries its own source map (so the run can seal it) and the stack holds the module's top-level frame and its factory.
 * @param harness - The run's harness.
 * @param extra - Further fields of the hit.
 * @example evaluateModule(harness)
 */
function evaluateModule(
  harness: Harness,
  extra: Parameters<NonNullable<Harness['server']>['hit']>[0] = {},
): void {
  const server = harness.server!
  server.setScriptText('server', server.instanceText(';AAAA', server.sealedUrl))
  server.hit({
    stack: 'evaluation',
    generated: { line: 1, column: 0 },
    ...extra,
  })
}

/** Opens a run whose readiness request is held with its provisional breakpoint registered. @example const { harness, prepared } = await heldReadiness(context) */
async function heldReadiness(
  context: TestContext,
  extra: Parameters<typeof entryRenderHarness>[1] = {},
  additionalStops: Parameters<typeof entryRenderHarness>[3] = [],
) {
  const harness = await entryRenderHarness(
    context,
    { ...READINESS_HELD, ...extra },
    undefined,
    additionalStops,
  )
  const prepared = harness.run.prepare()
  await waitUntil(
    () =>
      harness.readinessRequestHeld() &&
      harness.server!.breakpointsAcknowledged() > 0 &&
      journalTypes(harness).includes('preparation.window-opened'),
    'the readiness request sent with the provisional breakpoints registered',
  )
  return { harness, prepared }
}

/** Waits for the published pause of the server. @example const pause = await publishedPause(harness) */
function publishedPause(harness: Harness) {
  return waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published pause',
  )
}

// Value: protects=AC 1 (module-scope server stop, no sign-in): a stop on code that runs when Next first evaluates the module pauses during Codebook's own readiness request and says so; fails_when=the stop is armed only after readiness (today) so no pause comes, or the pause is labelled as the page load; no_claim=a real Next server
test('a module-scope server stop pauses in the readiness request, labelled as a preparation pause of the module', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  // Act
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    {
      execution: snapshot.execution,
      attribution: snapshot.attribution,
      scope: snapshot.scope,
      preparationRequest: snapshot.preparationRequest,
      declaredIndex: snapshot.declaredIndex,
      executionIndex: snapshot.executionIndex,
      status: harness.run.view().status,
      navigations: harness.navigations.length,
    },
    {
      execution: 'server-render',
      attribution: 'preparation',
      scope: 'module',
      preparationRequest: 'readiness',
      declaredIndex: 0,
      executionIndex: 0,
      status: 'paused-server',
      navigations: 0,
    },
  )
  // Cleanup: the run goes on to its end
  await harness.run.continue('server', snapshot.pause)
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await prepared
})

// Value: protects=the chat's keyboard at a preparation pause; fails_when=no causal window opens before Codebook's own readiness request, so its module-evaluation pause is recorded as the learner's and the reader hands the keyboard to the paused source; no_claim=the editor's focus call
test("a preparation pause in the readiness request is recorded as Codebook's own, so the chat keeps the keyboard", async (context) => {
  // Arrange
  codebookStopLedger.reset()
  const { harness } = await heldReadiness(context)
  // Act
  evaluateModule(harness)
  await publishedPause(harness)
  // Assert
  // The stand-in server's debug session is named `server-session`.
  assert.equal(codebookStopLedger.isCodebookCausedStop('server-session'), true)
})

// Value: protects=R11 (capture without a browser): a pause in the readiness request has no page to draw, so it publishes "application not yet available" (status absent: no image is owed) and never an image; fails_when=the capture is attempted without a page and fails the pause, an image of a later frame is borrowed, or the missing image is reported as a failed capture; no_claim=the replay of the saved pause
test('a preparation pause in the readiness request publishes without an image and says the application is not yet available', async (context) => {
  // Arrange
  const { harness } = await heldReadiness(context)
  // Act
  evaluateModule(harness)
  await publishedPause(harness)
  // Assert
  assert.deepEqual(
    { ...harness.run.view().captures['paused-server'] },
    {
      status: 'absent',
      error: STOP_IMAGE_APPLICATION_NOT_YET_AVAILABLE_TEXT,
    },
  )
  assert.equal(journalTypes(harness).includes('capture.received'), false)
})

// Value: protects=AC 1 (sign-in): behind sign-in Codebook's own request is redirected, so the module is first evaluated by the saved-session warm load, which pauses with the held navigation; fails_when=the warm load runs before the provisional breakpoint exists, or the warm-up page is bounded by the navigation's own timer; no_claim=the learner's sign-in
test('a module-scope server stop pauses in the saved-session warm load, labelled warm-load', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, {
    ...SAVED_SESSION,
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      signInPaths: ['/login'],
    },
  })
  const prepared = harness.run.prepare()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the warm-up navigation started',
  )
  // Act
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    [
      snapshot.attribution,
      snapshot.preparationRequest,
      snapshot.scope,
      harness.heldNavigationCount(),
      harness.run.view().snapshotCaptures?.[snapshot.id]?.status,
    ],
    ['preparation', 'warm-load', 'module', 1, 'absent'],
  )
  // Cleanup
  await harness.run.continue('server', snapshot.pause)
  harness.answerNavigation()
  await waitUntil(
    () => harness.navigations.length >= 2,
    'the entry navigation started',
  )
  harness.answerNavigation()
  await prepared
})

// Value: protects=AC 1 (sign-in, slow compile): while the server has not answered the warm-up load (Next still compiles the route), the old document already reads complete, but the warm load keeps waiting for the answer and the preparation window stays open, so the module's later first evaluation still pauses there; fails_when=the warm load judges the old document as settled, closes the window and the evaluation runs without a breakpoint; no_claim=Next's real compile time
test('the warm load waits for the server to answer before it judges the page, so a slow compile still pauses in the window', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, {
    ...SAVED_SESSION,
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      signInPaths: ['/login'],
    },
  })
  const prepared = harness.run.prepare()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the warm-up navigation started',
  )
  // Act: the compile outlasts the page's quiet window while the answer is held
  await new Promise((resolve) => setTimeout(resolve, 1_500))
  const closedWhileCompiling = journalTypes(harness).includes(
    'preparation.window-closed',
  )
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    [
      closedWhileCompiling,
      snapshot.preparationRequest,
      harness.navigations.length,
    ],
    [false, 'warm-load', 1],
  )
  // Cleanup
  await harness.run.continue('server', snapshot.pause)
  harness.answerNavigation()
  await waitUntil(
    () => harness.navigations.length >= 2,
    'the entry navigation started',
  )
  harness.answerNavigation()
  await prepared
})

// Value: protects=R2 (warm load): the editor sends the provisional breakpoint to the page's session too, so the warm-up page can pause at it; that pause is nobody's stop, so it is resumed and journaled and the window goes on to pause the server; fails_when=the page pause is taken for a stop, fails the run or is left paused; no_claim=a real page loading the module
test('a warm-up page pause at a provisional breakpoint is resumed and journaled, and the server still pauses in the window', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, {
    ...SAVED_SESSION,
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      signInPaths: ['/login'],
    },
  })
  const prepared = harness.run.prepare()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the warm-up navigation started',
  )
  const pageIds = harness.acknowledgeOwnedBreakpointsInPage()
  // Act
  harness.emitStopped({ hitBreakpointIds: pageIds })
  await waitUntil(
    () => journalTypes(harness).includes('breakpoint.preparation-hit-resumed'),
    'the page pause resumed',
  )
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    [harness.run.view().failures.length, snapshot.preparationRequest],
    [0, 'warm-load'],
  )
  // Cleanup
  await harness.run.continue('server', snapshot.pause)
  harness.answerNavigation()
  await waitUntil(
    () => harness.navigations.length >= 2,
    'the entry navigation started',
  )
  harness.answerNavigation()
  await prepared
})

// Value: protects=the page keeps pausing at a provisional breakpoint in its copies of server components after the window retired that breakpoint, and such a pause is resumed as the window's own hit instead of ending the run before the entry load; fails_when=the late page pause, whose breakpoint id the retirement cleared, ends the run with "Unexpected or additional browser stop invalidated the declared operation"; why_new=only a page pause while the provisional breakpoint was still registered was tested; seam=the harness sends the page's acknowledgement of the provisional breakpoint and a page stopped naming its id after the window closed; no_claim=React's real browser copies and js-debug's binding order
test('a warm-up page pause at a provisional breakpoint the window already retired is resumed and journaled, and the stop still pauses at the entry load', async (context) => {
  // Arrange: the page acknowledged the provisional breakpoint, and the warm load ends without a server pause, so the window retires it.
  const harness = await entryRenderHarness(context, {
    ...SAVED_SESSION,
    operations: {
      operations: [],
      stopOperations: [0],
      stopParticipants: ['server'],
      signInPaths: ['/login'],
    },
  })
  const prepared = harness.run.prepare()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the warm-up navigation started',
  )
  const pageIds = harness.acknowledgeOwnedBreakpointsInPage()
  harness.answerNavigation()
  await waitUntil(
    () => journalTypes(harness).includes('preparation.window-closed'),
    'the window closed and retired its provisional breakpoint',
  )
  // Act: the page pauses once more at the retired provisional breakpoint
  harness.emitStopped({ hitBreakpointIds: pageIds })
  await waitUntil(
    () =>
      journalTypes(harness).includes('breakpoint.preparation-hit-resumed') ||
      harness.run.view().failures.length > 0,
    'the late page pause resumed or the run failed',
  )
  // Assert
  assert.deepEqual([...harness.run.view().failures], [])
  // Act: the entry load reaches the stop
  await waitUntil(
    () => harness.navigations.length >= 2,
    'the entry navigation started',
  )
  harness.server!.hit({ route: '/reception' })
  const entryPause = await publishedPause(harness)
  // Assert
  assert.equal(entryPause.attribution, 'entry-load')
  // Cleanup
  await harness.run.continue('server', entryPause.pause)
  harness.answerNavigation()
  harness.setDocumentReadyState('complete')
  await prepared
})

// Value: protects=AC 3 (a provisional hit inside a function): a call of the stop's function during Codebook's own request is resumed at once and journaled, nothing is published, and the stop pauses at the entry load as before; fails_when=the call is published as the module evaluation, fails the run, or the stop is lost for the entry load; no_claim=a real render
test('a call of the stop function during the readiness request is resumed and journaled, and the stop pauses at the entry load', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  // Act
  harness.server!.hit({ stack: 'call' })
  await waitUntil(
    () => harness.server!.continues.length === 1,
    'the call hit resumed by the run',
  )
  // Assert: nothing was published
  assert.equal(harness.run.view().status, 'preparing')
  assert.equal(harness.run.view().participants.server?.snapshot, undefined)
  assert.equal(
    journalTypes(harness).filter(
      (type) => type === 'breakpoint.preparation-hit-resumed',
    ).length,
    1,
  )
  // Act: the readiness request ends and the entry load reaches the stop
  harness.releaseReadiness()
  await armedEntry(harness)
  harness.server!.hit({ route: '/reception' })
  const entryPause = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    [entryPause.attribution, entryPause.scope, entryPause.preparationRequest],
    ['entry-load', undefined, undefined],
  )
  await harness.run.continue('server', entryPause.pause)
  harness.setDocumentReadyState('complete')
  await prepared
})

// Value: protects=AC 3 (mixed run): a run with a module-scope stop and a function stop pauses at both in execution order, the first in Codebook's own request and the second at the entry load; fails_when=the second stop is lost, reordered or armed twice; no_claim=real Next
test('a mixed run pauses at the module evaluation first and at the entry load second, in execution order', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(
    context,
    {
      operations: {
        operations: [],
        stopOperations: [0, 0],
        stopParticipants: ['server', 'server'],
      },
    },
    [SECOND_STOP],
  )
  // Act
  evaluateModule(harness, { hitBreakpoints: ['owned-breakpoint'] })
  const first = await publishedPause(harness)
  await harness.run.continue('server', first.pause)
  // The entry load runs the function of the module, which the compiled chunk holds.
  harness.server!.resetScriptText('server')
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.server!.hit({
    generated: { line: 0, column: 6 },
    source: { line: 1, column: 7 },
    route: '/reception',
  })
  const second = await waitUntil(
    () => harness.run.view().snapshots[1],
    'the entry pause',
  )
  // Assert
  assert.deepEqual(
    [first, second].map((snapshot) => [
      snapshot.attribution,
      snapshot.declaredIndex,
      snapshot.executionIndex,
    ]),
    [
      ['preparation', 0, 0],
      ['entry-load', 1, 1],
    ],
  )
  await harness.run.continue('server', second.pause)
  harness.setDocumentReadyState('complete')
  await prepared
})

// Value: protects=O2 (after-operation stop): only a stop declared afterOperation 0 gets a provisional breakpoint, so a helper shared with operation 1 is not consumed during Codebook's own request; fails_when=every server stop is registered in the window; no_claim=the later pause of the stop
test('a stop declared after operation 1 gets no provisional breakpoint', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(
    context,
    {
      ...READINESS_HELD,
      operations: {
        operations: [
          {
            kind: 'click',
            title: 'Create Booking',
            selector: 'button[type=submit]',
          },
        ],
        stopOperations: [0, 1],
        stopParticipants: ['server', 'server'],
      },
    },
    undefined,
    [SECOND_STOP],
  )
  // Act
  harness.run.prepare().catch(() => undefined)
  await waitUntil(
    () => journalTypes(harness).includes('preparation.window-opened'),
    'the window opened',
  )
  // Assert
  const opened = harness.run
    .view()
    .events.find((event) => event.type === 'preparation.window-opened')
  assert.deepEqual(opened?.detail, {
    stops: [{ declaredIndex: 0, requestedLine: 1 }],
  })
})

// Value: protects=O2 / AC 3 (after-operation stops keep today's path): a stop declared after operation 1 whose module is evaluated after the operation pauses as an after-operation render with today's labels, never as a module evaluation; fails_when=the evaluation-shaped stack labels it scope module (saved as format 12, named "After operation 1 · Module evaluation") or skips the route read; no_claim=a real client navigation
test('a stop after operation 1 hit with the stack of a module evaluation pauses as an after-operation render without scope module', async (context) => {
  // Arrange
  const harness = await entryRenderHarness(context, {
    realSourceRoot: true,
    operations: {
      operations: [
        {
          kind: 'text',
          title: 'Search',
          selector: 'input[placeholder="Search bookings..."]',
          text: 'de',
        },
      ],
      stopOperations: [1],
      stopParticipants: ['server'],
    },
    documentReadyState: 'complete',
  })
  await harness.run.prepare()
  harness.run.action('op-1', 'repository-operation')
  await waitUntil(() => harness.inputsSeen() === 1, 'the text was typed')
  // Act
  harness.server!.hit({ stack: 'evaluation' })
  const snapshot = await publishedPause(harness)
  // Assert
  assert.deepEqual(
    [snapshot.attribution, snapshot.operationIndex, snapshot.scope],
    ['after-operation', 1, undefined],
  )
})

// Value: protects=R3 (React copies): a hit in React's fabricated copy of the module is never a module evaluation, even with the evaluation's stack; fails_when=E1's false matches reach the learner; no_claim=real React
test('a hit in a React server copy of the module is resumed and journaled, never published as a module evaluation', async (context) => {
  // Arrange
  const { harness } = await heldReadiness(context)
  // Act
  evaluateModule(harness, { unannounced: { reactCopy: 107 } })
  await waitUntil(
    () => harness.server!.continues.length === 1,
    'the copy hit resumed by the run',
  )
  // Assert
  assert.equal(harness.run.view().participants.server?.snapshot, undefined)
  assert.ok(
    journalTypes(harness).includes('breakpoint.preparation-hit-resumed'),
  )
})

// Value: protects=R4 (seal at the pause): a paused script whose map retains other bytes than the declared source resumes the runtime, shows nothing and refuses the stop; fails_when=a value is published before the seal or the server stays paused; no_claim=the wording of a production refusal
test('bytes that differ from the declared source are refused at the pause and the runtime is resumed', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  const settled = prepared.catch((error: unknown) => error)
  const server = harness.server!
  server.setScriptText(
    'server',
    server.instanceText(';AAAA', server.sealedUrl, true),
  )
  // Act
  server.hit({ stack: 'evaluation', generated: { line: 1, column: 0 } })
  await settled
  // Assert
  assert.equal(harness.run.view().status, 'failed')
  assert.equal(harness.run.view().participants.server?.snapshot, undefined)
  assert.equal(server.continues.length, 1)
})

// Value: protects=AC 8 / R5 (hold): a preparation pause held for longer than the 90 s setup budget fails nothing, the run continues and completes after the continue, and the held time is reported so the run resource's preparationDeadlineAt moves with it; fails_when=the setup deadline or a request bound fires while the learner reads, or the reported deadline stays in the past; no_claim=real time (the run's manual clock moves; production bounds stay)
test('a preparation pause held past the 90 s setup budget fails nothing and the run completes after the continue', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Act: the learner reads for 100 s on the run's clock (and 50 ms of wall time pass)
  harness.advance(100_000)
  // gstack-timing-ok: the held time is wall time by contract (it moves the wall-clock preparationDeadlineAt); 50 ms of real hold gives the lower bound the assertion below reads, and a lower bound cannot flake.
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.deepEqual([...harness.run.view().failures], [])
  await harness.run.continue('server', snapshot.pause)
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await prepared
  // Assert
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run completed',
  )
  assert.deepEqual([...harness.run.view().failures], [])
  // The run resource's setup deadline moves by the held wall time, as the runtime's own budget did.
  // gstack-timing-ok: a lower bound of the wall time the test itself held the pause for, which is the reported contract.
  assert.ok((harness.run.view().preparationHeldMs ?? 0) >= 50)
})

// Value: protects=AC 8 (hold): while a preparation pause is held, the debugger refreshes its stack with a `continued` and a `stopped` that resume nothing; the run keeps the pause, still accepts the continue and completes; fails_when=the refreshing `stopped` is taken for a new preparation hit and dropped, so the run fails 20 s later with "Native stack refresh did not confirm the retained pause" and the continue is refused; no_claim=a real js-debug adapter
test('a stack refresh of a held preparation pause keeps the pause and the run completes after the continue', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Act: the debugger refreshes the stack of the held pause without resuming the runtime
  harness.server!.emitContinued()
  harness.server!.stopDap()
  await waitUntil(
    () => journalTypes(harness).includes('dap.pause-refreshed'),
    'the stack refresh confirmed the retained pause',
  )
  const pauseAfterRefresh = harness.run.view().participants.server?.snapshot
  await harness.run.continue('server', pauseAfterRefresh!.pause)
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await prepared
  // Assert
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run completed',
  )
  assert.deepEqual([...harness.run.view().failures], [])
  assert.equal(snapshot.attribution, 'preparation')
})

// Value: protects=AC 8 / R5 (two holds): a second preparation pause that pauses before the first continue is answered keeps the first hold's time, so the setup budget does not run out right after the last continue; fails_when=the second pause overwrites the start of the first hold and only its own time moves the deadline; no_claim=real Next
test('a second preparation pause that pauses before the first continue is answered keeps the first hold in the held time', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(
    context,
    {
      operations: {
        operations: [],
        stopOperations: [0, 0],
        stopParticipants: ['server', 'server'],
      },
    },
    [SECOND_STOP],
  )
  evaluateModule(harness, { hitBreakpoints: ['owned-breakpoint'] })
  const first = await publishedPause(harness)
  // Act: the learner holds the first pause for a while
  // gstack-timing-ok: the held time is wall time by contract; 500 ms of real hold of the first pause (far above the few polling ticks the second pause is held for) gives the lower bound the assertion below reads, and a lower bound cannot flake.
  await new Promise((resolve) => setTimeout(resolve, 500))
  // The first continue is sent, its resume events arrive, its answer is still pending
  const releaseAnswer = harness.server!.holdNextContinueAnswer()
  const firstContinued = harness.run.continue('server', first.pause)
  await waitUntil(
    () => harness.server!.continues.length === 1,
    'the first continue sent',
  )
  // The second stop pauses in the same request before the first answer arrives
  harness.server!.setScriptText(
    'server',
    harness.server!.instanceText(';AAAA,MAAM', harness.server!.sealedUrl),
  )
  harness.server!.hit({
    stack: 'evaluation',
    generated: { line: 1, column: 6 },
    source: { line: 1, column: 7 },
    hitBreakpoints: ['owned-breakpoint-2'],
  })
  await waitUntil(
    () =>
      journalTypes(harness).filter((type) => type === 'source.sealed')
        .length === 2,
    'the second stop sealed while the first answer is pending',
  )
  releaseAnswer()
  await firstContinued
  const second = await waitUntil(
    () => harness.run.view().snapshots[1],
    'the second pause',
  )
  await harness.run.continue('server', second.pause)
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await prepared
  // Assert
  assert.deepEqual([...harness.run.view().failures], [])
  // The first hold's 500 ms still count although the second pause started before its continue was answered.
  // gstack-timing-ok: a lower bound of the wall time the test itself held the first pause for.
  assert.ok((harness.run.view().preparationHeldMs ?? 0) >= 500)
})

// Value: protects=R11 (complete run): a preparation pause owes no image, so a run whose only server stop paused in the readiness request still ends with every owed image held; fails_when=the absent image makes the capture outcome incomplete and the study partial; no_claim=the before and after images of a real page
test('a run whose server stop paused in the readiness request keeps the pause image absent and its capture outcome complete', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Act
  await harness.run.continue('server', snapshot.pause)
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await prepared
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run completed',
  )
  // Assert
  const view = harness.run.view()
  assert.deepEqual(
    [view.snapshotCaptures?.[snapshot.id]?.status, view.captureOutcome],
    ['absent', 'complete'],
  )
})

// Value: protects=AC 4 / DX-10 (not reached after the window): a stop the preparation window covered that never paused names the candidates that remain (the entry route not importing the module, an earlier evaluation, a cache, a render that did not reach it) and no longer blames module scope as such; fails_when=the text still says the stop ran only at module scope while Codebook prepared the page, or states a cause as established; no_claim=which candidate applied
test('a covered stop the page never reaches fails with the module-evaluation candidates, not the module-scope cause', async (context) => {
  // Arrange: the readiness request ends without any evaluation of the stop's module
  const { harness, prepared } = await heldReadiness(context)
  prepared.catch(() => undefined)
  // Act
  harness.releaseReadiness()
  await waitUntil(
    () => harness.navigations.length >= 1,
    'the entry navigation started',
  )
  harness.setDocumentReadyState('complete')
  await waitUntil(
    () => harness.run.view().failures.length > 0,
    'the run failed',
  )
  // Assert
  const failure = harness.run.view().failures[0]!
  assert.match(
    failure,
    /^SERVER_STOP_NOT_REACHED: The page finished without reaching declared stop [^ ]+\. It may have run only while Codebook prepared the page \(a module Next evaluated before the stop could be armed, a call by another module as that one loaded, or a cached result\), the entry route may not import its module, or this render did not reach it\. Check that the entry route imports the module/,
  )
  assert.equal(failure.includes('code at module scope'), false)
})

// Value: protects=native C86-1 (module-scope stop bound before its module runs): a run with a preparation window attaches the server debugger with pauseForSourceMap, so js-debug binds the provisional breakpoint before the module is evaluated; fails_when=the attach leaves js-debug to bind after the script parsed, which a module whose dependencies are loaded already loses (run d1b48df0 never paused); no_claim=js-debug's own pause timing
test('a run with a preparation window attaches the server debugger with pauseForSourceMap', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context)
  prepared.catch(() => undefined)
  // Act
  const launches = harness.serverLaunches.map(
    (config) => config.pauseForSourceMap,
  )
  // Assert
  assert.deepEqual(launches, [true])
})

// Value: protects=the learner's wait for the first compile of a page, which the halt before each script makes many times longer; fails_when=a run whose only stop lies inside a component asks js-debug for those halts; no_claim=the time itself (measured beside the pull request)
test('a run whose stop lies inside a component attaches the server debugger without the halt before each script', async (context) => {
  // Arrange
  const { harness, prepared } = await heldReadiness(context, {
    fixture: {
      source:
        "export function Reception() {\n  const nextTheme = 'dark'\n  return nextTheme\n}\n",
      declaredLine: 2,
      citationEndLine: 4,
    },
  })
  prepared.catch(() => undefined)
  // Act
  const launches = harness.serverLaunches.map(
    (config) => config.pauseForSourceMap,
  )
  // Assert
  assert.deepEqual(launches, [undefined])
})

// Value: protects=the cost of pauseForSourceMap stays with preparation-window runs: a workspace with a Pages folder (no window) attaches its server debugger without it; fails_when=every run with a server stop pauses before each mapped script; no_claim=the run's timing
test('a run without a preparation window attaches the server debugger without pauseForSourceMap', async (context) => {
  // Arrange
  const harness = await pagesServerRun(context)
  const prepared = harness.run.prepare().catch(() => undefined)
  await armedEntry(harness)
  // Act
  const launches = harness.serverLaunches.map(
    (config) => config.pauseForSourceMap,
  )
  // Assert
  assert.deepEqual(launches, [undefined])
  void prepared
})

// Value: protects=O5 (Pages workspaces): a workspace with a Pages folder opens no preparation window, because its router is known only after readiness; fails_when=the window opens and consumes a Pages data function during Codebook's own request; no_claim=App Router entries of such mixed workspaces
test('a workspace with a Pages folder opens no preparation window', async (context) => {
  // Arrange
  const harness = await pagesServerRun(context)
  // Act
  const prepared = harness.run.prepare().catch(() => undefined)
  await armedEntry(harness)
  // Assert
  assert.equal(
    harness.run
      .view()
      .events.some((event) => event.type === 'preparation.window-opened'),
    false,
  )
  void prepared
})

// Value: protects=R8 (uninitialized bindings): a module-level binding the debugger's scope does not list is not shown at all, never as undefined or as a value; fails_when=an entry is invented for a binding the scope omits; no_claim=js-debug's own scope listing
test('a binding the debugger scope omits is not shown as a value at a module evaluation', async (context) => {
  // Arrange
  const { harness } = await heldReadiness(context)
  harness.server!.setScope({ connectionString: 'postgres://localhost/app' })
  // Act
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  const names = JSON.stringify(snapshot.debugger)
  assert.match(names, /connectionString/)
  assert.doesNotMatch(names, /"client"/)
})

// Value: protects=AC 2 and AC 5 (values in the saved replay): at a module evaluation js-debug lists the module's top-level bindings in its Eval scope, which has no Local hint, and those values are saved while the factory closure and the global scope stay out; fails_when=the capture copies only hinted local scopes, so a module evaluation saves no value at all (native C86-2); no_claim=js-debug's translated scope names
test('a module evaluation saves the values of the module scope and leaves the enclosing scopes out', async (context) => {
  // Arrange
  const { harness } = await heldReadiness(context)
  harness.server!.setScope({ connectionString: 'postgres://localhost/app' })
  // Act
  evaluateModule(harness)
  const snapshot = await publishedPause(harness)
  // Assert
  const recorded = snapshot.debugger!
  assert.deepEqual(
    recorded.frames[0]!.scopes.map((scope) => ({
      name: scope.name,
      saved: scope.variables.map((index) => recorded.variables[index]!.name),
      unavailable: scope.unavailable,
    })),
    [
      { name: 'Eval', saved: ['connectionString'], unavailable: undefined },
      {
        name: 'Closure ((rsc)/./src/theme.ts)',
        saved: [],
        unavailable:
          "This scope was not captured; replay keeps only the stopped frame's local values.",
      },
      {
        name: 'Global',
        saved: [],
        unavailable:
          "This scope was not captured; replay keeps only the stopped frame's local values.",
      },
    ],
  )
})
