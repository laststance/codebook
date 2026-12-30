import { realpath } from 'node:fs/promises'
import { join } from 'node:path'

import type { z } from 'zod'

import { apiStopParticipantFolderRefusal } from '../apiServerRealPathRefusals'

import { afterOperationOf } from './afterOperationOf'
import {
  isPhpStop,
  type domResultSchema,
  type EventReceipt,
  type ModuleStop,
  type PreparedStop,
} from './configuredBrowserRunHelpers'
import type { ConfiguredStop } from './configuredStops'
import { isInsideFolder } from './isInsideFolder'
import { type FrameDocument } from './isSameFrameDocument'

/**
 * Tells whether a stop's turn has begun once a number of operations were sent: a version 3 stop is armed once the operation it follows was sent (ENG-1); the stops of versions 1 and 2 are due as soon as any input is.
 * Called by {@link expectedStops}, {@link isBeforeFirstInput} and {@link stopsArmedAtOpening}.
 * @param stop - The declared stop.
 * @param operationsSent - How many operations had their input sent.
 * @returns `true` when the stop's operation is among the sent ones.
 * @example isStopDueBy(stop, 1) // true for a stop declared afterOperation 1
 */
export function isStopDueBy(
  stop: PreparedStop,
  operationsSent: number,
): boolean {
  const afterOperation = afterOperationOf(stop)
  return afterOperation === undefined || afterOperation <= operationsSent
}

/**
 * Tells whether a stop is a server-render stop of a group after an operation: a server stop sealed in the `(rsc)` layer, or in a Pages page's `(pages-dir-node)` layer, whose group is 1 or later.
 * Called by the unreached-stop wording, which gives these stops the coded `SERVER_STOP_NOT_REACHED` failure and leaves every other stop its sentence.
 * @param stop - The declared stop.
 * @returns `true` for a render stop observed after operation k >= 1.
 * @example isRenderStopAfterOperation(this.stops[0]!) // true for a stop sealed in (rsc) declared afterOperation 1
 */
export function isRenderStopAfterOperation(stop: PreparedStop): boolean {
  return (
    stop.participant === 'server' &&
    !isPhpStop(stop) &&
    (stop.sealedLayer === 'rsc' || stop.sealedLayer === 'pages-dir-node') &&
    isStopOfOperation(stop)
  )
}

/**
 * Tells whether a stop follows an operation: a version 3 stop declared after operation 1 or later, and no stop of the entry load or of versions 1 and 2.
 * Called wherever the stops of one operation are watched together, and by {@link isRenderStopAfterOperation}.
 * @param stop - A declared stop.
 * @returns `true` for `afterOperation` 1 or more.
 * @example isStopOfOperation({ ...stop, afterOperation: 2 }) // => true
 */
export function isStopOfOperation(stop: PreparedStop): boolean {
  return (afterOperationOf(stop) ?? 0) >= 1
}

/**
 * Names the stop an arming entry of the journal is about, for {@link journaledBindingOfSnapshot} and {@link plannedStopLine}: the stops of an operation are armed together, so the time of an entry no longer tells.
 * Called by {@link StopBinding} for each entry it writes while it arms a stop.
 * @param stop - The stop being armed.
 * @returns Its `declaredIndex` in version 3; nothing in versions 1 and 2, which arm one stop at a time.
 * @example stopNameOf({ ...stop, afterOperation: 1, declaredIndex: 2 }) // => { declaredIndex: 2 }
 */
export function stopNameOf(
  stop: PreparedStop,
): Partial<Pick<PreparedStop, 'declaredIndex'>> {
  return isStopOfOperation(stop) ? { declaredIndex: stop.declaredIndex } : {}
}

/**
 * Says from when on a stop is watched, for the sentence of a run that ends without its pause.
 * Called by {@link StopBinding} where a deadline passed after a continuation.
 * @param stop - A declared stop.
 * @returns The input of its operation in version 3, or the pause at whose Continue it could only be armed; the continuation before it in versions 1 and 2, which arm one stop at a time.
 * @example turnWordsOf({ ...stop, afterOperation: 2 }) // => 'after the input of operation 2'
 */
export function turnWordsOf(stop: ModuleStop): string {
  if (stop.armedAtContinueOf !== undefined)
    return `after the pause at ${stop.armedAtContinueOf} was continued`
  return isStopOfOperation(stop)
    ? `after the input of operation ${afterOperationOf(stop)}`
    : 'after the preceding continuation'
}

/**
 * Says of a stop that was armed only at a Continue that nothing is known of its line before that, so that the sentence about a stop that was not reached claims no more than the run saw.
 * Called by {@link ConfiguredBrowserRun} wherever it words such a sentence.
 * @param stop - A declared stop that was armed.
 * @returns One sentence with a leading space; nothing for a stop that was armed with its operation.
 * @example lateArmingNote({ ...stop, armedAtContinueOf: 'src/cart.ts:9' }) // => ' Its breakpoint stood only once the pause at src/cart.ts:9 was continued, so this says nothing of an earlier run of its line.'
 */
export function lateArmingNote(stop: ModuleStop): string {
  return stop.armedAtContinueOf === undefined
    ? ''
    : ` Its breakpoint stood only once the pause at ${stop.armedAtContinueOf} was continued, so this says nothing of an earlier run of its line.`
}

/**
 * Tells whether a stop is a browser stop at the entry load (`afterOperation: 0`), which pauses client code that runs while the entry page loads.
 * Called by the entry-load phase, the pause label and the seal check at parse.
 * @param stop - A declared stop.
 * @returns `true` for a browser stop of group 0.
 * @example isEntryBrowserStop(stop) // true for a browser stop declared afterOperation 0
 */
export function isEntryBrowserStop(stop: PreparedStop): boolean {
  return stop.participant === 'browser' && afterOperationOf(stop) === 0
}

/**
 * Gives the main frame's document a server stop's paint read is bound to: the committed document the run knew at the pause's own receipt ({@link pauseReceiptOf}), or, in the entry load before the run saw any commit, the document the entry navigation's own answer names.
 * Why it exists: a server stop's paint read may excuse the stop's image only for the document that was current when the server paused; a document that commits during the inspection, or while a later read waits, is another page (Cycle 0170, `/gstack-ship` pass 2, Codex structured P1). But in the entry load the browser's commit event can reach the run after the server's pause, though `Page.navigate` answered at the commit (Cursor run d79bd917: answered at 22,055 ms, paused at 22,069 ms, commit event after that), so the pause noted no document and a stop that paused before the page drew anything stayed failed (Cycle 0170, `/gstack-ship` pass 3). The entry navigation's `loaderId` names the requested page's document: a later read that names it shows the main frame holds the requested page, so an empty paint list means the requested page drew nothing, whatever moment it committed; any other document (a reload, a page the page navigates to, the warm-up page) names another loader and keeps the image failed, and so does an answer that has not arrived when the stop's image is requested. Called by {@link inspect} for every stop; only a server stop's capture uses it ({@link openPaintReadWorld}).
 * @param pauseReceipt - The pause's own receipt.
 * @returns
 * - The committed document noted at that receipt
 * - The document the entry navigation's answer names, when the receipt came before any commit since the entry was requested and that answer has arrived
 * - `undefined` otherwise: before the entry was requested, or before the entry navigation's answer arrived
 * @example documentAtPauseOf(pauseReceiptOf(event, stopped.event)) // => { frameId: 'main', loaderId: 'loader-1' }
 */
export function documentAtPauseOf(
  pauseReceipt: EventReceipt,
): FrameDocument | undefined {
  // The entry navigation's answer is read now, not at the receipt: it can arrive after the pause and before the stop's image is requested.
  return (
    pauseReceipt.mainFrameDocument ?? pauseReceipt.entryNavigation?.document
  )
}

/**
 * Refuses a browser stop whose real path lies inside the API folder (a symbolic link in the app's folder to an API file, D47).
 * Called by {@link collectApiServerStops} for each browser stop of an `apiServer` run.
 * @param stop - The configured browser stop.
 * @param root - The real path of the opened repository.
 * @param apiRoot - The real path of `apiServer.packageRoot`, when it exists.
 * @throws `INVALID_CONFIGURATION` naming the participant to declare, `sideEffects` `none`.
 * @example await assertBrowserStopOutsideApi(stop, '/repo', '/repo/apps/api')
 */
export async function assertBrowserStopOutsideApi(
  stop: ConfiguredStop,
  root: string,
  apiRoot: string | undefined,
): Promise<void> {
  if (apiRoot === undefined) return
  // A stop file that cannot be resolved is refused by the readers that open it, not here.
  const sourcePath = await realpath(join(root, stop.source.path)).catch(
    () => undefined,
  )
  if (sourcePath !== undefined && isInsideFolder(apiRoot, sourcePath))
    throw apiStopParticipantFolderRefusal({
      participant: 'browser',
      file: stop.source.path,
    })
}

/**
 * Takes the point of the one mouse sequence from what the page answered for the before conditions, for {@link dispatchInput} right after that read.
 * @param target - The answer of the page for the `before` phase.
 * @param scrolled - Whether the click step's scroll right before that read scrolled the page ({@link scrollClickTargetIntoView}).
 * @returns The center of the unique enabled click target, in viewport coordinates.
 * @throws When the before conditions no longer hold or the page named no point: a target outside the viewport after a real scroll stayed there, and one that left the viewport without a scroll changed before input.
 * @example
 * ```ts
 * clickPoint({ ready: true, x: 120, y: 48 }, false) // { x: 120, y: 48 }
 * clickPoint({ ready: true }, true)                // throws 'Click target stayed outside the viewport after Codebook scrolled it into view'
 * ```
 */
export function clickPoint(
  target: z.infer<typeof domResultSchema>,
  scrolled: boolean,
): { x: number; y: number } {
  if (!target.ready)
    throw new Error('Click target or before conditions changed before input')
  // A target that holds without a point lies outside the viewport, so no point can be hit-tested: after a real scroll it stayed there; without one, it moved out after the scroll found it inside.
  if (target.x === undefined || target.y === undefined)
    throw new Error(
      scrolled
        ? 'Click target stayed outside the viewport after Codebook scrolled it into view'
        : 'Click target or before conditions changed before input',
    )
  return { x: target.x, y: target.y }
}
