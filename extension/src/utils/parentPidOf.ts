import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

import { CLAUDE_PARENT_PID_TIMEOUT_MS } from '../constants'

const executeFile = promisify(execFile)

/** Where the process listing lives on macOS and Linux; the bridge's working folder is the learner's project, so the program is never looked up through `PATH`. */
const PROCESS_LISTING_PATHS = ['/bin/ps', '/usr/bin/ps']

/** Where Linux keeps one folder per live process; a slim or Alpine container may have no `ps` program, and BusyBox `ps` has no `-p`, but this folder is part of the kernel. */
const LINUX_PROCESS_FOLDER = '/proc'

/**
 * Reads the text of the kernel's one-line record of a process on Linux.
 * Called by {@link parentPidOf} before it asks `ps`.
 * @param pid - The process whose record is wanted.
 * @param processFolder - The folder that holds one `<pid>/stat` file per process.
 * @returns The file's text, or `undefined` when it cannot be read (no such process, a mount that hides it).
 * @example await readProcessRecord(4711, '/proc') // => '4711 (node) S 4700 4711 …'
 */
async function readProcessRecord(
  pid: number,
  processFolder: string,
): Promise<string | undefined> {
  try {
    return await readFile(join(processFolder, String(pid), 'stat'), 'utf8')
  } catch {
    // An unreadable record is not an answer: the caller asks `ps` next.
    return undefined
  }
}

/**
 * Picks the parent process id out of a Linux `/proc/<pid>/stat` line.
 * The line reads `pid (name) state ppid …`, and the name may hold spaces and parentheses, so the fields are counted from the last `)`, not from the start.
 * @param record - The text of one `stat` file.
 * @returns The parent's process id, or `undefined` when the line has no `)` or no positive integer after the state.
 * @example parentPidFromRecord('1234 (a b) c) S 77 1234 1234 0') // => 77
 */
function parentPidFromRecord(record: string): number | undefined {
  const nameEnd = record.lastIndexOf(')')
  if (nameEnd === -1) return undefined
  const [, parentField] = record
    .slice(nameEnd + 1)
    .trim()
    .split(/\s+/)
  return parsePositiveInteger(parentField)
}

/**
 * Turns the text of one process id into the id.
 * @param text - What the listing or the record printed for the parent.
 * @returns The id when `text` is a positive integer, otherwise `undefined`.
 * @example parsePositiveInteger('77') // => 77
 */
function parsePositiveInteger(text: string | undefined): number | undefined {
  const parent = Number(text)
  return Number.isInteger(parent) && parent > 0 ? parent : undefined
}

/**
 * Reads the parent process id of one process, so the Claude Code bridge can name the extension host that started its chat session (bridge, then `claude`, then the extension host).
 * Called once at the start of the bridge by the bridge entry. On Linux the kernel's own record answers first, because a host may have no `ps` program; macOS asks `ps`, and Linux asks it when the record cannot be read. Windows has no listing, so it gets no answer.
 * @param pid - The process whose parent is wanted.
 * @param platform - The operating system; tests pass their own.
 * @param processFolder - The Linux folder with one `<pid>/stat` file per process; tests pass a folder of their own.
 * @returns The parent's process id, or `undefined` on Windows, when the record and the listing both fail or time out, and when the answer is no positive integer.
 * @example await parentPidOf(process.ppid) // => 4711
 */
export async function parentPidOf(
  pid: number,
  platform: NodeJS.Platform = process.platform,
  processFolder: string = LINUX_PROCESS_FOLDER,
): Promise<number | undefined> {
  // The listing command does not exist on Windows; the bridge then refuses with a sentence that says so.
  if (platform === 'win32') return undefined
  if (platform === 'linux') {
    const record = await readProcessRecord(pid, processFolder)
    // A record that was read is the answer, also when it is malformed: `ps` would read the same kernel data.
    if (record !== undefined) return parentPidFromRecord(record)
  }
  for (const listing of PROCESS_LISTING_PATHS) {
    try {
      const { stdout } = await executeFile(
        listing,
        ['-o', 'ppid=', '-p', String(pid)],
        { timeout: CLAUDE_PARENT_PID_TIMEOUT_MS, killSignal: 'SIGKILL' },
      )
      return parsePositiveInteger(stdout.trim())
    } catch (error) {
      // A listing that is not at this path is tried next; a listing that ran and failed (an unknown pid) is the answer.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
    }
  }
  return undefined
}
