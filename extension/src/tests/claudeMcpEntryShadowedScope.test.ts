import assert from 'node:assert/strict'
import * as childProcess from 'node:child_process'
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  ensureClaudeMcpEntry,
  removeClaudeMcpEntry,
  type ClaudeMcpEntrySpec,
} from '../claudeMcpEntry'
import type * as ClaudeMcpEntryModule from '../claudeMcpEntry'

import {
  pointClaudeConfigAt,
  readFakeClaudeConfig,
  readFakeClaudeServers,
  readFakeClaudeVerbs,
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
/** A server of the learner's own that holds the name codebook in a scope that Claude Code uses before the user scope. */
const OTHER_SCOPE_SERVER = { command: '/opt/project/own-codebook', args: [] }
/**
 * What the learner reads when the removal meets a server that equals a record that cannot show that Codebook added it, written out so a change of its wording fails the tests: the command that takes the server away names the configuration file it edits and the folder that `CLAUDE_CONFIG_DIR` names.
 * @param file - The configuration file in effect and the folder that holds it, as the stand-in's `state` and `configDirectory` give them.
 * @returns The whole sentence.
 * @example unprovenRemovalSentence({ state: '/tmp/x/.claude.json', configDirectory: '/tmp/x' }) // => 'Codebook keeps the Claude Code MCP server named codebook and its record: … To take it away, run CLAUDE_CONFIG_DIR=/tmp/x claude mcp remove codebook --scope user in a terminal (it edits /tmp/x/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again.'
 */
const unprovenRemovalSentence = (file: {
  state: string
  configDirectory: string
}): string =>
  `Codebook keeps the Claude Code MCP server named codebook and its record: the record cannot show that Codebook added this server (an earlier release wrote it without a configuration file, or Codebook stopped before it confirmed its own add), so Codebook cannot tell whether an earlier release added the server or you did. To take it away, run CLAUDE_CONFIG_DIR=${file.configDirectory} claude mcp remove codebook --scope user in a terminal (it edits ${file.state}, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again.`

/**
 * Makes the stand-in program, a private storage, a home folder and a managed folder (not created: no organization file stands), and points `CLAUDE_CONFIG_DIR` at the folder of the stand-in's `.claude.json`; the folders are removed and the variable is restored when the test ends.
 * @param context - The test context.
 * @returns The paths, the stand-in's files and the helpers a test reads its results with.
 * @example const paths = await fixture(context)
 */
async function fixture(context: {
  after: (callback: () => Promise<void>) => void
}) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-shadow-'))
  context.after(() => removeTestFolder(directory))
  const storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    managedFolder = join(directory, 'managed')
  await mkdir(storageRoot)
  await mkdir(homeRoot)
  const fake = await writeFakeClaude(directory)
  pointClaudeConfigAt(context, fake.configDirectory)
  const verbs = () => readFakeClaudeVerbs(fake.log)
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
const setUp = (paths: Paths) =>
  ensureClaudeMcpEntry(
    paths.program,
    SPEC,
    paths.storageRoot,
    paths.homeRoot,
    paths.managedFolder,
  )

/** Runs the removal's entry step with the fixture's folders. */
const takeAway = (paths: Paths) =>
  removeClaudeMcpEntry(paths.storageRoot, paths.homeRoot).then(
    ({ entry }) => entry,
  )

/**
 * Turns the end of a step into text a test compares: what the step answered, or the sentence of its refusal.
 * @param run - The step's promise.
 * @returns The answer (`removed`, `current`, …), or the refusal's message.
 * @example await outcomeOf(takeAway(paths)) // => 'manual-removal-needed' while Codebook's entry stands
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
 * The sentence the learner reads when Codebook's own add worked and a server of the learner's own scope (the local scope of the home folder, the home `.mcp.json`) with the same name takes its place, written out so a change of its wording fails the tests.
 * @param paths - The folders of {@link fixture}.
 * @returns The whole sentence, which names the file the entry was added to.
 * @example shadowedAddSentence(paths) // => 'Codebook added its Claude Code MCP server named codebook to /tmp/x/.claude.json, but another server named codebook …'
 */
const shadowedAddSentence = (paths: Paths): string =>
  `Codebook added its Claude Code MCP server named codebook to ${paths.state}, but another server named codebook (in the local scope of your home folder or in a .mcp.json there) takes its place, so Claude Code does not use Codebook's server and Codebook does not report the setup done. Codebook keeps the entry it added and its record: remove that other server yourself with claude mcp remove codebook (in its own scope), then run Codebook: Set Up AI Chat again.`

/**
 * The sentence the learner reads when Codebook's own add worked and a server that the learner's organization provides (a managed file) with the same name takes its place: Claude Code does not let the learner remove such a server, so the sentence names the administrator and no `claude mcp remove`. Written out so a change of its wording fails the tests.
 * @param paths - The folders of {@link fixture}.
 * @returns The whole sentence, which names the file the entry was added to.
 * @example organizationShadowedAddSentence(paths) // => 'Codebook added its Claude Code MCP server named codebook to /tmp/x/.claude.json, but a server named codebook that your organization provides …'
 */
const organizationShadowedAddSentence = (paths: Paths): string =>
  `Codebook added its Claude Code MCP server named codebook to ${paths.state}, but a server named codebook that your organization provides (in a managed file) takes its place, so Claude Code does not use Codebook's server and Codebook does not report the setup done. Codebook keeps the entry it added and its record. Claude Code does not let you remove a server your organization provides: contact your administrator about it, then run Codebook: Set Up AI Chat again.`

/**
 * Loads a second copy of the entry module whose `claude mcp add` is followed by a change of the files, the way the learner or another program acts while the command runs.
 * @param after - What changes the files once the command ended.
 * @returns The module.
 * @example const entry = await loadEntryChangedAfterAdd(async () => writeFile(mcpFile, '{}'))
 */
async function loadEntryChangedAfterAdd(
  after: () => Promise<void>,
): Promise<typeof ClaudeMcpEntryModule> {
  const runCommand = promisify(childProcess.execFile)
  // The module wraps `execFile` with `promisify`, which reads this custom form.
  const execFile = Object.assign(
    () => {
      throw new Error('the entry module runs commands through promisify')
    },
    {
      [promisify.custom]: async (
        program: string,
        args: string[],
        options: childProcess.ExecFileOptions,
      ) => {
        try {
          return await runCommand(program, args, options)
        } finally {
          if (args[1] === 'add') await after()
        }
      },
    },
  )
  return loadModule<typeof ClaudeMcpEntryModule>(
    resolve(__dirname, '../claudeMcpEntry.js'),
    { 'node:child_process': { ...childProcess, execFile } },
    {},
    {
      './utils/runMcpProgram': resolve(__dirname, '../utils/runMcpProgram.js'),
    },
  )
}

// Value: protects=a learner who removed Codebook's recorded entry with claude mcp remove codebook --scope user while a codebook server of their own stands in the .mcp.json of the home folder: the next removal finds the recorded entry gone from the user scope of the recorded file and clears the record, leaving the project server alone; fails_when=the home server hides the user scope, the removal refuses as for a server Codebook did not add, and the record can never be cleared (the removal can never finish); no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json); the launcher, which no removal deletes (the setup tests cover it)
test(
  'Claude Code removal clears the record once the learner removed the recorded entry although the home .mcp.json declares a codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    const mcpFile = join(paths.homeRoot, '.mcp.json')
    const mcpText = JSON.stringify({
      mcpServers: { codebook: OTHER_SCOPE_SERVER },
    })
    await writeFile(mcpFile, mcpText)
    // The learner took the recorded entry out of the user scope by hand.
    await writeFakeClaudeConfig(paths.state, { mcpServers: {} })
    // Act
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(removal, 'removed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.equal(await readFile(mcpFile, 'utf8'), mcpText)
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=the same removal when the codebook server of the learner's own stands in the local scope of the home folder (projects.<home>.mcpServers of Claude Code's file): the user scope of the recorded file decides, the record is cleared and the local server stays; fails_when=a local-scope server hides the user scope, so the removal refuses for ever after the recorded entry is gone; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json)
test(
  'Claude Code removal clears the record once the learner removed the recorded entry although the home folder has a local-scope codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: {},
      projects: {
        [paths.homeRoot]: { mcpServers: { codebook: OTHER_SCOPE_SERVER } },
      },
    })
    // Act
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(removal, 'removed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
    assert.deepEqual(await paths.verbs(), ['add'])
    // The removal changed no file of Claude Code: the learner's local-scope server stands as they wrote it.
    assert.deepEqual(await readFakeClaudeConfig(paths.state), {
      mcpServers: {},
      projects: {
        [paths.homeRoot]: { mcpServers: { codebook: OTHER_SCOPE_SERVER } },
      },
    })
  },
)

// Value: protects=the removal while the recorded entry still stands in the user scope and a codebook server of the learner's own stands in the home folder's local scope: Codebook keeps entry and record and names claude mcp remove codebook --scope user, which takes out only the recorded user entry; fails_when=the removal refuses as for a server Codebook did not add, so the learner is never told which command takes out Codebook's own entry; no_claim=a real Claude Code program (the stand-in keeps the entries in .claude.json)
test(
  'Claude Code removal names the manual command for the recorded entry although the home folder has a local-scope codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await setUp(paths)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: stdioServer(SPEC.command, SPEC.args) },
      projects: {
        [paths.homeRoot]: { mcpServers: { codebook: OTHER_SCOPE_SERVER } },
      },
    })
    // Act
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(removal, 'manual-removal-needed')
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=a record that proves nothing (it is still pending) while a server of another scope holds the name: the user scope is empty, so the removal drops the record and reports nothing set up; fails_when=the other scope hides the empty user scope and a record that proves nothing stays for ever; no_claim=how a pending record comes to stand (the setup tests cover it)
test(
  'Claude Code removal drops a pending record when the user scope is empty although the home .mcp.json declares a codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await mkdir(join(paths.storageRoot, 'claude-mcp'))
    await writeFile(
      paths.receiptPath,
      JSON.stringify({ ...recordOf(paths), pending: true }),
    )
    await writeFile(
      join(paths.homeRoot, '.mcp.json'),
      JSON.stringify({ mcpServers: { codebook: OTHER_SCOPE_SERVER } }),
    )
    // Act
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(removal, 'not-installed')
    await assert.rejects(readFile(paths.receiptPath), { code: 'ENOENT' })
  },
)

// Value: protects=a codebook server that appears in the home folder's .mcp.json while claude mcp add runs: the add worked and the entry stands in the user scope of the recorded file, so the confirmed record stays, but Claude Code uses the home server, so the setup is not reported done and the learner reads which server takes the place; fails_when=the shadowed entry is taken for an add that did not happen, the record is dropped while the entry stands, and the setup says the file changed; no_claim=a real Claude Code program or the real timing (the file is created by a stand-in for the command, right after it ends); seam=the child process that runs claude mcp
test(
  'Claude Code setup keeps its record and reports no setup done when a home .mcp.json server named codebook appears while the add runs',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterAdd(() =>
      writeFile(
        join(paths.homeRoot, '.mcp.json'),
        JSON.stringify({ mcpServers: { codebook: OTHER_SCOPE_SERVER } }),
      ),
    )
    // Act
    const message = await outcomeOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, shadowedAddSentence(paths))
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
    assert.deepEqual(await paths.verbs(), ['add'])
  },
)

// Value: protects=the record that the shadowed add kept: once the learner removed the other server, the setup finds Codebook's entry current and the removal names the command for it as Codebook's own entry; fails_when=the record was dropped, so the entry Codebook added reads as a server of the learner's and the removal refuses it as one Codebook did not add; no_claim=a real Claude Code program or the real timing (the file is created by a stand-in for the command, right after it ends); seam=the child process that runs claude mcp
test(
  'Claude Code removal still treats the entry as its own after a shadowed add once the other server is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const mcpFile = join(paths.homeRoot, '.mcp.json')
    const entry = await loadEntryChangedAfterAdd(() =>
      writeFile(
        mcpFile,
        JSON.stringify({ mcpServers: { codebook: OTHER_SCOPE_SERVER } }),
      ),
    )
    await entry
      .ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      )
      .catch(() => undefined)
    // The learner removed the other server by hand.
    await writeFile(mcpFile, JSON.stringify({ mcpServers: {} }))
    // Act
    const change = await outcomeOf(setUp(paths))
    const removal = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(change, 'current')
    assert.equal(removal, 'manual-removal-needed')
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
  },
)

// Value: protects=an organization's managed-settings.json that starts to provide a codebook server while claude mcp add runs: Claude Code uses that server, so the setup is not reported done, and the confirmed record of the entry that stands is kept; fails_when=the entry is taken for an add that did not happen and the record is dropped while it stands; no_claim=a real Claude Code program, a configuration profile or the real timing (the file is created by a stand-in for the command, right after it ends); seam=the child process that runs claude mcp
test(
  'Claude Code setup keeps its record and reports no setup done when an organization starts to provide a codebook server while the add runs',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterAdd(async () => {
      await mkdir(paths.managedFolder)
      await writeFile(
        join(paths.managedFolder, 'managed-settings.json'),
        JSON.stringify({
          managedMcpServers: {
            codebook: { type: 'http', url: 'https://mcp.example.com/mcp' },
          },
        }),
      )
    })
    // Act
    const message = await outcomeOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, organizationShadowedAddSentence(paths))
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
  },
)

// Value: protects=a failed claude mcp add whose result cannot be read afterwards (Claude Code's file holds half a JSON text, as a killed process leaves it): the record stays pending, so it proves no ownership, and once the file reads again the removal refuses the equal entry as one Codebook cannot tell who added; fails_when=the record is dropped before the look at the file succeeds, so the unknown result is settled as a learner's entry and the removal says that Codebook did not add it; no_claim=a file that is unreadable for another reason (the unit cases of the read name them); seam=__garbleConfigAfterAdd makes the stand-in leave half a file after the add
test(
  'Claude Code removal says it cannot tell who added the entry after a failed add whose result could not be read',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, {
      __addThenFail: true,
      __garbleConfigAfterAdd: true,
    })
    await setUp(paths).catch(() => undefined)
    // The file reads again, and the entry the failed add wrote stands in it.
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: { codebook: stdioServer(SPEC.command, SPEC.args) },
    })
    // Act
    const message = await outcomeOf(takeAway(paths))
    // Assert
    assert.equal(message, unprovenRemovalSentence(paths))
    assert.deepEqual((await paths.servers()).codebook?.args, SPEC.args)
  },
)

/** What the learner reads when a managed file of the learner's organization provides a server named codebook before any add: Claude Code does not let the learner remove such a server, so the sentence names the administrator and no `claude mcp remove`. */
const ORGANIZATION_SENTENCE =
  "Your organization provides a Claude Code MCP server named codebook in a managed file, and Claude Code uses it in place of a server of that name in your user scope, so Codebook adds nothing and keeps your organization's server. Claude Code does not let you remove a server your organization provides: contact your administrator about it, then run Codebook: Set Up AI Chat again."

/** A `managed-settings.json` text of an organization that provides a server named codebook (Claude Code's `managedMcpServers` key). */
const ORGANIZATION_PROVIDES_CODEBOOK = JSON.stringify({
  managedMcpServers: {
    codebook: { type: 'http', url: 'https://mcp.example.com/mcp' },
  },
})

/**
 * Writes the managed files of an organization into the fixture's managed folder.
 * @param paths - The folders of {@link fixture}.
 * @param files - File names (relative to the managed folder) and their texts.
 * @example await writeManagedFiles(paths, { 'managed-settings.json': ORGANIZATION_PROVIDES_CODEBOOK })
 */
async function writeManagedFiles(
  paths: Paths,
  files: Record<string, string>,
): Promise<void> {
  await mkdir(paths.managedFolder)
  for (const [name, text] of Object.entries(files))
    await writeFile(join(paths.managedFolder, name), text)
}

// Value: protects=a learner whose local scope holds a codebook server while the organization provides one too: Claude Code connects the organization's server above the local scope (Claude Code's scope hierarchy), so removing the learner's own server would change nothing, and the setup sends the learner to the administrator and never to claude mcp remove; fails_when=the sentence tells the learner to remove their own server first, which leaves the organization's server in charge and ends with the administrator sentence one run later; no_claim=a real Claude Code program or a managed server that comes from a configuration profile or a registry policy (Codebook reads files only)
test(
  'Claude Code setup names the administrator when the local scope and an organization both provide a codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: {},
      projects: {
        [paths.homeRoot]: { mcpServers: { codebook: OTHER_SCOPE_SERVER } },
      },
    })
    await writeManagedFiles(paths, {
      'managed-settings.json': ORGANIZATION_PROVIDES_CODEBOOK,
    })
    // Act
    const message = await outcomeOf(setUp(paths))
    // Assert
    assert.equal(message, ORGANIZATION_SENTENCE)
    assert.deepEqual(await paths.verbs(), [])
  },
)

// Value: protects=the same learner whose codebook server stands in the .mcp.json of the home folder instead of the local scope: the organization's server is the one Claude Code connects, so the setup names the administrator; fails_when=the home .mcp.json hides the managed files, so the learner is told to remove a server whose removal changes nothing; no_claim=a real Claude Code program
test(
  'Claude Code setup names the administrator when the home .mcp.json and an organization both provide a codebook server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(
      join(paths.homeRoot, '.mcp.json'),
      JSON.stringify({ mcpServers: { codebook: OTHER_SCOPE_SERVER } }),
    )
    await writeManagedFiles(paths, {
      'managed-settings.json': ORGANIZATION_PROVIDES_CODEBOOK,
    })
    // Act
    const message = await outcomeOf(setUp(paths))
    // Assert
    assert.equal(message, ORGANIZATION_SENTENCE)
    assert.deepEqual(await paths.verbs(), [])
  },
)

// Value: protects=a learner whose local scope holds a codebook server while the organization's managed-mcp.json (exclusive control, no codebook in it) stands: Claude Code loads no server of the learner's scopes then, so the setup names the managed-mcp.json and the administrator, never a removal of the learner's own server; fails_when=the local-scope server hides the exclusive file and the learner is told to remove a server that no longer loads; no_claim=a real Claude Code program
test(
  'Claude Code setup names the managed-mcp.json when the local scope holds a codebook server and the organization controls the servers exclusively',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFakeClaudeConfig(paths.state, {
      mcpServers: {},
      projects: {
        [paths.homeRoot]: { mcpServers: { codebook: OTHER_SCOPE_SERVER } },
      },
    })
    await writeManagedFiles(paths, {
      'managed-mcp.json': JSON.stringify({ mcpServers: {} }),
    })
    // Act
    const message = await outcomeOf(setUp(paths))
    // Assert
    assert.equal(
      message,
      `Your organization's managed-mcp.json at ${join(paths.managedFolder, 'managed-mcp.json')} controls which MCP servers Claude Code loads, so a codebook entry that Codebook adds would not load. Ask your administrator to add Codebook's server to that file.`,
    )
    assert.deepEqual(await paths.verbs(), [])
  },
)

// Value: protects=an add that worked while the home .mcp.json and an organization's managed settings both came to provide a codebook server: the organization's server is the one Claude Code connects, so the setup is not reported done and the sentence names the administrator, with the record of the entry that stands kept; fails_when=the learner's home server hides the organization's, so the sentence tells the learner to remove a server whose removal changes nothing; no_claim=a real Claude Code program or the real timing (the files are created by a stand-in for the command, right after it ends); seam=the child process that runs claude mcp
test(
  'Claude Code setup names the administrator when a home .mcp.json server and an organization server both appear while the add runs',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const entry = await loadEntryChangedAfterAdd(async () => {
      await writeFile(
        join(paths.homeRoot, '.mcp.json'),
        JSON.stringify({ mcpServers: { codebook: OTHER_SCOPE_SERVER } }),
      )
      await writeManagedFiles(paths, {
        'managed-settings.json': ORGANIZATION_PROVIDES_CODEBOOK,
      })
    })
    // Act
    const message = await outcomeOf(
      entry.ensureClaudeMcpEntry(
        paths.program,
        SPEC,
        paths.storageRoot,
        paths.homeRoot,
        paths.managedFolder,
      ),
    )
    // Assert
    assert.equal(message, organizationShadowedAddSentence(paths))
    assert.deepEqual(
      JSON.parse(await readFile(paths.receiptPath, 'utf8')),
      recordOf(paths),
    )
  },
)
