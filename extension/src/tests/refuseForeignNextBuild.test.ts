import assert from 'node:assert/strict'
import { mkdir, mkdtemp, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'

import { StudyError } from '../errors'
import type { NextBundler } from '../utils/devScriptBundlerOf'
import { refuseForeignNextBuild } from '../utils/refuseForeignNextBuild'
import { rootNextPackage } from '../utils/resolveNextPackage'

import { removeTestFolder } from './utils/removeTestFolder'

const ON_TURBOPACK: NextBundler = {
  bundler: 'turbopack',
  reason: 'The dev script runs `next dev --turbopack`.',
}

const STARTED_AT = new Date('2027-01-01T10:00:00.000Z')
const YESTERDAY = new Date('2026-12-31T10:00:00.000Z')
const SECONDS_LATER = new Date('2027-01-01T10:00:04.200Z')

/** Writes what earlier starts left behind and what this start wrote, and asks whether the run may go on. */
async function verdictOn(
  context: TestContext,
  written: readonly string[],
  {
    before = [],
    buildFolder = '.next/dev',
    writtenAt = SECONDS_LATER,
    nextBundler = ON_TURBOPACK,
  }: {
    /** The files from before this start. */
    before?: readonly string[]
    buildFolder?: string
    writtenAt?: Date
    nextBundler?: NextBundler
  } = {},
): Promise<unknown> {
  const packageRoot = await mkdtemp(join(tmpdir(), 'codebook-next-build-'))
  context.after(() => removeTestFolder(packageRoot))
  const write = async (file: string, at: Date): Promise<void> => {
    const path = join(packageRoot, file)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '')
    // A folder has the time at which something was put into it.
    for (let place = path; place !== packageRoot; place = dirname(place))
      await utimes(place, at, at)
  }
  for (const file of before) await write(file, YESTERDAY)
  for (const file of written) await write(file, writtenAt)
  return refuseForeignNextBuild(
    { ...rootNextPackage(packageRoot), buildFolder, nextBundler },
    STARTED_AT.getTime(),
  ).then(
    () => 'goes on',
    (error: unknown) => error,
  )
}

// The files are those that Next 16.0.0 and 16.5.3 wrote for a made-up application, started with --turbopack, on 2026-12-31.
for (const { says, files } of [
  {
    says: 'a page that Turbopack built',
    files: [
      '.next/dev/server/app-paths-manifest.json',
      '.next/dev/server/chunks/ssr/[turbopack]_runtime.js',
    ],
  },
  {
    says: 'a request handler that Turbopack built',
    files: [
      '.next/dev/server/app-paths-manifest.json',
      '.next/dev/server/chunks/[turbopack]_runtime.js',
    ],
  },
  {
    says: 'a server that has built no page yet',
    files: ['.next/dev/server/middleware-manifest.json'],
  },
])
  // Value: protects=an ordinary run on Turbopack is not ended by its own check; fails_when=a build that Turbopack made, or has not made yet, is taken for another bundler's
  test(`a run on Turbopack goes on with ${says}`, async (context) => {
    // Act
    const verdict = await verdictOn(context, files)

    // Assert
    assert.equal(verdict, 'goes on')
  })

// What each version leaves behind and writes anew was measured on a made-up application, started on webpack and then on Turbopack, on 2027-01-01. Next 16.4 and later empty the folder themselves.
for (const { version, buildFolder } of [
  { version: '15.5.9', buildFolder: '.next' },
  { version: '16.0.11', buildFolder: '.next/dev' },
  { version: '16.5.3', buildFolder: '.next/dev' },
]) {
  // Value: protects=an application that was once built or started on webpack still runs on Turbopack; fails_when=a file of an earlier build is taken for one of this start, which refuses every run until somebody deletes .next
  test(`Next ${version} on Turbopack goes on beside the files of an earlier webpack build`, async (context) => {
    // Act
    const verdict = await verdictOn(
      context,
      [
        `${buildFolder}/server/app-paths-manifest.json`,
        `${buildFolder}/server/chunks/ssr/[turbopack]_runtime.js`,
      ],
      {
        buildFolder,
        before: [
          `${buildFolder}/server/webpack-runtime.js`,
          `${buildFolder}/server/app-paths-manifest.json`,
        ],
      },
    )

    // Assert
    assert.equal(verdict, 'goes on')
  })

  // Value: protects=a next.config that turns Next to webpack is found although the folder had a webpack build before; fails_when=a file that was there before is never looked at again
  test(`Next ${version} is refused when this start wrote webpack's files over earlier ones`, async (context) => {
    // Act
    const refusal = await verdictOn(
      context,
      [
        `${buildFolder}/server/app-paths-manifest.json`,
        `${buildFolder}/server/webpack-runtime.js`,
      ],
      { buildFolder, before: [`${buildFolder}/server/webpack-runtime.js`] },
    )

    // Assert
    assert.ok(refusal instanceof StudyError, String(refusal))
    assert.equal(refusal.details?.reason, 'other-bundler')
  })
}

// Value: protects=a build that went to another folder is found although an earlier start wrote into the known one; fails_when=the old folder hides the moved build, and each stop ends as not reached
test('a run on Turbopack is refused when only an earlier start wrote into the known folder', async (context) => {
  // Act
  const refusal = await verdictOn(
    context,
    ['out/dev/server/app-paths-manifest.json'],
    { before: ['.next/dev/server/app-paths-manifest.json'] },
  )

  // Assert
  assert.ok(refusal instanceof StudyError, String(refusal))
  assert.equal(refusal.details?.reason, 'other-build-folder')
})

// Value: protects=an application on a disk that keeps whole seconds runs; fails_when=its folder, written in the second of the start, reads as older than the start
test('a run on Turbopack goes on when the disk rounds the time of the folder down', async (context) => {
  // Act
  const verdict = await verdictOn(
    context,
    ['.next/dev/server/app-paths-manifest.json'],
    { writtenAt: new Date('2027-01-01T09:59:59.000Z') },
  )

  // Assert
  assert.equal(verdict, 'goes on')
})

for (const { says, files, reason, what } of [
  {
    says: 'a next.config that turns Next to webpack while it starts',
    files: [
      '.next/dev/server/webpack-runtime.js',
      '.next/dev/server/middleware-manifest.json',
    ],
    reason: 'other-bundler',
    what: 'its next.config chose another bundler than Turbopack while it started',
  },
  {
    says: 'a next.config that moves the build',
    files: ['out/dev/server/chunks/ssr/[turbopack]_runtime.js'],
    reason: 'other-build-folder',
    what: 'it wrote its build elsewhere than in .next/dev, where its settings put it',
  },
])
  // Value: protects=a learner hears why no stop can be proven, before the browser opens; fails_when=the run goes on and each stop ends as not reached
  test(`a run on Turbopack is refused with ${says}`, async (context) => {
    // Act
    const refusal = await verdictOn(context, files)

    // Assert
    assert.ok(refusal instanceof StudyError, String(refusal))
    assert.equal(refusal.code, 'NEXT_UNSUPPORTED_SETTING')
    assert.equal(
      refusal.message,
      `Codebook started this Next app on Turbopack, and ${what}. No stop could be proven against the source, so Codebook stopped the server before the browser opened.`,
    )
    assert.deepEqual(refusal.details, { reason, sideEffects: 'unknown' })
  })

// Value: protects=a run on webpack is never ended by the check of the other bundler; fails_when=the check looks at every run
test('a run on webpack is not judged by what Turbopack writes', async (context) => {
  // Act
  const verdict = await verdictOn(
    context,
    ['.next/dev/server/webpack-runtime.js'],
    {
      nextBundler: {
        bundler: 'webpack',
        option: '--webpack',
        reason: 'The dev script runs `next dev --webpack`.',
      },
    },
  )

  // Assert
  assert.equal(verdict, 'goes on')
})
