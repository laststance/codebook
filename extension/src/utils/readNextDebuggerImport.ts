import { BASELINE_TIER_OFF_IMPORT_URL } from '../constants'

import { needsBaselineTierOff } from './needsBaselineTierOff'
import { readNodeVersion } from './readNodeVersion'

/**
 * Decides whether a Next launch imports the module that turns V8's baseline compiler off, and gives its URL.
 *
 * Why it exists: on Node 24 and later a stop inside a callback of the server is skipped once the callback ran often enough before the stop is armed (Issue 423); a server nobody debugs keeps its usual speed, and an older Node needs nothing. Called by the Next adapter's `start` before its last liveness check, so the launch itself awaits nothing.
 * @param launch - Whether the run attaches a debugger to the server (`inspectServer`), the run's Node executable and the run's signal.
 * @returns
 * - {@link BASELINE_TIER_OFF_IMPORT_URL} for a debugged server on an affected Node
 * - `undefined` for a server that is not debugged, for an older Node, and when the Node release cannot be read (the launch then stays as it was)
 * @example
 * await readNextDebuggerImport({ inspectServer: true, node: '/usr/local/bin/node', signal })  // => 'data:text/javascript,import%7B…' on Node 24
 * await readNextDebuggerImport({ inspectServer: false, node: '/usr/local/bin/node', signal }) // => undefined
 */
export async function readNextDebuggerImport(launch: {
  inspectServer: boolean
  node: string
  signal: AbortSignal
}): Promise<string | undefined> {
  // A run with browser stops only attaches no debugger to the server.
  if (!launch.inspectServer) return undefined
  // An unreadable release leaves the launch unchanged; a cancelled run is caught by the caller's liveness check.
  const nodeVersion = await readNodeVersion(launch.node, launch.signal).catch(
    () => '',
  )
  return needsBaselineTierOff(nodeVersion)
    ? BASELINE_TIER_OFF_IMPORT_URL
    : undefined
}
