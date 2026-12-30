import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'

import type { ExtensionHistoryEntryOf } from '../chromeExtensionHistorySchemas'
import {
  adaptExtensionReplay,
  type ExtensionReplayPresentation,
} from '../utils/adaptExtensionReplay'
import {
  openingExtensionEvent,
  restoreExtensionPlayhead,
} from '../utils/buildExtensionReplayModel'
import { describeExtensionObservedChange } from '../utils/describeExtensionObservedChange'
import {
  describeExtensionEventRow,
  describeExtensionFrameLabel,
  describeExtensionStepAction,
} from '../utils/describeExtensionReplay'
import { projectExtensionHistoryTimeline } from '../utils/projectExtensionHistoryTimeline'
import { projectExtensionReplayViews } from '../utils/projectExtensionReplayViews'

import {
  EXTENSION_WORKSPACE_KEY,
  openExtensionStore,
} from './utils/chromeExtensionHistoryFixture'
import { realProcessStart } from './utils/realProcessStart'
import {
  writeExtensionHistory,
  type ExtensionScriptStep,
} from './utils/sealedExtensionHistory'

before(async () => {
  await realProcessStart(process.pid)
})

/** Writes a scripted run and reads it back as the workspace presents it. */
async function presented(
  context: TestContext,
  script: readonly ExtensionScriptStep[],
  options: Parameters<typeof writeExtensionHistory>[3] = {},
): Promise<ExtensionReplayPresentation> {
  const { store, learningDirectory } = await openExtensionStore(context)
  const { studyId } = await writeExtensionHistory(
    learningDirectory,
    EXTENSION_WORKSPACE_KEY,
    script,
    options,
  )
  return adaptExtensionReplay(await store.read(studyId))
}

/** The moment shown at a journal sequence. */
function momentAt({ model }: ExtensionReplayPresentation, sequence: number) {
  return model.moments[model.indexBySequence.get(sequence)!]!
}

/** What the Study pane tells of the moment at a journal sequence. */
function sectionAt(replay: ExtensionReplayPresentation, sequence: number) {
  return projectExtensionReplayViews({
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
    timeline: projectExtensionHistoryTimeline(replay.model),
  }).views.nodeHistorySection
}

/** A run in which nothing paused: an operation done, and one that failed. Sequences 1 to 7 in script order. */
const WITHOUT_A_PAUSE: ExtensionScriptStep[] = [
  { at: 100, type: 'frame', kind: 'stream', salt: 'a' },
  {
    at: 1_300,
    type: 'operation',
    index: 1,
    kind: 'contextmenu',
    title: 'Open the menu',
  },
  { at: 1_350, type: 'operation-end', index: 1 },
  { at: 2_000, type: 'frame', kind: 'stream', salt: 'b' },
  { at: 2_500, type: 'operation', index: 2, kind: 'drag', title: 'Move it' },
  { at: 2_600, type: 'operation-end', index: 2, outcome: 'failed' },
  {
    at: 3_000,
    type: 'result',
    observed: {
      outcome: 'unchanged',
      before: { value: '' },
      after: { value: '' },
    },
    facts: {
      stopsMissed: [{ stop: 1, reason: 'not-seen' }],
      valueNotes: ['Operation 1 (Open the menu): the page did not get it.'],
    },
  },
]
const [OPERATION_1, FRAME_B, OPERATION_2, RESULT] = [2, 4, 5, 7]

// Value: protects=a learner opens a run in which nothing paused at the first thing that was done, sees the picture before it with its age, and reads that no source stands beside it; fails_when=the replay opens on a picture, the operation shows a stop or a picture taken after it, or its number counts as a stop; no_claim=the drawing (historyOperationMarksInPage.test.ts)
test('a replay without a pause opens at its first operation, with the picture before it, and says that nothing paused', async (context) => {
  // Arrange
  const replay = await presented(context, WITHOUT_A_PAUSE)

  // Act
  const opening = openingExtensionEvent(replay.model)
  const moment = momentAt(replay, OPERATION_1)
  const section = sectionAt(replay, OPERATION_1)

  // Assert
  assert.equal(opening?.sequence, OPERATION_1)
  assert.equal(moment.stop, undefined)
  assert.equal(
    describeExtensionFrameLabel(moment.frame),
    'Recorded frame from 1.2 s before this operation',
  )
  assert.equal(section?.position, 'Operation 1 · Open the menu · 1.30 s')
  assert.deepEqual(section?.moment, {
    kind: 'event',
    name: 'operation 1 · Open the menu',
  })
  assert.equal(
    section?.notRecorded,
    'Source and debugger not recorded at this moment.',
  )
  assert.equal(
    section?.status,
    'Result unchanged · capture partial · no stop paused',
  )
  assert.equal(section?.previousStop, false)
  assert.equal(section?.nextStop, false)
})

// Value: protects=the timeline shows what was done apart from what was recorded in the debugger; fails_when=an operation counts among the recorded points, whose number is the number of stops, or its mark hides that it failed; no_claim=where a mark stands in pixels (placeOperationMarks.test.ts)
test('operations are marks of their own on the timeline, and the recorded points stay the stops', async (context) => {
  // Arrange
  const replay = await presented(context, WITHOUT_A_PAUSE)

  // Act
  const section = sectionAt(replay, FRAME_B)

  // Assert
  assert.deepEqual(section?.operations, [
    {
      index: 1,
      total: 2,
      kind: 'right click',
      title: 'Open the menu',
      atMs: 1_300,
      state: 'done',
      sequence: OPERATION_1,
    },
    {
      index: 2,
      total: 2,
      kind: 'drag',
      title: 'Move it',
      atMs: 2_500,
      state: 'failed',
      sequence: OPERATION_2,
    },
  ])
  assert.deepEqual(section?.timeline, {
    startMs: 100,
    endMs: 3_000,
    gaps: [{ startMs: 100, endMs: 3_000 }],
    recordedPoints: [],
  })
})

// Value: protects=the learner reads which operation did not go through; fails_when=a failed operation or one that nobody saw end reads like a done one, on the timeline, in the list or in a step's action; no_claim=why it failed
test('an operation that failed, and one that nobody saw end, say so wherever they are named', async (context) => {
  // Arrange
  const failed = await presented(context, WITHOUT_A_PAUSE)
  const cutOff = await presented(context, [
    { at: 10, type: 'operation', index: 1, title: 'Save' },
    {
      at: 900,
      type: 'result',
      observed: {
        outcome: 'unavailable',
        cause: 'The run ended before its result was read.',
      },
    },
  ])

  // Act
  const rows = [
    describeExtensionEventRow(
      momentAt(failed, OPERATION_1).event,
      failed.model,
    ),
    describeExtensionEventRow(
      momentAt(failed, OPERATION_2).event,
      failed.model,
    ),
    describeExtensionEventRow(momentAt(cutOff, 1).event, cutOff.model),
    describeExtensionEventRow(momentAt(cutOff, 2).event, cutOff.model),
  ]

  // Assert
  assert.deepEqual(rows, [
    { heading: 'Operation 1 · Open the menu · 1.30 s', body: 'Right click' },
    {
      heading: 'Operation 2 · Move it · failed · 2.50 s',
      body: 'Drag. Codebook could not carry it out to its end.',
    },
    {
      heading: 'Operation 1 · Save · did not finish · 0.01 s',
      body: 'Click. Its end was not observed.',
    },
    {
      heading: 'Result · unavailable · 0.90 s',
      body: 'The run ended before its result was read.',
    },
  ])
  assert.equal(
    sectionAt(cutOff, 1)?.moment?.name,
    'operation 1 · Save · did not finish',
  )
  assert.equal(
    describeExtensionStepAction(
      momentAt(failed, OPERATION_1).event,
      failed.model,
    ),
    'Go to operation 1 · Open the menu',
  )
})

// Value: protects=the result of a run without a pause says what became of the value, what the page did not get, and why no stop paused; fails_when=the result names its outcome alone, or a sentence of the run is dropped; no_claim=how a run judges them
test('the result shows what was observed before and after, what the page did not get and the stops that were missed', async (context) => {
  // Arrange
  const replay = await presented(context, WITHOUT_A_PAUSE)

  // Act
  const section = sectionAt(replay, RESULT)

  // Assert
  assert.equal(
    section?.observed,
    'Observed before: ""\nObserved after: ""\nThe value did not change.',
  )
  assert.equal(
    section?.valueNotes,
    'Operation 1 (Open the menu): the page did not get it.',
  )
  assert.equal(
    section?.missedStops,
    'Stop 1 (popup.js:2) was not reached: its line was not seen to run.',
  )
  assert.equal(sectionAt(replay, OPERATION_1)?.observed, undefined)
})

// Value: protects=a learner who stands at the mark of a drag that the page did not accept reads there what became of it, and not only at the end of the replay; fails_when=the mark looks simply done, or tells of another operation; seam=a history whose sentences begin as the run writes them; no_claim=how a run judges a gesture
test('the mark of an operation tells what the run said of that operation alone', async (context) => {
  // Arrange
  const operation = (
    index: number,
    at: number,
    title: string,
  ): ExtensionScriptStep[] => [
    { at, type: 'operation', index, kind: 'drag', title },
    { at: at + 50, type: 'operation-end', index },
  ]
  const replay = await presented(context, [
    ...operation(1, 100, 'Move Tea'),
    ...operation(2, 300, 'Undo operation 1 (Move Tea)'),
    ...operation(3, 500, 'Save'),
    {
      at: 900,
      type: 'result',
      observed: {
        outcome: 'unchanged',
        before: { value: 1 },
        after: { value: 1 },
      },
      facts: {
        valueNotes: [
          'Operation 1 (Move Tea): the page did not accept it.',
          'Operation 2 (Undo operation 1 (Move Tea)): a stop stood in drop.',
          'Input 1 of operation 3 (Save) was sent, but its control does not hold what was sent: the app changed it.',
        ],
      },
    },
  ])

  // Act
  const told = [1, 3, 5].map(
    (sequence) => sectionAt(replay, sequence)?.valueNotes,
  )

  // Assert
  assert.deepEqual(told, [
    'Operation 1 (Move Tea): the page did not accept it.',
    'Operation 2 (Undo operation 1 (Move Tea)): a stop stood in drop.',
    'Input 1 of operation 3 (Save) was sent, but its control does not hold what was sent: the app changed it.',
  ])
})

// Value: protects=a value is told for what it is: an empty text, a number and nothing at all are not mixed up, and a hidden or a cut one is not told as whole or as unchanged; fails_when=two hidden values that differ read as unchanged, null reads as missing, or a cut value reads as whole; no_claim=what the run hides (maskExtensionObservedRead)
test('each kind of observed value is told apart, and the comparison is the one that the run made', () => {
  // Arrange
  const result = (
    observed: Pick<
      ExtensionHistoryEntryOf<'result'>,
      'outcome' | 'before' | 'after' | 'cause'
    >,
  ): ExtensionHistoryEntryOf<'result'> => ({
    type: 'result',
    sequence: 1,
    elapsedMs: 10,
    ...observed,
  })
  const told = (observed: Parameters<typeof result>[0]): string[] =>
    describeExtensionObservedChange(result(observed)).split('\n')

  // Act, Assert
  assert.deepEqual(
    told({
      outcome: 'changed',
      before: { value: null },
      after: { value: { open: false, count: 0, tags: ['a'] } },
    }),
    [
      'Observed before: null',
      'Observed after: {"open":false,"count":0,"tags":["a"]}',
      'The value changed.',
    ],
  )
  assert.deepEqual(
    told({
      outcome: 'changed',
      before: { value: '[masked]' },
      after: { value: '[masked]' },
    }),
    [
      'Observed before: a value that Codebook hides',
      'Observed after: a value that Codebook hides',
      'The value changed, in a part that does not show here.',
    ],
  )
  assert.deepEqual(
    told({
      outcome: 'changed',
      before: { value: '[{"id":1', truncated: true },
      after: { value: '[{"id":1', truncated: true },
    }),
    [
      'Observed before: [{"id":1… (only its beginning was recorded)',
      'Observed after: [{"id":1… (only its beginning was recorded)',
      'The value changed, in a part that does not show here.',
    ],
  )
  assert.deepEqual(
    told({
      outcome: 'missing',
      before: { value: 'draft' },
      after: { missing: true },
    }),
    [
      'Observed before: "draft"',
      'Observed after: nothing (the element or the stored key was missing)',
    ],
  )
  assert.deepEqual(
    told({
      outcome: 'unavailable',
      before: { value: 'draft' },
      after: { unavailable: true, cause: 'the popup closed' },
      cause: 'the popup closed',
    }),
    [
      'Observed before: "draft"',
      'Observed after: not readable (the popup closed)',
      'The two were not compared.',
    ],
  )
  assert.deepEqual(
    told({
      outcome: 'unchanged',
      before: { value: '[{"id":1', truncated: true },
      after: { value: 'x'.repeat(400) },
    }),
    [
      'Observed before: [{"id":1… (only its beginning was recorded)',
      `Observed after: "${'x'.repeat(299)}… (only its beginning is shown)`,
      'The value did not change.',
    ],
  )
  // A read that the history does not hold is no value.
  assert.deepEqual(told({ outcome: 'unavailable', before: { value: 1 } }), [
    'Observed before: 1',
    'Observed after: not recorded',
    'The two were not compared.',
  ])
})

// Value: protects=a learner who presses an operation that loaded the page again sees the page as it was before, and the next operation shows no picture of the page that is gone; fails_when=an operation in the new document shows a picture of the old one; no_claim=which document a run names
test('an operation after a reload shows no picture of the page before it', async (context) => {
  // Arrange
  const replay = await presented(
    context,
    [
      {
        at: 10,
        type: 'frame',
        kind: 'stream',
        salt: 'old',
        documentGeneration: 1,
      },
      {
        at: 100,
        type: 'operation',
        index: 1,
        kind: 'reload',
        title: 'Load again',
        documentGeneration: 1,
      },
      { at: 200, type: 'operation-end', index: 1 },
      {
        at: 300,
        type: 'operation',
        index: 2,
        title: 'Save',
        documentGeneration: 2,
      },
      { at: 310, type: 'operation-end', index: 2 },
    ],
    { surface: { kind: 'content-script', path: 'page.html' } },
  )

  // Act
  const reload = momentAt(replay, 2)
  const later = momentAt(replay, 4)

  // Assert
  assert.equal(
    describeExtensionFrameLabel(reload.frame),
    'Recorded frame from 0.1 s before this operation',
  )
  assert.equal(
    describeExtensionFrameLabel(later.frame),
    'No recorded frame at this moment',
  )
})

// Value: protects=a learner at an operation of the old page is not shown the page that came after it; fails_when=a picture of the new document, which was drawn before the operation was written down, stands beside it; no_claim=how often a browser is that quick
test('an operation shows no picture of a page that came after its own', async (context) => {
  // Arrange
  const replay = await presented(
    context,
    [
      {
        at: 100,
        type: 'frame',
        kind: 'stream',
        salt: 'new',
        documentGeneration: 2,
      },
      {
        at: 200,
        type: 'operation',
        index: 1,
        title: 'Save',
        documentGeneration: 1,
      },
      { at: 210, type: 'operation-end', index: 1 },
    ],
    { surface: { kind: 'content-script', path: 'page.html' } },
  )

  // Act
  const moment = momentAt(replay, 2)

  // Assert
  assert.equal(
    describeExtensionFrameLabel(moment.frame),
    'No recorded frame at this moment',
  )
})

// Value: protects=the learner sees the operation first and then the pause it caused, also when both have one time, and a stop that still stood when the next operation was sent goes on to show what was recorded there; fails_when=equal times are ordered against the journal, or an operation hides the values of an open stop; no_claim=which pauses a run tells as over (ownedChromeExtensionRunOperations.test.ts)
test('an operation stands before the pause it causes, and leaves a stop that is still open its source and values', async (context) => {
  // Arrange: the second stop opens while the worker is woken for operation 2.
  const replay = await presented(context, [
    { at: 50, type: 'operation', index: 1, title: 'Save' },
    { at: 50, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
    { at: 51, type: 'capture', pauseId: 'p1', stopIndex: 1, context: 'page' },
    { at: 60, type: 'operation-end', index: 1 },
    { at: 100, type: 'close', pauseId: 'p1' },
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
    { at: 400, type: 'operation', index: 2, title: 'Close' },
    { at: 410, type: 'operation-end', index: 2 },
    { at: 500, type: 'frame', kind: 'stream', salt: 'late' },
    { at: 900, type: 'close', pauseId: 'p2' },
    { at: 1_000, type: 'result' },
  ])
  const [SECOND, LATE_FRAME, SECOND_CLOSE] = [8, 10, 11]

  // Act
  const order = replay.model.events.map(({ type }) => type)
  const shown = [SECOND, LATE_FRAME, SECOND_CLOSE].map((sequence) => {
    const section = sectionAt(replay, sequence)
    return [section?.position, section?.notRecorded]
  })

  // Assert
  assert.deepEqual(order, [
    'operation',
    'pause-open',
    'pause-close',
    'pause-open',
    'operation',
    'frame',
    'pause-close',
    'result',
  ])
  // A run with a pause opens at the pause, as before.
  assert.equal(openingExtensionEvent(replay.model)?.type, 'pause-open')
  assert.deepEqual(shown, [
    [
      'Operation 2 · Close · 0.40 s · at service worker stop 2 · worker.js:2',
      undefined,
    ],
    ['Frame · 0.50 s · at service worker stop 2 · worker.js:2', undefined],
    [
      'Service worker stop 2 continued · 0.90 s',
      'Source and debugger not recorded at this moment.',
    ],
  ])
  assert.deepEqual(projectExtensionHistoryTimeline(replay.model), {
    startMs: 50,
    endMs: 1_000,
    gaps: [
      { startMs: 100, endMs: 300 },
      { startMs: 900, endMs: 1_000 },
    ],
    recordedPoints: [50, 300],
  })
})

// Value: protects=what was recorded at a stop stays readable when the editor closed before anyone went on; fails_when=an operation ends a stop whose end the journal never saw, or the strip names that stop and drops the operation that did not finish; no_claim=the state of an interrupted recording
test('a stop that was open when the recording broke off is shown behind the operation too', async (context) => {
  // Arrange
  const replay = await presented(
    context,
    [
      {
        at: 50,
        type: 'open',
        pauseId: 'p1',
        stopIndex: 2,
        context: 'service-worker',
      },
      {
        at: 60,
        type: 'capture',
        pauseId: 'p1',
        stopIndex: 2,
        context: 'service-worker',
      },
      { at: 400, type: 'operation', index: 1, title: 'Save' },
      { at: 500, type: 'frame', kind: 'stream', salt: 'late' },
    ],
    { seal: false },
  )

  // Act
  const atOperation = sectionAt(replay, 3)

  // Assert
  assert.equal(
    atOperation?.position,
    'Operation 1 · Save · did not finish · 0.40 s · at service worker stop 2 · worker.js:2',
  )
  assert.equal(atOperation?.notRecorded, undefined)
  assert.deepEqual(atOperation?.moment, {
    kind: 'event',
    name: 'operation 1 · Save · did not finish',
  })
})

// Value: protects=a learner comes back to the operation they left at, also when the saved place names its end; fails_when=a saved place inside an operation opens the replay at its beginning; no_claim=how the place is stored (studyWorkspaceExtensionReplay.test.ts)
test('a saved place at an operation, or at its end, opens the replay at that operation', async (context) => {
  // Arrange
  const { model } = await presented(context, WITHOUT_A_PAUSE)

  // Act, Assert
  assert.equal(restoreExtensionPlayhead(model, 5)?.sequence, OPERATION_2)
  assert.equal(restoreExtensionPlayhead(model, 6)?.sequence, OPERATION_2)
})
