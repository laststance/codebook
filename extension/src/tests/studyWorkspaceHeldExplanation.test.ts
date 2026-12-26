import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  runScriptHistory,
  scriptMaterialCiting,
} from './utils/nodeScriptHistoryFixture'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import {
  openServerReplay,
  repositoryOf,
  selectEvent,
} from './utils/serverWorkspaceHarness'
import {
  explainFirstStop,
  lastView,
  saveTwoStopNodeHistory,
} from './utils/twoStopNodeHistory'

before(async () => {
  await realProcessStart(process.pid)
})

type Harness = Awaited<ReturnType<typeof workspaceHarness>>

/** A question about one value of a stop. */
const betOn = (fact: string, stop: number, guesses: string[]) => ({
  id: 'guess',
  kind: 'place-your-bets',
  title: 'What the second pass finds',
  point: 'The first pass kept it.',
  question: 'Which value does the second pass find?',
  stop,
  fact,
  guesses,
})
/** Adds a question to the saved explanation of a history. */
const askAlso = async (
  harness: Harness,
  studyId: string,
  explainers: Record<string, unknown>[],
) => {
  const material =
    await harness.service.nodeHistoryStore!.readLearningMaterial(studyId)
  assert.ok(material)
  return harness.service.explainNodeHistory({
    studyId,
    expectedRevision: material.revision,
    content: material.content,
    explainers,
  })
}
/** Presses the summary's control for the explanation, or guesses the last answer, which sends the same. */
const showExplanation = async (harness: Harness): Promise<void> => {
  harness.receiveContext({
    type: 'action',
    revision: lastView(harness)!.revision,
    action: 'show-explanation',
  })
  await waitUntil(
    () => lastView(harness)?.explanationHeld === undefined,
    'the explanation opens',
    READER_RESULT_BOUND_MS,
  )
}

// Value: protects=the learner who asked to guess first: neither the playhead nor the summary tells the answer when the replay opens, each time it opens; fails_when=the replay opens at the stop that holds the answer, or at the saved place behind it, the explanation stands open, or an opened one closes while they read; why_new=Cycle 0213, seen natively in Cursor: the replay opened at the stop with the answer in Run and Debug; seam=the editor's API is the reader harness; no_claim=drawing (Reader DOM)
test('a replay that asks opens before its answer with the explanation held back, also when the learner had left it behind the answer', async () => {
  // Arrange: both passes hold the value that the question asks of the second one.
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const { studyId } = history
    await explainFirstStop(harness, history)
    await openServerReplay(harness, studyId)
    await selectEvent(harness, studyId, 4)
    const unasked = lastView(harness)!
    await askAlso(harness, studyId, [
      betOn('nextTheme', 4, ['light', 'system']),
    ])

    // Act
    await openServerReplay(harness, studyId)
    const opened = lastView(harness)!
    await showExplanation(harness)
    await selectEvent(harness, studyId, 4)
    const shown = lastView(harness)!
    await openServerReplay(harness, studyId)
    const again = lastView(harness)!

    // Assert: a replay without a question opens at its first stop and its message has no word about this.
    assert.equal('explanationHeld' in unasked, false)
    assert.equal(opened.nodeHistoryPosition?.sequence, 1)
    assert.equal(opened.nodeHistorySection?.position, 'Output · 0.10 s')
    assert.equal(opened.explanationHeld, true)
    assert.equal('explanationHeld' in shown, false)
    assert.equal(shown.nodeHistoryPosition?.sequence, 4)
    assert.equal(again.nodeHistoryPosition?.sequence, 1)
    assert.equal(again.explanationHeld, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner whose run printed nothing before the stop that is asked about: there is no moment to open at that hides the answer; fails_when=the replay opens at that stop, the source loses its column, or Play has nothing to start from; why_new=Cycle 0213; seam=the editor's API is the reader harness
test('a script replay whose first event holds the answer opens in front of it, and Play goes there', async (context) => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId } = await runScriptHistory(
      context,
      {
        declaredStops: 2,
        hits: [0, 1],
        end: {
          kind: 'exited',
          exitCode: 0,
          stopsReached: [0, 1],
          stopsNeverReached: [],
        },
      },
      repositoryOf(harness),
    )
    const { entries } =
      await repositoryOf(harness).scriptHistories.read(studyId)
    const [first] = entries.filter(({ type }) => type === 'stop')
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: scriptMaterialCiting([
        { type: 'end', sequence: entries.at(-1)!.sequence },
      ]),
      explainers: [betOn('id', first!.sequence, ['1', '2'])],
    })

    // Act
    await openServerReplay(harness, studyId)
    const opened = lastView(harness)!
    const source = harness.reader['nodeSourceSlot']?.text ?? ''
    harness.receiveContext({
      type: 'node-history-playback',
      revision: opened.revision,
      studyId,
      action: 'play',
    })
    await waitUntil(
      () => lastView(harness)?.nodeHistoryPosition?.sequence !== undefined,
      'Play selects the first event',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(opened.nodeHistoryPlayback?.firstSequence, first!.sequence)
    assert.equal(opened.nodeHistoryPosition, undefined)
    assert.equal(opened.nodeHistoryPlayback?.sequence, undefined)
    assert.equal(opened.explanationHeld, true)
    assert.match(source, /Not recorded at this moment/)
    assert.equal(
      lastView(harness)?.nodeHistoryPosition?.sequence,
      first!.sequence,
    )
  } finally {
    await harness.close()
  }
})
