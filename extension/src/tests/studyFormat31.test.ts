import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { assertStudyCheckpoint } from '../utils/assertStudyCheckpoint'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import { baseStudyFormatOf } from '../utils/studyFormatOfConfiguration'

import { captureBrowserOnlyOperationsStudy } from './utils/captureBrowserOnlyOperationsStudy'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'
import {
  NOT_REACHED_REASON,
  UNREAD_REASON,
  withoutDeclaredResult,
  withoutLastStop,
  withUnreadValue,
} from './utils/unmetStudies'

// Protects from: a replay that forgets what its run did not get, or one an older Codebook calls damaged because the run went on without a required value.
test('a run that went on without a required value and a stop is saved as .study.v31.json and reopens naming both', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-31-'))
  context.after(() => removeTestFolder(directory))
  const study = withoutLastStop(withUnreadValue(createOperationsStudy()))
  const library = new LearningLibrary(directory, study.workspaceKey)

  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)

  // Assert
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v31.json`,
    `${study.id}.study.v31.json`,
  ])
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(reopened.finalOutcome, 'partial')
  assert.equal(
    reopened.observations[0]?.unavailableValues.at(-1)?.reason,
    UNREAD_REASON,
  )
  assert.deepEqual(reopened.stopsNotReached, [
    { declaredIndex: 2, reason: NOT_REACHED_REASON },
  ])
  assert.deepEqual(
    (await library.list()).map((entry) => entry.format),
    ['v31'],
  )
})

// Protects from: format 31 being judged by its own number: the run's own rules (a server stop, its execution order) still hold for it.
test('format 31 keeps the rules of the run without the missing parts', () => {
  assert.equal(baseStudyFormatOf(withoutLastStop(createOperationsStudy())), 8)
})

// Protects from: a saved study that claims a complete run, or an effect or a stop its evidence contradicts.
test('a study that claims more than a run without a declared part observed is refused', () => {
  // Arrange
  const complete = createOperationsStudy()
  const unread = withUnreadValue(complete)
  const unreached = withoutLastStop(complete)
  const [first] = complete.operations!
  const refusals: [ConfiguredStudy, string][] = [
    [
      { ...unread, finalOutcome: 'demonstrated' },
      'Configured completed study is missing required evidence.',
    ],
    [
      { ...unreached, version: 8 },
      'Only a study of format 31 keeps what a run did not get.',
    ],
    [
      {
        ...unreached,
        stopsNotReached: [
          ...unreached.stopsNotReached!,
          { declaredIndex: 0, reason: NOT_REACHED_REASON },
        ],
      },
      'Configured stop is both observed and not reached.',
    ],
    // The second operation is not done, so nobody knows anything of a stop after the fourth.
    [
      {
        ...unreached,
        finalOutcome: 'not-demonstrated',
        operation: { ...unreached.operation!, afterVerified: false },
        operations: complete.operations!.map((record) => {
          if (record.index < 2) return record
          const { atMs: _atMs, ...unsent } = record
          return {
            ...unsent,
            state: 'not-run',
            ack: 'pending',
            valueCheck: record.valueCheck === 'n/a' ? 'n/a' : 'pending',
            effect: 'pending',
          }
        }),
      },
      'Configured stop that was not reached follows an operation whose turn never came.',
    ],
    // The first operation declares no after, so none can have been missed.
    [
      {
        ...unread,
        operations: [
          { ...first!, afterNotMet: 'condition 1 not-visible' },
          ...complete.operations!.slice(1),
        ],
      },
      'Operation 1 keeps an unmet after it cannot have.',
    ],
    // The browser never answered the input, so nothing can be said of what it should have shown.
    [
      {
        ...withoutDeclaredResult(complete),
        operations: withoutDeclaredResult(complete).operations!.map((record) =>
          record.index === complete.operations!.length
            ? { ...record, state: 'failed', ack: 'pending' }
            : record,
        ),
      },
      `Operation ${complete.operations!.length} keeps an unmet after it cannot have.`,
    ],
    // The result was verified, so the last operation cannot have missed it.
    [
      {
        ...unread,
        operations: complete.operations!.map((record) =>
          record.index === complete.operations!.length
            ? { ...record, afterNotMet: 'condition 1 not-visible' }
            : record,
        ),
      },
      `Operation ${complete.operations!.length} keeps an unmet after it cannot have.`,
    ],
    [
      {
        ...unread,
        observations: unread.observations.map((observation) => ({
          ...observation,
          reportedByProxy: [0],
        })),
      },
      'Configured observation names a proxy value it does not hold.',
    ],
  ]
  for (const [study, message] of refusals) {
    // Act
    const decode = (): unknown =>
      decodeConfiguredStudy(study, complete.workspaceKey)
    // Assert
    assert.throws(decode, { message })
  }
})

// Protects from: a study that cannot be saved or opened any more once the one thing that moved it to format 31 was taken back, such as a corrected selector that was refused too.
test('a study keeps format 31 also when nothing that needs it is left', () => {
  // Arrange
  const complete = createOperationsStudy()

  // Act
  const decoded = decodeConfiguredStudy(
    { ...complete, version: 31, finalOutcome: 'partial' },
    complete.workspaceKey,
  )

  // Assert
  assert.equal(decoded.version, 31)
  assert.equal(decoded.finalOutcome, 'partial')
})

// Protects from: a checkpoint that drops what an operation's after did not show, or adds it to an operation that had ended without it.
test('a later checkpoint never takes back what an operation did not show', () => {
  // Arrange
  const told = withoutDeclaredResult(createOperationsStudy())
  const [last] = told.operations!.slice(-1)
  const { afterNotMet: _afterNotMet, ...silent } = last!
  const withLast = (record: typeof silent): ConfiguredStudy => ({
    ...told,
    terminal: false,
    operations: [...told.operations!.slice(0, -1), record],
  })
  const paused = { ...last!, state: 'paused' as const }

  // Act
  const end = (): void =>
    assertStudyCheckpoint(withLast(paused), withLast(last!))
  const takeBack = (): void =>
    assertStudyCheckpoint(withLast(paused), withLast(silent))

  // Assert
  assert.doesNotThrow(end)
  assert.throws(takeBack, {
    message: 'Operation 4 moved backwards or changed after it was accepted.',
  })
})

// Protects from: an unread value, which only the run's own chat could go on from, still being refused in the format that keeps it, or an earlier format letting it through.
test('a continued stop without its required value opens in format 31 and in no earlier format', () => {
  // Arrange
  const study = withUnreadValue(createOperationsStudy())

  // Act
  const decoded = decodeConfiguredStudy(study, study.workspaceKey)
  const decodeAsFormat8 = (): unknown =>
    decodeConfiguredStudy({ ...study, version: 8 }, study.workspaceKey)

  // Assert
  assert.equal(decoded.version, 31)
  assert.throws(decodeAsFormat8, {
    message:
      'Configured completed or continued observation lacks a required fact.',
  })
})

// Protects from: a run losing its next checkpoint because the first missing part moves the study to format 31, which names the stop of an observation saved before without it.
test('a checkpoint may move to format 31 and name the declared stop of an earlier observation, and change nothing else of it', async (context) => {
  // Arrange: a browser-only run saves its observations without a declared index.
  const captured = await captureBrowserOnlyOperationsStudy(context)
  assert.ok(captured.profile === 'repository-browser')
  const [observation] = captured.observations
  assert.equal(observation?.declaredIndex, undefined)
  const next: ConfiguredStudy = {
    ...captured,
    version: 31,
    observations: [{ ...observation!, declaredIndex: 0 }],
  }

  // Act
  const move = (): void => assertStudyCheckpoint(captured, next)
  const changeSource = (): void =>
    assertStudyCheckpoint(captured, {
      ...next,
      observations: [{ ...observation!, declaredIndex: 0, elapsedMs: 99_999 }],
    })

  // Assert
  assert.doesNotThrow(move)
  assert.throws(changeSource, {
    message: 'Captured observation or interpretation history changed.',
  })
})
