import assert from 'node:assert/strict'
import { test } from 'node:test'

import { LearningLibrary } from '../learningLibrary'
import { readResource } from '../resources'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { captureStudy } from '../utils/captureStudy'
import { unmetNoteOf } from '../utils/unmetNoteOf'

import { workspaceHarness } from './studyWorkspaceHarness'
import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import { READER_RESULT_BOUND_MS } from './utils/readerResultBound'
import { recordedRunInService } from './utils/recordedRunInService'
import { typedTextStudy } from './utils/typedTextStudy'

// Value: protects=the learner's question about what a later key does, from the chat's view: at the pause the run resource and the inspection say what the page had received, the study saved during that pause already has the format of the finished one, and the finished one keeps the facts; fails_when=the chat has to guess how much was typed, a save after the pause is refused as a format change, or the reopened study lost the count; no_claim=a real page and debugger (typeKeyByKey.test.ts, and the native check)
test('the chat reads what had been typed at the stop, and the study saved then and at the end keeps it', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      configuredRuntimeHarness(context, undefined, [], {
        operations: {
          operations: [
            {
              kind: 'text',
              title: 'Type the term',
              selector: '#search',
              text: 'cats',
              typing: { everyMs: 30 },
            },
          ],
          stopOperations: [1],
          typing: { pausesAtKey: 2 },
          failValueCheck: ['#search'],
        },
      }),
    )

  // Act: the study is saved at the pause and once more at the end.
  await service.performAction({
    ...receipt,
    key: 'one',
    action: 'repository-operation',
  })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )
  const paused = service.state(record)
  const [observation] = paused.observations
  const inspection = await readResource(service, observation!.inspectionUri)
  const early = await captureStudy(service, record, library.workspaceKey)
  await library.saveStudy(early!)
  await service.continue(paused.participants.browser.continueArguments!)
  await waitUntil(() => harness.run.view().status === 'completed', 'the end')
  await service.stop(receipt)
  const late = await captureStudy(service, record, library.workspaceKey)
  await library.saveStudy(late!)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(late!.id)

  // Assert
  const sentence =
    'Operation 1 (Type the term): the page had received “ca” of “cats”, one key every 30 ms.'
  assert.equal(observation!.typedCharacters, 2)
  assert.equal(observation!.typedSoFar, sentence)
  assert.ok('text' in inspection)
  const inspected = JSON.parse(JSON.parse(inspection.text).content)
  assert.equal(inspected.typedCharacters, 2)
  assert.equal(inspected.typedSoFar, sentence)
  assert.equal(early!.version, 32)
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 32)
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.equal(reopened.observations[0]?.typedCharacters, 2)
  assert.equal(reopened.operations?.[0]?.typedCharacters, 4)
  // The harness page reads its field back differently: the replay says so at its last moment.
  assert.equal(
    unmetNoteOf(reopened.observations.at(-1)!, reopened).unmetSentence,
    'Operation 1 (Type the term) typed its whole text, but its field does not read that text afterwards: the app changed the field or left it while the text was typed.',
  )
})

// Value: protects=the chat and the learner from a claim about the app when Codebook could not read the field after the last key, for example under the app's own suggestions: the resource, the note and the replay say only that; fails_when=the record reads failed, the note or the replay says that the app changed the field, the run ends, or the saved study is refused; why_new=the saved record had one word for both; seam=the stand-in page, which refuses the check as covered; no_claim=how a real page covers a field (configuredOperations.test.ts)
test('a typed field that could not be read again is told as unread, live and in the reopened study', async (context) => {
  // Arrange
  const { harness, service, receipt, record, library, directory } =
    await recordedRunInService(context, () =>
      configuredRuntimeHarness(context, undefined, [], {
        operations: {
          operations: [
            {
              kind: 'text',
              title: 'Type the term',
              selector: '#search',
              text: 'cats',
              typing: { everyMs: 30 },
            },
          ],
          stopOperations: [1],
          typing: { pausesAtKey: 4 },
          failValueCheck: ['#search'],
          failValueCheckReason: 'input-obscured',
        },
      }),
    )
  await service.performAction({
    ...receipt,
    key: 'one',
    action: 'repository-operation',
  })
  await waitUntil(
    () => harness.run.view().status === 'paused-browser',
    'the stop',
  )

  // Act
  await service.continue(
    service.state(record).participants.browser.continueArguments!,
  )
  await waitUntil(() => harness.run.view().status === 'completed', 'the end')
  const [operation] = harness.run.view().operations!
  const notes = [...harness.run.view().conditionNotes!]
  await service.stop(receipt)
  const study = await captureStudy(service, record, library.workspaceKey)
  await library.saveStudy(study!)
  const reopened = await new LearningLibrary(
    directory,
    library.workspaceKey,
  ).readStudy(study!.id)

  // Assert
  const sentence =
    'Operation 1 (Type the term) typed its whole text, but its field could not be read again afterwards, so Codebook does not say what the field holds.'
  assert.equal(operation?.valueCheck, 'n/a')
  assert.equal(operation?.effect, 'after-verified')
  assert.deepEqual(notes, [sentence])
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.version, 32)
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.equal(
    unmetNoteOf(reopened.observations.at(-1)!, reopened).unmetSentence,
    sentence,
  )
})

// Protects from: a learner who reopens the replay and takes a stop in the middle of a typing for one after the whole text.
test('a reopened replay says at the stop in the middle of a typing what had been typed, and nothing at the other stops', async () => {
  // Arrange
  const harness = await workspaceHarness(false)
  try {
    const library = await harness.reader.learningStorage()
    const study = { ...typedTextStudy(), workspaceKey: library.workspaceKey }
    await library.saveStudy(study)
    await harness.reader.open()
    // Act
    harness.receive({
      type: 'history',
      revision: harness.reader.inspect().view!.revision,
      studyId: study.id,
    })
    await waitUntil(
      () =>
        harness.reader.inspect().view!.model.selection.studyId === study.id &&
        !harness.reader.inspect().view!.loading,
      'the reopened study is selected',
      READER_RESULT_BOUND_MS,
    )
    const { moments } = harness.reader.inspect().view!
    // Assert
    assert.deepEqual(
      moments.map(({ typedSoFar }) => typedSoFar),
      [
        'Operation 2 (Amount): the page had received “12” of “120”, one key every 100 ms.',
        undefined,
        undefined,
      ],
    )
  } finally {
    await harness.close()
  }
})
