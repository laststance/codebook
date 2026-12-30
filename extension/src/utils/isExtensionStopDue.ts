/** Where a chrome-extension run stands: which operation began last (0 is the opening), and whether the opening has ended. */
export type ExtensionRunMoment = { operation: number; isReady: boolean }

/**
 * Tells whether a hit of a declared stop belongs to the moment it came at: the opening for `afterClick: 0`, the operation that a number names, and any time from `ready` on for a stop without one.
 * Called by {@link VscodeChromeExtensionDebugger} and by {@link ExtensionApiServer} for each hit of a stop that was not taken yet.
 * @param afterClick - The operation that the stop names, if any.
 * @param moment - Where the run stood at the hit; `undefined` before the opening began, when nothing runs for the learner.
 * @returns `false` for a hit that is let go on.
 * @example isExtensionStopDue(1, { operation: 1, isReady: true }) // => true
 * @example isExtensionStopDue(undefined, { operation: 0, isReady: false }) // => false
 */
export function isExtensionStopDue(
  afterClick: number | undefined,
  moment: ExtensionRunMoment | undefined,
): boolean {
  if (moment === undefined) return false
  return afterClick === undefined
    ? moment.isReady
    : afterClick === moment.operation
}

/**
 * Tells on which side of its operation a line ran that was let go on.
 * @param afterClick - The operation that the stop names, if any.
 * @param operation - The operation at the hit; `undefined` before the opening.
 * @example sideOfOperation(2, 1) // => 'ran-before-its-operation'
 */
export function sideOfOperation(
  afterClick: number | undefined,
  operation: number | undefined,
): 'ran-before-its-operation' | 'ran-after-its-operation' {
  return (operation ?? -1) < (afterClick ?? 1)
    ? 'ran-before-its-operation'
    : 'ran-after-its-operation'
}
