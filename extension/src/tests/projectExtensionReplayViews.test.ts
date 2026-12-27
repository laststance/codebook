import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { adaptExtensionReplay } from '../utils/adaptExtensionReplay'
import { projectExtensionReplayViews } from '../utils/projectExtensionReplayViews'

import {
  EXTENSION_WORKSPACE_KEY,
  openExtensionStore,
} from './utils/chromeExtensionHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import { writeExtensionHistory } from './utils/sealedExtensionHistory'

before(async () => {
  await realProcessStart(process.pid)
})

/** A sealed history of two stops, each with a pinned frame, presented as the workspace presents it. */
async function presentedTwoStops(
  context: Parameters<typeof openExtensionStore>[0],
) {
  const { store, learningDirectory } = await openExtensionStore(context)
  const written = await writeExtensionHistory(
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    [
      { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
      { at: 110, type: 'frame', kind: 'pin', pauseId: 'p1', salt: 'pin1' },
      { at: 200, type: 'close', pauseId: 'p1' },
      {
        at: 300,
        type: 'open',
        pauseId: 'p2',
        stopIndex: 2,
        context: 'service-worker',
      },
      { at: 310, type: 'frame', kind: 'pin', pauseId: 'p2', salt: 'pin2' },
      { at: 400, type: 'close', pauseId: 'p2' },
    ],
  )
  const replay = adaptExtensionReplay(await store.read(written.studyId))
  return {
    replay,
    firstOpen: written.sequences[0]!,
    secondOpen: written.sequences[3]!,
  }
}

/** The Application view of the first stop, optionally while the selection leaves for the second. */
function applicationOf(
  presented: Awaited<ReturnType<typeof presentedTwoStops>>,
  isLeaving: boolean,
) {
  const { replay, firstOpen, secondOpen } = presented
  return projectExtensionReplayViews({
    replay,
    selected: replay.history.entries.find(
      (entry) => entry.sequence === firstOpen,
    ),
    leavingPosition: isLeaving
      ? replay.model.indexBySequence.get(secondOpen)
      : undefined,
    opening: false,
    shownFrame: { sequence: firstOpen, src: 'data:image/png;base64,AAAA' },
    memo: undefined,
    nextGeneration: () => 1,
    applicationClosed: false,
    timeline: undefined,
  }).views.nodeHistoryApplication
}

// protects=while a seek leaves a stop the pane does not claim the kept image was captured at the next stop; fails_when=the earlier stop's caption stays under its image during the leaving state; no_claim=the pixels
test('while the replay leaves a stop the kept frame reads as loading, without a time or a stop claim', async (context) => {
  // Arrange
  const presented = await presentedTwoStops(context)

  // Act
  const view = applicationOf(presented, true)

  // Assert
  assert.equal(view?.time, 'Recorded extension frame')
  assert.equal(view?.frame?.label, 'Loading the recorded extension frame…')
  assert.equal(view?.frame?.src, 'data:image/png;base64,AAAA')
})

// protects=a settled stop still reads its time and that its frame was captured at the stop; fails_when=the loading wording leaks into a settled moment; no_claim=the pixels
test('a settled stop reads its time and that its frame was captured at the stop', async (context) => {
  // Arrange
  const presented = await presentedTwoStops(context)

  // Act
  const view = applicationOf(presented, false)

  // Assert
  assert.match(view?.time ?? '', /^Recorded extension frame · \d+\.\d+ s$/)
  assert.equal(view?.frame?.label, 'Recorded frame captured at this stop')
})

// protects=the learner of a Chrome extension replay who presses a figure's row, sees it was the wrong one and presses the row they came from; fails_when=the figure still counts from the row being left while the replay is on its way: that row's press sends nothing, and Next asks for the same row again; no_claim=the press itself (studyWorkspaceReplayFigures.test.ts)
test('while an Extension replay goes to its second pause, the figure counts from there, so the first row can be pressed', async (context) => {
  // Arrange
  const { replay, firstOpen, secondOpen } = await presentedTwoStops(context)
  const rowAt = (moment: number) => ({
    stop: moment + 1,
    moment,
    time: '0.10 s',
    place: 'popup.js:2',
    wholePlace: 'onClick · popup.js:2',
    cells: [{ isGap: true as const }],
  })

  // Act
  const { views } = projectExtensionReplayViews({
    replay,
    selected: replay.history.entries.find(
      (entry) => entry.sequence === firstOpen,
    ),
    leavingPosition: replay.model.indexBySequence.get(secondOpen),
    opening: false,
    shownFrame: undefined,
    memo: undefined,
    nextGeneration: () => 1,
    applicationClosed: false,
    timeline: undefined,
    figures: [
      {
        kind: 'trace-table',
        id: 'values',
        title: 'One value at each pause',
        point: 'It stays as it is.',
        columns: [{ label: 'type', fact: 'type' }],
        rows: [rowAt(firstOpen), rowAt(secondOpen)],
      },
    ],
  })

  // Assert
  assert.deepEqual(views.replayFigures?.states, [
    {
      current: [],
      reached: 2,
      now: 'Loading…',
      previous: firstOpen,
      selected: secondOpen,
    },
  ])
})

// protects=the learner of an Extension replay whose result was missing or whose capture is not whole: they read that before the explanation; a click that changed nothing is an answer and waits below the steps; fails_when=one of these states stands where the others do.
test('an Extension replay tells a missing result and an incomplete capture before its explanation, and any observed result below the steps', async (context) => {
  // Arrange
  const { replay, firstOpen } = await presentedTwoStops(context)
  const statusLeads = (
    status: 'complete' | 'partial',
    outcome?: 'changed' | 'unchanged' | 'missing',
  ): boolean => {
    const { views } = projectExtensionReplayViews({
      replay: {
        ...replay,
        model: {
          ...replay.model,
          status,
          result: outcome && {
            type: 'result',
            sequence: 99,
            elapsedMs: 900,
            outcome,
          },
        },
      },
      selected: replay.history.entries.find(
        (entry) => entry.sequence === firstOpen,
      ),
      leavingPosition: undefined,
      opening: false,
      shownFrame: undefined,
      memo: undefined,
      nextGeneration: () => 1,
      applicationClosed: false,
      timeline: undefined,
    })
    return views.nodeHistorySection?.isStatusFirst ?? false
  }

  // Act
  const leads = {
    changed: statusLeads('complete', 'changed'),
    unchanged: statusLeads('complete', 'unchanged'),
    missing: statusLeads('complete', 'missing'),
    withoutResult: statusLeads('complete'),
    partial: statusLeads('partial', 'changed'),
  }

  // Assert
  assert.deepEqual(leads, {
    changed: false,
    unchanged: false,
    missing: true,
    withoutResult: true,
    partial: true,
  })
})

// protects=the strip of a Chrome extension's replay says that nothing is recorded while the debugger still shows a stop's values, or names a frame as a stop; fails_when=a frame inside a pause loses the pause's name, or the end of a pause keeps it; no_claim=the words around the names (describeReplayMoment.test.ts)
test('an Extension replay names the stop its values belong to, also at a frame inside the pause, and no stop after it', async (context) => {
  // Arrange
  const { store, learningDirectory } = await openExtensionStore(context)
  const written = await writeExtensionHistory(
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    [
      { at: 50, type: 'frame', kind: 'stream', salt: 'before' },
      { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
      {
        at: 110,
        type: 'capture',
        pauseId: 'p1',
        stopIndex: 1,
        context: 'page',
      },
      { at: 150, type: 'frame', kind: 'stream', salt: 'inside' },
      { at: 200, type: 'close', pauseId: 'p1' },
      { at: 300, type: 'result' },
    ],
  )
  const replay = adaptExtensionReplay(await store.read(written.studyId))

  // Act
  const places = replay.model.events.map(
    ({ sequence }) =>
      projectExtensionReplayViews({
        replay,
        selected: replay.history.entries.find(
          (entry) => entry.sequence === sequence,
        ),
        leavingPosition: undefined,
        opening: false,
        shownFrame: undefined,
        memo: undefined,
        nextGeneration: () => 1,
        applicationClosed: false,
        timeline: undefined,
      }).views.nodeHistorySection?.moment,
  )

  // Assert
  const stop = { kind: 'state', name: 'page stop 1 of 2' }
  assert.deepEqual(places, [
    { kind: 'event', name: 'recorded frame' },
    stop,
    stop,
    { kind: 'missing', name: 'this moment' },
    { kind: 'event', name: 'recorded result' },
  ])
})

// protects=the strip of a Chrome extension's replay says that a state is recorded while the summary beside it says that its source is unavailable; fails_when=a stop with values alone, or a frame inside its pause, is named as a recorded one; no_claim=how a source comes to differ, and the words around the names (describeReplayMoment.test.ts)
test('an Extension replay’s stop whose source was not proven is no recorded state for the strip either', async (context) => {
  // Arrange: the source of the first stop is another one by the time it was captured, the second one's is proven.
  const { store, learningDirectory } = await openExtensionStore(context)
  const written = await writeExtensionHistory(
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    [
      { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
      {
        at: 110,
        type: 'capture',
        pauseId: 'p1',
        stopIndex: 1,
        context: 'page',
        staleSource: true,
      },
      { at: 150, type: 'frame', kind: 'stream', salt: 'inside' },
      { at: 200, type: 'close', pauseId: 'p1' },
      {
        at: 300,
        type: 'open',
        pauseId: 'p2',
        stopIndex: 2,
        context: 'service-worker',
      },
      {
        at: 310,
        type: 'capture',
        pauseId: 'p2',
        stopIndex: 2,
        context: 'service-worker',
      },
      { at: 400, type: 'close', pauseId: 'p2' },
    ],
  )
  const replay = adaptExtensionReplay(await store.read(written.studyId))

  // Act
  const seen = [100, 150, 300].map((timeMs) => {
    const { sequence } = replay.model.events.find(
      (event) => event.timeMs === timeMs,
    )!
    const section = projectExtensionReplayViews({
      replay,
      selected: replay.history.entries.find(
        (entry) => entry.sequence === sequence,
      ),
      leavingPosition: undefined,
      opening: false,
      shownFrame: undefined,
      memo: undefined,
      nextGeneration: () => 1,
      applicationClosed: false,
      timeline: undefined,
    }).views.nodeHistorySection
    return { moment: section?.moment, unverified: section?.unverified }
  })

  // Assert
  assert.deepEqual(seen, [
    {
      moment: { kind: 'missing', name: 'page stop 1 of 2' },
      unverified: 'Recorded source unavailable for this stop.',
    },
    {
      moment: { kind: 'missing', name: 'page stop 1 of 2' },
      unverified: 'Recorded source unavailable for this stop.',
    },
    {
      moment: { kind: 'state', name: 'service worker stop 2 of 2' },
      unverified: undefined,
    },
  ])
})
