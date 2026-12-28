import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import {
  PACKAGE_TEST_RUNNERS,
  type PackageTestRunner,
} from '../packageTestRunnerConstants'

/**
 * Tells the runners that are packages of the project, Jest and Mocha, from those Codebook starts without asking a package.
 * Called where a start is planned and where a history's header gets its version.
 *
 * @param adapter - The declared adapter.
 * @returns `true` for `jest` and `mocha`.
 * @example isPackageTestRunner('mocha') // => true
 */
export function isPackageTestRunner(
  adapter: NodeTestConfiguration['adapter'],
): adapter is PackageTestRunner {
  return PACKAGE_TEST_RUNNERS.some((runner) => runner === adapter)
}
