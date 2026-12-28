import { readFile } from 'node:fs/promises'

import { sha256 } from '../runtimeSupport/utils/sha256'

import { swiftBuildError } from './swiftBuildError'

/**
 * Reads every cited file again after a build: the program must hold the lines the article shows.
 * Called by {@link buildSwiftTestProgram} and {@link buildSwiftPackageTest}.
 * @param files - The test's file, when it was declared, and every stop's.
 * @throws `SWIFT_TEST_BUILD_FAILED` with `source-changed`.
 * @example await assertSwiftSourcesUnchanged(plan.stops) // resolves while the files hold their declared bytes
 */
export async function assertSwiftSourcesUnchanged(
  files: ReadonlyArray<{
    declaredPath: string
    realPath: string
    hash: string
  }>,
): Promise<void> {
  for (const file of files) {
    const bytes = await readFile(file.realPath).catch(() => undefined)
    if (!bytes || sha256(bytes) !== file.hash)
      throw swiftBuildError(
        'source-changed',
        `"${file.declaredPath}" changed while the test program was compiled, so the program may not hold the cited lines; the test did not run.`,
        { path: file.declaredPath },
      )
  }
}
