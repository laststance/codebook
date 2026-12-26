import {
  REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
  REPLAY_DEBUG_MAX_DEPTH,
  REPLAY_DEBUG_MAX_FRAMES,
  REPLAY_DEBUG_MAX_VARIABLES,
} from '../constants'

import type { captureReplayDebugSnapshot } from './captureReplayDebugSnapshot'
import type { PreparedStop } from './configuredBrowserRunHelpers'

/**
 * Gives the limits a stop's replay snapshot is captured with, when they differ from the capture's own: in a request handler, a request object can spend the whole variable budget before the handler's other locals (`res`, …), so every local is kept first.
 * Called by {@link ConfiguredBrowserRun.inspect} for each paused stop.
 * @param stop - The paused stop.
 * @returns The limits of a Pages API route's or a route handler's stop; empty for every other stop.
 * @example snapshotLimitsOf(stop).limits?.topLevelFirst // => true for a stop in app/api/items/route.ts
 */
export function snapshotLimitsOf(
  stop: Pick<PreparedStop, 'apiRoute' | 'routeHandler'>,
): Pick<Parameters<typeof captureReplayDebugSnapshot>[0], 'limits'> {
  if (!stop.apiRoute && !stop.routeHandler) return {}
  return {
    limits: {
      timeoutMs: REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
      maxFrames: REPLAY_DEBUG_MAX_FRAMES,
      maxVariables: REPLAY_DEBUG_MAX_VARIABLES,
      maxDepth: REPLAY_DEBUG_MAX_DEPTH,
      topLevelFirst: true,
    },
  }
}
