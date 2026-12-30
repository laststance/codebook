import type { ExtensionHistoryHeader } from '../chromeExtensionHistorySchemas'

import type { ExtensionReplayModel } from './buildExtensionReplayModel'
import { stripTerminalControls } from './stripTerminalControls'

/** One stop that the run went without. */
type MissedStop = NonNullable<
  NonNullable<ExtensionReplayModel['result']>['stopsMissed']
>[number]

/** What is known of a stop in a server that was gone. */
const SERVER_ENDED = 'the server had ended by itself before'

/** What is known of the line of a stop that names no operation, and so waits for the first one. */
const WITHOUT_OPERATION: Record<MissedStop['reason'], string> = {
  'operation-not-performed': 'the run ended before operation 1',
  'ran-before-its-operation':
    'its line ran only while the extension opened, before operation 1',
  // The last operation has no end for such a stop.
  'ran-after-its-operation': 'its line ran after the last operation',
  'not-seen': 'its line was not seen to run',
  'server-ended': SERVER_ENDED,
}

/**
 * Words what is known of the line of a stop that names its operation.
 * @param operation - The operation: `the opening` or `operation 2`.
 * @example knownOf('operation 2')['ran-before-its-operation'] // => 'its line ran before operation 2, not in it'
 */
function knownOf(operation: string): Record<MissedStop['reason'], string> {
  return {
    'operation-not-performed': `the run ended before ${operation}`,
    'ran-before-its-operation': `its line ran before ${operation}, not in it`,
    'ran-after-its-operation': `its line ran after ${operation}, not in it`,
    'not-seen': `its line was not seen to run in ${operation}`,
    'server-ended': SERVER_ENDED,
  }
}

/** Words why one stop was missed. @example whyMissed('not-seen', 0) // => 'its line was not seen to run in the opening' */
function whyMissed(
  reason: MissedStop['reason'],
  afterClick: number | undefined,
): string {
  if (afterClick === undefined) return WITHOUT_OPERATION[reason]
  return knownOf(afterClick === 0 ? 'the opening' : `operation ${afterClick}`)[
    reason
  ]
}

/**
 * Words why the run went without some of its declared stops, for the result of an Extension replay.
 *
 * Why it exists: a reader sees fewer stops than were declared, and the reason is known: the line ran beside the operation its stop names, or was not seen to run at all.
 * Called by {@link projectExtensionReplayViews} at the result.
 * @param missed - The missed stops, as the result entry holds them.
 * @param declared - The declared stops, for their places and operations.
 * @returns One sentence per stop; an empty string when none was missed.
 * @example describeMissedExtensionStops([{ stop: 2, reason: 'not-seen' }], header.declaredStops) // => 'Stop 2 (worker.js:5) was not reached: its line was not seen to run.'
 */
export function describeMissedExtensionStops(
  missed: readonly MissedStop[] | undefined,
  declared: ExtensionHistoryHeader['declaredStops'],
): string {
  return (missed ?? [])
    .map(({ stop, reason }) => {
      const place = declared.find(({ index }) => index === stop)
      const where = place
        ? ` (${stripTerminalControls(place.path)}:${place.line})`
        : ''
      return `Stop ${stop}${where} was not reached: ${whyMissed(reason, place?.afterClick)}.`
    })
    .join(' ')
}
