import { readdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { z } from 'zod'

import {
  DEVIN_DESCRIPTOR_LIMIT_BYTES,
  IDLE_WINDOW_MARK_SUFFIX,
  PRIVATE_FILE_MODE,
} from '../constants'

import { currentStorageOwner } from './currentStorageOwner'
import { isDescriptorOwnerGone } from './evidenceInUseElsewhere'
import { isSameStorageMachine } from './isSameStorageMachine'
import {
  recordedOwnerSchema,
  type StorageOwnerIdentity,
} from './readRecordedOwner'
import { readWikiRegularFile } from './readWikiRegularFile'

/** What a mark holds: the window's process as a connection descriptor names it, and the real path of its folder. It names no endpoint and no token. */
const idleWindowMarkSchema = recordedOwnerSchema.extend({
  workspace: z.string().min(1),
})

/** Names the mark of the window whose extension host has `pid`. @example idleMarkPath('/storage/agent', 4242) // => '/storage/agent/4242.idle.json' */
function idleMarkPath(agentDir: string, pid: number): string {
  return join(agentDir, `${pid}${IDLE_WINDOW_MARK_SUFFIX}`)
}

/**
 * Leaves or takes away the mark with which this window says that it runs no Codebook server because AI chat is not set up for its folder.
 *
 * Why it exists: the editor starts the bridge of a chat in every project once Set Up AI Chat ran in one, and only the window knows that its folder has no setup. Without the mark the bridge took such a window for one that starts slowly, and the chat waited two and a half minutes. Called by the extension after activation, after its server stopped or started, and after a change of the workspace's folder.
 * Nothing is written while the agent folder is absent: it comes with the first setup of any project, and so does the bridge that reads the mark.
 * @param agentDir - The `agent` folder of Codebook's private storage.
 * @param workspace - The real path of the window's folder; left out to take the mark away.
 * @throws A file system failure of the write; the bridge then waits as it does without a mark.
 * @example await setIdleMark('/storage/agent', '/repo') // /storage/agent/<pid>.idle.json stands
 * @example await setIdleMark('/storage/agent')          // it is gone
 */
export async function setIdleMark(
  agentDir: string,
  workspace?: string,
): Promise<void> {
  const names = await readdir(agentDir).catch(() => undefined)
  if (!names) return
  const path = idleMarkPath(agentDir, process.pid)
  await unlink(path).catch(() => undefined)
  if (workspace === undefined) return
  const identity = await currentStorageOwner()
  // A window that crashed left its mark: nobody else takes it away.
  for (const name of names)
    if (
      name.endsWith(IDLE_WINDOW_MARK_SUFFIX) &&
      (await isDescriptorOwnerGone(join(agentDir, name), identity))
    )
      await unlink(join(agentDir, name)).catch(() => undefined)
  await writeFile(
    path,
    JSON.stringify({ workspace, pid: process.pid, ...identity }),
    { mode: PRIVATE_FILE_MODE, flag: 'wx' },
  )
}

/**
 * Says whether a window marked itself as one without a setup for this folder; called by a bridge whose scan found no descriptor of the window ({@link lookForWindow}).
 * The mark is judged like a descriptor: a regular file of a bounded size, of this machine, of the window's own process while it runs. Everything else counts as no mark, so the bridge goes on waiting.
 * @param agentDir - The `agent` folder of Codebook's private storage.
 * @param pid - The extension host process id of the window that started the bridge.
 * @param realCwd - The real path of the bridge's working folder.
 * @param identity - The machine and the boot of this process.
 * @returns `true` for a mark of this window and this folder.
 * @example await isMarkedIdle('/storage/agent', 4242, '/repo', identity) // => true
 */
export async function isMarkedIdle(
  agentDir: string,
  pid: number,
  realCwd: string,
  identity: StorageOwnerIdentity,
): Promise<boolean> {
  const path = idleMarkPath(agentDir, pid)
  const file = await readWikiRegularFile(
    path,
    undefined,
    DEVIN_DESCRIPTOR_LIMIT_BYTES,
  )
  if (!file) return false
  try {
    const mark = idleWindowMarkSchema.parse(
      JSON.parse(file.bytes.toString('utf8')),
    )
    return (
      mark.pid === pid &&
      mark.workspace === realCwd &&
      mark.hostname !== undefined &&
      isSameStorageMachine(mark, identity) &&
      !(await isDescriptorOwnerGone(path, identity))
    )
  } catch {
    // A mark being written, or one of another version.
    return false
  }
}
