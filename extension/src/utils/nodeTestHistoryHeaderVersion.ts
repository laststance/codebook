import {
  NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION,
  NODE_TEST_HISTORY_HEADER_VERSION,
  NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION,
} from '../constants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION } from '../nodeTestNativeConstants'
import { NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION } from '../packageTestRunnerConstants'

import { isPackageTestRunner } from './isPackageTestRunner'

/**
 * Names the header version a node-test run's history is written with.
 *
 * Why it exists: older Codebook builds read headers only at the versions they know (`1` and `2` for plain `vitest-node`, `3` for `bun-test`), so a `node-native` run is written at version `4` (`5` when it declares `nodeOptions`) and a `jest` or `mocha` run at version `8`, which older builds skip while preserving its files on disk; plain Vitest histories keep header `2` for backward compatibility, while API 1.55 Vitest histories declaring `config`/`project`/`packageRoot` or relaxed filenames keep header `2` and are safely skipped by pre-1.55 strict schemas with files preserved.
 * Called by {@link nodeTestStorageDescriptor} when it stamps a new header, and by the version rule of {@link nodeTestHistoryHeaderSchema}.
 *
 * @param configuration - The run's configuration as the header stores it; its `adapter` and `nodeOptions` decide.
 * @returns 2 for `vitest-node`; 3 for `bun-test`; 4 for `node-native`; 5 for `node-native` with `nodeOptions`; 8 for `jest` and `mocha`.
 * @example nodeTestHistoryHeaderVersionOf({ adapter: 'node-native' }) // => 4
 */
export function nodeTestHistoryHeaderVersionOf(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'nodeOptions'>,
):
  | typeof NODE_TEST_HISTORY_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION {
  if (isPackageTestRunner(configuration.adapter))
    return NODE_TEST_HISTORY_PACKAGE_RUNNER_HEADER_VERSION
  if (configuration.adapter === 'node-native')
    return configuration.nodeOptions === undefined
      ? NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION
      : NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION
  return configuration.adapter === 'bun-test'
    ? NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION
    : NODE_TEST_HISTORY_HEADER_VERSION
}
