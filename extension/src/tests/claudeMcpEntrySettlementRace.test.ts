import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type { ClaudeMcpEntrySpec } from '../claudeMcpEntry'
import type * as ClaudeMcpEntryModule from '../claudeMcpEntry'
import * as atomicPrivateBytes from '../utils/atomicPrivateBytes'

import {
  mergeIntoFakeClaudeConfig,
  pointClaudeConfigAt,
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
/** A `codebook` server of the learner's own that another Claude Code session adds to the local scope of the home folder. */
const LOCAL_SCOPE_SERVER = { command: '/opt/project/own-codebook', args: [] }

/**
 * Makes the stand-in program, a private storage, a home folder and a managed folder (not created: no organization file stands), and points `CLAUDE_CONFIG_DIR` at the folder of the stand-in's `.claude.json`; the folders are removed and the variable is restored when the test ends.
 * @param context - The test context.
 * @returns The paths, the stand-in's files and the helpers a test reads its results with.
 * @example const paths = await fixture(context)
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-race-'))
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

/**
 * Turns the end of a step into text a test compares: what the step answered, or the sentence of its refusal.
 * @param run - The step's promise.
 * @returns The answer (`added`, `current`, …), or the refusal's message.
 * @example await outcomeOf(entry.ensureClaudeMcpEntry(...)) // => 'added' while no other scope holds a codebook server
 */
const outcomeOf = (run: Promise<string>): Promise<string> =>
  run.catch((error: Error) => error.message)

/**
 * The confirmed record of an entry added to the `.claude.json` of a fixture's configuration folder.
 * @param paths - The folders of {@link fixture}.
 * @returns The record's JSON value, without the mark of a record written before the add.
 * @example recordOf(paths) // => { command: '/usr/bin/node', args: [...], configPath: '/tmp/x/.claude.json', configTarget: '/private/tmp/x/.claude.json' }
 */
const recordOf = (paths: Paths) => ({
  ...SPEC,
  configPath: join(paths.directory, '.claude.json'),
  configTarget: join(paths.realDirectory, '.claude.json'),
})

/**
 * Loads a second copy of the entry module whose write of the confirmed record is followed by a change of the files, the way another Claude Code session acts while Codebook's write (with its fsync) is under way.
 * The change runs once, right after the first write of a record that is not pending: the add worked and the file was read back, and the next look at the file has not happened yet.
 * @param afterConfirmedWrite - What changes the files.
 * @returns The module.
 * @example const entry = await loadEntryChangedAfterConfirmedRecord(async () => addLocalServer())
 */
async function loadEntryChangedAfterConfirmedRecord(
  afterConfirmedWrite: () => Promise<void>,
): Promise<typeof ClaudeMcpEntryModule> {
  let hasChanged = false
  return loadModule<typeof ClaudeMcpEntryModule>(
    resolve(__dirname, '../claudeMcpEntry.js'),
    {
      './utils/atomicPrivateBytes': {
        ...atomicPrivateBytes,
        atomicPrivateBytes: async (
          ...args: Parameters<typeof atomicPrivateBytes.atomicPrivateBytes>
        ) => {
          await atomicPrivateBytes.atomicPrivateBytes(...args)
          // The pending record is written before the command, and only the record written after the read-back lacks its mark.
          if (hasChanged || JSON.parse(String(args[1])).pending === true) return
          hasChanged = true
          await afterConfirmedWrite()
        },
      },
    },
  )
}

/** Runs the setup's entry step of a module copy with the fixture's folders. */
const setUpWith = (entry: typeof ClaudeMcpEntryModule, paths: Paths) =>
  entry.ensureClaudeMcpEntry(
    paths.program,
    SPEC,
    paths.storageRoot,
    paths.homeRoot,
    paths.managedFolder,
  )

// Value: protects=a codebook server that another Claude Code session adds to the local scope of the home folder while Codebook writes the confirmed record: Claude Code uses that local server, so the setup is not reported done and the learner reads which server takes the place, while the confirmed record of the entry that stands is kept; fails_when=the local scope is read only before the record is written, so the stale answer says the setup is done although Claude Code runs the learner's server; no_claim=a real Claude Code program or the real timing (the local server is written by a stand-in for the other session, right after the record is written); seam=the write of the record, handed to loadModule
test(
  'Claude Code setup reports no setup done when a local-scope codebook server appears while the confirmed record is written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterConfirmedRecord(() =>
      mergeIntoFakeClaudeConfig(paths.state, {
        projects: {
          [paths.homeRoot]: { mcpServers: { codebook: LOCAL_SCOPE_SERVER } },
        },
      }),
    )
    // Act
    const message = await outcomeOf(setUpWith(entry, paths))
    // Assert
    assert.equal(
      message,
      `Codebook added its Claude Code MCP server named codebook to ${paths.state}, but another server named codebook (in the local scope of your home folder or in a .mcp.json there) takes its place, so Claude Code does not use Codebook's server and Codebook does not report the setup done. Codebook keeps the entry it added and its record: remove that other server yourself with claude mcp remove codebook (in its own scope), then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a configuration file that gives no answer at the look after the confirmed record was written (another program left half a JSON text): the setup refuses with the sentence of an unreadable file instead of reporting done on the earlier answer, and the confirmed record stays; fails_when=the earlier read is trusted and the setup reports done without knowing what Claude Code's file holds now, or the record is dropped although the add worked; no_claim=a real Claude Code program or the real timing (the half file is written by a stand-in for the other program, right after the record is written); seam=the write of the record, handed to loadModule
test(
  'Claude Code setup refuses and keeps its confirmed record when the configuration file is unreadable after the record is written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterConfirmedRecord(() =>
      writeFile(paths.state, '{ "mcpServers": '),
    )
    // Act
    const message = await outcomeOf(setUpWith(entry, paths))
    // Assert
    assert.equal(
      message,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} is not JSON. Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=an entry that another Claude Code session takes out of the user scope while Codebook writes the confirmed record: the entry is gone, so the setup is not reported done and the learner reads that the file changed, while the confirmed record stays for the next setup or removal to settle; fails_when=the earlier read is trusted and the setup reports an entry added that no longer stands; no_claim=a real Claude Code program or the real timing (the entry is removed by a stand-in for the other session, right after the record is written); seam=the write of the record, handed to loadModule
test(
  'Claude Code setup reports no setup done and keeps its confirmed record when the entry is gone after the record is written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterConfirmedRecord(() =>
      writeFakeClaudeConfig(paths.state, { mcpServers: {} }),
    )
    // Act
    const message = await outcomeOf(setUpWith(entry, paths))
    // Assert
    assert.equal(
      message,
      `Codebook could not tell whether Claude Code has a server named codebook: its configuration file ${paths.state} was replaced, or linked to another file, while Codebook worked on it. Run Codebook: Set Up AI Chat again.`,
    )
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.deepEqual(await paths.servers(), {})
  },
)

// Value: protects=the setup when nothing changes while the confirmed record is written: the second look finds the same user entry and no other scope, so the setup is reported done and the record is confirmed; fails_when=the second look refuses a file that did not change, so no setup ever finishes; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json); seam=the write of the record, handed to loadModule, changes a key the entry does not read
test(
  'Claude Code setup still reports the entry added when the file only gains an unrelated key while the confirmed record is written',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterConfirmedRecord(async () => {
      await mergeIntoFakeClaudeConfig(paths.state, {
        projects: {
          [join(paths.directory, 'elsewhere')]: {
            mcpServers: { codebook: stdioServer('/opt/other', []) },
          },
        },
      })
    })
    // Act
    const message = await outcomeOf(setUpWith(entry, paths))
    // Assert
    assert.equal(message, 'added')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
  },
)
