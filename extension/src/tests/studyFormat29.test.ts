import assert from 'node:assert/strict'
import { mkdtemp, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { CAPTURE_HASH_WITHHELD_TEXT } from '../constants'
import { LearningLibrary } from '../learningLibrary'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { startRepositoryConfigSchema } from '../schemas'
import { decodeConfiguredStudy } from '../utils/decodeConfiguredStudy'
import {
  baseStudyFormatOf,
  evidenceFormatOfStudy,
  studyFormatOfEvidence,
} from '../utils/studyFormatOfConfiguration'

import { captureBrowserOnlyOperationsStudy } from './utils/captureBrowserOnlyOperationsStudy'
import { removeTestFolder } from './utils/removeTestFolder'

const DEV_SERVER = { env: { HTTPS: '0' } }

/**
 * Runs the study writer on a Vite run, with or without a `devServer` declaration.
 * @param context - The test.
 * @param devServer - The declaration, if any.
 * @returns The study as it is saved.
 * @example (await savedViteStudy(context, DEV_SERVER)).version // => 29
 */
async function savedViteStudy(
  context: TestContext,
  devServer?: typeof DEV_SERVER,
): Promise<ConfiguredStudy> {
  const study = await captureBrowserOnlyOperationsStudy(context, {
    adapter: 'vite-dev',
    ...(devServer ? { devServer } : {}),
  })
  assert.ok(study.profile === 'repository-browser')
  return study
}

// Protects from: a replay that forgets how its server was started, or one that an older Codebook calls damaged because its strict schema meets an unknown key.
test('a run that declares devServer is saved as .study.v29.json and reopens with the declaration', async (context) => {
  // Arrange
  const directory = await mkdtemp(join(tmpdir(), 'codebook-format-29-'))
  context.after(() => removeTestFolder(directory))
  const study = await savedViteStudy(context, DEV_SERVER)
  const library = new LearningLibrary(directory, study.workspaceKey)

  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)

  // Assert
  assert.equal(study.version, 29)
  assert.deepEqual((await readdir(directory)).sort(), [
    `${study.id}.study.meta.v29.json`,
    `${study.id}.study.v29.json`,
  ])
  assert.ok('devServer' in reopened.configuration)
  assert.deepEqual(reopened.configuration.devServer, DEV_SERVER)
  assert.deepEqual(
    (await library.list()).map((entry) => entry.format),
    ['v29'],
  )
})

// Protects from: a run without the new field moving to another format, or format 29 being judged by its own number instead of by the run's own rules.
test('format 29 keeps the rules of the run without the declaration, which keeps its own format', async (context) => {
  // Arrange
  const plain = await savedViteStudy(context)
  const declared = await savedViteStudy(context, DEV_SERVER)

  // Act
  const base = baseStudyFormatOf(declared)

  // Assert
  assert.equal(plain.version, 7)
  assert.equal(base, 7)
  assert.equal(evidenceFormatOfStudy(declared), 7)
  assert.equal(studyFormatOfEvidence(declared.configuration, [], true), 29)
})

// Protects from: a learner secret that a format 28 study would withhold making a devServer study unreadable.
test('a format 29 study may hold a citation and a capture that were withheld for a learner secret', async (context) => {
  // Arrange
  const study = await savedViteStudy(context, DEV_SERVER)
  const [first, ...rest] = study.observations
  assert.ok(first)
  const withheld: ConfiguredStudy = {
    ...study,
    observations: [
      {
        ...first,
        interpretations: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            text: 'The stop reads the value the learner typed.',
            facts: [{ inspectionIndex: 0, redacted: true }],
            createdAt: '2026-12-25T00:00:01.000Z',
          },
        ],
      },
      ...rest,
    ],
    captures: [
      ...study.captures.filter((capture) => capture.phase !== 'before'),
      {
        phase: 'before',
        status: 'absent',
        hashRedacted: true,
        reason: CAPTURE_HASH_WITHHELD_TEXT,
      },
    ],
  }

  // Act
  const decoded = decodeConfiguredStudy(withheld, study.workspaceKey)

  // Assert
  assert.equal(decoded.version, 29)
})

// Protects from: a rule for new starts making a saved replay unreadable: 004000 started on port 4000 before the rule existed.
test('a saved run keeps opening when its declared PORT would be refused for a new start', async (context) => {
  // Arrange
  const study = await savedViteStudy(context, DEV_SERVER)
  const configuration = {
    ...study.configuration,
    adapter: 'react-scripts-dev',
    devServer: { env: { PORT: '004000' } },
  }

  // Act
  const saved = decodeConfiguredStudy(
    {
      ...study,
      configuration,
      configurationHash: sha256(JSON.stringify(configuration)),
    },
    study.workspaceKey,
  )
  const start = startRepositoryConfigSchema.safeParse(configuration)

  // Assert
  assert.equal(saved.version, 29)
  assert.equal(start.success, false)
})

// Protects from: the declaration slipping into an older format, whose readers in the field refuse the key.
test('devServer and format 29 belong together: either without the other is refused', async (context) => {
  // Arrange
  const plain = await savedViteStudy(context)
  const declared = await savedViteStudy(context, DEV_SERVER)
  const resealed = { ...plain.configuration, devServer: DEV_SERVER }
  const studies = [
    { ...plain, version: 29 },
    { ...declared, version: 7 },
    {
      ...plain,
      configuration: resealed,
      configurationHash: sha256(JSON.stringify(resealed)),
    },
  ]

  for (const study of studies) {
    // Act
    const decode = (): unknown =>
      decodeConfiguredStudy(study, plain.workspaceKey)
    // Assert
    assert.throws(decode, {
      message: 'Only a study of format 29 keeps a devServer.',
    })
  }
})
