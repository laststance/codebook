import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import * as antigravityMcpEntry from '../antigravityMcpEntry'
import { readAntigravityEntryRecord } from '../antigravityMcpEntry'
import {
  ANTIGRAVITY_NODE_FAILURE_SENTENCE,
  ANTIGRAVITY_WINDOWS_SENTENCE,
  antigravityRemovalMessage,
  refreshAntigravity,
  removeAntigravitySetup,
  setUpAntigravity,
  type AntigravitySetupInput,
  type AntigravitySetupResult,
} from '../antigravitySetup'
import type * as AntigravitySetupModule from '../antigravitySetup'
import * as skillDeployment from '../cursorSkillDeployment'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { writeSkillReferences } from './utils/writeSkillReferences'

const executeFile = promisify(execFile)

const POSIX_ONLY = { skip: process.platform === 'win32' }

const PUBLISHER_MARKER = '{{CODEBOOK_PUBLISHER_PATH}}'
const SKILL = `---\nname: codebook\ndescription: Explain a current study.\nmetadata:\n  version: "1.0.0"\n---\n\nPublish with node ${PUBLISHER_MARKER}.\n`

/** The config of an editor on its first launch: the editor creates it as a 0-byte file (experiment E1). */
const EMPTY_CONFIG = ''
/** A config of a learner who already uses another MCP server. */
const CONFIG_WITH_OTHER_SERVER = `{\n  "mcpServers": {\n    "other-server": {\n      "command": "other-server",\n      "args": []\n    }\n  }\n}\n`

/**
 * Prepares one isolated Antigravity install: an extension folder with its bundled skill, a private storage, a home folder whose `.gemini/config/mcp_config.json` holds the given bytes, an executable that stands in for the external Node, and a logging stand-in for Antigravity's own `agy` program, which no Codebook step may run.
 * @param context - The test, which removes the folder afterwards.
 * @param config - The bytes of `mcp_config.json`; the file is absent when left out.
 * @returns The folders, the file's path, what the call of `agy` left (`agyLog`), the entry Codebook asks for (hard-coded layout, this install's paths) and `input`, which builds the setup's input.
 * @example const paths = await fixture(context, EMPTY_CONFIG)
 */
async function fixture(
  context: { after: (callback: () => Promise<void>) => void },
  config?: string | Buffer,
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-antigravity-'))
  context.after(() => removeTestFolder(directory))
  const extensionPath = join(directory, 'extension'),
    storageRoot = join(directory, 'storage'),
    homeRoot = join(directory, 'home'),
    nodePath = join(directory, 'bin', 'node'),
    agyLog = join(directory, 'agy-calls.log')
  const configFolder = join(homeRoot, '.gemini', 'config'),
    configPath = join(configFolder, 'mcp_config.json')
  await mkdir(join(extensionPath, 'skills', 'codebook'), { recursive: true })
  await writeFile(join(extensionPath, 'skills', 'codebook', 'SKILL.md'), SKILL)
  await writeFile(
    join(extensionPath, 'skills', 'codebook', 'publish-wiki.mjs'),
    'console.log("publisher");\n',
  )
  await writeSkillReferences(join(extensionPath, 'skills', 'codebook'))
  await mkdir(storageRoot)
  await mkdir(configFolder, { recursive: true })
  if (config !== undefined) await writeFile(configPath, config)
  await mkdir(join(directory, 'bin'))
  await writeFile(nodePath, '#!/bin/sh\n')
  await chmod(nodePath, 0o755)
  // The editor's own program is not on PATH, and no step may run it by its path either.
  const agyFolder = join(homeRoot, '.gemini', 'bin')
  await mkdir(agyFolder, { recursive: true })
  await writeFile(
    join(agyFolder, 'agy'),
    `#!/bin/sh\necho "$@" >> '${agyLog}'\n`,
  )
  await chmod(join(agyFolder, 'agy'), 0o755)
  const launcherPath = join(storageRoot, 'antigravity-mcp', 'launcher.cjs'),
    agentFolder = join(storageRoot, 'agent')
  // Paths enter JSON text through JSON.stringify: a Windows path holds backslashes, which a bare interpolation turns into invalid JSON.
  const quoted = {
    node: JSON.stringify(nodePath),
    launcher: JSON.stringify(launcherPath),
    agent: JSON.stringify(agentFolder),
  }
  return {
    directory,
    extensionPath,
    storageRoot,
    homeRoot,
    nodePath,
    configPath,
    agyLog,
    agyFolder,
    launcherPath,
    agentFolder,
    skillPath: join(homeRoot, '.gemini', 'config', 'skills', 'codebook'),
    /** The three paths of the entry as JSON string literals. */
    quoted,
    /** The whole file as Copy Entry copies it for an empty config. */
    fileText: `{\n  "mcpServers": {\n    "codebook": {\n      "command": ${quoted.node},\n      "args": [\n        ${quoted.launcher},\n        ${quoted.agent},\n        "antigravity"\n      ]\n    }\n  }\n}`,
    /** The member as Copy Entry copies it for a config that holds other servers. */
    memberText: `"codebook": {\n  "command": ${quoted.node},\n  "args": [\n    ${quoted.launcher},\n    ${quoted.agent},\n    "antigravity"\n  ]\n}`,
    /** The entry as the sentences quote it, on one line. */
    entryOneLine: `{"command":${quoted.node},"args":[${quoted.launcher},${quoted.agent},"antigravity"]}`,
    input: (
      overrides: Partial<AntigravitySetupInput> = {},
    ): AntigravitySetupInput => ({
      extensionPath,
      storageRoot,
      homeRoot,
      platform: 'darwin',
      resolveNode: async () => nodePath,
      ...overrides,
    }),
  }
}

/** Tells whether a path exists, without following a link. @example await exists('/tmp/x') // => false */
const exists = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => true,
    () => false,
  )

/** Answers the text a waiting setup asks the learner to copy; an empty text for any other answer. @example copyTextOf({ state: 'ready' }) // => '' */
const copyTextOf = (result: AntigravitySetupResult): string =>
  result.state === 'waiting' ? result.copyText : ''

/** Answers the sentence of a waiting setup; an empty text for any other answer. @example messageOf({ state: 'ready' }) // => '' */
const messageOf = (result: AntigravitySetupResult): string =>
  result.state === 'waiting' ? result.message : ''

/** Answers the one-line spelling of the whole file the setup shows for an entry that names the given Node, as the sentence quotes it. @example wholeFileOneLine(paths) // => '{"mcpServers":{"codebook":{…}}}' */
const wholeFileOneLine = (
  paths: Awaited<ReturnType<typeof fixture>>,
  command = paths.nodePath,
): string =>
  `{"mcpServers":{"codebook":{"command":${JSON.stringify(command)},"args":[${paths.quoted.launcher},${paths.quoted.agent},"antigravity"]}}}`

// Value: protects=a learner whose MCP config already holds exactly the entry Codebook asks for (pasted earlier): setup ends ready, places the skill and the launcher, remembers the entry as the one it handed out, and writes nothing in the file; fails_when=setup asks for a paste again, rewrites the file (its bytes change), or reports ready without placing the skill and the launcher; no_claim=that Antigravity starts the server (the native check does); the external Node is an executable stand-in
test('setup ends ready when the config already holds the entry, and never writes the config', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, `${paths.fileText}\n`)
  const before = await readFile(paths.configPath)
  // Act
  const result = await setUpAntigravity(paths.input())
  // Assert
  assert.deepEqual(result, { state: 'ready' })
  assert.deepEqual(await readFile(paths.configPath), before)
  assert.equal(await exists(join(paths.skillPath, 'SKILL.md')), true)
  assert.equal(await exists(paths.launcherPath), true)
  const record = JSON.parse(
    await readFile(
      join(paths.storageRoot, 'antigravity-mcp', 'entry.json'),
      'utf8',
    ),
  )
  assert.deepEqual(record, {
    command: paths.nodePath,
    args: [paths.launcherPath, paths.agentFolder, 'antigravity'],
    state: 'handed-out',
  })
})

// Value: protects=the common first run: the editor created an empty 0-byte config, so Codebook places its skill and launcher, writes nothing, and hands the learner the whole file to paste with the next step (Check Again); once the learner pasted it, a new setup ends ready; fails_when=the config is written by Codebook, the entry is shown as a member of a file that does not exist, ready comes before the file holds the entry, or the pasted entry is refused; no_claim=the buttons (the window tests cover them) and that Antigravity loads the server (native check)
test('an empty config ends setup waiting with the whole file to paste, and ready only after the learner pasted it', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  // Act
  const waiting = await setUpAntigravity(paths.input())
  const fileAfterWaiting = await readFile(paths.configPath, 'utf8')
  const recordWhileWaiting = JSON.parse(
    await readFile(
      join(paths.storageRoot, 'antigravity-mcp', 'entry.json'),
      'utf8',
    ),
  )
  await writeFile(paths.configPath, paths.fileText)
  const ready = await setUpAntigravity(paths.input())
  // Assert
  assert.deepEqual(waiting, {
    state: 'waiting',
    configPath: paths.configPath,
    copyText: paths.fileText,
    message: `Codebook placed its skill for Antigravity. To connect the Agent panel, put this in ~/.gemini/config/mcp_config.json, which is empty and which Codebook never writes: ${wholeFileOneLine(paths)}. Copy Entry copies the whole file. Save the file, then choose Check Again.`,
  })
  assert.equal(fileAfterWaiting, '')
  assert.equal(recordWhileWaiting.state, 'waiting')
  assert.deepEqual(ready, { state: 'ready' })
  assert.equal(await readFile(paths.configPath, 'utf8'), paths.fileText)
})

// Value: protects=a learner who already uses MCP servers: Codebook leaves their file byte for byte, names the member to add inside mcpServers (not a whole file that would replace their servers), and accepts the file once the member is there; fails_when=any byte of the learner's file changes, the whole-file text is offered for a file that holds a server, or the member is not accepted after the learner added it; no_claim=that Antigravity keeps the other servers when the learner edits the file by hand
test('a config holding another server ends setup waiting with the member to add, leaving the file untouched', async (context) => {
  // Arrange
  const paths = await fixture(context, CONFIG_WITH_OTHER_SERVER)
  const before = await readFile(paths.configPath)
  // Act
  const waiting = await setUpAntigravity(paths.input())
  const after = await readFile(paths.configPath)
  await writeFile(
    paths.configPath,
    `{\n  "mcpServers": {\n    "other-server": { "command": "other-server", "args": [] },\n    ${paths.memberText}\n  }\n}\n`,
  )
  const ready = await setUpAntigravity(paths.input())
  // Assert
  assert.deepEqual(waiting, {
    state: 'waiting',
    configPath: paths.configPath,
    copyText: paths.memberText,
    message: `Codebook placed its skill for Antigravity. Codebook left ~/.gemini/config/mcp_config.json as it is, and never writes it. To connect the Agent panel, add this member inside mcpServers there: "codebook": ${paths.entryOneLine}. Copy Entry copies the member. Save the file, then choose Check Again.`,
  })
  assert.deepEqual(after, before)
  assert.deepEqual(ready, { state: 'ready' })
})

// Value: protects=a codebook server of the learner's own (not the entry Codebook asks for): setup refuses before it places anything, says which parts differ without printing a value (an argument can hold a credential), keeps the file byte for byte, and shows the entry that would replace it; fails_when=the file changes, a skill or launcher is placed, the learner's command or argument appears in the sentence, or setup reports ready; no_claim=a codebook server that merely equals Codebook's entry with extra fields (the next test)
test('a codebook server of the learner is refused before anything is placed, naming what differs and no value', async (context) => {
  // Arrange
  const paths = await fixture(
    context,
    `{\n  "mcpServers": {\n    "codebook": { "command": "/usr/local/bin/their-server", "args": ["--serve", "--port", "9"] }\n  }\n}\n`,
  )
  const before = await readFile(paths.configPath)
  // Act
  const refusal = await setUpAntigravity(paths.input()).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    refusal,
    `The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its command, its arguments), and Codebook did not add it. Codebook left the file as it is and placed nothing. Replace the codebook server there with "codebook": ${paths.entryOneLine}, or delete that server (its key is "codebook" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
  )
  assert.deepEqual(await readFile(paths.configPath), before)
  assert.deepEqual(await readdir(paths.storageRoot), [])
  assert.equal(
    await exists(join(paths.homeRoot, '.gemini', 'config', 'skills')),
    false,
  )
})

// Value: protects=a codebook server that equals Codebook's entry but turned off or carrying an environment is not taken for Codebook's (a turned-off server never starts; an environment changes what runs); fails_when=such a server counts as the expected entry, so setup reports ready for a server that will not start; no_claim=that the editor honors the disabled flag (native check)
test('a codebook server with the same command and arguments but turned off or with extra fields is refused', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const entryParts = `"command": ${paths.quoted.node}, "args": [${paths.quoted.launcher}, ${paths.quoted.agent}, "antigravity"]`
  const turnedOff = `{ "mcpServers": { "codebook": { ${entryParts}, "disabled": true } } }`
  const withEnvironment = `{ "mcpServers": { "codebook": { ${entryParts}, "env": { "A": "b" } } } }`
  const messages: string[] = []
  // Act
  for (const text of [turnedOff, withEnvironment]) {
    await writeFile(paths.configPath, text)
    messages.push(
      await setUpAntigravity(paths.input()).then(
        () => 'ready',
        (error: Error) => error.message,
      ),
    )
  }
  // Assert
  assert.match(
    messages[0] ?? '',
    /^The codebook entry in ~\/\.gemini\/config\/mcp_config\.json is not the one Codebook needs \(its disabled setting\), and Codebook did not add it\./,
  )
  assert.match(
    messages[1] ?? '',
    /^The codebook entry in ~\/\.gemini\/config\/mcp_config\.json is not the one Codebook needs \(fields Codebook does not write\), and Codebook did not add it\./,
  )
})

// Value: protects=an entry Codebook handed out that stops matching (the external Node moved): setup says so in its own words, keeps the file byte for byte and still shows the entry that fits; fails_when=the stale entry is taken for the learner's (the sentence says Codebook did not add it) or for current (setup reports ready, and the server fails to start with no message in the panel); no_claim=how the Node moved
test('an entry Codebook handed out that names another Node is refused as out of date', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  const before = await readFile(paths.configPath)
  const otherNode = join(paths.storageRoot, '..', 'bin', 'node-26')
  await writeFile(otherNode, '#!/bin/sh\n')
  await chmod(otherNode, 0o755)
  // Act
  const refusal = await setUpAntigravity(
    paths.input({ resolveNode: async () => otherNode }),
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.match(
    String(refusal),
    /^The codebook entry in ~\/\.gemini\/config\/mcp_config\.json is the one Codebook handed out earlier, but it no longer matches this installation \(its command\)\. Codebook left the file as it is and placed nothing\./,
  )
  assert.deepEqual(await readFile(paths.configPath), before)
})

// Value: protects=a config that cannot be used (not UTF-8, not JSON, no object, an mcpServers that is no object, a folder, too large) being refused by name before anything is placed, with the file left as it is and a way out; fails_when=setup reads such a file as an empty one and offers the whole file for pasting over it, places a skill, or throws a raw parser error; no_claim=every shape of broken JSON
test('a config that cannot be used is refused naming the file, and nothing is placed', async (context) => {
  // Arrange
  const cases: Array<[string, string | Buffer | 'folder', string]> = [
    [
      'not UTF-8',
      Buffer.from([0xff, 0xfe, 0x7b]),
      'it is not UTF-8 text. Codebook left it as it is and placed nothing. Save it as UTF-8, then run Codebook: Set Up AI Chat again.',
    ],
    [
      'not JSON',
      '{"mcpServers": ',
      'it is not valid JSON. Codebook left it as it is and placed nothing. Fix the file, then run Codebook: Set Up AI Chat again.',
    ],
    [
      'array',
      '[]',
      'it does not hold a JSON object whose mcpServers, when present, is an object. Codebook left it as it is and placed nothing. Fix the file, then run Codebook: Set Up AI Chat again.',
    ],
    [
      'mcpServers is no object',
      '{"mcpServers": []}',
      'it does not hold a JSON object whose mcpServers, when present, is an object. Codebook left it as it is and placed nothing. Fix the file, then run Codebook: Set Up AI Chat again.',
    ],
    [
      'folder',
      'folder',
      'it is not a regular file. Codebook left it as it is and placed nothing. Replace it with a regular file (a link to one is fine), then run Codebook: Set Up AI Chat again.',
    ],
    [
      'larger than 1 MiB',
      ' '.repeat(1_048_577),
      'it is larger than 1 MiB. Codebook left it as it is and placed nothing. Trim it to the servers you use, then run Codebook: Set Up AI Chat again.',
    ],
  ]
  const messages: string[] = []
  // Act
  for (const [name, bytes] of cases) {
    const paths = await fixture(context)
    if (bytes === 'folder') await mkdir(paths.configPath)
    else await writeFile(paths.configPath, bytes)
    messages.push(
      `${name}: ${await setUpAntigravity(paths.input()).then(
        () => 'ready or waiting',
        (error: Error) => error.message,
      )}`,
    )
    assert.deepEqual(await readdir(paths.storageRoot), [], name)
  }
  // Assert
  assert.deepEqual(
    messages,
    cases.map(
      ([name, , sentence]) =>
        `${name}: Codebook could not use ~/.gemini/config/mcp_config.json: ${sentence}`,
    ),
  )
})

// Value: protects=a learner without a Node.js 24 or later on their machine (Antigravity's own Node 22 cannot run the bridge): setup refuses before it places anything, names the program and how to install it; fails_when=setup places the skill and launcher and the learner gets a connection that never starts, or the program's own error text reaches the learner; no_claim=a real failed lookup (the stand-in rejects)
test('setup refuses without an external Node.js 24 or later and places nothing', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  // Act
  const refusal = await setUpAntigravity(
    paths.input({
      resolveNode: async () => {
        throw new Error('spawn node ENOENT: /secret/path')
      },
    }),
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(refusal, ANTIGRAVITY_NODE_FAILURE_SENTENCE)
  assert.equal(
    ANTIGRAVITY_NODE_FAILURE_SENTENCE,
    "Codebook could not find the program node, version 24 or later, which its Antigravity server runs on: Antigravity's own Node.js is older. Install Node.js 24 or later from nodejs.org (or set codebook.nodeExecutable to it), then run Codebook: Set Up AI Chat again. Nothing was placed for Antigravity.",
  )
  assert.deepEqual(await readdir(paths.storageRoot), [])
  assert.equal(
    await exists(join(paths.homeRoot, '.gemini', 'config', 'skills')),
    false,
  )
})

// Value: protects=Windows learners reading that the Antigravity bridge needs a process listing they do not have, before anything is placed; fails_when=setup places a skill and a launcher on Windows; no_claim=Windows support
test('setup on Windows refuses with its sentence and places nothing', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  // Act
  const refusal = await setUpAntigravity(
    paths.input({ platform: 'win32' }),
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(refusal, ANTIGRAVITY_WINDOWS_SENTENCE)
  assert.deepEqual(await readdir(paths.storageRoot), [])
})

// Value: protects=a skill folder the learner keeps under the name codebook: setup refuses with the skill's sentence, places no launcher and leaves the config as it is; fails_when=the launcher is placed beside a skill that was refused, or the folder changes; no_claim=the skill refusal's wording (the skill tests cover it)
test("a codebook skill folder that is not Codebook's is refused and no launcher is placed", async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  await mkdir(paths.skillPath, { recursive: true })
  await writeFile(join(paths.skillPath, 'SKILL.md'), 'My own codebook skill')
  // Act
  const refusal = await setUpAntigravity(paths.input()).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.match(
    String(refusal),
    new RegExp(`^A codebook skill directory already exists in Antigravity: `),
  )
  assert.equal(await exists(paths.launcherPath), false)
  assert.equal(await readFile(paths.configPath, 'utf8'), '')
  assert.equal(
    await readFile(join(paths.skillPath, 'SKILL.md'), 'utf8'),
    'My own codebook skill',
  )
})

// Value: protects=the one promise that Codebook never runs Antigravity's own program: across a setup that waits, a setup that is ready, a window-load refresh and a removal, the logging `agy` (on PATH and at ~/.gemini/bin/agy) is never started, so no `mcp add` can overwrite a learner's server and no `mcp remove` can delete another entry (Issue 412, decisions D3 version 2 and D13); fails_when=any step runs `agy`, by path or by PATH; no_claim=that no other program runs (the stand-in is the only one watched)
test(
  "no step of setup, refresh or removal ever runs the editor's own agy program",
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    // A learner's shell may hold the program on PATH; it is put there for this test only.
    const originalPath = process.env.PATH
    process.env.PATH = `${paths.agyFolder}${delimiter}${originalPath ?? ''}`
    try {
      // Act
      await setUpAntigravity(paths.input())
      await writeFile(paths.configPath, paths.fileText)
      await setUpAntigravity(paths.input())
      await refreshAntigravity(paths.input())
      await removeAntigravitySetup(paths.input())
    } finally {
      process.env.PATH = originalPath
    }
    // Assert
    assert.equal(await exists(paths.agyLog), false)
  },
)

// Value: protects=the removal of an Antigravity setup whose entry still stands: the skill goes, the entry and Codebook's record stay, the config is left byte for byte, and the sentence names the command and the file that remove the entry and when the Agent panel loses the tools; once the learner took the entry out, a second removal forgets the record; fails_when=the removal edits or deletes the config, runs a program, forgets the record while the entry stands, or leaves the record after the entry is gone; no_claim=that `agy mcp remove` works (the native check runs it by hand)
test('removal takes the skill, names the command for the entry that stands, and forgets its record once the entry is gone', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  const before = await readFile(paths.configPath)
  // Act
  const first = await removeAntigravitySetup(paths.input())
  const configAfterFirst = await readFile(paths.configPath)
  const recordAfterFirst = await exists(
    join(paths.storageRoot, 'antigravity-mcp', 'entry.json'),
  )
  await writeFile(paths.configPath, '{\n  "mcpServers": {}\n}\n')
  const second = await removeAntigravitySetup(paths.input())
  // Assert
  assert.deepEqual(first, { entry: 'manual-removal-needed', skill: 'removed' })
  assert.equal(
    antigravityRemovalMessage(first),
    "Codebook removed its skill from Antigravity. Codebook's codebook entry still stands in ~/.gemini/config/mcp_config.json, and Codebook never removes it. Run ~/.gemini/bin/agy mcp remove codebook in a terminal, or delete that server from the file yourself; the Agent panel then loses Codebook's tools at the agent's next turn. Run Codebook: Remove Antigravity Setup again afterwards so Codebook forgets its record.",
  )
  assert.deepEqual(configAfterFirst, before)
  assert.equal(recordAfterFirst, true)
  assert.deepEqual(second, { entry: 'removed', skill: 'already-removed' })
  assert.equal(
    antigravityRemovalMessage(second),
    'The codebook entry is gone from ~/.gemini/config/mcp_config.json, so Codebook forgot its record of it.',
  )
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    false,
  )
})

// Value: protects=a learner who changed Codebook's entry or replaced it with a server of their own after setup: the removal forgets its record, keeps their server byte for byte and says that nothing was removed; fails_when=the changed server is named as Codebook's to remove, or the file changes; no_claim=the wording for an entry the learner never changed (the test above)
test('removal keeps a codebook server the learner changed and forgets its record', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  const learnersFile = `{\n  "mcpServers": {\n    "codebook": { "command": "/usr/local/bin/their-server", "args": [] }\n  }\n}\n`
  await writeFile(paths.configPath, learnersFile)
  // Act
  const removal = await removeAntigravitySetup(paths.input())
  // Assert
  assert.deepEqual(removal, {
    entry: 'record-cleared-entry-kept',
    skill: 'removed',
  })
  assert.equal(
    antigravityRemovalMessage(removal),
    'Codebook removed its skill from Antigravity. Codebook forgot its record of the codebook entry it handed out: the codebook server in ~/.gemini/config/mcp_config.json now is not that one (it was changed or replaced), so it is yours, Codebook keeps it, and nothing was removed.',
  )
  assert.equal(await readFile(paths.configPath, 'utf8'), learnersFile)
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    false,
  )
})

// Value: protects=a setup that never got its entry (the record only says Codebook waited) ending cleanly at removal, and a storage that never ran the setup saying so; fails_when=the removal claims an entry it never saw, leaves the waiting record behind, or says nothing for a storage with nothing set up; no_claim=the wording for an entry that stands
test('removal stops waiting for an entry that never came, and says so when nothing was set up', async (context) => {
  // Arrange
  const waited = await fixture(context, EMPTY_CONFIG)
  await setUpAntigravity(waited.input())
  const neverSetUp = await fixture(context, EMPTY_CONFIG)
  // Act
  const whileWaiting = await removeAntigravitySetup(waited.input())
  const nothing = await removeAntigravitySetup(neverSetUp.input())
  // Assert
  assert.deepEqual(whileWaiting, { entry: 'waiting-cleared', skill: 'removed' })
  assert.equal(
    antigravityRemovalMessage(whileWaiting),
    'Codebook removed its skill from Antigravity. Codebook stopped waiting for the codebook entry it had shown you; ~/.gemini/config/mcp_config.json holds none.',
  )
  assert.equal(
    antigravityRemovalMessage(nothing),
    'Codebook had set up nothing in Antigravity.',
  )
})

// Value: protects=a removal that cannot read the learner's config keeping Codebook's record and saying how to go on, while the independent skill removal still happens and is reported; fails_when=the record is dropped for a file nobody could read, or the skill is left because the file failed; no_claim=other unreadable shapes (the setup test covers them)
test('removal with an unreadable config keeps the record, still removes the skill and says so', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  await writeFile(paths.configPath, '{"mcpServers": ')
  // Act
  const refusal = await removeAntigravitySetup(paths.input()).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    refusal,
    'Codebook could not use ~/.gemini/config/mcp_config.json: it is not valid JSON. Codebook left it as it is and kept its record of the entry. Fix the file, then run Codebook: Remove Antigravity Setup again. The skill was removed.',
  )
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    true,
  )
  assert.equal(await exists(join(paths.skillPath, 'SKILL.md')), false)
})

// Value: protects=an extension update reaching Antigravity: at window load the launcher's pointer names the installation that loaded, so the entry the learner pasted (which names only the launcher) keeps starting the current bridge; a storage that never ran the setup is left alone; fails_when=the pointer keeps naming the old install folder, or a window that never ran the setup gets a folder or a launcher; no_claim=that Antigravity restarts the server (it starts it at the next window load)
test('the window-load refresh points the launcher at this installation and leaves a never-set-up storage alone', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  const neverSetUp = await fixture(context, EMPTY_CONFIG)
  await setUpAntigravity(paths.input())
  const newInstall = join(paths.storageRoot, '..', 'extension-next')
  await mkdir(join(newInstall, 'skills', 'codebook'), { recursive: true })
  await writeFile(join(newInstall, 'skills', 'codebook', 'SKILL.md'), SKILL)
  await writeFile(
    join(newInstall, 'skills', 'codebook', 'publish-wiki.mjs'),
    'console.log("publisher");\n',
  )
  await writeSkillReferences(join(newInstall, 'skills', 'codebook'))
  // Act
  const refreshed = await refreshAntigravity(
    paths.input({ extensionPath: newInstall }),
  )
  const untouched = await refreshAntigravity(neverSetUp.input())
  // Assert
  assert.equal(refreshed, 'refreshed')
  assert.deepEqual(
    JSON.parse(
      await readFile(
        join(paths.storageRoot, 'antigravity-mcp', 'current.json'),
        'utf8',
      ),
    ),
    { bridge: join(newInstall, 'dist', 'claudeMcpBridge.js') },
  )
  assert.equal(untouched, 'none')
  assert.deepEqual(await readdir(neverSetUp.storageRoot), [])
})

// Value: protects=a learner whose versioned Node was upgraded or removed after they pasted the entry and a setup found it in the file: the window-load refresh shows one sentence with the way out, because Antigravity starts nothing and shows no message for a command that no longer exists (experiment E1); fails_when=no warning, a warning with a path in it, or a warning for a Node that still starts; no_claim=that the entry fails to start (native check)
test(
  'the window-load refresh warns once when the Node of the recorded entry is gone',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    await setUpAntigravity(paths.input())
    await writeFile(paths.configPath, paths.fileText)
    await setUpAntigravity(paths.input())
    const whileNodeStands = await refreshAntigravity(paths.input())
    await rm(paths.nodePath)
    // Act
    const warning = await refreshAntigravity(paths.input()).then(
      () => undefined,
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(whileNodeStands, 'refreshed')
    assert.equal(
      warning,
      "The Node.js program that Codebook's Antigravity server runs on is no longer there. Run Codebook: Set Up AI Chat again.",
    )
  },
)

// Value: protects=the launcher Codebook places for Antigravity: it starts the bridge file its pointer names and passes the agent folder and the `antigravity` word on, so the bridge words its refusals for Antigravity; when Codebook is gone from the pointer it writes Antigravity's own sentence (the command that removes the entry), not Claude Code's; fails_when=the arguments are lost, the launcher names `claude mcp remove`, or a missing bridge starts nothing and says nothing; no_claim=a real Antigravity start
test(
  "the placed launcher starts the bridge with the agent folder and the antigravity word, and says Antigravity's sentence when the bridge is gone",
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    await setUpAntigravity(paths.input())
    const recordedArguments = join(
      paths.storageRoot,
      '..',
      'bridge-arguments.json',
    )
    const stubBridge = join(paths.storageRoot, '..', 'stub-bridge.cjs')
    await writeFile(
      stubBridge,
      `require('node:fs').writeFileSync(${JSON.stringify(recordedArguments)}, JSON.stringify(process.argv.slice(2)))`,
    )
    const pointer = join(paths.storageRoot, 'antigravity-mcp', 'current.json')
    await writeFile(pointer, JSON.stringify({ bridge: stubBridge }))
    const entryArguments = [
      paths.launcherPath,
      paths.agentFolder,
      'antigravity',
    ]
    // Act
    await executeFile(process.execPath, entryArguments)
    await writeFile(
      pointer,
      JSON.stringify({ bridge: join(paths.storageRoot, 'gone.js') }),
    )
    const gone = await executeFile(process.execPath, entryArguments).then(
      () => undefined,
      (error: { code: number; stderr: string }) => error,
    )
    // Assert
    assert.deepEqual(JSON.parse(await readFile(recordedArguments, 'utf8')), [
      paths.agentFolder,
      'antigravity',
    ])
    assert.equal(gone?.code, 1)
    assert.equal(
      gone?.stderr,
      'Codebook is no longer installed where this MCP server points. Run Codebook: Set Up AI Chat in Antigravity, or remove this server with ~/.gemini/bin/agy mcp remove codebook.\n',
    )
  },
)

// Value: protects=a learner whose `node` on PATH is a link (Homebrew, a version manager, or a folder inside a repository checkout) while the entry goes into a user-wide config: the entry names the real path of the Node that passed the version check, never the link, so a later checkout or install that changes what the link leads to changes nothing that every Antigravity window runs (Discussion 410); fails_when=the entry names a link of PATH; no_claim=that the real path survives a Node upgrade (it does not: the window-load warning of the test below names that case); the Node is an executable stand-in
test(
  'the entry names the real path of the verified Node, never a link of PATH that leads to it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    const checkoutBin = join(
      paths.directory,
      'checkout',
      'node_modules',
      '.bin',
    )
    await mkdir(checkoutBin, { recursive: true })
    await symlink(paths.nodePath, join(checkoutBin, 'node'))
    const originalPath = process.env.PATH
    process.env.PATH = `${checkoutBin}${delimiter}${originalPath ?? ''}`
    let waiting: AntigravitySetupResult
    try {
      // Act
      waiting = await setUpAntigravity(paths.input())
    } finally {
      process.env.PATH = originalPath
    }
    // Assert
    assert.equal(copyTextOf(waiting), paths.fileText)
    assert.equal(copyTextOf(waiting).includes(checkoutBin), false)
  },
)

// Value: protects=a learner who pressed Check Again with the entry pasted but not saved: the second answer says the saved file still lacks the entry (it is not the same notice again), and every waiting sentence says to save the file first; a later removal of the entry from a file that held it is a fresh waiting with no such lead; fails_when=the second notice is word for word the first, or a sentence leaves out the save step; no_claim=the buttons (the window tests cover them)
test('a second setup that finds the saved file still without the entry says Check Again did not find it', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  const waitingSentence = `Codebook placed its skill for Antigravity. To connect the Agent panel, put this in ~/.gemini/config/mcp_config.json, which is empty and which Codebook never writes: ${wholeFileOneLine(paths)}. Copy Entry copies the whole file. Save the file, then choose Check Again.`
  // Act
  const first = await setUpAntigravity(paths.input())
  const second = await setUpAntigravity(paths.input())
  await writeFile(paths.configPath, paths.fileText)
  const ready = await setUpAntigravity(paths.input())
  await writeFile(paths.configPath, '{\n  "mcpServers": {}\n}\n')
  const afterTheLearnerRemovedIt = await setUpAntigravity(paths.input())
  // Assert
  assert.equal(messageOf(first), waitingSentence)
  assert.equal(
    messageOf(second),
    `Check Again did not find Codebook's entry in the saved file. ${waitingSentence}`,
  )
  assert.deepEqual(ready, { state: 'ready' })
  assert.equal(messageOf(afterTheLearnerRemovedIt), waitingSentence)
})

// Value: protects=a config that changes between the first look and the second look inside the lock (the learner saved a broken file, or a codebook server of their own, while the skill and the launcher were placed): the refusal says they are placed and the file was left as it is, never "placed nothing", and the first look's sentences stay; fails_when=the second refusal says nothing was placed while the skill and the launcher stand, or the file changes; seam=the deployment of the skill (loaded module) rewrites the config, as a save of the learner between the two looks would; no_claim=a real concurrent save
test('a config that becomes unusable while the skill and the launcher are placed is refused saying they are already placed', async (context) => {
  // Arrange
  const learnerServer = `{"mcpServers":{"codebook":{"command":"/usr/local/bin/their-server","args":["--serve"]}}}`
  const cases: Array<
    [string, string, (paths: Awaited<ReturnType<typeof fixture>>) => string]
  > = [
    [
      'not valid JSON',
      '{"mcpServers": ',
      () =>
        'Codebook could not use ~/.gemini/config/mcp_config.json: it is not valid JSON. Codebook left it as it is; its skill and launcher are already placed. Fix the file, then run Codebook: Set Up AI Chat again.',
    ],
    [
      'a codebook server of the learner',
      learnerServer,
      (paths) =>
        `The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its command, its arguments), and Codebook did not add it. Codebook left the file as it is; its skill and launcher are already placed. Replace the codebook server there with "codebook": ${paths.entryOneLine}, or delete that server (its key is "codebook" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
    ],
  ]
  for (const [name, changedConfig, expectedSentence] of cases) {
    const paths = await fixture(context, EMPTY_CONFIG)
    const setupModule = await loadModule<typeof AntigravitySetupModule>(
      resolve(__dirname, '../antigravitySetup.js'),
      {
        './cursorSkillDeployment': {
          ...skillDeployment,
          deployAntigravitySkill: async (
            ...deployment: Parameters<
              typeof skillDeployment.deployAntigravitySkill
            >
          ) => {
            const placed = await skillDeployment.deployAntigravitySkill(
              ...deployment,
            )
            await writeFile(paths.configPath, changedConfig)
            return placed
          },
        },
      },
      { Error },
    )
    // Act
    const message = await setupModule.setUpAntigravity(paths.input()).then(
      () => 'ready or waiting',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(message, expectedSentence(paths), name)
    assert.equal(await readFile(paths.configPath, 'utf8'), changedConfig, name)
    assert.equal(await exists(join(paths.skillPath, 'SKILL.md')), true, name)
    assert.equal(await exists(paths.launcherPath), true, name)
    assert.equal(
      await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
      false,
      name,
    )
  }
})

// Value: protects=a learner whose mcp_config.json holds other settings and no mcpServers (for example {"settings":{}}): the notice asks for an mcpServers member at the top level, with exactly that member to copy, not for a member "inside mcpServers" that does not exist; the file is left byte for byte and the pasted member is accepted; fails_when=the sentence or the copied text tells the learner to add the codebook member inside an mcpServers object that is not there, or the file changes; no_claim=that the learner's other settings keep their meaning in the editor
test('a config with other settings and no mcpServers is asked for a top-level mcpServers member', async (context) => {
  // Arrange
  const paths = await fixture(context, '{"settings":{}}')
  const before = await readFile(paths.configPath)
  // Act
  const waiting = await setUpAntigravity(paths.input())
  const after = await readFile(paths.configPath)
  await writeFile(
    paths.configPath,
    `{"settings":{},\n${copyTextOf(waiting)}\n}\n`,
  )
  const ready = await setUpAntigravity(paths.input())
  // Assert
  assert.equal(
    messageOf(waiting),
    `Codebook placed its skill for Antigravity. Codebook left ~/.gemini/config/mcp_config.json as it is, and never writes it. It holds no mcpServers yet, so to connect the Agent panel add this member at the top level of the file, beside your other settings: "mcpServers": {"codebook":${paths.entryOneLine}}. Copy Entry copies the member. Save the file, then choose Check Again.`,
  )
  assert.equal(
    copyTextOf(waiting),
    `"mcpServers": {\n  "codebook": {\n    "command": ${paths.quoted.node},\n    "args": [\n      ${paths.quoted.launcher},\n      ${paths.quoted.agent},\n      "antigravity"\n    ]\n  }\n}`,
  )
  assert.deepEqual(after, before)
  assert.deepEqual(ready, { state: 'ready' })
})

// Value: protects=a learner whose mcp_config.json does not exist yet, or is a link to nothing (a dotfiles link before its target was made): the notice says the file does not exist and to create it with the copied whole file, never that it "is empty", and Codebook creates nothing there; fails_when=the sentence calls an absent file empty, Copy Entry copies a member, or Codebook creates the file or the link's target; no_claim=that the editor creates the folder on the learner's save
test(
  'an absent config or a link to nothing is worded as a file to create with the whole file, and nothing is created',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const absent = await fixture(context)
    const dangling = await fixture(context)
    const missingTarget = join(
      dangling.directory,
      'dotfiles',
      'mcp_config.json',
    )
    await symlink(missingTarget, dangling.configPath)
    const createSentence = (paths: Awaited<ReturnType<typeof fixture>>) =>
      `Codebook placed its skill for Antigravity. To connect the Agent panel, create ~/.gemini/config/mcp_config.json, which does not exist yet and which Codebook never writes, with this content: ${wholeFileOneLine(paths)}. Copy Entry copies the whole file. Save the file, then choose Check Again.`
    // Act
    const absentWaiting = await setUpAntigravity(absent.input())
    const danglingWaiting = await setUpAntigravity(dangling.input())
    // Assert
    assert.equal(messageOf(absentWaiting), createSentence(absent))
    assert.equal(copyTextOf(absentWaiting), absent.fileText)
    assert.equal(await exists(absent.configPath), false)
    assert.equal(messageOf(danglingWaiting), createSentence(dangling))
    assert.equal(copyTextOf(danglingWaiting), dangling.fileText)
    assert.equal(await readlink(dangling.configPath), missingTarget)
    assert.equal(await exists(missingTarget), false)
  },
)

// Value: protects=a dotfiles setup where mcp_config.json is a link to a regular file: setup and removal read through the link, the real file's bytes are the same before and after (Codebook writes nothing through a link), and the link stays a link; fails_when=the real file's hash changes, the link is replaced by a file, or a link is refused; no_claim=other link layouts (a link to a folder is its own test)
test(
  'a config that is a link to a regular file is read through the link and never written through it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const dotfile = join(paths.directory, 'dotfiles', 'mcp_config.json')
    await mkdir(dirname(dotfile))
    await writeFile(dotfile, `${paths.fileText}\n`)
    await symlink(dotfile, paths.configPath)
    const hashBefore = createHash('sha256')
      .update(await readFile(dotfile))
      .digest('hex')
    // Act
    const setup = await setUpAntigravity(paths.input())
    const removal = await removeAntigravitySetup(paths.input())
    // Assert
    assert.deepEqual(setup, { state: 'ready' })
    assert.deepEqual(removal, {
      entry: 'manual-removal-needed',
      skill: 'removed',
    })
    assert.equal(
      createHash('sha256')
        .update(await readFile(dotfile))
        .digest('hex'),
      hashBefore,
    )
    assert.equal((await lstat(paths.configPath)).isSymbolicLink(), true)
    assert.equal(await readlink(paths.configPath), dotfile)
  },
)

// Value: protects=a config path that is a link to a folder: refused as no regular file before anything is placed, the way out named; fails_when=the folder is read as an empty config, a skill is placed, or the link changes; no_claim=a real folder at the path (the shapes test covers it)
test(
  'a config that is a link to a folder is refused as no regular file and nothing is placed',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const folder = join(paths.directory, 'a-folder')
    await mkdir(folder)
    await symlink(folder, paths.configPath)
    // Act
    const message = await setUpAntigravity(paths.input()).then(
      () => 'ready or waiting',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      'Codebook could not use ~/.gemini/config/mcp_config.json: it is not a regular file. Codebook left it as it is and placed nothing. Replace it with a regular file (a link to one is fine), then run Codebook: Set Up AI Chat again.',
    )
    assert.equal(await readlink(paths.configPath), folder)
    assert.deepEqual(await readdir(paths.storageRoot), [])
  },
)

// Value: protects=the 1 MiB limit on the learner's config at its edge: a file of exactly 1,048,576 bytes is read (waiting for the entry), one byte more is refused naming the limit; fails_when=the limit is off by one in either direction; no_claim=files far over the limit (the shapes test)
test('a config of exactly 1 MiB is read and one byte more is refused', async (context) => {
  // Arrange
  const atLimit = await fixture(context, '{"mcpServers":{}}'.padEnd(1_048_576))
  const overLimit = await fixture(
    context,
    '{"mcpServers":{}}'.padEnd(1_048_577),
  )
  // Act
  const accepted = await setUpAntigravity(atLimit.input())
  const refused = await setUpAntigravity(overLimit.input()).then(
    () => 'ready or waiting',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(accepted.state, 'waiting')
  assert.equal(
    refused,
    'Codebook could not use ~/.gemini/config/mcp_config.json: it is larger than 1 MiB. Codebook left it as it is and placed nothing. Trim it to the servers you use, then run Codebook: Set Up AI Chat again.',
  )
  assert.deepEqual(await readdir(overLimit.storageRoot), [])
})

// Value: protects=a config this account may not read (EACCES): refused naming the reason and the way out before anything is placed; fails_when=the file is read as an empty config, or a skill is placed; no_claim=other read failures (the shared reader's tests); skipped for a root user, who can read every file
test(
  'a config this account may not read is refused and nothing is placed',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (context) => {
    // Arrange
    const paths = await fixture(context, '{"mcpServers":{}}')
    await chmod(paths.configPath, 0o000)
    // Act
    const message = await setUpAntigravity(paths.input()).then(
      () => 'ready or waiting',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      message,
      'Codebook could not use ~/.gemini/config/mcp_config.json: this account may not read it. Codebook left it as it is and placed nothing. Make the file readable by your account, then run Codebook: Set Up AI Chat again.',
    )
    assert.deepEqual(await readdir(paths.storageRoot), [])
  },
)

// Value: protects=a learner whose own codebook server carries credential-looking values in its arguments and its environment: the refusal names the parts that differ and prints none of the values; fails_when=any value of an argument or of the environment appears in the sentence; no_claim=values the learner keeps under other server names (never read)
test('a codebook server with credential-looking arguments and environment is refused without printing any value', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(
    paths.configPath,
    `{"mcpServers":{"codebook":{"command":${paths.quoted.node},"args":["--flag=dummy-credential-value-0001"],"env":{"SERVICE_CREDENTIAL":"dummy-credential-value-0002"}}}}`,
  )
  // Act
  const message = await setUpAntigravity(paths.input()).then(
    () => 'ready or waiting',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    message,
    `The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its arguments, fields Codebook does not write), and Codebook did not add it. Codebook left the file as it is and placed nothing. Replace the codebook server there with "codebook": ${paths.entryOneLine}, or delete that server (its key is "codebook" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
  )
  assert.doesNotMatch(message, /dummy-credential-value/)
})

// Value: protects=Windows learners at window load: the refresh does nothing there (the setup never places anything on Windows), answers none and leaves Codebook's storage empty; fails_when=the refresh creates a launcher folder or a record on Windows; no_claim=Windows support
test('the window-load refresh on Windows answers none and leaves storage empty', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  // Act
  const answer = await refreshAntigravity(paths.input({ platform: 'win32' }))
  // Assert
  assert.equal(answer, 'none')
  assert.deepEqual(await readdir(paths.storageRoot), [])
})

// Value: protects=a learner who was shown the entry but never pasted it: a Node that was upgraded meanwhile earns no window-load warning, because no server of Codebook's could fail to start; fails_when=the refresh warns that the Node is gone while the record only waits; no_claim=the warning for an entry a setup found in the file (the test above)
test('the window-load refresh does not warn about a gone Node while the entry was only shown and never found in the file', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  await setUpAntigravity(paths.input())
  await rm(paths.nodePath)
  // Act
  const answer = await refreshAntigravity(paths.input()).then(
    (result) => result,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(answer, 'refreshed')
})

// Value: protects=a removal whose skill step is refused because the learner edited the skill: the sentence still says what became of the entry (it stands, with the command that removes it and the removal to run again, and the record stays); fails_when=the sentence names only the skill while the entry's record was settled; no_claim=the skill refusal's own wording (the skill tests cover it)
test('a removal refused for an edited skill still names the entry that stands and the command that removes it', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  await writeFile(join(paths.skillPath, 'SKILL.md'), 'The learner edited it.')
  // Act
  const message = await removeAntigravitySetup(paths.input()).then(
    () => 'removed',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    message,
    `The Antigravity skill was edited after setup: ${join(paths.skillPath, 'SKILL.md')}. Codebook preserved it. Codebook leaves that file alone as long as it is there. To finish the removal, delete or rename that file, then run Codebook: Remove Antigravity Setup again. Codebook's codebook entry still stands in ~/.gemini/config/mcp_config.json, and Codebook never removes it. Run ~/.gemini/bin/agy mcp remove codebook in a terminal, or delete that server from the file yourself; the Agent panel then loses Codebook's tools at the agent's next turn. Run Codebook: Remove Antigravity Setup again afterwards so Codebook forgets its record.`,
  )
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    true,
  )
})

// Value: protects=a removal whose skill step is refused because the learner edited the skill, after the learner took the entry out of the file: the sentence says the entry is gone and that Codebook forgot its record, which really happened; fails_when=the sentence names only the skill while the record was forgotten; no_claim=the skill refusal's own wording
test('a removal refused for an edited skill says the entry record was forgotten when the entry is gone', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  await writeFile(join(paths.skillPath, 'SKILL.md'), 'The learner edited it.')
  await writeFile(paths.configPath, '{\n  "mcpServers": {}\n}\n')
  // Act
  const message = await removeAntigravitySetup(paths.input()).then(
    () => 'removed',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    message,
    `The Antigravity skill was edited after setup: ${join(paths.skillPath, 'SKILL.md')}. Codebook preserved it. Codebook leaves that file alone as long as it is there. To finish the removal, delete or rename that file, then run Codebook: Remove Antigravity Setup again. The codebook entry is gone from ~/.gemini/config/mcp_config.json, so Codebook forgot its record of it.`,
  )
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    false,
  )
})

// Value: protects=a second Codebook window that meets the first one at work on Antigravity's setup: its setup and its removal tell the learner to wait, in the words for Antigravity, and change nothing (not the skill, not the launcher, not the record of the entry); fails_when=a setup places the skill or the launcher, or a removal takes the skill, the launcher or the record, while another window holds the lock of the Antigravity setup, or the learner reads another editor's sentence or none; why_new=the Claude Code lock test holds the lock folder of the Claude Code setup only, so a lock taken on that folder or a sentence worded for Claude Code passes it; seam=a lock file of another writer, as the Claude Code lock test leaves one; no_claim=the takeover of a lock whose window died (the storage lock tests)
test(
  'an Antigravity setup or removal that meets another window at work says so and changes nothing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    const folder = join(paths.storageRoot, 'antigravity-mcp')
    const lockPath = join(folder, 'writer.lock')
    const recordPath = join(folder, 'entry.json')
    await mkdir(folder, { mode: 0o700 })
    await writeFile(lockPath, 'another writer')
    // Act
    const setup = await setUpAntigravity(paths.input()).then(
      () => 'finished',
      (error: Error) => error.message,
    )
    const placedWhileBusy = {
      skill: await exists(paths.skillPath),
      launcher: await exists(paths.launcherPath),
      record: await exists(recordPath),
    }
    // The removal's own case: a setup is done, then another window takes the lock.
    await rm(lockPath)
    await setUpAntigravity(paths.input())
    await writeFile(lockPath, 'another writer')
    const removal = await removeAntigravitySetup(paths.input()).then(
      () => 'finished',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      setup,
      'Another Codebook window is changing the Antigravity setup right now. Wait a moment, then run the command again.',
    )
    assert.deepEqual(placedWhileBusy, {
      skill: false,
      launcher: false,
      record: false,
    })
    assert.equal(
      removal,
      'Another Codebook window is changing the Antigravity setup right now. Wait a moment, then run the command again.',
    )
    assert.equal(await exists(join(paths.skillPath, 'SKILL.md')), true)
    assert.equal(await exists(paths.launcherPath), true)
    assert.equal(await exists(recordPath), true)
  },
)

// Value: protects=steps of one Antigravity window started together (a Set Up AI Chat right after the window-load refresh, a removal right after a setup) running in call order, so a removal follows the setup before it and takes what that setup placed, and a setup that fails (no Node.js 24) never blocks the step behind it; fails_when=the Antigravity steps are no longer queued, so the removal runs before the setup placed the skill and the skill survives it, or a refused step stops the next; why_new=the Claude Code test of this queue runs the Claude Code module's own queue, which the Antigravity module does not share; seam=none; no_claim=two windows (the lock test above)
test('Antigravity steps started together in one window run in call order and a failed step does not block the next', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  // Act
  // All three steps start before any of them ends: a setup that fails at its Node lookup, a setup, then a removal.
  const [failedSetup, setup, removal] = await Promise.allSettled([
    setUpAntigravity(
      paths.input({
        resolveNode: async () => {
          throw new Error('spawn node ENOENT')
        },
      }),
    ),
    setUpAntigravity(paths.input()),
    removeAntigravitySetup(paths.input()),
  ])
  // Assert
  assert.equal(failedSetup.status, 'rejected')
  assert.equal(
    failedSetup.status === 'rejected' ? failedSetup.reason.message : '',
    ANTIGRAVITY_NODE_FAILURE_SENTENCE,
  )
  assert.equal(
    setup.status === 'fulfilled' ? setup.value.state : setup.status,
    'waiting',
  )
  // The removal ran after the setup placed the skill and waited for an entry that never came: it took the skill and stopped waiting.
  assert.deepEqual(removal, {
    status: 'fulfilled',
    value: { entry: 'waiting-cleared', skill: 'removed' },
  })
  assert.equal(await exists(join(paths.skillPath, 'SKILL.md')), false)
  assert.equal(await exists(paths.launcherPath), true)
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    false,
  )
})

// Value: protects=a learner whose pasted entry carries `"disabled": false`, the setting of a server that is on (the entry's own reading of what the editor writes for a server it keeps): Check Again still finds Codebook's entry and ends ready with the file untouched, so the learner is not sent round the paste loop for an entry that already stands; fails_when=`disabled: false` counts as a difference, so setup refuses a file that holds exactly Codebook's entry plus that setting; why_new=the table above refuses `disabled: true` and extra fields only, so a check that turned every `disabled` key into a refusal passes it; no_claim=that the editor writes this setting (a native check reads the file after a reload); seam=none
test('an entry that carries disabled false is still the entry Codebook asks for: setup ends ready and leaves the file as it is', async (context) => {
  // Arrange
  const paths = await fixture(context)
  const entryParts = `"command": ${paths.quoted.node}, "args": [${paths.quoted.launcher}, ${paths.quoted.agent}, "antigravity"]`
  await writeFile(
    paths.configPath,
    `{ "mcpServers": { "codebook": { ${entryParts}, "disabled": false } } }`,
  )
  const before = await readFile(paths.configPath)
  // Act
  const result = await setUpAntigravity(paths.input())
  // Assert
  assert.deepEqual(result, { state: 'ready' })
  assert.deepEqual(await readFile(paths.configPath), before)
})

// Value: protects=a learner who replaced the entry Codebook handed out with a codebook server of their own: setup words it as a server that is not the one Codebook needs, never as Codebook's own earlier entry gone out of date, because the record says only that some entry was handed out and the file now holds a different server; fails_when=the sentence says "the one Codebook handed out earlier" for a server that never equalled the record; why_new=the out-of-date test above leaves the file as it was handed out, so a check that reads the record's state alone passes it; no_claim=the wording for an entry that equals the record (that test)
test("a learner's own codebook server is not worded as the entry Codebook handed out earlier", async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  const learnersFile = `{\n  "mcpServers": {\n    "codebook": { "command": "/usr/local/bin/their-server", "args": ["--serve"] }\n  }\n}\n`
  await writeFile(paths.configPath, learnersFile)
  // Act
  const refusal = await setUpAntigravity(paths.input()).then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    refusal,
    `The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its command, its arguments), and Codebook did not add it. Codebook left the file as it is and placed nothing. Replace the codebook server there with "codebook": ${paths.entryOneLine}, or delete that server (its key is "codebook" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
  )
  assert.equal(await readFile(paths.configPath, 'utf8'), learnersFile)
})

// Value: protects=a record Codebook cannot read (this account may not open it): setup stops with the sentence that names the file before it places anything, and the record stays byte for byte with its mode, instead of being replaced by a new one that forgets what was handed out; fails_when=the unreadable record is read as no record, so the setup goes on, places its skill and launcher and writes a new record over it; no_claim=other read failures (the reader's own test below); skipped for a root user, who can read every file
test(
  'a record this account may not read stops the setup before it places anything and stays as it is',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    const recordFolder = join(paths.storageRoot, 'antigravity-mcp')
    const recordPath = join(recordFolder, 'entry.json')
    const recordText = JSON.stringify({
      command: paths.nodePath,
      args: [paths.launcherPath, paths.agentFolder, 'antigravity'],
      state: 'waiting',
    })
    await mkdir(recordFolder, { mode: 0o700 })
    await writeFile(recordPath, recordText)
    await chmod(recordPath, 0o000)
    // Act
    const refusal = await setUpAntigravity(paths.input()).then(
      () => undefined,
      (error: Error) => error.message,
    )
    const modeAfter = (await lstat(recordPath)).mode & 0o777
    await chmod(recordPath, 0o600)
    // Assert
    assert.equal(
      refusal,
      `Codebook could not read its record of its Antigravity entry (${recordPath}: EACCES), so it changed nothing and kept the record. Make that file readable by your account, then run the command again.`,
    )
    assert.equal(modeAfter, 0o000)
    assert.equal(await readFile(recordPath, 'utf8'), recordText)
    assert.equal(await exists(paths.skillPath), false)
    assert.equal(await exists(paths.launcherPath), false)
  },
)

// Value: protects=a learner whose ~/.gemini/config is a link to another folder (a dotfiles layout): the removal does not read the config through that link and forget its record of an entry that may still stand in the real file; it names the link and keeps the record, beside the skill removal's own refusal of the same link; fails_when=the removal reads the folder the link leads to, finds no entry there and forgets its record while the entry still stands elsewhere; no_claim=a link at mcp_config.json itself (the dotfiles test above reads through it); the wording of the skill's refusal (the skill tests)
test(
  'a removal whose config folder is a link names the link and keeps its record of the entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    await writeFile(paths.configPath, paths.fileText)
    await setUpAntigravity(paths.input())
    const configFolder = dirname(paths.configPath)
    const realFolder = join(paths.directory, 'dotfiles-config')
    const otherFolder = join(paths.directory, 'other-config')
    await rename(configFolder, realFolder)
    await mkdir(otherFolder)
    await symlink(otherFolder, configFolder)
    // Act
    const refusal = await removeAntigravitySetup(paths.input()).then(
      () => 'removed',
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      refusal,
      `Codebook will not follow a missing or redirected skill directory: ${configFolder}. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Remove Antigravity Setup again. Codebook will not follow a redirected folder on the way to ~/.gemini/config/mcp_config.json: ~/.gemini/config. Codebook changed nothing and kept its record of the entry. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Remove Antigravity Setup again.`,
    )
    assert.equal(
      await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
      true,
    )
    assert.equal(
      await readFile(join(realFolder, 'mcp_config.json'), 'utf8'),
      paths.fileText,
    )
  },
)

/**
 * Removes a set-up Antigravity install while one change of the config folder happens between the removal's look at the folders and its read of the config, as a dotfiles tool or a second process could do it.
 * @param context - The test, which removes the folders afterwards.
 * @param change - What happens to the folders; it receives the install's paths, and runs when the removal reads the config.
 * @returns The install's paths and the sentence the removal was refused with, or `removed` when it ended well.
 * @example const { refusal } = await removeWhileConfigFolderChanges(context, async ({ configPath }) => rm(dirname(configPath), { recursive: true }))
 */
async function removeWhileConfigFolderChanges(
  context: { after: (callback: () => Promise<void>) => void },
  change: (paths: Awaited<ReturnType<typeof fixture>>) => Promise<void>,
) {
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  const setupModule = await loadModule<typeof AntigravitySetupModule>(
    resolve(__dirname, '../antigravitySetup.js'),
    {
      './antigravityMcpEntry': {
        ...antigravityMcpEntry,
        readAntigravityConfig: async (
          ...reading: Parameters<
            typeof antigravityMcpEntry.readAntigravityConfig
          >
        ) => {
          await change(paths)
          return antigravityMcpEntry.readAntigravityConfig(...reading)
        },
      },
    },
    { Error },
  )
  const refusal = await setupModule.removeAntigravitySetup(paths.input()).then(
    () => 'removed',
    (error: Error) => error.message,
  )
  return { paths, refusal }
}

// Value: protects=a removal whose config folder is swapped while the config is read (a dotfiles tool replaced `~/.gemini/config`, or the folder is gone): the removal does not take the entry it finds missing in the new place for a removed entry and forget its record while the entry still stands in the folder that was moved away; it keeps the record and says the folder changed and the removal is to run again; fails_when=the record is forgotten, or the removal ends as removed, after the folder changed between the look at the folders and the read; why_new=the link test above puts the link there before the removal starts, so a look at the folders before the read passes it; seam=the read of the config (loaded module stand-in) changes the folders right before it reads; no_claim=a swap back to the same folder between the two looks, which no look at the folders can see
for (const [name, change] of [
  [
    'replaced by another folder',
    async (paths: Awaited<ReturnType<typeof fixture>>): Promise<void> => {
      await rename(
        dirname(paths.configPath),
        join(paths.directory, 'moved-config'),
      )
      await mkdir(dirname(paths.configPath))
    },
  ],
  [
    'gone',
    async (paths: Awaited<ReturnType<typeof fixture>>): Promise<void> => {
      await rename(
        dirname(paths.configPath),
        join(paths.directory, 'moved-config'),
      )
    },
  ],
] as const) {
  test(`a removal whose config folder is ${name} while the config is read keeps its record of the entry`, async (context) => {
    // Act
    const { paths, refusal } = await removeWhileConfigFolderChanges(
      context,
      change,
    )
    // Assert
    assert.equal(
      refusal,
      `A folder on the way to ~/.gemini/config/mcp_config.json changed while Codebook read it: ~/.gemini/config. Codebook changed nothing and kept its record of the entry. Run Codebook: Remove Antigravity Setup again. The skill was removed.`,
    )
    assert.equal(
      await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
      true,
    )
    assert.equal(
      await readFile(
        join(paths.directory, 'moved-config', 'mcp_config.json'),
        'utf8',
      ),
      paths.fileText,
    )
  })
}

// Value: protects=a removal whose config folder becomes a link while the config is read: the removal names the link and keeps its record, as for a link that was there before it started; fails_when=the link is followed to a folder with no entry and the record is forgotten while the entry stands in the folder the link replaced; no_claim=the wording of the link sentence before the read (the test above)
test(
  'a removal whose config folder becomes a link while the config is read names the link and keeps its record of the entry',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const swapTo = async (
      paths: Awaited<ReturnType<typeof fixture>>,
    ): Promise<void> => {
      const otherFolder = join(paths.directory, 'other-config')
      await rename(
        dirname(paths.configPath),
        join(paths.directory, 'moved-config'),
      )
      await mkdir(otherFolder)
      await symlink(otherFolder, dirname(paths.configPath))
    }
    // Act
    const { paths, refusal } = await removeWhileConfigFolderChanges(
      context,
      swapTo,
    )
    // Assert
    assert.equal(
      refusal,
      `Codebook will not follow a redirected folder on the way to ~/.gemini/config/mcp_config.json: ~/.gemini/config. Codebook changed nothing and kept its record of the entry. That path is a link, and Codebook leaves what it points to as it is. Put the folder it points to in the link's place, or remove the link, then run Codebook: Remove Antigravity Setup again. The skill was removed.`,
    )
    assert.equal(
      await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
      true,
    )
  },
)

// Value: protects=a removal that fails in both pieces (the learner edited the skill, and the config cannot be read): the sentence tells both refusals, the skill's first and the entry's after it, so the learner fixes both before running the removal again; fails_when=only the skill's refusal is shown while the entry's settle failed too, so the learner fixes the skill and meets the config's refusal only at the next run; no_claim=the wording of either refusal alone (the tests of each)
test('a removal refused for an edited skill and for an unreadable config tells both refusals', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  await writeFile(join(paths.skillPath, 'SKILL.md'), 'The learner edited it.')
  await writeFile(paths.configPath, '{"mcpServers": ')
  // Act
  const message = await removeAntigravitySetup(paths.input()).then(
    () => 'removed',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    message,
    `The Antigravity skill was edited after setup: ${join(paths.skillPath, 'SKILL.md')}. Codebook preserved it. Codebook leaves that file alone as long as it is there. To finish the removal, delete or rename that file, then run Codebook: Remove Antigravity Setup again. Codebook could not use ~/.gemini/config/mcp_config.json: it is not valid JSON. Codebook left it as it is and kept its record of the entry. Fix the file, then run Codebook: Remove Antigravity Setup again.`,
  )
  assert.equal(
    await exists(join(paths.storageRoot, 'antigravity-mcp', 'entry.json')),
    true,
  )
})

// Value: protects=Codebook's record of its Antigravity entry being trusted only as a regular file of the record's shape: a link at the record's path (never followed), a damaged file, valid JSON of another shape and an unknown state each read as no record, so a setup or a removal never acts on an entry nobody can prove Codebook handed out, while a well-formed record still reads; fails_when=a link is followed, or a damaged or wrong-shaped file reads as a record; no_claim=a record this account may not read (the test below)
test(
  'a record that is absent, a link, damaged or of another shape reads as no record',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const wellFormed = JSON.stringify({
      command: '/opt/node',
      args: ['launcher.cjs'],
      state: 'handed-out',
    })
    // `text` is what the record's path holds; `asLink` puts it in another file that the record's path links to.
    const cases: Array<{ name: string; text?: string; asLink?: boolean }> = [
      { name: 'nothing at the path' },
      {
        name: 'a link to a well-formed record',
        text: wellFormed,
        asLink: true,
      },
      { name: 'damaged JSON', text: '{"command": "/opt/node", ' },
      {
        name: 'JSON of another shape',
        text: '{"command":"/opt/node","args":"launcher.cjs","state":"handed-out"}',
      },
      {
        name: 'an unknown state',
        text: '{"command":"/opt/node","args":["launcher.cjs"],"state":"removed"}',
      },
      { name: 'a well-formed record', text: wellFormed },
    ]
    const readings: Array<[string, unknown]> = []
    // Act
    for (const { name, text, asLink } of cases) {
      const paths = await fixture(context)
      const recordFolder = join(paths.storageRoot, 'antigravity-mcp')
      const recordPath = join(recordFolder, 'entry.json')
      await mkdir(recordFolder)
      if (text !== undefined && asLink) {
        const target = join(recordFolder, 'elsewhere.json')
        await writeFile(target, text)
        await symlink(target, recordPath)
      } else if (text !== undefined) {
        await writeFile(recordPath, text)
      }
      readings.push([name, await readAntigravityEntryRecord(paths.storageRoot)])
    }
    // Assert
    assert.deepEqual(readings, [
      ['nothing at the path', undefined],
      ['a link to a well-formed record', undefined],
      ['damaged JSON', undefined],
      ['JSON of another shape', undefined],
      ['an unknown state', undefined],
      [
        'a well-formed record',
        { command: '/opt/node', args: ['launcher.cjs'], state: 'handed-out' },
      ],
    ])
  },
)

// Value: protects=a record that exists and cannot be opened by this account: the reader stops with the sentence that names the file and says nothing was changed, instead of answering no record, which a caller would take for permission to write a new one; fails_when=the reader answers undefined for an unreadable record; no_claim=the setup's use of that sentence (the test of the unreadable record above); skipped for a root user, who can read every file
test(
  'the record reader says it could not read a record this account may not open',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 },
  async (context) => {
    // Arrange
    const paths = await fixture(context)
    const recordFolder = join(paths.storageRoot, 'antigravity-mcp')
    const recordPath = join(recordFolder, 'entry.json')
    await mkdir(recordFolder)
    await writeFile(
      recordPath,
      '{"command":"/opt/node","args":["launcher.cjs"],"state":"handed-out"}',
    )
    await chmod(recordPath, 0o000)
    // Act
    const message = await readAntigravityEntryRecord(paths.storageRoot).then(
      () => 'read',
      (error: Error) => error.message,
    )
    await chmod(recordPath, 0o600)
    // Assert
    assert.equal(
      message,
      `Codebook could not read its record of its Antigravity entry (${recordPath}: EACCES), so it changed nothing and kept the record. Make that file readable by your account, then run the command again.`,
    )
  },
)

// Value: protects=a learner whose Node.js 24 or later lies inside the project they opened (a node package in node_modules), also when the window opened the project through a link: setup refuses before it places anything and names the program, because the entry goes into a user-wide file and a reinstall of the project's dependencies can replace or remove that program for every Antigravity window; a Node outside the opened folders still sets up; fails_when=the entry names a Node inside the project, a skill, launcher or record is placed, a folder opened through a link lets that Node pass, or a Node outside the project is refused; no_claim=a real Node lookup (the stand-in answers its path)
test(
  'setup refuses a Node.js inside the opened project, also through a linked folder, and places nothing',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const paths = await fixture(context, EMPTY_CONFIG)
    const project = join(paths.directory, 'project')
    const projectNode = join(project, 'node_modules', '.bin', 'node')
    await mkdir(dirname(projectNode), { recursive: true })
    await writeFile(projectNode, '#!/bin/sh\n')
    await chmod(projectNode, 0o755)
    const projectLink = join(paths.directory, 'project-link')
    await symlink(project, projectLink)
    const refusals: string[] = []
    // Act
    for (const folder of [project, projectLink]) {
      refusals.push(
        await setUpAntigravity(
          paths.input({
            workspaceFolders: [folder],
            resolveNode: async () => projectNode,
          }),
        ).then(
          () => 'set up',
          (error: Error) => error.message,
        ),
      )
    }
    const storageAfterRefusals = await readdir(paths.storageRoot)
    const skillsAfterRefusals = await exists(
      join(paths.homeRoot, '.gemini', 'config', 'skills'),
    )
    const outside = await setUpAntigravity(
      paths.input({ workspaceFolders: [project] }),
    )
    // Assert
    const refusal = `The Node.js program ${projectNode} that Codebook's Antigravity server would run on lies inside the project you opened, where a reinstall of its dependencies can replace or remove it for every Antigravity window. Set Codebook: Node Executable to a Node.js 24 or later outside the project, then run Codebook: Set Up AI Chat again. Nothing was placed for Antigravity.`
    assert.deepEqual(refusals, [refusal, refusal])
    assert.deepEqual(storageAfterRefusals, [])
    assert.equal(skillsAfterRefusals, false)
    assert.equal(outside.state, 'waiting')
  },
)

// Value: protects=a learner whose mcp_config.json holds a server or a top-level setting named __proto__ (JSON allows the name, and a schema's copy of the file drops it): the notice asks for the codebook member inside mcpServers, or for an mcpServers member beside the setting, never for the whole file, which pasted over the file would erase that server or setting; the file is left byte for byte; fails_when=such a file reads as empty and Copy Entry copies the whole file, or the file changes; no_claim=that the editor starts a server of that name
test('a config whose only server or setting is named __proto__ is never offered the whole file to paste over it', async (context) => {
  // Arrange
  const serverFile =
    '{"mcpServers":{"__proto__":{"command":"their-server","args":[]}}}'
  const settingFile = '{"__proto__":{"theme":"dark"}}'
  const withServer = await fixture(context, serverFile)
  const withSetting = await fixture(context, settingFile)
  // Act
  const serverWaiting = await setUpAntigravity(withServer.input())
  const settingWaiting = await setUpAntigravity(withSetting.input())
  // Assert
  assert.equal(copyTextOf(serverWaiting), withServer.memberText)
  assert.equal(
    copyTextOf(settingWaiting),
    `"mcpServers": {\n  "codebook": {\n    "command": ${withSetting.quoted.node},\n    "args": [\n      ${withSetting.quoted.launcher},\n      ${withSetting.quoted.agent},\n      "antigravity"\n    ]\n  }\n}`,
  )
  assert.equal(await readFile(withServer.configPath, 'utf8'), serverFile)
  assert.equal(await readFile(withSetting.configPath, 'utf8'), settingFile)
})

// Value: protects=a learner in a remote window (SSH, WSL or a container), where Codebook runs on the remote machine and the Agent panel on this machine can never start what a setup would place there: setup refuses with one sentence before it places anything, and the window-load refresh leaves an earlier setup of that storage as it is; fails_when=a skill, launcher or record is placed on the remote machine, the refusal is another sentence, or the refresh points the launcher at the remote installation; no_claim=the editor's own remote extension host (the window test checks that the window passes its remote name)
test('setup in a remote window refuses with its sentence and places nothing, and the window-load refresh changes nothing there', async (context) => {
  // Arrange
  const remote = await fixture(context, EMPTY_CONFIG)
  const setUpEarlier = await fixture(context, EMPTY_CONFIG)
  await setUpAntigravity(setUpEarlier.input())
  const pointerPath = join(
    setUpEarlier.storageRoot,
    'antigravity-mcp',
    'current.json',
  )
  const pointerBefore = await readFile(pointerPath, 'utf8')
  const newInstall = join(setUpEarlier.directory, 'extension-next')
  await mkdir(join(newInstall, 'skills', 'codebook'), { recursive: true })
  await writeFile(join(newInstall, 'skills', 'codebook', 'SKILL.md'), SKILL)
  await writeFile(
    join(newInstall, 'skills', 'codebook', 'publish-wiki.mjs'),
    'console.log("publisher");\n',
  )
  await writeSkillReferences(join(newInstall, 'skills', 'codebook'))
  // Act
  const refusal = await setUpAntigravity(
    remote.input({ remoteName: 'ssh-remote' }),
  ).then(
    () => undefined,
    (error: Error) => error.message,
  )
  const refreshed = await refreshAntigravity(
    setUpEarlier.input({ remoteName: 'ssh-remote', extensionPath: newInstall }),
  )
  // Assert
  assert.equal(
    refusal,
    "Codebook's Antigravity setup supports local windows only: in a remote window (SSH, WSL or a container) Codebook runs on the remote machine, where Antigravity's Agent panel cannot start its server. Nothing was placed for Antigravity.",
  )
  assert.deepEqual(await readdir(remote.storageRoot), [])
  assert.equal(
    await exists(join(remote.homeRoot, '.gemini', 'config', 'skills')),
    false,
  )
  assert.equal(refreshed, 'none')
  assert.equal(await readFile(pointerPath, 'utf8'), pointerBefore)
})

// Value: protects=a learner who pasted the entry Codebook showed and never pressed Check Again (the record still only waits), then runs the removal: Codebook's entry stands in the file, so the removal names the command that removes it, keeps the file byte for byte and keeps its record; fails_when=the record is forgotten while the entry stands (a later removal would no longer name the command), or the file changes; no_claim=the wording for a record of an entry a setup found in the file (the first removal test)
test('a removal while Codebook only waits keeps its record and names the command when the shown entry was pasted', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  await setUpAntigravity(paths.input())
  await writeFile(paths.configPath, paths.fileText)
  // Act
  const removal = await removeAntigravitySetup(paths.input())
  // Assert
  assert.equal(
    antigravityRemovalMessage(removal),
    "Codebook removed its skill from Antigravity. Codebook's codebook entry still stands in ~/.gemini/config/mcp_config.json, and Codebook never removes it. Run ~/.gemini/bin/agy mcp remove codebook in a terminal, or delete that server from the file yourself; the Agent panel then loses Codebook's tools at the agent's next turn. Run Codebook: Remove Antigravity Setup again afterwards so Codebook forgets its record.",
  )
  assert.equal(await readFile(paths.configPath, 'utf8'), paths.fileText)
  assert.equal(
    (await readAntigravityEntryRecord(paths.storageRoot))?.state,
    'waiting',
  )
})

// Value: protects=a learner who was shown the entry (the record only waits) and put a codebook server of their own there instead: the removal forgets the record, keeps their server byte for byte, and says Codebook stopped waiting for the entry it had shown, never that it handed an entry out; fails_when=the sentence claims Codebook handed out an entry it only showed, the record stays, or the file changes; no_claim=the wording after a setup found the entry in the file (the removal test of a changed server)
test('a removal while Codebook only waits keeps a codebook server of the learner and says the entry was only shown', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
  await setUpAntigravity(paths.input())
  const learnersFile =
    '{"mcpServers":{"codebook":{"command":"/usr/local/bin/their-server","args":[]}}}'
  await writeFile(paths.configPath, learnersFile)
  // Act
  const removal = await removeAntigravitySetup(paths.input())
  // Assert
  assert.equal(
    antigravityRemovalMessage(removal),
    'Codebook removed its skill from Antigravity. Codebook stopped waiting for the codebook entry it had shown you: the codebook server in ~/.gemini/config/mcp_config.json is not that one, so it is yours, Codebook keeps it, and nothing was removed.',
  )
  assert.equal(await readFile(paths.configPath, 'utf8'), learnersFile)
  assert.equal(await readAntigravityEntryRecord(paths.storageRoot), undefined)
})

// Value: protects=Check Again (a new setup) after a setup already found the entry in the file: it ends ready again, leaves the file byte for byte and keeps the record as the entry Codebook handed out, so the removal still names the command that removes it; fails_when=the second setup asks for a paste, writes the file, or turns the record back to waiting; no_claim=that the editor reloads the server
test('Check Again with the entry in the file ends ready again and keeps the record of the handed-out entry', async (context) => {
  // Arrange
  const paths = await fixture(context)
  await writeFile(paths.configPath, paths.fileText)
  await setUpAntigravity(paths.input())
  // Act
  const again = await setUpAntigravity(paths.input())
  // Assert
  assert.deepEqual(again, { state: 'ready' })
  assert.equal(await readFile(paths.configPath, 'utf8'), paths.fileText)
  assert.equal(
    (await readAntigravityEntryRecord(paths.storageRoot))?.state,
    'handed-out',
  )
})

// Value: protects=a codebook member that is no server at all (a string, null, an object without a string command): setup refuses it by its shape before anything is placed and shows the entry that would replace it; fails_when=such a member reads as missing (the learner would be handed a second codebook key to paste beside it), the parser's own error reaches the learner, or anything is placed; no_claim=other members of the file
test('a codebook member that is a string, null or has no string command is refused for its shape and nothing is placed', async (context) => {
  // Arrange
  const members = [
    '"a string"',
    'null',
    '{"args":[]}',
    '{"command":7,"args":[]}',
  ]
  const outcomes: Array<{ refusal: string; expected: string }> = []
  const leftovers: string[][] = []
  // Act
  for (const member of members) {
    const paths = await fixture(
      context,
      `{"mcpServers":{"codebook":${member}}}`,
    )
    const refusal = await setUpAntigravity(paths.input()).then(
      () => 'set up',
      (error: Error) => error.message,
    )
    outcomes.push({
      refusal,
      expected: `The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its shape), and Codebook did not add it. Codebook left the file as it is and placed nothing. Replace the codebook server there with "codebook": ${paths.entryOneLine}, or delete that server (its key is "codebook" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
    })
    leftovers.push(await readdir(paths.storageRoot))
  }
  // Assert
  for (const { refusal, expected } of outcomes) assert.equal(refusal, expected)
  assert.deepEqual(leftovers, [[], [], [], []])
})
