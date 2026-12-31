import { execFile } from 'node:child_process'
import { readlink } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { CLAUDE_PARENT_PID_TIMEOUT_MS } from '../constants'

const executeFile = promisify(execFile)

/**
 * Reads which program a process runs, so the Codex bridge tells a chat of the Codex extension from a session of the Codex CLI or of the ChatGPT desktop app: Codex gives its servers no word about who started it.
 * Called once at the start of the bridge, with the bridge's own parent.
 * @param pid - The process whose program is wanted.
 * @returns The program's path: on Linux the target of `/proc/<pid>/exe`, on macOS what `ps` calls its command, which is the full path of a program that was started by one. `undefined` for a process that is gone, on Windows and when the system does not answer.
 * @example await programPathOf(process.ppid) // => '/home/me/.vscode/extensions/openai.chatgpt-26.1218.102019-linux-x64/bin/linux-x86_64/codex'
 */
export async function programPathOf(pid: number): Promise<string | undefined> {
  if (process.platform === 'win32') return undefined
  try {
    if (process.platform === 'linux')
      return await readlink(join('/proc', String(pid), 'exe'))
    const { stdout } = await executeFile(
      '/bin/ps',
      ['-o', 'comm=', '-p', String(pid)],
      { timeout: CLAUDE_PARENT_PID_TIMEOUT_MS, killSignal: 'SIGKILL' },
    )
    return stdout.trim() || undefined
  } catch {
    // A process that ended, or one of another user, names no program.
    return undefined
  }
}
