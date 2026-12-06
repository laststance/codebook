import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { promisify } from 'node:util'

import {
  ANTIGRAVITY_NODE_FAILURE_SENTENCE,
  ANTIGRAVITY_WINDOWS_SENTENCE,
  antigravityRemovalMessage,
  refreshAntigravity,
  removeAntigravitySetup,
  setUpAntigravity,
  type AntigravitySetupInput,
} from '../antigravitySetup'

import { removeTestFolder } from './utils/removeTestFolder'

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
  return {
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
    /** The whole file as Copy Entry copies it for an empty config. */
    fileText: `{\n  "mcpServers": {\n    "codebook": {\n      "command": "${nodePath}",\n      "args": [\n        "${launcherPath}",\n        "${agentFolder}",\n        "antigravity"\n      ]\n    }\n  }\n}`,
    /** The member as Copy Entry copies it for a config that holds other servers. */
    memberText: `"codebook": {\n  "command": "${nodePath}",\n  "args": [\n    "${launcherPath}",\n    "${agentFolder}",\n    "antigravity"\n  ]\n}`,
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
    message: `Codebook placed its skill for Antigravity. To connect the Agent panel, put this in ~/.gemini/config/mcp_config.json, which is empty and which Codebook never writes: {"mcpServers":{"codebook":{"command":"${paths.nodePath}","args":["${paths.launcherPath}","${paths.agentFolder}","antigravity"]}}}. Copy Entry copies the whole file. Then choose Check Again.`,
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
    message: `Codebook placed its skill for Antigravity. Codebook left ~/.gemini/config/mcp_config.json as it is, and never writes it. To connect the Agent panel, add this member inside mcpServers there: "codebook": {"command":"${paths.nodePath}","args":["${paths.launcherPath}","${paths.agentFolder}","antigravity"]}. Copy Entry copies the member. Then choose Check Again.`,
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
    `The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its command, its arguments), and Codebook did not add it. Codebook left the file as it is and placed nothing. Replace the codebook server there with "codebook": {"command":"${paths.nodePath}","args":["${paths.launcherPath}","${paths.agentFolder}","antigravity"]}, or delete that server (its key is "codebook" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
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
  const entryParts = `"command": "${paths.nodePath}", "args": ["${paths.launcherPath}", "${paths.agentFolder}", "antigravity"]`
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
test("no step of setup, refresh or removal ever runs the editor's own agy program", async (context) => {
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
})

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

// Value: protects=a learner whose versioned Node was upgraded or removed after they pasted the entry: the window-load refresh shows one sentence with the way out, because Antigravity starts nothing and shows no message for a command that no longer exists (experiment E1); fails_when=no warning, a warning with a path in it, or a warning for a Node that still starts; no_claim=that the entry fails to start (native check)
test('the window-load refresh warns once when the Node of the recorded entry is gone', async (context) => {
  // Arrange
  const paths = await fixture(context, EMPTY_CONFIG)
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
})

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
