import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import {
  baseStudyFormatOf,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'

import { createOperationsStudy } from './utils/createOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'
import { severalPagesStudy } from './utils/severalPagesStudy'
import { typedTextStudy } from './utils/typedTextStudy'
import { withoutLastStop, withUnreadValue } from './utils/unmetStudies'

/** Decodes a study and answers `accepted` or the refusal's sentence. */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** The four-operation study with five more presses after them, in the given format. */
function nineOperationsStudy(version: ConfiguredStudy['version']) {
  const study = createOperationsStudy()
  if (study.configuration.version !== 3) throw new Error('No operations.')
  const more = [5, 6, 7, 8, 9].map((index) => ({
    kind: 'click' as const,
    title: `Press ${index}`,
    selector: `#b${index}`,
  }))
  const configuration = {
    ...study.configuration,
    operations: [...study.configuration.operations!, ...more],
  }
  return {
    ...study,
    version,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    operations: [
      ...study.operations!,
      ...more.map(({ title }, position) => ({
        ...study.operations!.at(-1)!,
        index: 5 + position,
        title,
        atMs: 5000 + position * 100,
      })),
    ],
  } satisfies ConfiguredStudy
}

// Value: protects=a learner who opens the replay another day reads the page of every moment; fails_when=the page is dropped on the way to the disk, or an older Codebook calls the study damaged instead of saved by a newer one; no_claim=what the replay draws
test('a run over several pages is saved as .study.v34.json and reopens with the page of every pause and operation', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-34-'))
  context.after(() => removeTestFolder(directory))
  const study = severalPagesStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)

  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)

  // Assert
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v34.json`,
    `${study.id}.study.v34.json`,
  ])
  assert.ok(reopened.profile === 'repository-browser')
  assert.deepEqual(
    reopened.observations.map(({ page }) => page),
    [
      { path: '/reception/bookings/create', basis: 'address' },
      { route: '/reception/bookings', basis: 'route' },
      {
        path: '/reception/bookings',
        route: '/reception/bookings',
        basis: 'navigation',
      },
    ],
  )
  assert.equal(reopened.operations?.[3]?.page, '/reception/bookings/create')
  assert.deepEqual(
    (await library.list()).map((entry) => entry.format),
    ['v34'],
  )
})

// Value: protects=the rules of the run without its pages still judge it, with a typed text and with what it did not get; fails_when=format 34 is judged by its own number, or refuses the fields of formats 31 and 32
test('format 34 keeps the rules of the same run on one page, with a typed text and with what the run did not get', () => {
  // Arrange
  const study = severalPagesStudy()
  const unmet = {
    ...withoutLastStop(withUnreadValue(study)),
    version: 34 as const,
  }

  // Act
  const decoded = decodeConfiguredStudy(unmet, study.workspaceKey)

  // Assert
  assert.equal(baseStudyFormatOf(study), 8)
  assert.equal(decoded.observations[0]?.typedCharacters, 2)
  assert.equal(decoded.stopsNotReached?.length, 1)
})

// Value: protects=a run of nine operations is listed by an older Codebook as saved by a newer one, instead of failing on its schema; fails_when=its format is the one of a short run
test('a run of nine operations on one page is saved in format 34 and in no older one', () => {
  // Arrange
  const long = nineOperationsStudy(34)

  // Act
  const written = studyFormatOfEvidence(long.configuration, long.observations)
  const refusal = refusalOf(nineOperationsStudy(8))

  // Assert
  assert.equal(written, 34)
  assert.equal(refusalOf(long), 'accepted')
  assert.equal(
    refusal,
    'Only a study of format 34 or 35 keeps a run over several pages or with more than eight operations.',
  )
})

for (const { says, study, refusal } of [
  {
    says: 'a pause without its page',
    study: (): ConfiguredStudy => {
      const whole = severalPagesStudy()
      const [first, ...rest] = whole.observations
      return {
        ...whole,
        observations: [{ ...first!, page: undefined }, ...rest],
      }
    },
    refusal:
      'Every pause of a run that names pages has its page, and no other pause has one.',
  },
  {
    says: 'a page in a run that names none',
    study: (): ConfiguredStudy => {
      const long = nineOperationsStudy(34)
      return {
        ...long,
        observations: long.observations.map((observation) => ({
          ...observation,
          page: { path: '/bookings', basis: 'address' as const },
        })),
      }
    },
    refusal:
      'Every pause of a run that names pages has its page, and no other pause has one.',
  },
  {
    says: 'a page of an operation that was never sent',
    study: (): ConfiguredStudy => {
      const study = severalPagesStudy()
      return {
        ...study,
        operations: study.operations!.map(({ atMs, ...record }, index) =>
          index === 3 ? record : { ...record, atMs },
        ),
      }
    },
    refusal:
      'Only an operation that was sent in a run that names pages has a page.',
  },
  {
    says: 'a page of an operation in a run that names none',
    study: (): ConfiguredStudy => {
      const long = nineOperationsStudy(34)
      return {
        ...long,
        operations: long.operations.map((record) => ({
          ...record,
          page: '/bookings',
        })),
      }
    },
    refusal:
      'Only an operation that was sent in a run that names pages has a page.',
  },
  {
    says: 'the page of a result in a run that names none',
    study: (): ConfiguredStudy => ({
      ...nineOperationsStudy(34),
      resultPage: '/bookings',
    }),
    refusal: 'Only a run that names pages names the page of its result.',
  },
  {
    says: 'format 34 for a run on one page',
    study: (): ConfiguredStudy => ({ ...typedTextStudy(), version: 34 }),
    refusal:
      'Only a study of format 34 or 35 keeps a run over several pages or with more than eight operations.',
  },
])
  // Value: protects=a replay never shows a page nobody observed, and never leaves out one it should name; fails_when=the reader takes the study as it is
  test(`a study over several pages is refused with ${says}`, () => {
    // Act
    const answer = refusalOf(study())

    // Assert
    assert.equal(answer, refusal)
  })
