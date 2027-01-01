import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

import type { ConfiguredStudy } from '../configuredStudySchemas'
import { LearningLibrary } from '../learningLibrary'
import { liveRepositoryConfigSchema } from '../repositoryConfigSchemas'
import {
  PAGE_HEIGHT_LIMITS_PX,
  PAGE_WIDTH_LIMITS_PX,
} from '../runtimeSupport/constants'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { eightStopStudy } from './utils/eightStopStudy'
import { longestPageRequestsFact } from './utils/longestPageRequestsFact'
import { removeTestFolder } from './utils/removeTestFolder'

/** Bytes that Chrome's screenshot takes for one pixel of a page full of grained photos, measured in Chrome 2027-01-01; a page of text takes 0.3, pure noise 3.01. */
const GRAINED_PHOTO_BYTES_PER_PIXEL = 2.13
const PURE_NOISE_BYTES_PER_PIXEL = 3.01
/** What the executed sources and the values of eight stops may take beside the pictures. */
const SOURCES_BYTES = 6 * 1024 * 1024

/** A study of eight stops on a page of the largest size, each of its ten pictures another one, with bytes that no compression makes smaller. */
function studyAtTheLargestSize(bytesPerPixel: number): ConfiguredStudy {
  const study = eightStopStudy(longestPageRequestsFact())
  const viewport = {
    width: PAGE_WIDTH_LIMITS_PX.max,
    height: PAGE_HEIGHT_LIMITS_PX.max,
  }
  const configuration = liveRepositoryConfigSchema.parse({
    ...study.configuration,
    viewport,
  })
  return {
    ...study,
    version: 36,
    configuration,
    configurationHash: sha256(JSON.stringify(configuration)),
    captures: study.captures.map((capture) => {
      if (capture.status !== 'captured') return capture
      const picture = randomBytes(
        Math.round(viewport.width * viewport.height * bytesPerPixel),
      )
      return {
        ...capture,
        base64: picture.toString('base64'),
        hash: sha256(picture),
      }
    }),
  }
}

/** Opens a library in a folder of its own. */
async function libraryOf(context: TestContext, study: ConfiguredStudy) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-largest-page-'))
  context.after(() => removeTestFolder(directory))
  return new LearningLibrary(directory, study.workspaceKey)
}

// Value: protects=a learner who asks about the widest layout of a page full of pictures keeps the whole run: eight stops, the page before and the page after; fails_when=the largest size that a run may declare makes such a study larger than a study may be; no_claim=the bytes of a real photo (measured once), a page of pure noise (the next test)
test('a run of eight stops on a page of the largest size that is full of photos is saved whole, with room left for its sources', async (context) => {
  // Arrange
  const study = studyAtTheLargestSize(GRAINED_PHOTO_BYTES_PER_PIXEL)
  const library = await libraryOf(context, study)
  // Act
  await library.saveStudy(study)
  const reopened = await library.readStudy(study.id)
  // Assert
  assert.equal(study.observations.length, 8)
  assert.equal(
    study.captures.filter(({ status }) => status === 'captured').length,
    10,
  )
  assert.ok(
    Buffer.byteLength(JSON.stringify(study)) + SOURCES_BYTES < 64 * 1024 * 1024,
  )
  assert.ok(reopened.profile === 'repository-browser')
  assert.deepEqual(
    reopened.captures.map((capture) => 'hash' in capture && capture.hash),
    study.captures.map((capture) => 'hash' in capture && capture.hash),
  )
})

// Value: protects=a page of pure noise, which outgrows a study of eight stops, is refused with the limit and leaves no half of a study; fails_when=such a save is cut, or its files stay; no_claim=what was saved of the run before (learning.test.ts), that a page of a real application is ever so noisy
test('a run of eight stops on a page of pure noise is refused with the limit, and nothing of it is left in the library', async (context) => {
  // Arrange
  const study = studyAtTheLargestSize(PURE_NOISE_BYTES_PER_PIXEL)
  const library = await libraryOf(context, study)
  // Act
  const refusal = await library.saveStudy(study).then(
    () => 'saved',
    (error: unknown) => String(error),
  )
  // Assert
  assert.match(refusal, /Storage limit exceeded \(67108864 bytes\)/)
  assert.deepEqual(await library.list(), [])
})
