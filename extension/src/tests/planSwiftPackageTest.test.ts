import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'

import { StudyError } from '../errors'
import { planSwiftPackageTest } from '../utils/planSwiftPackageTest'

import { removeTestFolder } from './utils/removeTestFolder'
import {
  fakeDeveloperTools,
  swiftPackageRepository,
} from './utils/swiftPackageFixture'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})
const { signal } = new AbortController()

/** A fresh repository, and developer tools of the given kind. */
async function openPackage(kind: 'xcode' | 'command-line-tools' = 'xcode') {
  const repository = await swiftPackageRepository()
  const folder = await mkdtemp(join(tmpdir(), 'codebook-developer-'))
  cleanups.push(repository.remove, () => removeTestFolder(folder))
  const { developerDirectory } = await fakeDeveloperTools(folder, kind)
  return { repository, developerDirectory }
}

/** The error a refused step throws. */
async function refusalOf(work: Promise<unknown>): Promise<StudyError> {
  const error: unknown = await work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  )
  assert.ok(error instanceof StudyError)
  return error
}

// Protects from: SwiftPM runs in another folder than the declared package, or a stop below the package's folder is looked up in the wrong place.
test('a package below the root is planned with its own folder and stops relative to the repository', async () => {
  // Arrange
  const { repository, developerDirectory } = await openPackage()

  // Act
  const plan = await planSwiftPackageTest(
    repository.root,
    repository.declaration(),
    developerDirectory,
    signal,
  )

  // Assert
  assert.equal(plan.packageFolder, join(repository.root, 'packages/pricing'))
  assert.equal(plan.testName, 'PriceTests.DiscountTests/testCutsPrice')
  assert.deepEqual(
    plan.stops.map(({ declaredPath, line }) => [declaredPath, line]),
    [['packages/pricing/Sources/Price/Price.swift', 8]],
  )
})

// Protects from: a chat that guessed the folder has to guess again, and a learner is asked to run a build that cannot start.
test('a folder without a Package.swift is refused with the folders that have one', async () => {
  // Arrange
  const { repository, developerDirectory } = await openPackage()

  // Act
  const error = await refusalOf(
    planSwiftPackageTest(
      repository.root,
      repository.declaration({ packageRoot: '.' }),
      developerDirectory,
      signal,
    ),
  )

  // Assert
  assert.equal(error.code, 'SWIFT_TEST_SOURCE_REFUSED')
  assert.equal(
    error.message,
    'packageRoot "." holds no Package.swift of the opened repository. Declare one that has: "packages/pricing". Nothing was built or run.',
  )
  assert.deepEqual(error.details, {
    reason: 'package-root',
    sideEffects: 'none',
    packageRoot: '.',
  })
})

// Protects from: a chat keeps looking for a package in a repository that only Xcode can build.
test('a repository without any package is told that a project of Xcode alone is not supported', async () => {
  // Arrange
  const { repository, developerDirectory } = await openPackage()
  execFileSync(
    'git',
    ['rm', '--quiet', '--force', 'packages/pricing/Package.swift'],
    { cwd: repository.root },
  )

  // Act
  const error = await refusalOf(
    planSwiftPackageTest(
      repository.root,
      repository.declaration(),
      developerDirectory,
      signal,
    ),
  )

  // Assert
  assert.match(error.message, /tracks no Package\.swift/)
  assert.match(error.message, /Xcode alone is not supported in this version/)
})

// Protects from: a learner with the Command Line Tools waits for a build and reads a compiler error about XCTest.
test('an XCTest test without Xcode is refused before the learner is asked, and a Swift Testing test is not', async () => {
  // Arrange
  const { repository, developerDirectory } =
    await openPackage('command-line-tools')
  const plan = (testName: string) =>
    planSwiftPackageTest(
      repository.root,
      repository.declaration({ testName }),
      developerDirectory,
      signal,
    )

  // Act
  const error = await refusalOf(plan('PriceTests.DiscountTests/testCutsPrice'))
  const planned = await plan('PriceTests.DiscountSuite/cutsPrice()')
  const ofOneFile = await plan('PriceTests.cutsPrice()/Discounts.swift:3:2')

  // Assert
  assert.equal(error.code, 'PREREQUISITE_MISSING')
  assert.match(error.message, /the Command Line Tools have no XCTest/)
  assert.deepEqual(error.details, { sideEffects: 'none' })
  assert.equal(planned.testName, 'PriceTests.DiscountSuite/cutsPrice()')
  assert.equal(ofOneFile.testName, 'PriceTests.cutsPrice()/Discounts.swift:3:2')
})
