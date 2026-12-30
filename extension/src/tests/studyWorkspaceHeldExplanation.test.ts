import assert from 'node:assert/strict'
import { before, test, type TestContext } from 'node:test'

import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import { POPUP_SOURCE_TEXT } from './utils/chromeExtensionHistoryFixture'
import {
  openExtensionReplay,
  selectExtensionEvent,
  writeExtensionHistoryFor,
} from './utils/extensionWorkspaceHarness'
import {
  runScriptHistory,
  scriptMaterialCiting,
} from './utils/nodeScriptHistoryFixture'
import { recordPhpTestRun } from './utils/phpTestHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import {
  openServerReplay,
  repositoryOf,
  selectEvent,
  slotUri,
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

/** Opens a test's replay from the list and gives what Run and Debug was told from then on, which comes a moment after the opening. */
const openFromList = async (harness: Harness, studyId: string) => {
  const shownBefore = harness.historicalDebugPresentations.length
  await harness.reader.savedReplays.open(`node-test:${studyId}`)
  await waitUntil(
    () => harness.historicalDebugPresentations.length > shownBefore,
    'what Run and Debug shows at the opening',
    READER_RESULT_BOUND_MS,
  )
  return harness.historicalDebugPresentations.slice(shownBefore)
}

/** Starts the editor again over the same storage and opens the replay there; gives what the panes were told last. */
const openAfterRestart = async (harness: Harness, studyId: string) => {
  await harness.reader.dispose()
  const reader = harness.createReader()
  await reader.attach(harness.service)
  await openServerReplay({ ...harness, reader }, studyId)
  const view = lastView(harness)!
  return { reader, view }
}

// Value: protects=the learner who asked to guess first: a replay they never moved opens in front of the answer, although Codebook itself had shown it at that stop before the question was asked; fails_when=the replay opens at the stop that holds the answer, or takes Codebook's own earlier opening for a place of the learner, or the explanation stands open; why_new=Cycle 0213, seen natively in Cursor: the replay opened at the stop with the answer in Run and Debug; seam=the editor's API is the reader harness; no_claim=drawing (Reader DOM)
test('a replay that asks opens before its answer, also when Codebook had opened it at that stop before it asked', async () => {
  // Arrange: both passes hold the value that the question asks of the second one.
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const { studyId } = history
    await explainFirstStop(harness, history)
    await openServerReplay(harness, studyId)
    const unasked = lastView(harness)!
    // Codebook 0.2.197 and earlier stored the place they opened a replay at themselves.
    await harness.service.nodeHistoryStore!.saveReaderPosition(studyId, 2)
    await askAlso(harness, studyId, [
      betOn('nextTheme', 4, ['light', 'system']),
    ])

    // Act
    await openServerReplay(harness, studyId)
    const opened = lastView(harness)!
    await showExplanation(harness)
    const shown = lastView(harness)!
    await openServerReplay(harness, studyId)
    const again = lastView(harness)!

    // Assert: a replay without a question opens at its first stop and its message has no word about this.
    assert.equal(unasked.nodeHistoryPosition?.sequence, 2)
    assert.equal('explanationHeld' in unasked, false)
    assert.equal(opened.nodeHistoryPosition?.sequence, 1)
    assert.equal(opened.nodeHistorySection?.position, 'Output · 0.10 s')
    assert.equal(opened.explanationHeld, true)
    assert.equal('explanationHeld' in shown, false)
    assert.equal(again.nodeHistoryPosition?.sequence, 1)
    assert.equal(again.explanationHeld, true)
  } finally {
    await harness.close()
  }
})

// Value: protects=the learner whose chat takes a question away again: a replay they never moved opens at its first stop, as every other one; fails_when=the place in front of the answer, where Codebook had opened it itself, comes back as theirs; why_new=review of 0.2.198; seam=the editor's API is the reader harness
test('a replay nobody moved opens at its first stop once its question is taken away', async () => {
  // Arrange
  const harness = await workspaceHarness()
  let reader: Harness['reader'] | undefined
  try {
    const store = harness.service.nodeHistoryStore!
    const history = await saveTwoStopNodeHistory(store)
    const { studyId } = history
    await explainFirstStop(harness, history)
    await askAlso(harness, studyId, [
      betOn('nextTheme', 4, ['light', 'system']),
    ])
    await openServerReplay(harness, studyId)
    const asked = lastView(harness)!

    // Act
    await askAlso(harness, studyId, [])
    const restarted = await openAfterRestart(harness, studyId)
    reader = restarted.reader

    // Assert
    assert.equal(asked.nodeHistoryPosition?.sequence, 1)
    assert.equal(restarted.view.nodeHistoryPosition?.sequence, 2)
    assert.equal(await store.readReaderPosition(studyId), undefined)
  } finally {
    await reader?.dispose()
    await harness.close()
  }
})

for (const { place, sequence, position } of [
  {
    place: 'at the stop where a replay without a question opens',
    sequence: 2,
    position: 'Stop 1 of 2 · 0.20 s',
  },
  {
    place: 'at a later stop',
    sequence: 4,
    position: 'Stop 2 of 2 · 0.30 s',
  },
])
  // Value: protects=the learner who had moved the replay behind an answer: the place they left comes back after a restart with its source, as in every other replay, while the summary asks again, and its values follow the guess; fails_when=the place is given up because it shows an answer, is taken for Codebook's own opening, or is lost once the chat saves the explanation again, or Run and Debug tells the answer beside the question; why_new=Replay acceptance 4: after an editor restart the saved playhead and its source and debugger context return; seam=the editor's API is the reader harness
  test(`a replay that asks returns after a restart to the place the learner left ${place}, whose values wait for the guess, also when the chat saved again meanwhile`, async () => {
    // Arrange
    const harness = await workspaceHarness()
    let reader: Harness['reader'] | undefined
    try {
      const store = harness.service.nodeHistoryStore!
      const history = await saveTwoStopNodeHistory(store)
      const { studyId } = history
      const asked = [betOn('nextTheme', 4, ['light', 'system'])]
      await explainFirstStop(harness, history)
      await askAlso(harness, studyId, asked)
      await openServerReplay(harness, studyId)
      await selectEvent(harness, studyId, sequence)
      await waitUntil(
        async () => (await store.readReaderPosition(studyId)) === sequence,
        'the learner’s place is stored',
        READER_RESULT_BOUND_MS,
      )

      // Act
      const first = await openAfterRestart(harness, studyId)
      const beforeGuess = harness.historicalDebugPresentations.at(-1)
      await showExplanation(harness)
      await waitUntil(
        () =>
          harness.historicalDebugPresentations.at(-1)?.snapshot !== undefined,
        'the values of the stop',
        READER_RESULT_BOUND_MS,
      )
      const afterGuess = harness.historicalDebugPresentations.at(-1)
      await first.reader.dispose()
      await askAlso(harness, studyId, asked)
      const second = await openAfterRestart(harness, studyId)
      reader = second.reader

      // Assert
      assert.equal(first.view.nodeHistorySection?.position, position)
      assert.equal(first.view.explanationHeld, true)
      assert.equal(beforeGuess?.label, 'Values wait for your guess')
      assert.equal(beforeGuess?.snapshot, undefined)
      assert.equal(afterGuess?.snapshot?.variables[0]?.value, 'dark')
      assert.equal(
        harness.documentTextOf(slotUri(harness)),
        'const nextTheme = "dark";\n',
      )
      assert.equal(second.view.nodeHistorySection?.position, position)
      assert.equal(second.view.explanationHeld, true)
    } finally {
      await reader?.dispose()
      await harness.close()
    }
  })

/** Runs of two kinds that print nothing before their first stop, each with a value of that stop. */
const SILENT_RUNS = {
  'script replay': {
    record: async (harness, context) =>
      (
        await runScriptHistory(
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
      ).studyId,
    entriesOf: async (harness, studyId) =>
      (await repositoryOf(harness).scriptHistories.read(studyId)).entries,
    fact: 'id',
    guesses: ['1', '2'],
    answer: '7',
  },
  'PHP test replay': {
    record: (harness) =>
      recordPhpTestRun(repositoryOf(harness), harness.directory, {
        drive: (run) => {
          run.pauseAt(0)
          run.pauseAt(1)
          run.exit(0)
        },
      }),
    entriesOf: async (harness, studyId) =>
      (await repositoryOf(harness).phpTestHistories.read(studyId)).entries,
    fact: '$price',
    guesses: ['240', '960'],
    answer: '480',
  },
} satisfies Record<
  string,
  {
    record(harness: Harness, context: TestContext): Promise<string>
    entriesOf(
      harness: Harness,
      studyId: string,
    ): Promise<readonly { type: string; sequence: number }[]>
    fact: string
    guesses: string[]
    answer: string
  }
>

for (const kind of Object.keys(SILENT_RUNS) as (keyof typeof SILENT_RUNS)[])
  // Value: protects=the learner whose run printed nothing before the stop that is asked about: there is no moment to open at that hides the answer; fails_when=the replay opens at that stop, the source loses its column, Run and Debug stays behind the library or says nothing, or Play has nothing to start from; why_new=Cycle 0213; seam=the editor's API is the reader harness
  test(`a ${kind} whose first event holds the answer opens in front of it, and Play goes there`, async (context) => {
    // Arrange
    const harness = await workspaceHarness()
    try {
      const { record, entriesOf, fact, guesses, answer } = SILENT_RUNS[kind]
      const studyId = await record(harness, context)
      const entries = await entriesOf(harness, studyId)
      const [first] = entries.filter(({ type }) => type === 'stop')
      await harness.service.explainNodeHistory({
        studyId,
        expectedRevision: 0,
        content: scriptMaterialCiting([
          { type: 'end', sequence: entries.at(-1)!.sequence },
        ]),
        explainers: [betOn(fact, first!.sequence, guesses)],
      })

      // Act
      await openServerReplay(harness, studyId)
      const opened = lastView(harness)!
      const source = harness.reader['nodeSourceSlot']?.text ?? ''
      const debuggerAtOpen = harness.historicalDebugPresentations.map(
        ({ label, snapshot }) => ({ label, snapshot }),
      )
      const revealsAtOpen = harness.variablesViewReveals.length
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
      assert.deepEqual(debuggerAtOpen, [
        { label: 'Not recorded at this moment', snapshot: undefined },
      ])
      assert.equal(revealsAtOpen, 1)
      assert.equal(
        lastView(harness)?.nodeHistoryPosition?.sequence,
        first!.sequence,
      )
      // Whoever plays on without a guess sees the stop as it was recorded.
      assert.equal(
        harness.historicalDebugPresentations
          .at(-1)
          ?.snapshot?.variables.find(({ name }) => name === fact)?.value,
        answer,
      )
    } finally {
      await harness.close()
    }
  })

/** Opens a saved test replay from the Learning Library over stops that both hold the answer. */
const windowThatAsks = async () => {
  const harness = await workspaceHarness()
  const history = await saveTwoStopNodeHistory(
    harness.service.nodeHistoryStore!,
  )
  const { studyId } = history
  await explainFirstStop(harness, history)
  await askAlso(harness, studyId, [betOn('nextTheme', 4, ['light', 'system'])])
  await openServerReplay(harness, studyId)
  await selectEvent(harness, studyId, 4)
  return { harness, studyId }
}

// protects=the learner whose Run and Debug stands open from the replay before: the values of the place they return to stay out of it until they have guessed; fails_when=only the command that brings the view forward waits, or the values stay away after the guess; no_claim=what a real editor draws
test('Run and Debug that stands in front already shows no value of the place a replay returns to before the guess', async () => {
  // Arrange: the learner left this replay at its second stop, and Run and Debug is in front.
  const { harness, studyId } = await windowThatAsks()
  try {
    const revealsBefore = harness.variablesViewReveals.length

    // Act
    const atOpen = await openFromList(harness, studyId)
    const inspectAtOpen =
      lastView(harness)?.nodeHistoryPosition?.debuggerAvailable
    await showExplanation(harness)
    await waitUntil(
      () => harness.historicalDebugPresentations.at(-1)?.snapshot !== undefined,
      'the values of the stop',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(revealsBefore, 1)
    assert.equal(harness.variablesViewReveals.length, 2)
    assert.deepEqual(
      atOpen.map(({ label, snapshot }) => ({ label, snapshot })),
      [{ label: 'Values wait for your guess', snapshot: undefined }],
    )
    assert.equal(inspectAtOpen, false)
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 4)
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]
        ?.value,
      'dark',
    )
    // The guess is no open: the view stays where the learner has it.
    assert.equal(harness.variablesViewReveals.length, 2)
  } finally {
    await harness.close()
  }
})

for (const { move, message } of [
  {
    move: 'goes on to the stop before',
    message: { type: 'node-history-event', sequence: 2 },
  },
  {
    move: 'asks for the stop in the native debugger',
    message: { type: 'node-history-stop', sequence: 4 },
  },
])
  // protects=the learner who would rather look than guess: whoever ${move} sees the values there; fails_when=the hold outlives the moment the replay opened at
  test(`the values wait no longer once the learner ${move}`, async () => {
    // Arrange
    const { harness, studyId } = await windowThatAsks()
    try {
      const held = (await openFromList(harness, studyId)).at(-1)

      // Act
      harness.receiveContext({
        ...message,
        revision: lastView(harness)!.revision,
        studyId,
      })
      await waitUntil(
        () =>
          harness.historicalDebugPresentations.at(-1)?.snapshot !== undefined,
        'the values of the stop',
        READER_RESULT_BOUND_MS,
      )

      // Assert
      assert.equal(held?.label, 'Values wait for your guess')
      assert.equal(lastView(harness)?.explanationHeld, true)
      assert.equal(
        harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]
          ?.value,
        'dark',
      )
    } finally {
      await harness.close()
    }
  })

// protects=a learner whose chat takes the question back while the values wait for it: nothing on the screen asks for a guess any more, so the values come; fails_when=the Call Stack goes on saying that they wait
test('the values come once the chat saves the explanation again without its question', async () => {
  // Arrange
  const { harness, studyId } = await windowThatAsks()
  try {
    const held = (await openFromList(harness, studyId)).at(-1)

    // Act
    await askAlso(harness, studyId, [])
    await waitUntil(
      () => harness.historicalDebugPresentations.at(-1)?.snapshot !== undefined,
      'the values of the stop',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(held?.label, 'Values wait for your guess')
    assert.equal(lastView(harness)?.explanationHeld, undefined)
    assert.equal(
      harness.historicalDebugPresentations.at(-1)?.snapshot?.variables[0]
        ?.value,
      'dark',
    )
    assert.equal(lastView(harness)?.nodeHistoryPosition?.sequence, 4)
  } finally {
    await harness.close()
  }
})

// protects=the learner of a Chrome extension's replay who goes on inside the pause they returned to: the values of that pause come, as at any other move; fails_when=a frame of the same stop leaves "Values wait for your guess" in Run and Debug, because the stop did not change, or the same moment shown again tells the answer; no_claim=what a real editor draws
test('in an extension’s replay the values wait no longer once the learner goes on to a frame of the same pause', async () => {
  // Arrange: the learner left the replay at its pause (event 2), whose value answers the question; a frame (event 4) came during it.
  const harness = await workspaceHarness()
  try {
    const { studyId } = await writeExtensionHistoryFor(harness, [
      { at: 10, type: 'frame', kind: 'stream', salt: 'a' },
      { at: 100, type: 'open', pauseId: 'p1', stopIndex: 1, context: 'page' },
      {
        at: 101,
        type: 'capture',
        pauseId: 'p1',
        stopIndex: 1,
        context: 'page',
      },
      { at: 150, type: 'frame', kind: 'stream', salt: 'b' },
      { at: 200, type: 'close', pauseId: 'p1' },
      { at: 500, type: 'result' },
    ])
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: 0,
      content: {
        question: 'What does the popup send?',
        title: 'The message',
        summary: 'The popup sends one message.',
        participants: [{ id: 'popup', label: 'Popup' }],
        steps: [
          {
            id: 'send',
            from: 'popup',
            to: 'popup',
            label: 'Send',
            explanation: 'The message leaves the popup.',
            evidence: 'observed',
            reference: {
              type: 'stop',
              sequence: 3,
              sourceHash: sha256(POPUP_SOURCE_TEXT),
              context: 'page',
            },
          },
        ],
      },
      explainers: [betOn('type', 3, ['"pong"', '"close"'])],
    })
    await openExtensionReplay(harness, studyId)
    await selectExtensionEvent(harness, studyId, 2)
    await harness.reader.savedReplays.open(`chrome-extension:${studyId}`)
    const shownBefore = harness.historicalDebugPresentations.length

    // Act
    await selectExtensionEvent(harness, studyId, 2)
    const atOpening = harness.historicalDebugPresentations.at(-1)
    await selectExtensionEvent(harness, studyId, 4)
    const atFrame = harness.historicalDebugPresentations.at(-1)

    // Assert
    assert.ok(shownBefore > 0)
    assert.equal(atOpening?.label, 'Values wait for your guess')
    assert.equal(lastView(harness)?.explanationHeld, true)
    assert.equal(atFrame?.label, 'Recorded page stop 1 · popup.js:2')
    assert.equal(
      atFrame?.snapshot?.variables.find(({ name }) => name === 'type')?.value,
      '"ping"',
    )
  } finally {
    await harness.close()
  }
})
