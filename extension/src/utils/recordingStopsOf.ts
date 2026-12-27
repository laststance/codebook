import type { NodeServerConfiguration } from '../nodeServerConfigSchemas'

import { isRecordedStop } from './isRecordedStop'

/**
 * Finds the declared stops that go on by themselves once they are recorded.
 *
 * Why it exists: the process core counts stops by their index and knows no declaration. Called by the node-server run when it is created.
 * @param configuration - The run's declaration: `source` is stop 0, then `additionalStops` in order.
 * @returns The zero-based indexes of the stops with `hold: "record"`.
 * @example recordingStopsOf({ source: { hold: 'record' }, additionalStops: [{}] }) // => Set { 0 }
 */
export function recordingStopsOf({
  source,
  additionalStops = [],
}: {
  source: Pick<NodeServerConfiguration['source'], 'hold'>
  additionalStops?:
    readonly Pick<NodeServerConfiguration['source'], 'hold'>[] | undefined
}): ReadonlySet<number> {
  return new Set(
    [source, ...additionalStops].flatMap((stop, index) =>
      isRecordedStop(stop) ? [index] : [],
    ),
  )
}
