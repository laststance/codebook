import assert from 'node:assert/strict'
import * as fileSystem from 'node:fs/promises'
import {
  lstat,
  mkdtemp,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import { openWithoutFollowing } from '../utils/openWithoutFollowing'
import type * as ReadLinkedFileModule from '../utils/readLinkedFileWithinLimit'
import { readLinkedFileWithinLimit } from '../utils/readLinkedFileWithinLimit'

import {
  createLinkIfAllowed,
  LINK_NOT_ALLOWED,
} from './utils/createLinkIfAllowed'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

/** The size limit of every read in this file: far above the few bytes of the files, so no case here is a size case. */
const LIMIT_BYTES = 1_048_576

/** What a path held before the read: a `.mcp.json` with no server. */
const FIRST_TEXT = '{"mcpServers":{}}'
/** What a dotfiles update puts in its place: a `.mcp.json` that declares a `codebook` server. */
const SECOND_TEXT = '{"mcpServers":{"codebook":{"command":"/usr/bin/other"}}}'

/** The two moments of the reader a test changes the real files at: right after its first resolution of the path (before it opens the resolved file), and right after it opened that file (before it reads it). */
type ChangesDuringRead = {
  afterFirstResolution?: () => Promise<void>
  afterOpen?: () => Promise<void>
}

/**
 * Makes a temporary folder that is removed when the test ends, named by its real path, so a path a test builds in it equals the real path the reader reports on every system (a temporary folder of macOS lies behind a link).
 * @param context - The test context.
 * @returns The real path of the folder.
 * @example const folder = await realFolder(context)
 */
async function realFolder(context: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'codebook-linked-file-'))
  context.after(() => removeTestFolder(folder))
  return realpath(folder)
}

/**
 * Says in one text what the reader found, so a test compares one value: the file by its name under the folder and its text, the refusal by its reason, or `absent`.
 * @param read - What the reader answered.
 * @param folder - The folder the files stand in.
 * @returns `read <file> with <text>`, `refused as <reason>` or `absent`.
 * @example summaryOf(await readLinkedFileWithinLimit(path, LIMIT_BYTES), folder) // => 'read a.json with {"mcpServers":{}}'
 */
function summaryOf(
  read: Awaited<ReturnType<typeof readLinkedFileWithinLimit>>,
  folder: string,
): string {
  if (read.status === 'read')
    return `read ${relative(folder, read.target)} with ${read.bytes.toString('utf8')}`
  if (read.status === 'refused') return `refused as ${read.refusal}`
  return 'absent'
}

/**
 * Loads the reader with a `realpath` and an opener that change the real files at the moments a test names, then answer as the real ones do.
 * A change between two steps of the reader cannot be placed by an order of file system calls alone: the reader's own calls follow one another with no room for a test between them. So the reader gets these two stand-ins, one for `node:fs/promises` and one for its opener; every change itself (a link repointed, a file replaced, a file removed) is done on the real files, and the resolution, the open, the status and the reads of the reader stay the real ones.
 * @param changes - What changes the files right after the first resolution of the path and right after the open of the resolved file.
 * @returns The loaded reader.
 * @example const read = await loadReaderChangedDuringRead({ afterFirstResolution: async () => repoint() })
 */
async function loadReaderChangedDuringRead(
  changes: ChangesDuringRead,
): Promise<typeof readLinkedFileWithinLimit> {
  let hasResolved = false
  const loaded = await loadModule<typeof ReadLinkedFileModule>(
    resolve(__dirname, '../utils/readLinkedFileWithinLimit.js'),
    {
      'node:fs/promises': {
        ...fileSystem,
        realpath: async (path: string): Promise<string> => {
          const resolved = await fileSystem.realpath(path)
          // Only the first resolution is followed by the change; a later one answers as it is.
          if (!hasResolved) {
            hasResolved = true
            await changes.afterFirstResolution?.()
          }
          return resolved
        },
      },
      './openWithoutFollowing': {
        openWithoutFollowing: async (path: string) => {
          const file = await openWithoutFollowing(path)
          await changes.afterOpen?.()
          return file
        },
      },
    },
  )
  return loaded.readLinkedFileWithinLimit
}

// Value: protects=Claude Code's configuration file kept as a link by a dotfiles tool: the read follows the link and reports the real path and the identity of the file behind it, the two Setup compares later to tell that the file in effect is still the one it read; fails_when=the read reports the link's own path or another file's identity, or no bytes of the file behind the link; no_claim=a link made by an editor or a file on a network share (the file is on the local disk of this machine)
test('reads the file behind a link at the path and reports its real path and identity', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const target = join(folder, 'claude.json')
  const link = join(folder, '.claude.json')
  await writeFile(target, FIRST_TEXT)
  if (!(await createLinkIfAllowed(target, link)))
    return context.skip(LINK_NOT_ALLOWED)
  const status = await lstat(target, { bigint: true })

  // Act
  const read = await readLinkedFileWithinLimit(link, LIMIT_BYTES)

  // Assert
  assert.equal(
    summaryOf(read, folder),
    'read claude.json with {"mcpServers":{}}',
  )
  assert.equal(
    read.status === 'read' && read.fileId,
    `${status.dev}:${status.ino}`,
  )
})

// Value: protects=the one answer that means "nothing is there": a path with no file and a link to no file are absent, and a caller that may find no file treats them as no declaration; fails_when=a missing file or a link to nothing reads as a refusal (setup would refuse over a home .mcp.json the learner never made) or as a file; no_claim=the folder of the path missing (only its last name is missing here)
test('reports absent for a path with nothing behind it and for a link to nothing', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const dangling = join(folder, 'dangling.json')
  if (!(await createLinkIfAllowed(join(folder, 'not-there.json'), dangling)))
    return context.skip(LINK_NOT_ALLOWED)

  // Act
  const missing = await readLinkedFileWithinLimit(
    join(folder, 'missing.json'),
    LIMIT_BYTES,
  )
  const toNothing = await readLinkedFileWithinLimit(dangling, LIMIT_BYTES)

  // Assert
  assert.deepEqual(
    [summaryOf(missing, folder), summaryOf(toNothing, folder)],
    ['absent', 'absent'],
  )
})

// Value: protects=a home .mcp.json that is a link loop: the resolution fails with ELOOP, which is no "nothing there", so the read is refused as failed and a caller never reads the loop as a file that declares no server; fails_when=a failure of the resolution other than ENOENT is reported as absent (setup then reads a file it cannot resolve as an empty scope) or throws instead of answering; no_claim=the words a caller shows for the refusal (claudeMcpEntry's tests word them); a loop made of one link that points at itself (two links that point at each other stand in for every loop)
test('refuses a link loop at the path as failed, never as absent', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const first = join(folder, 'loop-a.json')
  const second = join(folder, 'loop-b.json')
  if (!(await createLinkIfAllowed(second, first)))
    return context.skip(LINK_NOT_ALLOWED)
  await symlink(first, second)

  // Act
  const read = await readLinkedFileWithinLimit(first, LIMIT_BYTES)

  // Assert
  assert.equal(summaryOf(read, folder), 'refused as failed')
})

// Value: protects=a file that vanishes after the path was resolved: the open finds nothing, and the read is refused as failed, never reported as absent, so a caller that saw the file a moment before does not take it for a file that is not there; fails_when=the vanished file reads as absent, or the read throws; no_claim=a file that vanishes between the open and the read (the file is removed before its open here); seam=the reader's realpath, handed to loadModule, removes the real file right after the real resolution because no order of file system calls places a removal between two steps of the reader
test('refuses a file that vanishes after the path was resolved as failed, never as absent', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const path = join(folder, '.mcp.json')
  await writeFile(path, FIRST_TEXT)
  const read = await loadReaderChangedDuringRead({
    afterFirstResolution: () => unlink(path),
  })

  // Act
  const found = await read(path, LIMIT_BYTES)

  // Assert
  assert.equal(summaryOf(found, folder), 'refused as failed')
})

// Value: protects=the control of the cases that change a file during the read: the reader loaded with the two stand-ins, and no change made, reads the file as the reader of the editor does; fails_when=the loaded reader refuses or misreads an unchanged file, so the cases of a change would pass for a reason that is no retarget; no_claim=a file that changes while it is read (nothing changes here); seam=the reader's realpath and opener, handed to loadModule, which only pass the calls on
test('reads an unchanged file through the loaded reader the retarget cases use', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const path = join(folder, '.mcp.json')
  await writeFile(path, FIRST_TEXT)
  const read = await loadReaderChangedDuringRead({})

  // Act
  const found = await read(path, LIMIT_BYTES)

  // Assert
  assert.equal(
    summaryOf(found, folder),
    'read .mcp.json with {"mcpServers":{}}',
  )
})

// Value: protects=the home .mcp.json that a dotfiles update repoints after the reader resolved it: the check after the read finds that the path leads to another file, the whole read is repeated, and the bytes handed out are those of the file the path leads to now, never the old target's; fails_when=the bytes of the old target are handed out as what the path declares ("read a.json"), or a repoint that one more read settles is refused; no_claim=a link that keeps moving (the next cases repeat the change at every read); seam=the reader's realpath, handed to loadModule, repoints the real link right after the real resolution because no order of file system calls places that change between two steps of the reader
test('reads the file the link leads to now when a dotfiles update repoints the link after the path was resolved', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const link = join(folder, '.mcp.json')
  const oldTarget = join(folder, 'a.json')
  const newTarget = join(folder, 'b.json')
  await writeFile(oldTarget, FIRST_TEXT)
  await writeFile(newTarget, SECOND_TEXT)
  if (!(await createLinkIfAllowed(oldTarget, link)))
    return context.skip(LINK_NOT_ALLOWED)
  const read = await loadReaderChangedDuringRead({
    afterFirstResolution: async () => {
      await unlink(link)
      await symlink(newTarget, link)
    },
  })

  // Act
  const found = await read(link, LIMIT_BYTES)

  // Assert
  assert.equal(summaryOf(found, folder), `read b.json with ${SECOND_TEXT}`)
})

// Value: protects=Claude Code replacing its file by a rename (a new file renamed over the path) between the reader's read and its check: the real path is the same, the file is not, so the reader reads the path again and hands out the new file's bytes, and the learner is never told to fix or move a file that only changed; fails_when=the real path alone is compared (or nothing is), so the bytes of the file that was replaced are handed out as what the path declares now, or the single rename is refused as a failure to read; no_claim=a file rewritten in place (same inode, new bytes), which no status of the file tells apart; a file replaced at every read (the next case); seam=the reader's opener, handed to loadModule, renames the new file over the path right after the first real open because no order of file system calls places that change between two steps of the reader
test('reads the new file when a new file is renamed over the path once after the old one was read', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const path = join(folder, '.mcp.json')
  const replacement = join(folder, '.mcp.json.new')
  await writeFile(path, FIRST_TEXT)
  await writeFile(replacement, SECOND_TEXT)
  let hasRenamed = false
  const read = await loadReaderChangedDuringRead({
    afterOpen: async () => {
      // Only the first open is followed by the rename.
      if (hasRenamed) return
      hasRenamed = true
      await rename(replacement, path)
    },
  })

  // Act
  const found = await read(path, LIMIT_BYTES)

  // Assert
  assert.equal(summaryOf(found, folder), `read .mcp.json with ${SECOND_TEXT}`)
})

// Value: protects=a file that is replaced by a rename after every read: the reader repeats the whole read exactly twice more (three reads in all, LINKED_FILE_REREAD_ATTEMPTS_MAX) and then refuses it as changed, a reason of its own that a caller words as "changed while Codebook read it, run the command again" and never as a file to fix or move; fails_when=the refusal is the plain failure (the learner is told to fix or move a file that is fine), the reader repeats without a bound, or it stops after the first read; no_claim=how Claude Code's own writes are timed (the stand-in writes at every open); seam=the reader's opener, handed to loadModule, renames a fresh file over the path after every real open because no order of file system calls places that change between two steps of the reader
test('refuses the read as changed when a new file is renamed over the path after every read', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const path = join(folder, '.mcp.json')
  await writeFile(path, FIRST_TEXT)
  let opens = 0
  const read = await loadReaderChangedDuringRead({
    afterOpen: async () => {
      opens += 1
      const replacement = join(folder, `.mcp.json.new-${opens}`)
      await writeFile(replacement, SECOND_TEXT)
      await rename(replacement, path)
    },
  })

  // Act
  const found = await read(path, LIMIT_BYTES)

  // Assert
  assert.equal(summaryOf(found, folder), 'refused as changed')
  assert.equal(opens, 3)
})

// Value: protects=a file removed after the reader opened it: the path leads to nothing now, so the read is refused as failed and the removed file's bytes are not reported as a declaration that stands; fails_when=the bytes of a file that is gone are handed out; no_claim=a file that comes back at once (the removal stays); seam=the reader's opener, handed to loadModule, removes the real file right after the real open because no order of file system calls places that change between two steps of the reader
test('refuses the read when the file is removed after it was read', async (context) => {
  // Arrange
  const folder = await realFolder(context)
  const path = join(folder, '.mcp.json')
  await writeFile(path, FIRST_TEXT)
  const read = await loadReaderChangedDuringRead({
    afterOpen: () => unlink(path),
  })

  // Act
  const found = await read(path, LIMIT_BYTES)

  // Assert
  assert.equal(summaryOf(found, folder), 'refused as failed')
})
