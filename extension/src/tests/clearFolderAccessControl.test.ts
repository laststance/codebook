import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { clearFolderAccessControl } from '../utils/clearFolderAccessControl'
import type { BoundedQueryRunner } from '../utils/runBoundedQuery'

import { removeTestFolder } from './utils/removeTestFolder'

const MAC_ONLY = {
  skip:
    process.platform !== 'darwin' &&
    'macOS access control entries exist only on macOS',
}

/** The entry the tests add or list: everyone may add and remove files, inherited by new files and folders. */
const EVERYONE_ADDS_AND_REMOVES =
  'everyone allow add_file,delete_child,file_inherit,directory_inherit'

/**
 * Makes a temporary private folder, removed with the test.
 * @param context - The test, which removes the folder afterwards.
 * @returns The folder's path.
 * @example const folder = await privateFolder(context)
 */
async function privateFolder(context: TestContext): Promise<string> {
  const storage = await mkdtemp(join(tmpdir(), 'codebook-folder-acl-'))
  context.after(() => removeTestFolder(storage))
  const folder = join(storage, 'agent')
  await mkdir(folder, { mode: 0o700 })
  return folder
}

/**
 * Builds a runner in place of `/bin/ls` and `/bin/chmod`: each `ls` answers the next listing of `listings`, and `chmod` answers well or fails with `chmodFailure`.
 * @param listings - What each `ls` call prints, in order.
 * @param chmodFailure - The failure `chmod` ends with; it answers well when left out.
 * @returns The runner and the program and arguments of each call.
 * @example programs([' 0: group:everyone allow add_file\n', ''])
 */
function programs(
  listings: string[],
  chmodFailure?: Error,
): {
  run: BoundedQueryRunner
  calls: { file: string; queryArguments: string[] }[]
} {
  const calls: { file: string; queryArguments: string[] }[] = []
  let listed = 0
  return {
    calls,
    run: async (file, queryArguments) => {
      calls.push({ file, queryArguments })
      if (file === '/bin/ls') return { stdout: listings[listed++] ?? '' }
      if (chmodFailure !== undefined) throw chmodFailure
      return { stdout: '' }
    },
  }
}

/**
 * Reads the access control entry lines `/bin/ls -lde` prints for a path on this Mac.
 * @param path - The folder or file.
 * @returns Each entry line, trimmed; none for a path without entries.
 * @example await entryLines('/storage/agent') // => ['0: group:everyone allow add_file,delete_child,file_inherit,directory_inherit']
 */
async function entryLines(path: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)('/bin/ls', ['-lde', path])
  return stdout
    .split('\n')
    .filter((line) => /^ \d+: /.test(line))
    .map((line) => line.trim())
}

// Value: protects=the agent folder and the launcher's folder on macOS, where a mode of 0o700 leaves an entry for everyone in force: the entry is removed, the answer says the folder carried one, and the path is checked to still be the limited folder before the read, before the removal and after it; fails_when=the entry stays (another account can still replace the launcher), the answer hides it (the launcher's files are not written again), or a program runs without a check of the folder before it; no_claim=other systems (skipped there); a swap between a check and the program (the named residual)
test(
  'a macOS folder with an entry for everyone loses it and the answer says it carried one',
  MAC_ONLY,
  async (context) => {
    // Arrange
    const folder = await privateFolder(context)
    await promisify(execFile)('/bin/chmod', [
      '+a',
      EVERYONE_ADDS_AND_REMOVES,
      folder,
    ])
    let folderChecks = 0
    // Act
    const carried = await clearFolderAccessControl(
      { subject: 'Agent folder', directory: folder },
      async () => {
        folderChecks += 1
      },
    )
    // Assert
    assert.equal(carried, true)
    assert.deepEqual(await entryLines(folder), [])
    assert.equal(folderChecks, 3)
  },
)

// Value: protects=the start of every editor on macOS for a folder without entries: nothing is removed and the answer says none was carried, so the launcher's files are not written again for nothing; fails_when=`chmod` runs for a folder without entries or the answer says carried; seam=a stand-in runner answers a plain listing; no_claim=the real listing (the test above reads it)
test('a macOS folder without access control entries is left as it is and reads as carrying none', async (context) => {
  // Arrange
  const folder = await privateFolder(context)
  const stand = programs([
    `drwx------  2 learner  staff  64 Dec  6 21:20 ${folder}\n`,
  ])
  // Act
  const carried = await clearFolderAccessControl(
    { subject: 'Agent folder', directory: folder },
    async () => undefined,
    { platform: 'darwin', run: stand.run },
  )
  // Assert
  assert.equal(carried, false)
  assert.deepEqual(stand.calls, [
    { file: '/bin/ls', queryArguments: ['-lde', '--', folder] },
  ])
})

// Value: protects=the fail-closed rule of the removal: a `chmod -N` that fails ends with one sentence that names the folder and the removal, never with a folder taken for private; fails_when=the failure is swallowed, so a folder another account can still change is trusted; seam=a stand-in runner lists an entry and fails `chmod` with the message of `execFile`; no_claim=a real failure of `/bin/chmod`
test('a folder whose access control entries cannot be removed is refused with one sentence that names the folder and the removal', async (context) => {
  // Arrange
  const folder = await privateFolder(context)
  const stand = programs(
    [
      ' 0: group:everyone allow add_file,delete_child,file_inherit,directory_inherit\n',
    ],
    new Error(
      `Command failed: /bin/chmod -h -N ${folder}\nchmod: stand-in failure\n`,
    ),
  )
  // Act
  const failure = await clearFolderAccessControl(
    { subject: "Codebook's launcher folder", directory: folder },
    async () => undefined,
    { platform: 'darwin', run: stand.run },
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    failure,
    `Codebook's launcher folder keeps macOS access control entries that Codebook could not remove: ${folder}. /bin/chmod -h -N failed: Command failed: /bin/chmod -h -N ${folder} chmod: stand-in failure. Remove them with chmod -N on that folder in a terminal, then try again.`,
  )
  assert.deepEqual(stand.calls[1], {
    file: '/bin/chmod',
    queryArguments: ['-h', '-N', folder],
  })
})

// Value: protects=the fail-closed rule after a removal that answered well: entries still listed afterwards refuse the folder; fails_when=a `chmod` exit of 0 is trusted while an entry is still in force; seam=a stand-in runner lists an entry before and after the removal; no_claim=why a real removal would leave an entry
test('a folder whose access control entries are still listed after the removal is refused', async (context) => {
  // Arrange
  const folder = await privateFolder(context)
  const entryLine = ' 0: group:everyone allow add_file,delete_child\n'
  const stand = programs([entryLine, entryLine])
  // Act
  const failure = await clearFolderAccessControl(
    { subject: 'Agent folder', directory: folder },
    async () => undefined,
    { platform: 'darwin', run: stand.run },
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    failure,
    `Agent folder keeps macOS access control entries that Codebook could not remove: ${folder}. /bin/chmod -h -N left them in place. Remove them with chmod -N on that folder in a terminal, then try again.`,
  )
})

// Value: protects=Linux and Windows starts, which need no access control step: no program runs and no extra check of the folder is made; fails_when=a program or a check runs off macOS; seam=a runner and a check that record their calls; no_claim=none beyond protects
test('off macOS the folder access control step runs no program and checks nothing', async (context) => {
  // Arrange
  const folder = await privateFolder(context)
  const stand = programs([])
  let folderChecks = 0
  // Act
  const carried = await clearFolderAccessControl(
    { subject: 'Agent folder', directory: folder },
    async () => {
      folderChecks += 1
    },
    { platform: 'linux', run: stand.run },
  )
  // Assert
  assert.equal(carried, false)
  assert.deepEqual(stand.calls, [])
  assert.equal(folderChecks, 0)
})
