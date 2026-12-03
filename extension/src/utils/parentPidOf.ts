import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { CLAUDE_PARENT_PID_TIMEOUT_MS } from '../constants'

const executeFile = promisify(execFile)

/**
 * Reads the parent process id of one process, so the Claude Code bridge can name the extension host that started its chat session (bridge, then `claude`, then the extension host).
 * Called once at the start of the bridge by {@link runClaudeMcpBridge}'s entry; the process listing is POSIX only, so Windows gets no answer.
 * @param pid - The process whose parent is wanted.
 * @param platform - The operating system; tests pass their own.
 * @returns The parent's process id, or `undefined` on Windows, when the listing fails or times out, and when it prints no positive integer.
 * @example await parentPidOf(process.ppid) // => 4711
 */
export async function parentPidOf(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): Promise<number | undefined> {
  // The listing command does not exist on Windows; the bridge then refuses with a sentence that says so.
  if (platform === 'win32') return undefined
  try {
    const { stdout } = await executeFile(
      'ps',
      ['-o', 'ppid=', '-p', String(pid)],
      { timeout: CLAUDE_PARENT_PID_TIMEOUT_MS },
    )
    const parent = Number(stdout.trim())
    return Number.isInteger(parent) && parent > 0 ? parent : undefined
  } catch {
    return undefined
  }
}
