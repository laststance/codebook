import assert from 'node:assert/strict'
import {
  copyFile,
  mkdir,
  mkdtemp,
  open,
  readFile,
  realpath,
  rename,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE,
  CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE,
  claudeManagedFolder,
  ensureClaudeMcpEntry,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'
import type * as ClaudeMcpEntryModule from '../claudeMcpEntry'
import { CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES } from '../constants'
import * as readLinkedFile from '../utils/readLinkedFileWithinLimit'

import {
  mergeIntoFakeClaudeConfig,
  pointClaudeConfigAt,
  readFakeClaudeConfig,
  readFakeClaudeServers,
  stdioServer,
  writeFakeClaude,
  writeFakeClaudeConfig,
} from './utils/fakeClaudeProgram'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
}
const NEXT_SPEC: ClaudeMcpEntrySpec = {
  command: '/usr/bin/node',
  args: ['/ext/codebook-0.2.157/dist/claudeMcpBridge.js', '/private/agent'],
}
const REMOVE_COMMAND = 'Codebook: Remove Managed Claude Code Setup'
const SET_UP_COMMAND = 'Codebook: Set Up AI Chat'

/**
 * Makes the stand-in program, a private storage, a home folder and a managed folder (not created: no organization file stands), and points `CLAUDE_CONFIG_DIR` at the folder of the stand-in's `.claude.json`; the folders are removed and the variable is restored when the test ends.
 * @param context - The test context.
 * @returns The paths, the stand-in's files and the helpers a test reads its results with.
 * @example const paths = await fixture(context)
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-owner-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    managedFolder = join(directory, 'managed')
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  const fake = await writeFakeClaude(directory)
  pointClaudeConfigAt(context, fake.configDirectory)
  const verbs = async (): Promise<string[]> =>
    (await readFile(fake.log, 'utf8').catch(() => ''))
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line).verb)
  return {
    ...fake,
    directory,
    // The folder with its links resolved: a temporary folder is reached through `/var` and `/private/var` on macOS.
    realDirectory: await realpath(directory),
    storageRoot,
    homeRoot,
    managedFolder,
    verbs,
    servers: () => readFakeClaudeServers(fake.state),
    receiptPath: join(storageRoot, 'claude-mcp', 'entry.json'),
  }
}

type Paths = Awaited<ReturnType<typeof fixture>>

/** Runs the setup's entry step with the fixture's folders. */
const setUp = (paths: Paths, spec: ClaudeMcpEntrySpec) =>
  ensureClaudeMcpEntry(
    paths.program,
    spec,
    paths.storageRoot,
    paths.homeRoot,
    paths.managedFolder,
  )

/** Runs the removal's entry step with the fixture's folders. */
const takeAway = (paths: Paths) =>
  removeClaudeMcpEntry(
    paths.program,
    paths.storageRoot,
    paths.homeRoot,
    paths.managedFolder,
  )

/**
 * Turns the end of a step into text a test compares: the sentence of the refusal, or `finished` when none came.
 * @param run - The step's promise.
 * @returns The refusal's message, or `finished`.
 * @example await messageOf(takeAway(paths)) // => 'finished' after a removal that ran
 */
const messageOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'finished',
    (error: Error) => error.message,
  )

/**
 * The record Codebook writes for an entry it added to the `.claude.json` of the fixture's configuration folder.
 * @param paths - The fixture's folders.
 * @param spec - The entry that was added.
 * @returns The record's JSON value.
 * @example recordOf(paths, SPEC) // => { command: '/usr/bin/node', args: [...], configPath: '/tmp/x/.claude.json', configTarget: '/private/tmp/x/.claude.json' }
 */
const recordOf = (paths: Paths, spec: ClaudeMcpEntrySpec) => ({
  ...spec,
  configPath: join(paths.directory, '.claude.json'),
  configTarget: join(paths.realDirectory, '.claude.json'),
})

/**
 * The sentence the learner reads when the configuration file changed under a step.
 * @param path - The file the refusal names.
 * @param command - The command the learner runs again.
 * @returns The whole sentence.
 * @example changedSentence('/home/me/.claude.json', REMOVE_COMMAND) // => "Codebook could not tell … /home/me/.claude.json was replaced, or linked to another file, while Codebook worked on it. Run Codebook: Remove Managed Claude Code Setup again."
 */
const changedSentence = (path: string, command: string): string =>
  `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${path} was replaced, or linked to another file, while Codebook worked on it. Run ${command} again.`

/**
 * Loads a second copy of the entry module whose read of the configuration file is followed once by a change of that file, the way a dotfiles tool or another program changes it between Codebook's read and the `claude mcp` command that follows.
 * The change runs once, right after the first read that returned the file at `configTarget`.
 * @param configTarget - The resolved path of the configuration file the read opens.
 * @param afterRead - What changes the file.
 * @returns The module.
 * @example const entry = await loadEntryChangedAfterRead(paths.realDirectory + '/dotfiles/a.json', async () => relink())
 */
async function loadEntryChangedAfterRead(
  configTarget: string,
  afterRead: () => Promise<void>,
): Promise<typeof ClaudeMcpEntryModule> {
  let hasChanged = false
  return loadModule<typeof ClaudeMcpEntryModule>(
    resolve(__dirname, '../claudeMcpEntry.js'),
    {
      './utils/readLinkedFileWithinLimit': {
        ...readLinkedFile,
        readLinkedFileWithinLimit: async (path: string, limitBytes: number) => {
          const read = await readLinkedFile.readLinkedFileWithinLimit(
            path,
            limitBytes,
          )
          // Only the first read of the configuration file is followed by the change.
          if (
            !hasChanged &&
            read.status === 'read' &&
            read.target === configTarget
          ) {
            hasChanged = true
            await afterRead()
          }
          return read
        },
      },
    },
  )
}

/**
 * Makes a dotfiles folder with two files that both hold the given text, and links `.claude.json` of the configuration folder to the first, the way a dotfiles manager keeps it.
 * @param paths - The fixture's folders.
 * @param text - What both files hold.
 * @returns The two resolved paths and the function that re-points the link at the second file.
 * @example const { first, second, relink } = await linkConfigIntoDotfiles(paths, '{}')
 */
async function linkConfigIntoDotfiles(paths: Paths, text: string) {
  const dotfiles = join(paths.realDirectory, 'dotfiles')
  await mkdir(dotfiles)
  const first = join(dotfiles, 'claude-a.json'),
    second = join(dotfiles, 'claude-b.json')
  await writeFile(first, text)
  await writeFile(second, text)
  await symlink(first, paths.state)
  return {
    first,
    second,
    relink: async (): Promise<void> => {
      await unlink(paths.state)
      await symlink(second, paths.state)
    },
  }
}

// Value: protects=a learner's edit of Codebook's own entry: the server still names Codebook's command and arguments but carries "alwaysLoad": true, so the removal keeps it and its record and runs no claude mcp remove; fails_when=a field outside type, command, args and env is dropped on read, the entry then equals the record, and the removal deletes the learner's edit (alwaysLoad is lost); no_claim=a real Claude Code program or the fields a later Claude Code may add to a server itself (the VM check of 2.1.336 found exactly type, command, args and env); the stand-in keeps the entries in .claude.json
test(
  'Claude Code removal keeps an entry the learner extended with a field of their own, and its record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mergeIntoFakeClaudeConfig(paths.state, {
      mcpServers: {
        codebook: { ...stdioServer(SPEC.command, SPEC.args), alwaysLoad: true },
      },
    })
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await readFakeClaudeConfig(paths.state)).mcpServers, {
      codebook: {
        type: 'stdio',
        command: '/usr/bin/node',
        args: [
          '/ext/codebook-0.2.156/dist/claudeMcpBridge.js',
          '/private/agent',
        ],
        env: {},
        alwaysLoad: true,
      },
    })
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=the same edit under a setup for a new Node: the entry carries "alwaysLoad": true, so setup refuses it as the learner's and replaces nothing; fails_when=the stripped field makes the entry equal the record and setup replaces it by remove and add, which loses alwaysLoad; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json)
test(
  'Claude Code setup keeps an entry the learner extended with a field of their own instead of replacing it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mergeIntoFakeClaudeConfig(paths.state, {
      mcpServers: {
        codebook: { ...stdioServer(SPEC.command, SPEC.args), alwaysLoad: true },
      },
    })
    // Act
    const message = await messageOf(setUp(paths, NEXT_SPEC))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual((await readFakeClaudeConfig(paths.state)).mcpServers, {
      codebook: {
        type: 'stdio',
        command: '/usr/bin/node',
        args: [
          '/ext/codebook-0.2.156/dist/claudeMcpBridge.js',
          '/private/agent',
        ],
        env: {},
        alwaysLoad: true,
      },
    })
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=the learner's own codebook server in the older .config.json that Claude Code now uses: it equals the entry Codebook recorded for .claude.json in command and arguments, but the record names the other file, so the removal keeps it, runs no claude mcp remove, and keeps the record; fails_when=the record of one file authorizes the removal from another, and the learner's server is deleted from the file Claude Code uses; no_claim=a real Claude Code program (the stand-in removes from the active file the way claude mcp remove does)
test(
  'Claude Code removal keeps an equal entry in the older .config.json when the record names the .claude.json',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    const learners = stdioServer(SPEC.command, SPEC.args)
    await writeFakeClaudeConfig(paths.olderState, {
      mcpServers: { codebook: learners },
    })
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(
      (await readFakeClaudeServers(paths.olderState)).codebook,
      learners,
    )
    assert.deepEqual((await paths.servers()).codebook, learners)
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a setup that finds an equal entry in another file than the record names: the entry is current but not Codebook's, so the record goes and the removal keeps the entry afterwards; fails_when=the record stays, so the later removal deletes the learner's equal entry of the older .config.json; no_claim=a real Claude Code program (the stand-in keeps the entries in the active file)
test(
  'Claude Code setup drops the record that names another file than the one holding an equal entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    const learners = stdioServer(SPEC.command, SPEC.args)
    await writeFakeClaudeConfig(paths.olderState, {
      mcpServers: { codebook: learners },
    })
    // Act
    const change = await setUp(paths, SPEC)
    const recordAfterSetup = await readFile(paths.receiptPath, 'utf8').catch(
      (error: NodeJS.ErrnoException) => error.code,
    )
    const removal = await messageOf(takeAway(paths))
    // Assert
    assert.equal(change, 'current')
    assert.equal(recordAfterSetup, 'ENOENT')
    assert.equal(removal, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(
      (await readFakeClaudeServers(paths.olderState)).codebook,
      learners,
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a learner who set up with an earlier Codebook (a record with no file named): the entry in .claude.json of the configuration folder, where every earlier release added it, is still removed by the removal command; fails_when=old records are refused, so every learner who set up before this version can no longer remove or replace the entry through Codebook; no_claim=a record whose entry went to the older .config.json (the next test refuses that one)
test(
  'Claude Code removal still removes the entry of a record written before records named a file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    // Act
    const removal = await takeAway(paths)
    // Assert
    assert.equal(removal, 'removed')
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await paths.verbs(), ['add', 'remove'])
  },
)

// Value: protects=the same old record next to an older .config.json that Claude Code now uses and that holds an equal entry of the learner's: the old record cannot say which file it was written for, so it speaks for .claude.json only and the removal keeps the learner's entry; fails_when=an old record authorizes the removal from the active older file, and the learner's server is deleted; no_claim=a real Claude Code program (the stand-in removes from the active file)
test(
  'Claude Code removal keeps an equal entry of the active .config.json when the record is one written before records named a file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await writeFile(paths.receiptPath, JSON.stringify(SPEC))
    const learners = stdioServer(SPEC.command, SPEC.args)
    await writeFakeClaudeConfig(paths.olderState, {
      mcpServers: { codebook: learners },
    })
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual(
      (await readFakeClaudeServers(paths.olderState)).codebook,
      learners,
    )
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      SPEC,
    )
  },
)

// Value: protects=a .claude.json that is a dotfiles link re-pointed at another file: the entry Codebook added is in the first target, an equal entry stands in the second, and the removal keeps the second (the record names the first target); fails_when=only the spelled path is compared, so the removal deletes the entry of the file the link leads to now; no_claim=a real Claude Code program; the re-pointing happens before the removal starts, not during it (the next tests re-point during it)
test(
  'Claude Code removal keeps an equal entry behind a .claude.json link that now leads to another file',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const { second, relink } = await linkConfigIntoDotfiles(paths, '{}')
    await setUp(paths, SPEC)
    await copyFile(
      join(paths.realDirectory, 'dotfiles', 'claude-a.json'),
      second,
    )
    await relink()
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await readFakeClaudeServers(second)).codebook, {
      type: 'stdio',
      command: '/usr/bin/node',
      args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/private/agent'],
      env: {},
    })
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a link that a dotfiles manager re-points after Codebook read the file and before the removal's claude mcp remove: the read answered for the old file and the command would change the new one, so the removal refuses, runs no remove, and keeps the entry and its record; fails_when=the removal runs claude mcp remove although the path leads to another file than the one read; no_claim=a real dotfiles manager or the real timing (the re-pointing is placed by a stand-in for the read, right after it returns); seam=the read of the configuration file
test(
  'Claude Code removal refuses when the .claude.json link is re-pointed after the read and before the remove',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const { first, second, relink } = await linkConfigIntoDotfiles(paths, '{}')
    await setUp(paths, SPEC)
    await copyFile(first, second)
    const entry = await loadEntryChangedAfterRead(first, relink)
    // Act
    const message = await messageOf(
      entry.removeClaudeMcpEntry(
        paths.program,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      changedSentence(join(paths.directory, '.claude.json'), REMOVE_COMMAND),
    )
    assert.deepEqual((await readFakeClaudeServers(second)).codebook?.args, [
      '/ext/codebook-0.2.156/dist/claudeMcpBridge.js',
      '/private/agent',
    ])
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(JSON.parse(await readFile(paths.receiptPath, 'utf8')), {
      ...recordOf(paths, SPEC),
      configTarget: first,
    })
  },
)

// Value: protects=the setup's first entry under the same re-pointing: the read found no entry in the first file, the link now leads to the second, so setup refuses, runs no claude mcp add and writes no record; fails_when=setup adds the entry to a file it did not read, or writes a record for it; no_claim=a real dotfiles manager or the real timing (the re-pointing is placed by a stand-in for the read, right after it returns); seam=the read of the configuration file
test(
  'Claude Code setup refuses when the .claude.json link is re-pointed after the read and before the add',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const { first, second, relink } = await linkConfigIntoDotfiles(paths, '{}')
    const entry = await loadEntryChangedAfterRead(first, relink)
    // Act
    const message = await messageOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      changedSentence(join(paths.directory, '.claude.json'), SET_UP_COMMAND),
    )
    assert.equal(await readFile(second, 'utf8'), '{}')
    assert.deepEqual(await paths.verbs(), [])
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a configuration file replaced by another file at the same path after the read (a rename over it, the way a program rewrites its file): the read answered for the old file, so the removal refuses and runs no remove although the path and its resolved path did not change; fails_when=only the path is compared, so the removal runs against a file that was never read; no_claim=a real Claude Code program or the real timing (the replacement is placed by a stand-in for the read, right after it returns); seam=the read of the configuration file
test(
  'Claude Code removal refuses when a new file takes the place of the .claude.json after the read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    const entry = await loadEntryChangedAfterRead(
      join(paths.realDirectory, '.claude.json'),
      async () => {
        const replacement = join(paths.directory, 'replacement.json')
        await copyFile(paths.state, replacement)
        await rename(replacement, paths.state)
      },
    )
    // Act
    const message = await messageOf(
      entry.removeClaudeMcpEntry(
        paths.program,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(
      message,
      changedSentence(join(paths.directory, '.claude.json'), REMOVE_COMMAND),
    )
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=the older .config.json that exists when Claude Code picks it (existsSync) and is gone when Codebook opens it: the removal refuses, and never reads the .claude.json that Claude Code does not use, whose entry equals the record; fails_when=a missing file after the choice reads as no file, the .claude.json is judged instead, and a claude mcp remove runs against the older file; no_claim=a real vanishing file (the missing file is placed by a stand-in for the read of that file, which answers that nothing stands there); seam=the read of the configuration file
test(
  'Claude Code removal refuses when the older .config.json is gone after it was chosen, and never falls back to the .claude.json',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await writeFakeClaudeConfig(paths.olderState, { mcpServers: {} })
    const entry = await loadModule<typeof ClaudeMcpEntryModule>(
      resolve(__dirname, '../claudeMcpEntry.js'),
      {
        './utils/readLinkedFileWithinLimit': {
          ...readLinkedFile,
          readLinkedFileWithinLimit: async (path: string, limit: number) =>
            path === paths.olderState
              ? { status: 'absent' }
              : readLinkedFile.readLinkedFileWithinLimit(path, limit),
        },
      },
    )
    // Act
    const message = await messageOf(
      entry.removeClaudeMcpEntry(
        paths.program,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, changedSentence(paths.olderState, REMOVE_COMMAND))
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a replacement of Codebook's entry when Claude Code rewrites its file through a temporary file and a rename (a new inode after every command): the check before the add must accept the file Codebook's own remove rewrote, or no Node change ever reaches the entry; fails_when=the identity of the file is compared again after Codebook's own remove, so every replacement refuses; no_claim=a real Claude Code program (the stand-in renames over the file the way the real program is described to); seam=the stand-in's __rewriteByRename switch
test(
  'Claude Code setup replaces its entry when the program rewrites the .claude.json through a rename',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, { __rewriteByRename: true })
    await setUp(paths, SPEC)
    // Act
    const change = await setUp(paths, NEXT_SPEC)
    // Assert
    assert.equal(change, 'replaced')
    assert.deepEqual((await paths.servers()).codebook?.args, NEXT_SPEC.args)
    assert.deepEqual(await paths.verbs(), ['add', 'remove', 'add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, NEXT_SPEC),
    )
  },
)

// Value: protects=a server an organization provides under the name codebook (managedMcpServers of the managed settings): Claude Code connects that one before the user scope, so setup does not report Codebook's own entry current and refuses with the sentence for a server that is not Codebook's; fails_when=setup returns current while the chat reaches the organization's server and not Codebook's bridge; no_claim=a real Claude Code program or a configuration profile (only the managed-settings.json file is read; a profile or registry policy is no file)
test(
  'Claude Code setup refuses when an organization provides a codebook server although Codebook entry matches',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-settings.json'),
      JSON.stringify({
        managedMcpServers: {
          codebook: { type: 'http', url: 'https://mcp.example.com/mcp' },
        },
      }),
    )
    // Act
    const message = await messageOf(setUp(paths, SPEC))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=the removal next to a server an organization provides as codebook: the entry cannot be told from the organization's, so the removal keeps the entry in the user scope, the record and (through the caller) the launcher; fails_when=the removal matches the record and deletes the entry while the organization's server takes precedence; no_claim=a real Claude Code program or a configuration profile (only the managed-mcp.json file is read here)
test(
  'Claude Code removal keeps the entry and its record when an organization deploys a codebook server in managed-mcp.json',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      JSON.stringify({
        mcpServers: {
          codebook: { type: 'stdio', command: '/opt/org/codebook' },
        },
      }),
    )
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

/**
 * The sentence the learner reads when a managed-mcp.json takes the user scope out of use, written out so a change of its wording fails the tests.
 * @param path - The managed-mcp.json the sentence names.
 * @returns The whole sentence.
 * @example exclusiveSentence('/etc/claude-code/managed-mcp.json') // => "Your organization's managed-mcp.json at /etc/claude-code/managed-mcp.json controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file."
 */
const exclusiveSentence = (path: string): string =>
  `Your organization's managed-mcp.json at ${path} controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file.`

// Value: protects=the exclusive control of an organization's managed-mcp.json, even an empty one: while it stands Claude Code loads no user-scope server, so setup refuses with the sentence that names the file, runs no claude mcp add and writes no record; fails_when=setup adds an entry (and a record) that Claude Code never loads, and the chat then lacks Codebook's tools with no word why; no_claim=a real Claude Code program, which itself refuses the add with its enterprise-configuration message (the stand-in does not); seam=a managed folder that holds only {"mcpServers": {}}
test(
  'Claude Code setup refuses and adds no entry when the organization has an empty managed-mcp.json',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      JSON.stringify({ mcpServers: {} }),
    )
    // Act
    const message = await messageOf(setUp(paths, SPEC))
    // Assert
    assert.equal(
      message,
      exclusiveSentence(join(paths.managedFolder, 'managed-mcp.json')),
    )
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await paths.verbs(), [])
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a fresh check over an entry that was set up before the organization deployed a managed-mcp.json: the entry equals the spec, but Claude Code no longer loads it, so setup reports the refusal and not that the entry is current, and keeps the entry and its record for the removal; fails_when=setup answers current for an entry that never loads; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json)
test(
  'Claude Code setup does not report an entry current once a managed-mcp.json that names no codebook stands',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      JSON.stringify({ mcpServers: {} }),
    )
    // Act
    const message = await messageOf(setUp(paths, SPEC))
    // Assert
    assert.equal(
      message,
      exclusiveSentence(join(paths.managedFolder, 'managed-mcp.json')),
    )
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=a setup for a new Node under the same managed-mcp.json: the recorded entry would be replaced by one that never loads either, so setup refuses before its remove and the entry, its record and the Node it names stay as they were; fails_when=setup removes the old entry and adds a new one although neither loads; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json)
test(
  'Claude Code setup for a new Node replaces nothing while a managed-mcp.json names no codebook',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      JSON.stringify({
        mcpServers: { other: { type: 'stdio', command: '/opt/org/other' } },
      }),
    )
    // Act
    const message = await messageOf(setUp(paths, NEXT_SPEC))
    // Assert
    assert.equal(
      message,
      exclusiveSentence(join(paths.managedFolder, 'managed-mcp.json')),
    )
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(await paths.verbs(), ['add'])
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths, SPEC),
    )
  },
)

// Value: protects=the removal under a managed-mcp.json that names no codebook: the entry Codebook added never loads, so taking it away is harmless and the learner's Claude Code is left as it was before the setup; fails_when=the new refusal of the setup reaches the removal, and Codebook's own receipted entry and record stay for ever; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json); a guard that holds on the commits before it too (the removal never read this case as a refusal)
test(
  'Claude Code removal still removes its own entry and record while a managed-mcp.json names no codebook',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      JSON.stringify({ mcpServers: {} }),
    )
    // Act
    const removal = await takeAway(paths)
    // Assert
    assert.equal(removal, 'removed')
    assert.deepEqual(await paths.servers(), {})
    assert.deepEqual(await paths.verbs(), ['add', 'remove'])
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a managed-mcp.json that stands without any server table: it still takes control of the user scope, so setup refuses on its mere presence; fails_when=a file of {} reads as no managed file and setup adds an entry that never loads; no_claim=what Claude Code does with an invalid managed-mcp.json (the read refuses an unreadable one separately); seam=a managed folder that holds only {}
test(
  'Claude Code setup refuses when the organization has a managed-mcp.json with no server table',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(paths.managedFolder)
    await writeFile(join(paths.managedFolder, 'managed-mcp.json'), '{}')
    // Act
    const message = await messageOf(setUp(paths, SPEC))
    // Assert
    assert.equal(
      message,
      exclusiveSentence(join(paths.managedFolder, 'managed-mcp.json')),
    )
    assert.deepEqual(await paths.verbs(), [])
  },
)

// Value: protects=the sentence that fits: a managed-mcp.json that names no codebook beside a managed-settings.json that provides one: the organization's server loads, so the entry is another's and setup says that server is not Codebook's, not that nothing loads; fails_when=the exclusive-control sentence hides that a codebook server of the organization stands; no_claim=a real Claude Code program
test(
  'Claude Code setup names the organization server, not exclusive control, when managed-settings.json provides a codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(paths.managedFolder)
    await writeFile(
      join(paths.managedFolder, 'managed-mcp.json'),
      JSON.stringify({ mcpServers: {} }),
    )
    await writeFile(
      join(paths.managedFolder, 'managed-settings.json'),
      JSON.stringify({
        managedMcpServers: {
          codebook: { type: 'http', url: 'https://mcp.example.com/mcp' },
        },
      }),
    )
    // Act
    const message = await messageOf(setUp(paths, SPEC))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
    assert.deepEqual(await paths.verbs(), [])
  },
)

// Value: protects=a home .mcp.json that is a link into dotfiles and declares codebook: Claude Code uses it before the user scope, so the removal keeps the user-scope entry and its record although it equals the record; fails_when=the link is not followed, the file reads as absent, and the removal deletes the entry; no_claim=a real Claude Code program (the stand-in removes from .claude.json only)
test(
  'Claude Code removal keeps the entry when the home .mcp.json is a link to a file that declares codebook',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths, SPEC)
    const declaring = join(paths.directory, 'dotfiles-mcp.json')
    await writeFile(
      declaring,
      JSON.stringify({
        mcpServers: { codebook: { command: SPEC.command, args: SPEC.args } },
      }),
    )
    await symlink(declaring, join(paths.homeRoot, '.mcp.json'))
    // Act
    const message = await messageOf(takeAway(paths))
    // Assert
    assert.equal(message, CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a home .mcp.json larger than the read limit that may declare codebook: setup cannot see beside what it would add, so it refuses with the sentence that names the file and its size, runs no claude mcp add and writes no record; fails_when=an oversized file reads as declaring nothing, and setup adds an entry the home server then hides; no_claim=what the oversized file holds (it is a sparse file of zero bytes); seam=a sparse file of the limit plus one byte
test(
  'Claude Code setup refuses to add an entry when the home .mcp.json is larger than the read limit',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const mcpFile = join(paths.homeRoot, '.mcp.json')
    const file = await open(mcpFile, 'w')
    await file.truncate(CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES + 1)
    await file.close()
    // Act
    const message = await messageOf(setUp(paths, SPEC))
    // Assert
    assert.equal(
      message,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${mcpFile} is larger than 1 MiB. Fix or move that file, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(await paths.verbs(), [])
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=the folder where an organization deploys Claude Code's managed files on each system; fails_when=a system reads another system's folder, so the managed server of the organization goes unseen; no_claim=that the folders still are where Claude Code looks (Claude Code's managed-mcp page names them)
test('names the managed folder of each operating system', () => {
  // Arrange
  const platforms = ['darwin', 'linux', 'win32'] as const
  // Act
  const folders = platforms.map((platform) => claudeManagedFolder(platform))
  // Assert
  assert.deepEqual(folders, [
    '/Library/Application Support/ClaudeCode',
    '/etc/claude-code',
    'C:\\Program Files\\ClaudeCode',
  ])
})
