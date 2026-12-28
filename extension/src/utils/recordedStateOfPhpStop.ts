import { REPLAY_DEBUG_TEXT_LIMIT_CHARS } from '../constants'
import type { LldbRunCapture } from '../lldbRunTypes'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

import { cutTextToLength } from './cutTextToLength'

/** What the state of a pause says when PHP's debugger gave none and no reason. */
const NOTHING_READ = 'The call stack and the values of this stop were not read.'

/**
 * Gives the debugger state a PHP pause is saved with: the one that was read, or the paused function alone with the reason why nothing else stands there.
 *
 * Why it exists: a finished run is saved only when each of its pauses has a state, and PHP's debugger gives none when it could not read the frame in time; that one pause must not cost the learner the whole run.
 * Called by {@link PhpStops} for each pause.
 * @param capture - What the debugger read, its secrets hidden.
 * @param source - The declared file as it ran.
 * @returns The state; its first frame is the paused line of that file.
 * @example recordedStateOfPhpStop({ ...capture, replaySnapshot: undefined }, source).frames.length // => 1
 */
export function recordedStateOfPhpStop(
  {
    replaySnapshot,
    frame,
    source: { line },
    unavailableReason = NOTHING_READ,
  }: Pick<
    LldbRunCapture,
    'replaySnapshot' | 'frame' | 'source' | 'unavailableReason'
  >,
  source: { path: string; hash: string; text: string },
): ReplayDebugSnapshot {
  if (replaySnapshot) return replaySnapshot
  const reason = cutTextToLength(
    unavailableReason,
    REPLAY_DEBUG_TEXT_LIMIT_CHARS,
  )
  return {
    version: 1,
    frames: [
      {
        name: cutTextToLength(frame.name, REPLAY_DEBUG_TEXT_LIMIT_CHARS),
        line,
        column: 1,
        source: {
          name: source.path,
          text: source.text,
          hash: source.hash,
          line,
        },
        scopes: [],
        unavailable: reason,
      },
    ],
    variables: [],
    limitations: [reason],
  }
}
