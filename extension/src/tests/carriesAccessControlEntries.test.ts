import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { promisify } from 'node:util'

import { carriesAccessControlEntries } from '../utils/carriesAccessControlEntries'
import type { BoundedQueryRunner } from '../utils/runBoundedQuery'

import { removeTestFolder } from './utils/removeTestFolder'

const MAC_ONLY = {
  skip:
    process.platform !== 'darwin' &&
    'macOS access control entries exist only on macOS',
}

/** What `/bin/ls -lde` prints for a folder without an access control entry. */
const PLAIN_LISTING =
  'drwx------  2 learner  staff  64 Dec  6 21:20 /storage/claude-mcp\n'

/** What `/bin/ls -lde` prints for a folder with an inherited entry for everyone. */
const LISTING_WITH_ENTRY =
  'drwx------  2 learner  staff  64 Dec  6 21:20 /storage/claude-mcp\n 0: group:everyone inherited allow add_file,delete_child,file_inherit,directory_inherit\n'

/**
 * Makes a temporary launcher folder with a pointer in it, removed with the test.
 * @param context - The test, which removes the folder afterwards.
 * @returns The folder, the pointer that stands in it and a launcher path where nothing stands.
 * @example const { folder, pointer, launcher } = await launcherFolder(context)
 */
async function launcherFolder(context: TestContext) {
  const storage = await mkdtemp(join(tmpdir(), 'codebook-access-control-'))
  context.after(() => removeTestFolder(storage))
  const folder = join(storage, 'claude-mcp')
  await mkdir(folder)
  const pointer = join(folder, 'current.json')
  await writeFile(pointer, '{"bridge":"/x.js"}')
  return { folder, pointer, launcher: join(folder, 'launcher.cjs') }
}

/**
 * Builds a runner that records its calls and answers one listing or one failure, in place of `/bin/ls`.
 * @param answer - What the program prints, or the failure it ends with.
 * @returns The runner and the program and arguments of each call.
 * @example answering({ stdout: PLAIN_LISTING })
 */
function answering(answer: { stdout: string } | Error): {
  run: BoundedQueryRunner
  calls: { file: string; queryArguments: string[] }[]
} {
  const calls: { file: string; queryArguments: string[] }[] = []
  return {
    calls,
    run: async (file, queryArguments) => {
      calls.push({ file, queryArguments })
      if (answer instanceof Error) throw answer
      return answer
    },
  }
}

// Value: protects=the read that tells whether another account can still reach Codebook's private folder on macOS: a listing that holds an entry line reads as carried, one without reads as none, and the folder is read by `/bin/ls -lde` at its absolute path with the folder itself (no link followed, no listing of its files); fails_when=an entry line is missed, a plain listing reads as carried, or the program is looked up elsewhere; seam=a stand-in runner answers fixed listings in place of `/bin/ls`; no_claim=the real program's output (the macOS test below reads it)
test('a macOS folder listing with an access control entry reads as carried and one without reads as none', async (context) => {
  // Arrange
  const { folder } = await launcherFolder(context)
  const refusalFolder = {
    subject: "Codebook's launcher folder",
    directory: folder,
  }
  const withEntry = answering({ stdout: LISTING_WITH_ENTRY })
  const plain = answering({ stdout: PLAIN_LISTING })
  // Act
  const isCarried = await carriesAccessControlEntries([folder], refusalFolder, {
    platform: 'darwin',
    run: withEntry.run,
  })
  const isPlainCarried = await carriesAccessControlEntries(
    [folder],
    refusalFolder,
    { platform: 'darwin', run: plain.run },
  )
  // Assert
  assert.equal(isCarried, true)
  assert.equal(isPlainCarried, false)
  assert.deepEqual(withEntry.calls, [
    { file: '/bin/ls', queryArguments: ['-lde', '--', folder] },
  ])
})

// Value: protects=Linux and Windows, where an owner-only mode needs no access control read (Linux masks named POSIX entries with the group bits; Windows keeps its own lists): no program runs and nothing counts as carried; fails_when=a program runs off macOS, or its failure there would refuse the folder; seam=a runner that fails the test when it is called; no_claim=a Linux file system with NFSv4 access control lists
test('off macOS no access control list is read and nothing counts as carried', async (context) => {
  // Arrange
  const { folder } = await launcherFolder(context)
  const refusalFolder = { subject: 'Agent folder', directory: folder }
  const neverRun = answering(new Error('no program may run off macOS'))
  // Act
  const onLinux = await carriesAccessControlEntries([folder], refusalFolder, {
    platform: 'linux',
    run: neverRun.run,
  })
  const onWindows = await carriesAccessControlEntries([folder], refusalFolder, {
    platform: 'win32',
    run: neverRun.run,
  })
  // Assert
  assert.equal(onLinux, false)
  assert.equal(onWindows, false)
  assert.deepEqual(neverRun.calls, [])
})

// Value: protects=the launcher's first setup on macOS, where the pointer or the launcher does not exist yet: a missing file is left out of the read, and with nothing standing no program runs, so `ls` never fails on a missing path and refuses the setup; fails_when=a missing path is handed to `ls` (its failure refuses every first setup) or a program runs for nothing; seam=a stand-in runner records the arguments; no_claim=a file that vanishes between the look and the read (`ls` then fails and the read refuses)
test('a file that does not exist is left out of the access control read, and nothing standing runs no program', async (context) => {
  // Arrange
  const { folder, pointer, launcher } = await launcherFolder(context)
  const refusalFolder = {
    subject: "Codebook's launcher folder",
    directory: folder,
  }
  const plain = answering({ stdout: PLAIN_LISTING })
  // Act
  const withPointer = await carriesAccessControlEntries(
    [pointer, launcher],
    refusalFolder,
    { platform: 'darwin', run: plain.run },
  )
  const withNothing = await carriesAccessControlEntries(
    [launcher],
    refusalFolder,
    { platform: 'darwin', run: plain.run },
  )
  // Assert
  assert.equal(withPointer, false)
  assert.equal(withNothing, false)
  assert.deepEqual(plain.calls, [
    { file: '/bin/ls', queryArguments: ['-lde', '--', pointer] },
  ])
})

// Value: protects=the fail-closed rule of the access control read: a read that fails (a hung program at its bound, a refusal) ends with one sentence that names the folder, the files read and the step, never with "no entries"; fails_when=a failed read passes as a folder without entries, so a folder another account can still change is trusted; seam=a stand-in runner fails with the message of `execFile`; no_claim=the wording of a real timeout of `/bin/ls`
test('an access control list that cannot be read refuses with one sentence that names the folder and the read', async (context) => {
  // Arrange
  const { folder, pointer } = await launcherFolder(context)
  const refusalFolder = {
    subject: "Codebook's launcher folder",
    directory: folder,
  }
  const failing = answering(
    new Error(
      `Command failed: /bin/ls -lde -- ${pointer}\nls: stand-in failure\n`,
    ),
  )
  // Act
  const failure = await carriesAccessControlEntries([pointer], refusalFolder, {
    platform: 'darwin',
    run: failing.run,
  }).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    failure,
    `Codebook's launcher folder could not be limited to your account: ${folder}. Reading the macOS access control entries of ${pointer} with /bin/ls -lde failed: Command failed: /bin/ls -lde -- ${pointer} ls: stand-in failure. Try again.`,
  )
})

// Value: protects=the read on a real macOS folder: `/bin/ls -lde` prints the entry `chmod +a` added for everyone, and the folder reads as carried, while the same kind of folder without one reads as none; fails_when=the real listing's entry line is not recognized; no_claim=other systems (skipped there)
test(
  'a real macOS folder with an entry for everyone reads as carried and one without reads as none',
  MAC_ONLY,
  async (context) => {
    // Arrange
    const { folder } = await launcherFolder(context)
    const plainFolder = join(folder, 'plain')
    await mkdir(plainFolder)
    await promisify(execFile)('/bin/chmod', [
      '+a',
      'everyone allow add_file,delete_child,file_inherit,directory_inherit',
      folder,
    ])
    const refusalFolder = { subject: 'Agent folder', directory: folder }
    // Act
    const isCarried = await carriesAccessControlEntries([folder], refusalFolder)
    const isPlainCarried = await carriesAccessControlEntries(
      [plainFolder],
      refusalFolder,
    )
    // Assert
    assert.equal(isCarried, true)
    assert.equal(isPlainCarried, false)
  },
)
