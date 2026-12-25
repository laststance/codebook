import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { assertOperationRecordsAdvance } from '../utils/assertOperationRecordsAdvance'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import { projectReplayOperations } from '../utils/projectReplayOperations'
import { baseStudyFormatOf } from '../utils/studyFormatOfConfiguration'
import { typedSoFarOf } from '../utils/typedTextWords'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'
import { typedTextStudy } from './utils/typedTextStudy'
import { withoutLastStop, withUnreadValue } from './utils/unmetStudies'

// Protects from: a replay that forgets how much was typed at its stop, or one an older Codebook calls damaged instead of saved by a newer Codebook.
test('a run that typed a text key by key is saved as .study.v32.json and reopens with what had been typed at its stop', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-32-'))
  context.after(() => removeTestFolder(directory))
  const study = typedTextStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)

  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)

  // Assert
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v32.json`,
    `${study.id}.study.v32.json`,
  ])
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.finalOutcome, 'demonstrated')
  assert.deepEqual(
    reopened.observations.map(({ typedCharacters }) => typedCharacters),
    [2, undefined, undefined],
  )
  assert.equal(reopened.operations?.[1]?.typedCharacters, 3)
  assert.deepEqual(
    (await library.list()).map((entry) => entry.format),
    ['v32'],
  )
})

// Protects from: format 32 being judged by its own number: the rules of the run without the typing (a server stop, its execution order), and those of a run that went on without something, still hold for it.
test('format 32 keeps the rules of the same run without the typing, and may hold what the run did not get', () => {
  // Arrange
  const study = typedTextStudy()
  const unmet = {
    ...withoutLastStop(withUnreadValue(study)),
    version: 32 as const,
  }

  // Act
  const decoded = decodeConfiguredStudy(unmet, study.workspaceKey)

  // Assert
  assert.equal(baseStudyFormatOf(study), 8)
  assert.equal(decoded.finalOutcome, 'partial')
  assert.equal(decoded.stopsNotReached?.length, 1)
})

// Protects from: a saved study that claims more characters than its operation types, types where nothing is declared, or hides the typing from an older Codebook in an earlier format.
test('a study whose typed characters contradict its declaration or its format is refused', () => {
  // Arrange
  const typed = typedTextStudy()
  const plain = createOperationsStudy()
  const [first, second, ...rest] = typed.observations
  const counts =
    'Configured study counts characters its operation does not type.'
  const pairs = 'Only a study of format 32 keeps a text typed key by key.'
  const refusals: [ConfiguredStudy, string][] = [
    [{ ...typed, version: 8 }, pairs],
    [{ ...typed, version: 31, finalOutcome: 'partial' }, pairs],
    [{ ...plain, version: 32 }, pairs],
    [
      {
        ...typed,
        observations: [{ ...first!, typedCharacters: 4 }, second!, ...rest],
      },
      counts,
    ],
    // The second stop follows the last click, which types nothing.
    [
      {
        ...typed,
        observations: [first!, { ...second!, typedCharacters: 0 }, ...rest],
      },
      counts,
    ],
    [
      {
        ...plain,
        operations: plain.operations!.map((record) => ({
          ...record,
          typedCharacters: 1,
        })),
      },
      counts,
    ],
  ]
  for (const [study, message] of refusals) {
    // Act
    const decode = (): unknown =>
      decodeConfiguredStudy(study, typed.workspaceKey)
    // Assert
    assert.throws(decode, { message })
  }
})

// Protects from: a later checkpoint that takes typed characters back, so the saved record would claim less than an earlier save showed.
test('a later checkpoint may count more typed characters and never fewer', () => {
  // Arrange
  const [, typed] = typedTextStudy().operations!
  const early = { ...typed!, typedCharacters: 2 }

  // Act
  const forward = (): void => assertOperationRecordsAdvance([early], [typed!])
  const back = (): void => assertOperationRecordsAdvance([typed!], [early])

  // Assert
  assert.doesNotThrow(forward)
  assert.throws(back, {
    message: 'Operation 2 moved backwards or changed after it was accepted.',
  })
})

// Protects from: a replay in which a text typed key by key looks like one inserted at once, or a stopped typing like a whole one.
test('the replay names the pace of a typed text on its operation, how far a stopped one came, and what stood in the field at the moment', () => {
  // Arrange
  const study = typedTextStudy()
  const stopped = {
    ...study,
    operations: study.operations!.map((record) =>
      record.kind === 'text' ? { ...record, typedCharacters: 1 } : record,
    ),
  }
  const range = { startMs: 0, endMs: 9000 }
  const marksOf = (shown: ConfiguredStudy) =>
    projectReplayOperations(
      { study: shown } as unknown as Parameters<
        typeof projectReplayOperations
      >[0],
      range,
    )

  // Act
  const [choice, whole] = marksOf(study)
  const [, partly] = marksOf(stopped)
  const words = [0, 2, 3].map((typedCharacters) =>
    typedSoFarOf({ typedCharacters, declaredIndex: 0 }, study),
  )
  const otherStop = typedSoFarOf(study.observations[1]!, study)

  // Assert
  assert.equal(choice?.typing, undefined)
  assert.equal(whole?.typing, 'one key every 100 ms')
  assert.equal(partly?.typing, 'one key every 100 ms, 1 of 3 characters typed')
  assert.deepEqual(words, [
    {
      typedSoFar:
        'Operation 2 (Amount): the page had received nothing yet, one key every 100 ms.',
    },
    {
      typedSoFar:
        'Operation 2 (Amount): the page had received “12” of “120”, one key every 100 ms.',
    },
    {
      typedSoFar:
        'Operation 2 (Amount): the page had received all of “120”, one key every 100 ms.',
    },
  ])
  assert.deepEqual(otherStop, {})
})
