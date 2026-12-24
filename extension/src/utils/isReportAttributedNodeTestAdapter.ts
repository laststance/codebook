import type { NodeTestConfiguration } from '../nodeTestConfigSchemas'

/**
 * Reports whether a `node-test` adapter's run can withdraw its stops' attribution to the cited test (`unattributedStops` / `stops-unattributed`): its histories have header versions (3 for `bun-test`, 4 and more for `node-native`) that an older Codebook skips, where it would read a Vitest journal strictly and refuse the mark.
 * Triggered by {@link StudyService} when assembling stop-attribution fields, by {@link NodeTestHistoryWriter} before it writes such a mark, and by {@link nodeTestStorageDescriptor} when it verifies a seal that holds one; omitted adapters default to Vitest (`false`).
 *
 * @param adapter - Declared `node-test` adapter, or `undefined` when omitted (Vitest default).
 * @returns `true` for `'bun-test'` and `'node-native'`, `false` for `'vitest-node'` or `undefined`.
 * @example
 * ```ts
 * isReportAttributedNodeTestAdapter('node-native') // => true
 * isReportAttributedNodeTestAdapter(undefined)     // => false
 * ```
 */
export function isReportAttributedNodeTestAdapter(
  adapter: NodeTestConfiguration['adapter'] | undefined,
): boolean {
  return adapter === 'bun-test' || adapter === 'node-native'
}
