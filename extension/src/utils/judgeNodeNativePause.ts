import type {
  NodeNativeTestWindow,
  NodeNativeTimingDoubt,
} from '../nodeTestNativeConstants'

import { titlesEqual } from './titlesEqual'

/** Whether a `node-native` pause at a declared stop counts as the cited test's, and by what. */
type NodeNativePauseJudgement =
  /** `test`: the paused work runs in the cited test's own async context. `timing`: it has no async context of its own, and it ran while the cited test, and only that test, ran. */
  | { countsBy: 'test' | 'timing' }
  /** Not the cited test's work; `doubt` names why work without an async context that ran while the cited test ran does not count all the same. */
  | { countsBy: undefined; doubt?: NodeNativeTimingDoubt }

/**
 * Judges a `node-native` pause at a declared stop by the window the test bootstrap answered: the cited test's own async context decides first, its timing only for work that has no context at all, and any doubt keeps the pause from counting.
 *
 * Why it exists: Node 24 gives the events of an accepted connection no async context, so library code that a test's server runs when a client disconnects belongs to no test by its context, although only the cited test runs.
 * Called by {@link OwnedNodeTestRun} at each `node-native` pause whose window it read.
 *
 * @param testWindow - The window at the pause.
 * @param testTitles - The declared `testTitles`.
 * @returns What the pause counts by, or that it does not count, with the doubt where there is one.
 * @example judgeNodeNativePause({ phase: 'test', titlePath: ['A'], … }, ['A']) // => { countsBy: 'test' }
 * @example judgeNodeNativePause({ phase: 'outside', titlePath: null, testsEntered: 1, runningTest: { titlePath: ['A'] }, … }, ['A']) // => { countsBy: 'timing' }
 * @example judgeNodeNativePause({ phase: 'outside', titlePath: null, testsEntered: 1, runningTest: { titlePath: ['A'], doubt: 'other-server' }, … }, ['A']) // => { countsBy: undefined, doubt: 'other-server' }
 */
export function judgeNodeNativePause(
  testWindow: NodeNativeTestWindow,
  testTitles: readonly string[],
): NodeNativePauseJudgement {
  if (testWindow.phase === 'test')
    return {
      countsBy: titlesEqual(testWindow.titlePath, testTitles)
        ? 'test'
        : undefined,
    }
  const { runningTest } = testWindow
  // Work with a context of its own (a hook's, the loading file's), work after the test, and work beside a second test are outside.
  if (
    runningTest === undefined ||
    testWindow.testsEntered !== 1 ||
    !titlesEqual(runningTest.titlePath, testTitles)
  )
    return { countsBy: undefined }
  return runningTest.doubt === undefined
    ? { countsBy: 'timing' }
    : { countsBy: undefined, doubt: runningTest.doubt }
}
