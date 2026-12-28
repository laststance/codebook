import type { NodeServerStopCapture } from '../nodeServerDebugger'

import { maskReplaySnapshotText } from './maskReplaySnapshotText'
import type { CauseRoots } from './sanitizeCause'

/**
 * Masks the values a run knows in what the program wrote at one stop: the shown facts, the function's name and the debugger's snapshot.
 *
 * Why it exists: the value can be an ordinary word, such as the password `user` of a test account. The stop's file and its hash and the names of the inspected values are the declaration's own words, which stand in the saved declaration anyway: masked, the stop would no longer fit its source, and the replay would say that its debugger state was not recorded.
 * Called by {@link HeldServerHistory} and {@link OwnedNodeScriptRun} before a stop goes to the history.
 * @param read - The stop as the debugger read it.
 * @param maskText - Hides the run's values in one text.
 * @param roots - The run's private roots, for a text that was cut inside one; none for a stop whose roots are hidden elsewhere.
 * @returns A copy with the program's texts masked.
 * @example maskStopCaptureText({ path: 'src/user.ts', facts: [{ path: 'user.id', mode: 'value', display: '"user"' }], … }, (text) => text.replaceAll('user', '[masked]')) // => { path: 'src/user.ts', facts: [{ path: 'user.id', mode: 'value', display: '"[masked]"' }], … }
 */
export function maskStopCaptureText(
  read: NodeServerStopCapture,
  maskText: (text: string) => string,
  roots?: CauseRoots,
): NodeServerStopCapture {
  return {
    ...read,
    facts: read.facts.map((fact) => ({
      ...fact,
      display: maskText(fact.display),
    })),
    ...(read.frameName === undefined
      ? {}
      : { frameName: maskText(read.frameName) }),
    snapshot: maskReplaySnapshotText(read.snapshot, maskText, roots),
  }
}
