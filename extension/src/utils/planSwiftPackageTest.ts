import { access, constants as fsConstants, realpath } from 'node:fs/promises'
import { dirname, join, posix } from 'node:path'

import { MAX_SUGGESTED_TESTS } from '../constants'
import { StudyError } from '../errors'
import type { SwiftPackageConfiguration } from '../swiftTestConfigSchemas'

import { checkDeclaredStops } from './checkDeclaredStops'
import { listTrackedFiles } from './listTrackedFiles'
import type { CheckedRustStop } from './planRustTestExecution'
import { resolveOwnedRepositoryFile } from './resolveOwnedRepositoryFile'
import { isXctestName, xctestToolOf } from './swiftPackageRunner'
import { swiftSourceRefusal } from './swiftSourceRefusal'

/** The file that makes a folder a Swift package. */
const MANIFEST = 'Package.swift'

/** A checked declaration of a package's test. */
export type SwiftPackagePlan = {
  workspace: string
  /** The canonical folder that holds the `Package.swift`; SwiftPM and the test run in it. */
  packageFolder: string
  testName: string
  stops: CheckedRustStop[]
}

/** Says where the repository has packages, for a declared folder that is none. Called by {@link planSwiftPackageTest}. */
async function packageHint(root: string): Promise<string> {
  const tracked = await listTrackedFiles(root, root).catch(() => [])
  const folders = tracked
    .filter((path) => posix.basename(path) === MANIFEST)
    .map((path) => posix.dirname(path))
  if (folders.length === 0)
    return `The repository tracks no ${MANIFEST}, so \`swift test\` runs nothing in it. A project of Xcode alone is not supported in this version: tell the learner, and explain the code as source reasoning.`
  const named = folders
    .slice(0, MAX_SUGGESTED_TESTS)
    .map((folder) => `"${folder}"`)
    .join(', ')
  const rest = folders.length - MAX_SUGGESTED_TESTS
  return `Declare one that has: ${named}${rest > 0 ? ` and ${rest} more` : ''}.`
}

/** Refuses an XCTest test on a Mac whose selected developer tools cannot run one, before the learner is asked for a build. */
async function assertXctestInstalled(
  testName: string,
  developerDirectory: string,
): Promise<void> {
  if (!isXctestName(testName)) return
  const isInstalled = await access(
    xctestToolOf(developerDirectory),
    fsConstants.X_OK,
  ).then(
    () => true,
    () => false,
  )
  if (!isInstalled)
    throw new StudyError(
      'PREREQUISITE_MISSING',
      `"${testName}" is an XCTest test, and the selected developer directory holds no \`xctest\`: the Command Line Tools have no XCTest. Ask the learner to install Xcode and to select it (\`xcode-select -s\`). Nothing was built or run.`,
      undefined,
      undefined,
      undefined,
      { sideEffects: 'none' },
    )
}

/**
 * Checks the declaration of a package's test against the repository before the learner is asked: the folder holds a `Package.swift`, every stop's file has the declared bytes, and the developer tools can run the kind of test it names.
 *
 * Why it exists: what the chat can have wrong is refused here, before a dialog opens or SwiftPM runs the project's manifest. Whether the package has the test is known only after its build.
 * Called by {@link OwnedSwiftTestRun}.
 *
 * @param workspace - The opened repository's root.
 * @param configuration - The parsed declaration.
 * @param developerDirectory - The selected developer directory.
 * @param signal - Ends the checks when the run is stopped.
 * @returns The checked plan.
 * @throws `SWIFT_TEST_SOURCE_REFUSED`, `SOURCE_CHANGED` or `PREREQUISITE_MISSING`.
 * @example (await planSwiftPackageTest('/repo', configuration, tools.developerDirectory, signal)).packageFolder // => '/repo/packages/pricing'
 */
export async function planSwiftPackageTest(
  workspace: string,
  configuration: SwiftPackageConfiguration,
  developerDirectory: string,
  signal: AbortSignal,
): Promise<SwiftPackagePlan> {
  signal.throwIfAborted()
  const root = await realpath(workspace)
  const { packageRoot, testName } = configuration
  const manifest = await resolveOwnedRepositoryFile(
    root,
    join(packageRoot, MANIFEST),
  )
  if (!manifest)
    throw swiftSourceRefusal(
      'package-root',
      `packageRoot "${packageRoot}" holds no ${MANIFEST} of the opened repository. ${await packageHint(root)} Nothing was built or run.`,
      { packageRoot },
    )
  const stops = await checkDeclaredStops(
    root,
    configuration,
    signal,
    (message, details) => swiftSourceRefusal('stop-file', message, details),
  )
  await assertXctestInstalled(testName, developerDirectory)
  return { workspace: root, packageFolder: dirname(manifest), testName, stops }
}
