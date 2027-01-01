import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'

import { captureBrowserOnlyOperationsStudy } from './utils/captureBrowserOnlyOperationsStudy'
import { createOperationsStudy } from './utils/createOperationsStudy'
import { guardedVisitStudy } from './utils/guardedVisitStudy'
import { laravelStudy } from './utils/laravelStudy'
import { removeTestFolder } from './utils/removeTestFolder'
import { severalPagesStudy } from './utils/severalPagesStudy'
import { typedTextStudy } from './utils/typedTextStudy'
import { withoutLastStop } from './utils/unmetStudies'

const PHONE = { width: 390, height: 844 }

/** Gives a study the page size that its run declared, in the format that this takes. */
function onPhone(study: ConfiguredStudy): ConfiguredStudy {
  const configuration = liveRepositoryConfigSchema.parse({
    ...study.configuration,
    viewport: PHONE,
  })
  return {
    ...study,
    version: 36,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
  }
}

/** Decodes a study and answers `accepted` or the refusal's sentence. */
function refusalOf(study: ConfiguredStudy): string {
  try {
    decodeConfiguredStudy(study, study.workspaceKey)
    return 'accepted'
  } catch (error) {
    return error instanceof Error ? error.message : String(error)
  }
}

/** Opens a library in a folder of its own. */
async function libraryOf(context: TestContext, study: ConfiguredStudy) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-36-'))
  context.after(() => removeTestFolder(directory))
  return {
    directory,
    library: new LearningLibrary(directory, study.workspaceKey),
  }
}

// Value: protects=the size that a learner's question was about stands with the saved run; fails_when=the writer drops the declaration, fills one in, or keeps the format that an older Codebook would call damaged; no_claim=the pictures, each of which has a size of its own
test('a run that declares the size of its page is captured in format 36 with that size, and one that declares none keeps format 7 and says nothing of it', async (context) => {
  // Act
  const phone = await captureBrowserOnlyOperationsStudy(context, {
    snapshotsCarryFormat8Fields: true,
    viewport: PHONE,
  })
  const ordinary = await captureBrowserOnlyOperationsStudy(context, {
    snapshotsCarryFormat8Fields: true,
  })
  // Assert
  assert.equal(phone.version, 36)
  assert.ok('viewport' in phone.configuration)
  assert.deepEqual(phone.configuration.viewport, PHONE)
  assert.equal(ordinary.version, 7)
  assert.equal('viewport' in ordinary.configuration, false)
})

for (const { kind, study } of [
  { kind: 'of four operations', study: createOperationsStudy },
  { kind: 'with a text typed key by key', study: typedTextStudy },
  { kind: 'over several pages', study: severalPagesStudy },
  { kind: 'with a guarded visit', study: guardedVisitStudy },
  {
    kind: 'on a page of a Laravel application',
    study: (): ConfiguredStudy => laravelStudy(),
  },
  {
    kind: 'that went on without a stop',
    study: (): ConfiguredStudy => withoutLastStop(createOperationsStudy()),
  },
]) {
  // Value: protects=a replay of every kind of run opens another day when its run declared the size of the page; fails_when=format 36 refuses what the run's own format keeps, or drops it; no_claim=what the replay draws
  test(`a run ${kind} that declares the size of its page is saved as .study.v36.json and reopens whole`, async (context) => {
    // Arrange
    const saved = onPhone(study())
    const { directory, library } = await libraryOf(context, saved)
    // Act
    await library.saveStudy(saved)
    const reopened = await library.readStudy(saved.id)
    // Assert
    assert.deepEqual((await readdir(directory)).sort(), [
      `${saved.id}.study.meta.v36.json`,
      `${saved.id}.study.v36.json`,
    ])
    assert.deepEqual(reopened, saved)
  })
}

// Value: protects=the rules of a run's own format hold beside the size: what such a study may not say stays refused; fails_when=format 36 accepts whatever a study holds; no_claim=the rules themselves, which the tests of formats 32 to 35 hold
test('format 36 and a declared page size belong together, and the rules of the run itself stay', () => {
  // Arrange
  const operations = onPhone(createOperationsStudy())
  const typed = onPhone(typedTextStudy())
  const visit = onPhone(guardedVisitStudy())
  const php = onPhone(laravelStudy())
  const { observations } = laravelStudy()
  const sentences = {
    sizeInAnotherFormat: refusalOf({ ...operations, version: 7 }),
    formatWithoutSize: refusalOf({ ...createOperationsStudy(), version: 36 }),
    moreTypedThanDeclared: refusalOf({
      ...typed,
      observations: typed.observations.map((observation) => ({
        ...observation,
        typedCharacters: 4,
      })),
    }),
    redirectOfAnUnsentOperation: refusalOf({
      ...visit,
      operations: visit.operations!.map(({ atMs, page, ...record }) =>
        record.redirects ? record : { ...record, atMs, page },
      ),
    }),
    phpPauseOutsideLaravel: refusalOf({
      ...operations,
      observations: [
        ...operations.observations.slice(0, -1),
        {
          ...operations.observations.at(-1)!,
          source: observations.find(({ source }) => 'language' in source)!
            .source,
        },
      ],
    }),
    laravel: refusalOf(php),
  }
  // Assert
  assert.deepEqual(sentences, {
    sizeInAnotherFormat:
      'Only a study of format 36 keeps a declared page size.',
    formatWithoutSize: 'Only a study of format 36 keeps a declared page size.',
    moreTypedThanDeclared:
      'Configured study counts characters its operation does not type.',
    redirectOfAnUnsentOperation:
      'Only an operation that was sent has redirects.',
    phpPauseOutsideLaravel: 'Only a study of format 33 keeps a PHP source.',
    laravel: 'accepted',
  })
})
