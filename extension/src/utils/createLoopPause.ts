import { setImmediate } from 'node:timers/promises'

import { LOOP_SLICE_MS } from '../constants'

/**
 * Makes the pause that a long loop takes between its steps, so that the extension host, one thread for every extension of the window, answers others meanwhile.
 *
 * Why: what a cloned repository lists, its files and its Wiki's exclusions, decides how long such a loop runs.
 * Called by {@link inspectDeepWikiFreshness} over the files Git lists, and by {@link withoutExcludedSources} over a Wiki's sources.
 *
 * @returns The pause to await before each step: it does nothing until the loop has run for {@link LOOP_SLICE_MS} since the last one, and then lets waiting work go first.
 * @example
 * ```ts
 * const letOthersRun = createLoopPause()
 * for (const path of paths) {
 *   await letOthersRun()
 *   weigh(path)
 * }
 * ```
 */
export function createLoopPause(): () => Promise<void> {
  let sliceStartedAtMs = performance.now()
  return async (): Promise<void> => {
    if (performance.now() - sliceStartedAtMs < LOOP_SLICE_MS) return
    sliceStartedAtMs = performance.now()
    await setImmediate()
  }
}
