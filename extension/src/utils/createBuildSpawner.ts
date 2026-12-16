import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'

import {
  EXTENSION_BUILD_OUTPUT_FLUSH_MS,
  EXTENSION_BUILD_TREE_POLL_MS,
} from '../constants'

import type { BuildProcess, BuildSpawnRequest } from './buildProcessTypes'
import { isProcessGroupGone } from './isProcessGroupGone'
import { observeBuildExit } from './observeBuildExit'
import { sendGroupSignal } from './sendGroupSignal'
import { watchBuildTree } from './watchBuildTree'
import { windowsSystemProgramPath } from './windowsSystemProgramPath'

/**
 * Starts a build process (the WXT build, the library build) in its own process group (POSIX) or ends its tree with `taskkill /T /F` (Windows).
 * Why: the build must be endable as a whole tree, because WXT starts workers. It is the default spawner of the build step; tests inject a fake.
 * Once the tree was seen gone, its group id is never probed or signalled again ({@link watchBuildTree}), since the system may hand that id to another group.
 * @param request - The executable, arguments, folder and output receiver.
 * @returns The started process with its exit, tree signalling and tree-gone promise.
 * @example
 * const build = createBuildSpawner({ executable: '/usr/bin/node', arguments: ['-e', ''], cwd: '/repo', environment: { PATH: '/usr/bin' }, onOutput() {} })
 */
export function createBuildSpawner(request: BuildSpawnRequest): BuildProcess {
  const child = spawn(request.executable, [...request.arguments], {
    cwd: request.cwd,
    env: request.environment,
    detached: process.platform !== 'win32',
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  for (const channel of ['stdout', 'stderr'] as const) {
    const decoder = new StringDecoder('utf8')
    child[channel].on('data', (chunk: Buffer) =>
      request.onOutput(decoder.write(chunk), channel),
    )
    child[channel].on('end', () => request.onOutput(decoder.end(), channel))
  }
  const { exited, hasLeaderExited } = observeBuildExit(
    child,
    EXTENSION_BUILD_OUTPUT_FLUSH_MS,
  )
  const processGroup = child.pid
  // Only the leader's own exit counts for a started leader: an `error` of a live child (a failed `child.kill` on Windows) is none.
  const hasLeaderExitedNow = (): boolean =>
    processGroup === undefined
      ? hasLeaderExited()
      : child.exitCode !== null || child.signalCode !== null
  const { treeGone, isTreeGone, signalTree } = watchBuildTree({
    hasLeaderExited: hasLeaderExitedNow,
    // Windows has no process group to probe; the leader's exit is the best signal there.
    probe: () =>
      process.platform === 'win32' || processGroup === undefined
        ? true
        : isProcessGroupGone(processGroup),
    deliver(signal) {
      if (processGroup === undefined) return undefined
      // The system's answer to a group signal reaches the watcher, which latches an end it proves.
      if (process.platform !== 'win32')
        return sendGroupSignal(processGroup, signal)
      const taskkill = windowsSystemProgramPath(['System32', 'taskkill.exe'])
      // Without a trusted taskkill path no program is started; the leader alone is signalled.
      if (taskkill === undefined) {
        child.kill(signal)
        return undefined
      }
      spawn(taskkill, ['/PID', String(processGroup), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      }).on('error', () => undefined)
      return undefined
    },
    pollMs: EXTENSION_BUILD_TREE_POLL_MS,
  })
  // The first look comes at the leader's exit itself, so a group that ended with its leader is latched before its id can name another group.
  child.once('exit', () => {
    isTreeGone()
  })
  return {
    exited,
    treeGone,
    isTreeGone,
    hasLeaderExited: hasLeaderExitedNow,
    pid: processGroup,
    signalTree,
  }
}
