import type { ExtensionHistoryHeader } from '../chromeExtensionHistorySchemas'

import type { ExtensionReplayModel } from './buildExtensionReplayModel'
import { stripTerminalControls } from './stripTerminalControls'

/** One stop that the run went without. */
type MissedStop = NonNullable<
  NonNullable<ExtensionReplayModel['result']>['stopsMissed']
>[number]

/**
 * Words what is known of the line of a missed stop.
 * @param reason - Where its line ran, if it ran.
 * @param afterClick - The operation the stop names, 0 for the opening; a stop without one is taken from operation 1 on.
 * @example whyMissed('ran-before-its-operation', 2) // => 'its line ran before operation 2, not in it'
 */
function whyMissed(
  reason: MissedStop['reason'],
  afterClick: number | undefined,
): string {
  if (afterClick === undefined)
    return reason === 'not-seen'
      ? 'its line was not seen to run'
      : 'its line ran only while the extension opened, before operation 1'
  const operation = afterClick === 0 ? 'the opening' : `operation ${afterClick}`
  if (reason === 'not-seen')
    return `its line was not seen to run in ${operation}`
  return `its line ran ${reason === 'ran-before-its-operation' ? 'before' : 'after'} ${operation}, not in it`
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
