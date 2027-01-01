import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import type { ConfiguredStudy, ObservedPage } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import { momentNotesOf } from '../utils/momentNotesOf'
import { pagePlaceOf } from '../utils/pagePlaceOf'
import { pagesWhereChanged } from '../utils/pagesWhereChanged'
import { studyFormatOfEvidence } from '../utils/studyFormatOfConfiguration'

import { guardedVisitStudy } from './utils/guardedVisitStudy'
import { removeTestFolder } from './utils/removeTestFolder'
import { severalPagesStudy } from './utils/severalPagesStudy'
import { typedTextStudy } from './utils/typedTextStudy'

/** Decodes a study and answers `accepted` or the refusal's sentence. */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

// Value: protects=a learner who opens the replay another day still reads that the proxy ran and where the visitor was sent; fails_when=the pause, the opened address or the redirect is dropped on the way to the disk, or an older Codebook calls the study damaged instead of saved by a newer one; no_claim=what the replay draws
test('a guarded visit is saved as .study.v35.json and reopens with its pause in the proxy and its redirect', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-35-'))
  context.after(() => removeTestFolder(directory))
  const study = guardedVisitStudy()
  const library = new LearningLibrary(directory, study.workspaceKey)

  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)

  // Assert
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v35.json`,
    `${study.id}.study.v35.json`,
  ])
  assert.ok(reopened.profile === 'repository-browser')
  assert.equal(
    studyFormatOfEvidence(study.configuration, study.observations),
    35,
  )
  assert.deepEqual(
    reopened.observations.map(({ execution }) => execution),
    ['browser', 'proxy', 'browser'],
  )
  assert.deepEqual(reopened.operations?.[3]?.redirects, [
    { status: 307, from: '/reception/bookings', to: '/sign-in' },
  ])
  const proxy = reopened.observations[1]!
  assert.deepEqual(momentNotesOf(proxy, reopened).page, {
    name: '/reception/bookings',
    isAskedFor: true,
    note: "This request went to the page's address; nothing was answered yet at this moment. The visit of operation 4 as a whole: /reception/bookings answered with status 307 and sent the browser to /sign-in.",
  })
})

for (const { basis, note } of [
  {
    basis: 'route',
    note: 'A request of the server itself for this page passed here; the browser had not asked for it.',
  },
  {
    basis: 'unconfirmed',
    note: 'Codebook did not observe whether this request was the visit of the page or another one to the same address.',
  },
] satisfies { basis: ObservedPage['basis']; note: string }[])
  // Value: protects=a learner is told how the request in the proxy is known, in words of the proxy; fails_when=the words of a page's own code stand there
  test(`a pause in the proxy whose page is known by "${basis}" says how`, () => {
    // Arrange
    const { operations, ...study } = guardedVisitStudy()
    const pause = {
      ...study.observations[1]!,
      page: {
        path: '/reception/bookings',
        route: '/reception/bookings',
        basis,
      },
    }

    // Act
    const words = momentNotesOf(pause, {
      ...study,
      operations: operations!.map(({ redirects: _none, ...record }) => record),
    }).page

    // Assert
    assert.equal(words?.note, note)
  })

for (const { says, study, refusal } of [
  {
    says: 'an opened address in a study of format 34',
    study: (): ConfiguredStudy => ({ ...guardedVisitStudy(), version: 34 }),
    refusal:
      "Only a study of format 35 keeps an opened address, a redirect or a stop in the project's proxy.",
  },
  {
    says: 'a redirect of an operation that was never sent',
    study: (): ConfiguredStudy => {
      const visit = guardedVisitStudy()
      return {
        ...visit,
        operations: visit.operations!.map(({ atMs, page, ...record }, index) =>
          index === 3 ? record : { ...record, atMs, page },
        ),
      }
    },
    refusal: 'Only an operation that was sent has redirects.',
  },
  {
    says: 'a stop in the proxy that paused in the code of a page',
    study: (): ConfiguredStudy => {
      const visit = guardedVisitStudy()
      return {
        ...visit,
        observations: visit.observations.map((observation) =>
          observation.execution === 'proxy'
            ? { ...observation, execution: 'server-render' as const }
            : observation,
        ),
      }
    },
    refusal: "A stop that runs in the project's proxy pauses in no other code.",
  },
  {
    says: 'a pause in the proxy after an operation at a stop that names no page',
    study: (): ConfiguredStudy => {
      const visit = guardedVisitStudy()
      if (visit.configuration.version !== 3)
        throw new Error('The study has no operations.')
      const configuration = {
        ...visit.configuration,
        additionalStops: visit.configuration.additionalStops!.map((stop) =>
          stop.participant === 'server'
            ? { ...stop, page: undefined, runsIn: undefined }
            : stop,
        ),
      }
      return {
        ...visit,
        configuration,
        configurationHash: sha256(JSON.stringify(configuration)),
      }
    },
    refusal:
      'A pause in the proxy belongs to a stop that names the page it guards.',
  },
  {
    says: 'format 35 for a run that names no page',
    study: (): ConfiguredStudy => ({ ...typedTextStudy(), version: 35 }),
    refusal:
      'Only a study of format 34 or 35 keeps a run over several pages or with more than eight operations.',
  },
])
  // Value: protects=a replay never tells a redirect or a proxy that nobody observed; fails_when=the reader takes the study as it is
  test(`a study of a guarded visit is refused with ${says}`, () => {
    // Act
    const answer = refusalOf(study())

    // Assert
    assert.equal(answer, refusal)
  })

// Value: protects=the replays a learner saved with the release before stay readable; fails_when=the reader asks for the newest format of every run over pages
test('a run over several pages of the release before still opens in format 34', () => {
  // Act
  const answer = refusalOf(severalPagesStudy())

  // Assert
  assert.equal(answer, 'accepted')
})

// Value: protects=the replay of a visit to an address that only the proxy answers can be saved, and no other pause without its route; fails_when=the schema asks every page known by its route for one, so the learner loses the replay
test('a page that the server asked for is saved by its path alone in the proxy, and nowhere else', () => {
  // Arrange
  const study = guardedVisitStudy()
  const page = { path: '/old-list', basis: 'route' as const }
  const pagedAt = (position: number): ConfiguredStudy => ({
    ...study,
    observations: study.observations.map((observation, index) =>
      index === position ? { ...observation, page } : observation,
    ),
  })

  // Act / Assert
  assert.equal(refusalOf(pagedAt(1)), 'accepted')
  assert.equal(
    refusalOf(pagedAt(0)),
    'A page that Next rendered is known by its route.',
  )
})

// Value: protects=the lists, the steps and the tables of a replay never say that a visitor stood on a page the proxy kept from them; fails_when=a pause in the proxy reads like one on the page
test('a pause in the proxy is listed as asking for its page, and the page after it as standing', () => {
  // Arrange
  const [, proxy] = guardedVisitStudy().observations
  const page = proxy!.page!
  const shown = { ...page, basis: 'address' as const }

  // Act
  const words = pagesWhereChanged([
    pagePlaceOf(proxy!),
    pagePlaceOf({ page: shown, execution: 'browser' }),
    pagePlaceOf({ page: shown, execution: 'browser' }),
  ])

  // Assert
  assert.deepEqual(words, [
    'asked for /reception/bookings',
    'on /reception/bookings',
    undefined,
  ])
})
