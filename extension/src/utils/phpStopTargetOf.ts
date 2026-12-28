import type { PhpDebugTarget } from '../phpDebugTypes'

import { isFileWithHash } from './isFileWithHash'
import type { CheckedRustStop } from './planRustTestExecution'

/**
 * Gives a debugger of PHP what it needs of a run's stops: their places, and whether a file it loaded holds other bytes by now than the run checked.
 *
 * Why it exists: a file can be written between the check and the moment PHP loads it, and PHP does not tell which text it read; so the debugger asks each time a process has loaded the file of a stop.
 * Called by {@link OwnedPhpTestRun} and {@link DebuggedLaravelServer} when they make their debugger.
 * @param stops - The checked stops.
 * @returns The places in declared order, and the question; a file without a stop never counts as changed.
 * @example phpStopTargetOf(plan.stops).hasChanged('/shop/src/Cart.php') // => true once another line was written into it
 */
export function phpStopTargetOf(
  stops: readonly CheckedRustStop[],
): Pick<PhpDebugTarget, 'stops' | 'hasChanged'> {
  return {
    stops: stops.map(({ index, realPath, line }) => ({
      index,
      realPath,
      line,
    })),
    hasChanged: (loaded) =>
      stops.some(
        ({ realPath, hash }) =>
          realPath === loaded && !isFileWithHash(realPath, hash),
      ),
  }
}
