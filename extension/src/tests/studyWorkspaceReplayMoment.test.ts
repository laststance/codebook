import assert from 'node:assert/strict'
import { before, test } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { workspaceHarness } from './studyWorkspaceHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { realProcessStart } from './utils/realProcessStart'
import { savePhpTestReplay } from './utils/savePhpTestReplay'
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

/**
 * Waits until the strip of controls shows an event, and gives the name it has there: the strip is a page of its own, which gets messages of its own.
 * @param harness - The window.
 * @param sequence - The event the learner went to.
 * @param isShown - Whether a message shows what the learner pressed, where the event alone does not tell it.
 * @returns The moment's name in the strip.
 * @example await stripNameAt(harness, 3) // => 'Recorded output'
 */
async function stripNameAt(
  harness: Awaited<ReturnType<typeof workspaceHarness>>,
  sequence: number,
  isShown: (
    message: (typeof harness)['playbackPanelMessages'][number],
  ) => boolean = () => true,
): Promise<string | undefined> {
  const shown = () => harness.playbackPanelMessages.at(-1)
  await waitUntil(
    () => {
      const message = shown()
      return (
        message?.nodeHistoryPosition?.sequence === sequence &&
        !message.nodeHistoryPosition.pending &&
        isShown(message)
      )
    },
    `event ${sequence} to reach the strip`,
    READER_RESULT_BOUND_MS,
  )
  return shown()?.replayMoment
}

// protects=the strip of controls and the Learning summary name different steps, or a line of output reads as a recorded stop; fails_when=the strip names the first step of a stop whatever the learner pressed, or counts every event as a stop; no_claim=what the page draws of the name.
test('a test replay names the step the learner pressed, a stop without a step by its number, and output as output', async () => {
  // Arrange: output 1, stop 2 with two steps, output 3, stop 4 without a step, result 5.
  const harness = await workspaceHarness()
  try {
    const history = await saveTwoStopNodeHistory(
      harness.service.nodeHistoryStore!,
    )
    const { studyId } = history
    await explainFirstStop(harness, history)
    await openServerReplay(harness, studyId)
    const names: Record<string, string | undefined> = {},
      stripNames: Record<string, string | undefined> = {}

    // Act
    for (const [moment, sequence, stepId] of [
      ['the first step', 2, 'read'],
      ['the second step', 2, 'keep'],
      ['the output between the stops', 3, undefined],
      ['the stop nobody explained', 4, undefined],
      ['the result', 5, undefined],
    ] as const) {
      await selectEvent(harness, studyId, sequence, stepId)
      // Both steps stand at one event, so the event alone does not tell that the press was carried out.
      await waitUntil(
        () => lastView(harness)?.nodeHistorySection?.selectedStepId === stepId,
        'the pressed step to be shown',
        READER_RESULT_BOUND_MS,
      )
      names[moment] = lastView(harness)!.replayMoment
      stripNames[moment] = await stripNameAt(
        harness,
        sequence,
        ({ nodeHistorySection }) =>
          nodeHistorySection?.selectedStepId === stepId,
      )
    }

    // Assert
    const expected = {
      'the first step': 'Recorded state · Read the next theme',
      'the second step': 'Recorded state · Keep the theme',
      'the output between the stops': 'Recorded output',
      'the stop nobody explained': 'Recorded state · stop 2 of 2',
      'the result': 'Recorded result',
    }
    assert.deepEqual(names, expected)
    assert.deepEqual(stripNames, expected)
  } finally {
    await harness.close()
  }
})

// protects=the strip of a PHP test's replay names its moments as every other one does: the step of a stop, PHPUnit's output, and the step of the end; fails_when=the strip has no words for one of them, or the output reads as a recorded stop; no_claim=the words of a test that Node runs (test above)
test('a PHP test’s replay names the step of a stop, PHPUnit’s output and the end of the run', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const { studyId, stops, output, end } = await savePhpTestReplay(
      repositoryOf(harness),
      harness.directory,
    )
    await openServerReplay(harness, studyId)
    const names: (string | undefined)[] = []

    // Act
    for (const { sequence } of [stops[1]!, output, end]) {
      await selectEvent(harness, studyId, sequence)
      names.push(await stripNameAt(harness, sequence))
    }

    // Assert
    assert.deepEqual(names, [
      'Recorded state · stop 2',
      'Recorded output',
      'Recorded end of the run · end 3',
    ])
  } finally {
    await harness.close()
  }
})

// protects=the label of a step gives the answer away in the strip while the explanation waits for the learner's guess; fails_when=the strip is told the label although the explanation is held back; no_claim=what the debugger shows meanwhile.
test('while an explanation waits for a guess the strip names the stop by its number, and by its step once the explanation is open', async () => {
  // Arrange
  const harness = await workspaceHarness()
  try {
    const store = harness.service.nodeHistoryStore!,
      history = await saveTwoStopNodeHistory(store),
      { studyId } = history
    await explainFirstStop(harness, history)
    const material = (await store.readLearningMaterial(studyId))!
    await harness.service.explainNodeHistory({
      studyId,
      expectedRevision: material.revision,
      content: material.content,
      explainers: [
        {
          id: 'guess',
          kind: 'place-your-bets',
          title: 'What the second pass finds',
          point: 'The first pass kept it.',
          question: 'Which value does the second pass find?',
          stop: 4,
          fact: 'nextTheme',
          guesses: ['light', 'system'],
        },
      ],
    })
    await openServerReplay(harness, studyId)
    await selectEvent(harness, studyId, 2)
    const held = lastView(harness)!

    // Act
    harness.receiveContext({
      type: 'action',
      revision: held.revision,
      action: 'show-explanation',
    })
    await waitUntil(
      () => lastView(harness)?.explanationHeld === undefined,
      'the explanation opens',
      READER_RESULT_BOUND_MS,
    )

    // Assert
    assert.equal(held.explanationHeld, true)
    assert.equal(held.replayMoment, 'Recorded state · stop 1 of 2')
    assert.equal(
      lastView(harness)!.replayMoment,
      'Recorded state · Read the next theme',
    )
  } finally {
    await harness.close()
  }
})
