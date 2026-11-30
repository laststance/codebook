import {
  NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION,
  NODE_TEST_HISTORY_HEADER_VERSION,
} from '../constants'
import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

/**
 * Names the header version a node-test run's history is written with.
 *
 * Why it exists: Codebook 0.2.151 and older read a test history header only at versions 1 and 2, with `adapter: "vitest-node"`; a run that declares `adapter: "bun-test"` is written at a version those builds do not know, so they skip the history and keep its files, while a Vitest run keeps the version they read.
 * Called by {@link nodeTestStorageDescriptor} when it stamps a new header, and by the version rule of {@link nodeTestHistoryHeaderSchema}.
 *
 * @param configuration - The run's configuration as the header stores it; only its `adapter` decides.
 * @returns 2 for `vitest-node`; 3 for `bun-test`.
 * @example nodeTestHistoryHeaderVersionOf({ adapter: 'bun-test' }) // => 3
 */
export function nodeTestHistoryHeaderVersionOf(
  configuration: Pick<NodeTestConfiguration, 'adapter'>,
):
  | typeof NODE_TEST_HISTORY_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION {
  return configuration.adapter === 'bun-test'
    ? NODE_TEST_HISTORY_BUN_TEST_HEADER_VERSION
    : NODE_TEST_HISTORY_HEADER_VERSION
}
