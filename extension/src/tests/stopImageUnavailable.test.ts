import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { imageTimeoutMs } from '../utils/imageTimeoutMs'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  armedServerThenBrowser,
  serverThenBrowserHarness,
} from './utils/entryBrowserStopHarness'
import { armedEntry, entryControl } from './utils/entryRenderHarness'
import {
  hitOnLine,
  PAGES_SERVER_RETURN_LINE,
  pagesServerRun,
  type PagesServerRunOptions,
} from './utils/pagesServerRunHarness'
import { retainStoppedRun } from './utils/retainStoppedRun'

const OPERATION_ACTION = 'repository-operation'
/** The screenshot a Pages server stop's pause takes: after the image before the entry request. */
const SERVER_STOP_SCREENSHOT = 1
const UNAVAILABLE_SENTENCE =
  'The paused page drew no image of this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.'
const SERVER_UNAVAILABLE_SENTENCE =
  'The page drew no image while the server was paused at this stop within 3 s; the stop keeps its source and values, and the run goes on and ends partial.'
const NOT_DRAWN_SENTENCE =
  'The browser had not drawn the requested page yet: the server paused at this stop before the page had anything to draw. The stop keeps its source and values, and no image is taken or borrowed from another moment.'
const ENABLED_STOP = [
  { path: 'enabled', mode: 'value', required: true },
] as const
const showMore: RepositoryOperation = {
  kind: 'click',
  title: 'Show more',
  selector: '#more',
}
const pending: RepositoryOperation = {
  kind: 'click',
  title: 'Pending',
  selector: '#pending',
}

/** Copies a value out of the run module's realm, whose objects a strict deep comparison would not take for this realm's. */
function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

// protects=native C79-2: a stop whose paused page answers no screenshot within the 3 s bound keeps its source and values, its image reads failed with the unavailable sentence, the run continues to its result and ends partial; fails_when=the timed-out screenshot fails the run (the old "CDP Page.captureScreenshot timed out" failure), or the stop is lost, or the run reads demonstrated; no_claim=a real Chrome paused mid-frame (the stand-in page leaves screenshot 2, the stop's, unanswered until the client's bound)
test('a stop whose paused page draws no image in time keeps its values and the run reaches its result, partial', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    timedOutScreenshots: [2],
    operations: { operations: [showMore], stopOperations: [1] },
  })
  const { run } = harness
  await run.prepare()
  // Act
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the Show more click',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(plain(view.captures['paused-browser']), {
    status: 'failed',
    error: UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.snapshotCaptures?.[stop.id]?.status, 'failed')
  assert.equal(view.captures.before?.status, 'captured')
  assert.equal(view.captures.after?.status, 'captured')
  assert.equal(view.captureOutcome, 'incomplete')
  assert.equal(view.finalOutcome, 'partial')
  assert.equal(view.operations?.[0]?.state, 'done')
  assert.deepEqual(
    view.events
      .filter((event) => event.type === 'capture.unavailable')
      .map((event) => Reflect.get(Object(event.detail), 'phase')),
    ['paused-browser'],
  )
})

// protects=native C79-2: in a run of two stops, the second stop's image timing out (the stop that pauses right after the first stop's continue) leaves the first stop's image captured, keeps the second stop, and the run still completes partial; fails_when=the second stop's timeout ends the run, or the first stop's captured image is lost; no_claim=a real Chrome (the stand-in page leaves screenshot 3, the second stop's, unanswered)
test('a later stop whose image times out keeps the earlier captured stop image and the run completes partial', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(
    context,
    undefined,
    [{ line: 1, column: 7, inspections: [...ENABLED_STOP] }],
    {
      timedOutScreenshots: [3],
      operations: { operations: [showMore, pending], stopOperations: [1, 2] },
    },
  )
  const { run } = harness
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const firstStop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of operation 1',
  )
  await run.continue('browser', firstStop.pause)
  await waitUntil(() => run.view().operations?.[0]?.state === 'done', 'op 1')
  // Act
  run.action('op-2', OPERATION_ACTION)
  const secondStop = await waitUntil(() => {
    const snapshot = run.view().participants.browser.snapshot
    return snapshot && snapshot.id !== firstStop.id ? snapshot : undefined
  }, 'the stop of operation 2')
  await run.continue('browser', secondStop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.snapshotCaptures?.[firstStop.id]?.status, 'captured')
  assert.equal(view.snapshotCaptures?.[secondStop.id]?.status, 'failed')
  assert.equal(view.finalOutcome, 'partial')
})

// protects=the learner's answer when the page is too slow for its last picture: the result conditions were read and held; fails_when=the run ends as failed, or completes without saying that the picture of its result is missing; no_claim=which phases a real page leaves unanswered
test('a run whose page answers the picture of the result too late completes with its verified result, partial, and says which moment is not recorded', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    timedOutScreenshots: [3],
    operations: { operations: [showMore], stopOperations: [1] },
  })
  const { run } = harness
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the Show more click',
  )
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.operation?.afterVerified, true)
  assert.equal(view.captures.after?.status, 'failed')
  assert.deepEqual(plain(view.unmetDeclarations), [
    'The page drew no picture after the last operation within 10 s, so that moment is not recorded; Codebook read the result conditions from the page, not from a picture, and the outcome is at most partial.',
  ])
  assert.equal(view.snapshotCaptures?.[stop.id]?.status, 'captured')
  assert.equal(view.finalOutcome, 'partial')
})

// Protects from: a chat, a replay and a saved study that say that the result conditions held, beside the sentence that they did not, because the last picture came late too.
test('a run whose declared result was not seen and whose last picture came late says nowhere that the result held', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    timedOutScreenshots: [3],
    operations: { operations: [showMore], stopOperations: [1] },
  })
  const { run } = harness
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the Show more click',
  )
  harness.failAfterWith({ conditionIndex: 0, reason: 'selector-missing' })
  // Act
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the end')
  await run.stop()
  // Assert
  const view = run.view()
  const [notSeen, noPicture] = view.unmetDeclarations ?? []
  assert.match(notSeen ?? '', /the declared result was not seen/)
  assert.equal(
    noPicture,
    'The page drew no picture after the last operation within 10 s, so that moment is not recorded; Codebook read the result conditions from the page, not from a picture, and the outcome is at most partial.',
  )
  assert.equal(view.captures.after?.error, noPicture)
  assert.equal(view.finalOutcome, 'not-demonstrated')
})

// protects=the run of a learner whose editor window is minimized or whose computer is busy: the picture is taken, only the Application pane did not show it; fails_when=an unpainted pane ends the run, or the picture counts as shown; seam=fake
test('a run whose Application pane paints no picture in time goes on to its result and counts none of them as shown', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    unpaintedPhases: ['before', 'paused-browser', 'after'],
    operations: { operations: [showMore], stopOperations: [1] },
  })
  const { run } = harness
  // Act
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the Show more click',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  const notShown =
    "The page's picture of this moment was taken, but the Application pane showed none within 3 s, so Codebook does not count it as shown; the outcome of the run is at most partial. Keep the editor window and the Application pane visible."
  assert.deepEqual(plain(view.unmetDeclarations), [notShown, notShown])
  assert.equal(view.snapshotCaptures?.[stop.id]?.status, 'failed')
  assert.equal(view.finalOutcome, 'partial')
})

// protects=the learner's question on a busy computer: the first picture of a page took longer than its limit and the whole run ended before the first operation (Solid's todos, 2026-12-26); fails_when=a late first picture fails the preparation, or the run claims to be complete; seam=fake
test('a run whose page answers its first picture too late still sends its operation, pauses and reaches its result, partial', async (context) => {
  // Arrange
  const harness = await configuredRuntimeHarness(context, undefined, [], {
    timedOutScreenshots: [1],
    operations: { operations: [showMore], stopOperations: [1] },
  })
  const { run } = harness
  // Act
  await run.prepare()
  run.action('op-1', OPERATION_ACTION)
  const stop = await waitUntil(
    () => run.view().participants.browser.snapshot,
    'the stop of the Show more click',
  )
  await run.continue('browser', stop.pause)
  await waitUntil(() => run.view().status === 'completed', 'the result')
  await run.stop()
  // Assert
  const view = run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.equal(view.captures.before?.status, 'failed')
  assert.equal(view.captures.after?.status, 'captured')
  assert.deepEqual(plain(view.unmetDeclarations), [
    'The page drew no picture before the first operation within 10 s, so that moment is not recorded; the run goes on, and its outcome is at most partial.',
  ])
  assert.equal(view.finalOutcome, 'partial')
})

// protects=decision D3 (Cycle 0095, C94-L3): a server stop whose page draws no image within the 3 s bound keeps its committed source and values, its image reads failed with the server-stop sentence, and the run goes on instead of ending; fails_when=the timeout ends the run ("CDP Page.captureScreenshot timed out"), the snapshot or its values are lost, or the capture lacks the unavailable sentence; why_changed=this test pinned the old rule that a server stop's image timeout fails the run, which ended 2 of 2 Cursor runs on 2026-11-07; no_claim=a real Next server or Cursor's page (the stand-in page leaves the server stop's screenshot unanswered)
test('a server stop whose page draws no image in time keeps its committed values and the run goes on to its end, partial', async (context) => {
  // Arrange
  const harness = await pagesServerRun(context, {
    timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
  })
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  // Act
  harness.server!.hit(
    hitOnLine(PAGES_SERVER_RETURN_LINE, {
      fixture: 'get-server-side-props-before-await',
    }),
  )
  const stop = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the server stop committed',
  )
  harness.setDocumentReadyState('complete')
  await harness.run.continue('server', stop.pause)
  await prepared
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run went on to its end',
  )
  await harness.run.stop()
  // Assert
  const view = harness.run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.equal(stop.source?.line, PAGES_SERVER_RETURN_LINE)
  assert.equal(stop.values['value:count'], 3)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.snapshotCaptures?.[stop.id]?.status, 'failed')
  assert.equal(view.captureOutcome, 'incomplete')
  assert.equal(view.finalOutcome, 'partial')
  assert.deepEqual(
    view.events
      .filter((event) => event.type === 'capture.unavailable')
      .map((event) => Reflect.get(Object(event.detail), 'phase')),
    ['paused-server'],
  )
})

/** Runs the Pages server stop whose screenshot times out, on a page that answers its paint entries and keeps or replaces its document as `page` says, continues it and stops the run; the same steps as the test above. */
async function serverStopImageTimedOut(
  context: TestContext,
  page: Pick<PagesServerRunOptions, 'pagePaints' | 'paintReadDocument'>,
) {
  const harness = await pagesServerRun(context, {
    timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
    ...page,
  })
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  harness.server!.hit(
    hitOnLine(PAGES_SERVER_RETURN_LINE, {
      fixture: 'get-server-side-props-before-await',
    }),
  )
  const stop = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the server stop committed',
  )
  harness.setDocumentReadyState('complete')
  await harness.run.continue('server', stop.pause)
  await prepared
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run went on to its end',
  )
  await harness.run.stop()
  return { harness, stop, view: harness.run.view() }
}

// protects=Cycle 0170 Task 11 (Cursor runs 84c4ee7d and c890714a): a server stop whose screenshot times out on a page that has drawn nothing yet (its paint entries read []) owes no image, so its capture reads absent with the not-drawn sentence, its snapshot carries pageDrawn false, and the run ends complete and demonstrated; fails_when=the capture reads failed, the snapshot lacks pageDrawn, or the outcome is incomplete or partial; no_claim=Chrome's own frame scheduling (E1 in .gstack/tmp/c170/e1-paint shows the empty list and the timeout together)
test('a server stop that paused before the page drew anything owes no image, and the run ends complete', async (context) => {
  // Arrange and Act
  const { stop, view } = await serverStopImageTimedOut(context, {
    pagePaints: [],
  })
  // Assert
  assert.deepEqual(plain(view.failures), [])
  assert.equal(stop.values['value:count'], 3)
  assert.equal(stop.pageDrawn, false)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'absent',
    error: NOT_DRAWN_SENTENCE,
  })
  assert.equal(view.snapshotCaptures?.[stop.id]?.status, 'absent')
  assert.equal(view.captureOutcome, 'complete')
  assert.equal(view.finalOutcome, 'demonstrated')
  assert.deepEqual(
    view.events
      .filter((event) => event.type === 'capture.unavailable')
      .map((event) => Reflect.get(Object(event.detail), 'reason')),
    ['page-not-drawn'],
  )
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex P1, outside voice): the paint read that excuses a server stop's image is bound to the document the image was requested for: before the stop's screenshot (the first one) the run makes an isolated world named codebook-paint-read in the main frame, and the read asks that world's context with the 1 s bound, so page code cannot answer it and a later document cannot; fails_when=the world is made after the screenshot or not at all, the read goes to the page's own world (contextId undefined), or its bound is not 1 s; no_claim=Chrome's isolated worlds themselves (the stand-in page numbers its worlds from 1)
test('the paint read of a server stop runs in an isolated world made in the main frame before the stop’s screenshot', async (context) => {
  // Arrange and Act
  const { harness } = await serverStopImageTimedOut(context, {
    pagePaints: [],
  })
  // Assert
  assert.deepEqual(plain(harness.isolatedWorlds), [
    {
      frameId: 'main',
      worldName: 'codebook-paint-read',
      contextId: 1,
      screenshotsBefore: 0,
    },
  ])
  assert.deepEqual(plain(harness.paintReads), [
    { contextId: 1, timeoutMs: 1_000 },
  ])
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex P1, outside voice): an empty paint list counts only when it is proven to be about the document the stop's image was requested for: another document committed while the screenshot waited (its world still answering), a world whose document went away, and a world the page refused to make each keep the image failed with the server sentence, no pageDrawn and the run partial; fails_when=any of them reads absent, carries pageDrawn or ends complete, as the read in the page's own world did; no_claim=how often Chrome commits a document during the 3 s wait
for (const paintReadDocument of [
  'new-document',
  'world-lost',
  'world-refused',
] as const)
  test(`a server stop image that timed out stays failed and partial when the paint read's document reads ${paintReadDocument}`, async (context) => {
    // Arrange and Act
    const { stop, view } = await serverStopImageTimedOut(context, {
      pagePaints: [],
      paintReadDocument,
    })
    // Assert
    assert.deepEqual(plain(view.failures), [])
    assert.equal(stop.pageDrawn, undefined)
    assert.deepEqual(plain(view.captures['paused-server']), {
      status: 'failed',
      error: SERVER_UNAVAILABLE_SENTENCE,
    })
    assert.equal(view.captureOutcome, 'incomplete')
    assert.equal(view.finalOutcome, 'partial')
  })

// Value: protects=Cycle 0170 /gstack-ship pass 2 (Codex structured P1): the paint read counts only for the main frame's document when the server paused, noted at the pause's first receipt before the inspection; a document that commits after the pause and before the run's first read of the main frame (its response headers were in transit) is another page, so the run makes no paint read, the image stays failed with the server sentence, no pageDrawn, and the run ends partial; fails_when=the first read of the main frame is taken as the stop's document (both later reads then name the new document, and the image reads absent and the run demonstrated, as in pass 1); no_claim=how often Chrome commits a document during the inspection
test('a server stop image that timed out stays failed and partial when a document commits between the pause and the first read of the main frame', async (context) => {
  // Arrange and Act
  const { harness, stop, view } = await serverStopImageTimedOut(context, {
    pagePaints: [],
    paintReadDocument: 'committed-before-first-read',
  })
  // Assert
  assert.deepEqual(plain(harness.paintReads), [])
  assert.equal(stop.pageDrawn, undefined)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.captureOutcome, 'incomplete')
  assert.equal(view.finalOutcome, 'partial')
})

/** The hit of the Pages entry stop on its return line, before the page's own await. */
const PAGES_SERVER_HIT = hitOnLine(PAGES_SERVER_RETURN_LINE, {
  fixture: 'get-server-side-props-before-await',
})

/**
 * Runs the entry load's Pages server stop, whose screenshot times out on a page that has drawn nothing yet, with the page's commit reported late as `lateCommitReport` says; `pause` sends the pause's receipts and whatever comes between them. Then every report still held reaches the run, the stop is continued and the run stopped.
 * @param context - The test.
 * @param lateCommitReport - What of the entry document's commit reaches the run late.
 * @param pause - Sends the pause and whatever reaches the run around it.
 * @returns The harness, the stop's committed snapshot and the run's view at its end.
 * @example await entryStopWithLateCommit(context, 'event', (harness) => harness.server!.hit(PAGES_SERVER_HIT))
 */
async function entryStopWithLateCommit(
  context: TestContext,
  lateCommitReport: 'event' | 'answer-and-event',
  pause: (harness: Awaited<ReturnType<typeof pagesServerRun>>) => void,
) {
  const harness = await pagesServerRun(context, {
    timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
    pagePaints: [],
    lateCommitReport,
  })
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  pause(harness)
  const stop = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the server stop committed',
  )
  // Whatever report is still held reaches the run now, so the entry load can end.
  harness.reportLateCommit()
  harness.setDocumentReadyState('complete')
  await harness.run.continue('server', stop.pause)
  await prepared
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run went on to its end',
  )
  await harness.run.stop()
  return { harness, stop, view: harness.run.view() }
}

// Value: protects=Cycle 0170 /gstack-ship pass 3, native regression (Cursor N1 on codebook-79d65224.vsix, run d79bd917: Page.navigate answered at 22,055 ms, the server paused at 22,069 ms, Page.frameNavigated reached the run only after that): in the entry load a pause the run receives before the commit event is bound to the document the entry navigation's answer names, so a page that drew nothing reads absent with pageDrawn false and the run ends demonstrated; fails_when=the pause takes only the commit event's document (none yet), so no world is made, no paint read is sent, the image stays failed and the run partial, as on that build; no_claim=when Cursor's page channel delivers the commit event (the stand-in page holds it until the test reports it)
test('an entry stop that pauses after the navigation answered and before its commit event reached the run owes no image when the page drew nothing', async (context) => {
  // Arrange and Act: the navigation is answered, the server pauses, then the commit event arrives
  const { harness, stop, view } = await entryStopWithLateCommit(
    context,
    'event',
    (harness) => {
      harness.server!.hit(PAGES_SERVER_HIT)
      harness.reportLateCommit()
    },
  )
  // Assert
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(plain(harness.paintReads), [
    { contextId: 1, timeoutMs: 1_000 },
  ])
  assert.equal(stop.pageDrawn, false)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'absent',
    error: NOT_DRAWN_SENTENCE,
  })
  assert.equal(view.captureOutcome, 'complete')
  assert.equal(view.finalOutcome, 'demonstrated')
})

// Value: protects=Cycle 0170 /gstack-ship pass 3 (Codex structured and specialist testing findings): the entry document's own commit event that reaches the run between the pause's two receipts, in either order, leaves the pause bound to its first receipt, which came before any commit, so the entry navigation's document holds, every later read names it, and the image reads absent; fails_when=the earlier receipt's empty document keeps the image failed (no document before the commit event), or the receipt order is lost; no_claim=which channel Chrome or a proxy delivers first
for (const firstReceipt of ['inspector', 'adapter'] as const)
  test(`an entry stop whose own document's commit event arrives after the ${firstReceipt}'s receipt of the pause owes no image when the page drew nothing`, async (context) => {
    // Arrange and Act: one receipt of the pause, the entry document's commit event, the other receipt
    const { harness, stop, view } = await entryStopWithLateCommit(
      context,
      'event',
      (harness) => {
        if (firstReceipt === 'inspector')
          harness.server!.pauseCdp(PAGES_SERVER_HIT)
        else harness.server!.stopDap()
        harness.reportLateCommit()
        if (firstReceipt === 'inspector') harness.server!.stopDap()
        else harness.server!.pauseCdp(PAGES_SERVER_HIT)
      },
    )
    // Assert
    assert.deepEqual(plain(view.failures), [])
    assert.deepEqual(plain(harness.paintReads), [
      { contextId: 1, timeoutMs: 1_000 },
    ])
    assert.equal(stop.pageDrawn, false)
    assert.deepEqual(plain(view.captures['paused-server']), {
      status: 'absent',
      error: NOT_DRAWN_SENTENCE,
    })
    assert.equal(view.finalOutcome, 'demonstrated')
  })

// Value: protects=Cycle 0170 /gstack-ship pass 3: in the entry load the pause is bound to the document the entry navigation named, never to one that commits after the pause; another document committing between the pause's two receipts, in either order, makes the frame tree name another loader, so no paint read runs, the image stays failed with the server sentence, no pageDrawn, and the run ends partial; fails_when=the pause takes the document committed after it (the later receipt's, or the one current at the capture), whose empty paint list would excuse the image; no_claim=how often a page commits another document during the entry load
for (const firstReceipt of ['inspector', 'adapter'] as const)
  test(`an entry stop stays failed and partial when another document commits after the ${firstReceipt}'s receipt of the pause`, async (context) => {
    // Arrange and Act: one receipt of the pause, another document's commit, the other receipt
    const { harness, stop, view } = await entryStopWithLateCommit(
      context,
      'event',
      (harness) => {
        if (firstReceipt === 'inspector')
          harness.server!.pauseCdp(PAGES_SERVER_HIT)
        else harness.server!.stopDap()
        harness.commitMainFrame('/')
        if (firstReceipt === 'inspector') harness.server!.stopDap()
        else harness.server!.pauseCdp(PAGES_SERVER_HIT)
      },
    )
    // Assert
    assert.deepEqual(plain(view.failures), [])
    assert.deepEqual(plain(harness.paintReads), [])
    assert.equal(stop.pageDrawn, undefined)
    assert.deepEqual(plain(view.captures['paused-server']), {
      status: 'failed',
      error: SERVER_UNAVAILABLE_SENTENCE,
    })
    assert.equal(view.finalOutcome, 'partial')
  })

// Value: protects=Cycle 0170 /gstack-ship pass 3: an entry stop whose navigation answer has not reached the run when the stop's image is requested has no document to bind its paint read to, even though the page committed (its frame tree names the new loader), so no paint read runs, the image stays failed with the server sentence and the run ends partial; fails_when=the run takes the frame tree's document, read after the pause, in place of the navigation's answer; no_claim=how long a proxy can hold that answer
test('an entry stop whose navigation answer has not arrived when its image is requested stays failed and partial', async (context) => {
  // Arrange and Act: the page commits, but neither the answer nor the commit event reaches the run before the stop commits
  const { harness, stop, view } = await entryStopWithLateCommit(
    context,
    'answer-and-event',
    (harness) => harness.server!.hit(PAGES_SERVER_HIT),
  )
  // Assert
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(plain(harness.paintReads), [])
  assert.equal(stop.pageDrawn, undefined)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=Cycle 0170 /gstack-ship pass 3 (Codex structured P2, outside voice): the pause's first receipt is the one the run received first, whatever the wall clock does: with the inspector's pause noted on the entry document, another document committed, then the wall clock stepped back 60 s before the adapter's stopped, the pause stays bound to the entry document, the frame tree names another, and the image stays failed and the run partial; fails_when=the receipts are ordered by wall time (the adapter's then reads earlier, its later document wins, its empty paint list excuses the image, and the run reads demonstrated); no_claim=the pageRequests window under a clock step (its requests carry wall times too)
test("a wall clock that steps back between the pause's two receipts does not bind the stop to a document committed after the pause", async (context) => {
  // Arrange
  const harness = await pagesServerRun(context, {
    timedOutScreenshots: [SERVER_STOP_SCREENSHOT],
    pagePaints: [],
    sharedDate: true,
  })
  const prepared = harness.run.prepare()
  await armedEntry(harness)
  // Act: the inspector's pause, another document, then the adapter's stopped at a wall time 60 s earlier
  harness.server!.pauseCdp(PAGES_SERVER_HIT)
  harness.commitMainFrame('/')
  const wallBeforeStep = Date.now()
  const steppedClock = context.mock.method(
    Date,
    'now',
    () => wallBeforeStep - 60_000,
  )
  harness.server!.stopDap()
  steppedClock.mock.restore()
  const stop = await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the server stop committed',
  )
  harness.setDocumentReadyState('complete')
  await harness.run.continue('server', stop.pause)
  await prepared
  await waitUntil(
    () => harness.run.view().status === 'completed',
    'the run went on to its end',
  )
  await harness.run.stop()
  // Assert
  const view = harness.run.view()
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(plain(harness.paintReads), [])
  assert.equal(stop.pageDrawn, undefined)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=Cycle 0170 /gstack-ship pass 3 (Codex structured P2): a frame tree a debugger's proxy answers as {} names no document, so the stop still asks for its screenshot, its timed-out image stays failed with the server sentence, and the run goes on and ends partial; fails_when=reading the missing tree throws, which failed the capture with a TypeError and ended the run; no_claim=which proxies answer this way
test('a server stop whose frame tree comes back empty still asks for its screenshot, and its timed-out image stays failed and the run partial', async (context) => {
  // Arrange and Act
  const { harness, stop, view } = await serverStopImageTimedOut(context, {
    pagePaints: [],
    paintReadDocument: 'frame-tree-without-frame',
  })
  // Assert
  assert.deepEqual(plain(view.failures), [])
  assert.deepEqual(plain(harness.paintReads), [])
  assert.equal(stop.pageDrawn, undefined)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=Cycle 0170 /gstack-ship pass 2 (outside voice, Codex structured): the paint read runs only in a world whose answer named an integer executionContextId; an answer without one keeps the image failed with the server sentence and the run partial, and no Runtime.evaluate of the paint entries is sent, so none can run in the page's own world; fails_when=any truthy world answer is used (the read is then sent with contextId undefined, the page's world answers [], and the image reads absent, as in pass 1); no_claim=which proxies answer this way
test('a server stop image that timed out stays failed and partial, with no paint read, when the isolated world answers without an integer context id', async (context) => {
  // Arrange and Act
  const { harness, stop, view } = await serverStopImageTimedOut(context, {
    pagePaints: [],
    paintReadDocument: 'world-without-id',
  })
  // Assert
  assert.deepEqual(plain(harness.paintReads), [])
  assert.equal(stop.pageDrawn, undefined)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.captureOutcome, 'incomplete')
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=Cycle 0170 /gstack-ship pass 2 (specialist testing finding): while the page holds a committed document and its next document navigation waits for the paused server's response, Chrome holds the reads that bind the paint read to the pause's document; they run at once, each ends at its own 250 ms bound (PAGE_DOCUMENT_READ_TIMEOUT_MS), and the stop's screenshot is asked for well before the 1 s the paint-read bound took; fails_when=the reads use the 1 s bound or run one after the other, so the screenshot waits 1 s or more; no_claim=Chrome's own scheduling (the stand-in page holds the commands as navigationHoldsRendererCommands describes) and the exact milliseconds under load
test('reads of the main frame that a held navigation holds delay a server stop’s screenshot by their 250 ms bound, not 1 s', async (context) => {
  // Arrange: the page holds a committed document, then its next navigation waits for the server's response and holds the renderer's commands
  const harness = await serverThenBrowserHarness(
    context,
    entryControl(context),
    { holdNavigation: true, navigationHoldsRendererCommands: true },
  )
  const prepared = harness.run.prepare().catch((error: unknown) => error)
  await armedServerThenBrowser(harness)
  harness.commitMainFrame('/dashboard')
  // Act
  harness.server!.hit({ route: '/dashboard' })
  await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published server pause',
  )
  await harness.run.stop()
  await prepared
  // Assert
  const [worldRequest, frameTreeRead] = harness.documentReads
  const screenshotSentAtMs = harness.screenshotsSentAtMs.find(
    (sentAtMs) => sentAtMs >= worldRequest!.sentAtMs,
  )
  assert.deepEqual(
    harness.documentReads.map((read) => [read.method, read.timeoutMs]),
    [
      ['Page.createIsolatedWorld', 250],
      ['Page.getFrameTree', 250],
    ],
  )
  assert.ok(
    frameTreeRead!.sentAtMs - worldRequest!.sentAtMs < 250,
    'both reads were sent at once',
  )
  assert.ok(
    screenshotSentAtMs !== undefined,
    'the stop asked for its screenshot',
  )
  assert.ok(
    screenshotSentAtMs - worldRequest!.sentAtMs < 1_000,
    `the screenshot waited ${screenshotSentAtMs - worldRequest!.sentAtMs} ms`,
  )
})

// Value: protects=Cycle 0170 /gstack-ship pass 2 (specialist testing finding, Codex structured P1): a server stop of the entry render that pauses before the page's first document of the entry commits has no main-frame document noted at its pause, so the run sends no read to bind a paint read (Chrome would hold each one until the commit) and asks for the stop's screenshot at once; fails_when=the run reads the frame tree or makes a world without a document at the pause (pass 1 read the frame tree first and waited its 1 s bound); no_claim=the image of such a stop when it times out (it stays failed: no world, no paint read)
test('a server stop that pauses before the entry document commits sends no document read before its screenshot', async (context) => {
  // Arrange: the page's navigation waits for the server's response, and the page holds its renderer's commands meanwhile
  const harness = await serverThenBrowserHarness(
    context,
    entryControl(context),
    { holdNavigation: true, navigationHoldsRendererCommands: true },
  )
  const prepared = harness.run.prepare().catch((error: unknown) => error)
  await armedServerThenBrowser(harness)
  const screenshotsBeforeHit = harness.screenshotRequests()
  // Act
  harness.server!.hit({ route: '/dashboard' })
  await waitUntil(
    () => harness.run.view().participants.server?.snapshot,
    'the published server pause',
  )
  const screenshotsAtPause = harness.screenshotRequests()
  await harness.run.stop()
  await prepared
  // Assert
  assert.deepEqual(harness.documentReads, [])
  assert.equal(screenshotsAtPause, screenshotsBeforeHit + 1)
})

// protects=Cycle 0170 Task 11: only a page that answers an empty list of paint entries makes a timed-out server stop image absent; a page that painted, or a read that fails, keeps the image failed and the run partial; fails_when=either case reads absent, carries pageDrawn or ends complete; no_claim=a real page
for (const pagePaints of [['first-paint'], 'refused'] as const)
  test(`a server stop image that timed out stays failed and partial when the paint read answers ${JSON.stringify(pagePaints)}`, async (context) => {
    // Arrange and Act
    const { stop, view } = await serverStopImageTimedOut(context, {
      pagePaints,
    })
    // Assert
    assert.deepEqual(plain(view.failures), [])
    assert.equal(stop.pageDrawn, undefined)
    assert.deepEqual(plain(view.captures['paused-server']), {
      status: 'failed',
      error: SERVER_UNAVAILABLE_SENTENCE,
    })
    assert.equal(view.captureOutcome, 'incomplete')
    assert.equal(view.finalOutcome, 'partial')
  })

// Value: protects=Cycle 0170 /gstack-ship pass 1 (specialist testing finding): a paint read the page never answers ends at its own 1 s bound (PAGE_PAINT_READ_TIMEOUT_MS), not the channel's 20 s default, the stop stays failed with the server sentence and no pageDrawn, and the run ends partial; fails_when=the read is sent without its bound or with another one, or the unanswered read reads absent; no_claim=the real channel's timer (the stand-in page fails the read at the bound it was given)
test('a paint read the page never answers ends at its 1 s bound, and the server stop image stays failed and the run partial', async (context) => {
  // Arrange and Act
  const { harness, stop, view } = await serverStopImageTimedOut(context, {
    pagePaints: 'unanswered',
  })
  // Assert
  assert.deepEqual(plain(harness.paintReads), [
    { contextId: 1, timeoutMs: 1_000 },
  ])
  assert.equal(stop.pageDrawn, undefined)
  assert.deepEqual(plain(view.captures['paused-server']), {
    status: 'failed',
    error: SERVER_UNAVAILABLE_SENTENCE,
  })
  assert.equal(view.captureOutcome, 'incomplete')
  assert.equal(view.finalOutcome, 'partial')
})

// Value: protects=Cycle 0170 /gstack-ship pass 1 (Codex P1, outside voice, red team): the help says the observation of a not-drawn server stop carries pageDrawn: false, so the run resource's observations[] and the inspection resource carry it as the snapshot does, and a chat reading either can tell why that stop has no image after a later stop replaced the phase's capture; fails_when=either resource drops the field (pauseLabelOf copied pageRequests only); no_claim=the snapshot resource, which spreads the whole snapshot
test('the run resource and the inspection resource of a not-drawn server stop carry pageDrawn false', async (context) => {
  // Arrange
  const { harness } = await serverStopImageTimedOut(context, {
    pagePaints: [],
  })
  const { service, record } = retainStoppedRun(
    context,
    harness.run,
    harness.run.view().artifactDirectory,
  )
  // Act
  const observation = service.state(record).observations[0]!
  const inspection = await readResource(service, observation.inspectionUri)
  // Assert
  assert.equal(observation.pageDrawn, false)
  assert.ok('text' in inspection)
  assert.equal(JSON.parse(JSON.parse(inspection.text).content).pageDrawn, false)
})

// Protects from: a page on a busy computer losing its first or last picture after 3 s although it would answer, and a paused page that never answers holding the learner for longer than that.
test('a running page has 10 s for the first and the last picture, a page at a stop 3 s', () => {
  assert.deepEqual(
    ['before', 'paused-browser', 'paused-server', 'after'].map(imageTimeoutMs),
    [10_000, 3_000, 3_000, 10_000],
  )
})
