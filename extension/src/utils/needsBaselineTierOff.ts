import { BASELINE_TIER_BREAKPOINT_DEFECT_FIRST_NODE_MAJOR } from '../constants'

/**
 * Tells whether a Node release skips a breakpoint inside a function that already runs as baseline code, so a process Codebook debugs on it must run with V8's baseline compiler off.
 *
 * Why it exists: older releases pause such a stop and some of them know neither the flag's import route nor need it, so only an affected release gets the extra option. Called by {@link readNextDebuggerImport} for a Next launch and by {@link launchCommandOf} for a node or tsx server launch.
 * @param nodeVersion - The release as Node prints it (`v24.22.1`) or without the letter (`24.22.1`).
 * @returns
 * - `true` for Node 24 and later
 * - `false` for an older release, and for a text that names no major (the launch then stays as it was)
 * @example
 * needsBaselineTierOff('v24.22.1') // => true
 * needsBaselineTierOff('22.23.5')  // => false
 * needsBaselineTierOff('unknown')  // => false
 */
export function needsBaselineTierOff(nodeVersion: string): boolean {
  const majorText = /^v?(\d+)\./.exec(nodeVersion)?.[1]
  return (
    majorText !== undefined &&
    Number(majorText) >= BASELINE_TIER_BREAKPOINT_DEFECT_FIRST_NODE_MAJOR
  )
}
