import {
  NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION,
  NODE_TEST_HISTORY_HEADER_VERSION,
  NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION,
} from '../constants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'
import { NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION } from '../nodeTestNativeConstants'

/**
 * Names the header version a node-test run's history is written with.
 *
 * Why it exists: older Codebook builds read headers only at the versions they know (`1` and `2` for plain `vitest-node`, `3` for `bun-test`), so a `node-native` run is written at version `4` (`5` when it declares `nodeOptions`) which older builds skip while preserving its files on disk; plain Vitest histories keep header `2` for backward compatibility, while API 1.55 Vitest histories declaring `config`/`project`/`packageRoot` or relaxed filenames keep header `2` and are safely skipped by pre-1.55 strict schemas with files preserved.
 * Called by {@link nodeTestStorageDescriptor} when it stamps a new header, and by the version rule of {@link nodeTestHistoryHeaderSchema}.
 *
 * @param configuration - The run's configuration as the header stores it; its `adapter` and `nodeOptions` decide.
 * @returns 2 for `vitest-node`; 3 for `bun-test`; 4 for `node-native`; 5 for `node-native` with `nodeOptions`.
 * @example nodeTestHistoryHeaderVersionOf({ adapter: 'node-native' }) // => 4
 */
export function nodeTestHistoryHeaderVersionOf(
  configuration: Pick<NodeTestConfiguration, 'adapter' | 'nodeOptions'>,
):
  | typeof NODE_TEST_HISTORY_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION {
  if (configuration.adapter === 'node-native')
    return configuration.nodeOptions === undefined
      ? NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION
      : NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION
  return configuration.adapter === 'bun-test'
    ? NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION
    : NODE_TEST_HISTORY_HEADER_VERSION
}

/**
 * Says whether a header version belongs to a runner whose stops can be attributed to no test: `bun test` (3) and `node --test` (4, and 5 with `nodeOptions`).
 * Called by the history writer before it writes such a mark and by the storage descriptor that reads it; an older Codebook reads a Vitest history (1 and 2) strictly and would refuse the mark.
 * @param version - The history header's version.
 * @returns `true` for 3, 4 and 5.
 * @example headerVersionAllowsUnattributedStops(2) // => false
 */
export function headerVersionAllowsUnattributedStops(version: number): boolean {
  return (
    version === NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION ||
    version === NODE_TEST_HISTORY_NODE_NATIVE_HEADER_VERSION ||
    version === NODE_TEST_HISTORY_NODE_OPTIONS_HEADER_VERSION
  )
}
