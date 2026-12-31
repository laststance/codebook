import assert from 'node:assert/strict'
import {
  access,
  appendFile,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

import {
  codexRemovalMessage,
  ensureCodexWikiSkill,
  refreshCodex,
  removeCodexSetup,
  setUpCodex,
} from '../codexSetup'
import { deployCodexSkill } from '../cursorSkillDeployment'
import { thrownMessage } from '../utils/thrownMessage'

import { createCodexSetup, skillText } from './utils/createCodexSetup'

const POSIX_ONLY = { skip: process.platform === 'win32' }
const FOREIGN_ENTRY = '[mcp_servers.codebook]\ncommand = "my-server"\n'

/** Whether a file stands. @example await isThere('/no/file') // => false */
const isThere = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

// Value: protects=criterion "Setup" of Issue 559: one run gives the skill, a launcher that starts this installation's bridge, and the entry that starts the launcher for Codex; fails_when=a piece is missing, the entry names a folder of the installation (an update would break it) or lacks the word codex, or the learner is not told which file was changed
test(
  'Codex setup places the skill, the launcher and the entry that starts it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    // Act
    const result = await setUpCodex(codex.input)
    // Assert
    assert.deepEqual(result, {
      configPath: join(codex.homeRoot, '.codex', 'config.toml'),
      useNotices: [],
    })
    assert.match(await readFile(codex.skillPath, 'utf8'), /version: "1\.0\.0"/)
    assert.equal(
      await codex.pointer(),
      join(codex.input.extensionPath, 'dist', 'claudeMcpBridge.js'),
    )
    assert.equal(
      await codex.config(),
      `[mcp_servers.codebook]\ncommand = ${JSON.stringify(process.execPath)}\nargs = ["${codex.launcherPath}", "${join(codex.storageRoot, 'agent')}", "codex"]\n`,
    )
  },
)

// Value: protects=criterion "Not installed, unsupported" of Issue 559: Windows, a computer without Node.js, an extension that an update moved away and one without a working program are refused with the reason, before anything stands; fails_when=a skill or a launcher is left behind for a chat that cannot use it, or the sentence names no way on
test(
  'Codex setup places nothing where it cannot work, and says why',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    const refusalFor = (change: Partial<typeof codex.input>) =>
      setUpCodex({ ...codex.input, ...change }).then(
        () => 'set up',
        thrownMessage,
      )
    // Act
    const windows = await refusalFor({ platform: 'win32' })
    const noNode = await refusalFor({
      resolveNode: () => Promise.reject(new Error('spawn node ENOENT')),
    })
    const extensionGone = await refusalFor({
      codexExtensionPath: join(codex.directory, 'openai.chatgpt-old'),
    })
    await rm(codex.program)
    const noProgram = await refusalFor({})
    // Assert
    assert.equal(
      windows,
      "Codebook's Codex setup needs macOS or Linux in this version: the bridge names its VS Code window from the process listing, which Windows does not have. Nothing was installed for Codex.",
    )
    assert.equal(
      noNode,
      'Codebook found no Node.js 24 or later for its connection to Codex. Install it from nodejs.org and restart VS Code, or enter its path in the setting codebook.nodeExecutable. Then run Codebook: Set Up AI Chat again.',
    )
    assert.equal(
      extensionGone,
      'The Codex extension that this window loaded is no longer there; it was updated or removed. Nothing was installed for Codex. Reload the window (Developer: Reload Window), then run Codebook: Set Up AI Chat again.',
    )
    assert.equal(
      noProgram,
      'Codebook sets Codex up through the program that the Codex extension brings, and that program is missing or does not answer. Nothing was installed for Codex. Update or reinstall the Codex extension, reload the window, then run Codebook: Set Up AI Chat again.',
    )
    assert.deepEqual(await readdir(codex.homeRoot), [])
    assert.deepEqual(await readdir(codex.storageRoot), [])
  },
)

// Value: protects=a learner with a skill of their own under that name: the setup ends there, so Codex gets no entry whose skill is not Codebook's; fails_when=the launcher or the entry is placed before the skill was accepted
test(
  'Codex setup stops at a skill of the learner’s own and adds no server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await codex.setConfig('My own codebook skill', codex.skillPath)
    // Act
    const refusal = await setUpCodex(codex.input).then(
      () => 'set up',
      thrownMessage,
    )
    // Assert
    assert.match(
      refusal,
      /^A codebook skill directory already exists in Codex: /,
    )
    assert.equal(await isThere(codex.launcherPath), false)
    assert.deepEqual(await codex.verbs(), [])
  },
)

// Value: protects=a refused entry leaves the skill, which the LLM Wiki needs alone, and the next setup goes on from there; fails_when=the skill is taken back, or the second run refuses its own skill
test(
  'Codex setup keeps the skill when the entry is refused, and finishes once the way is free',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await codex.setConfig(FOREIGN_ENTRY)
    // Act
    const refusal = await setUpCodex(codex.input).then(
      () => 'set up',
      thrownMessage,
    )
    const hasSkill = await isThere(codex.skillPath)
    await codex.setConfig('')
    await setUpCodex(codex.input)
    const removal = await removeCodexSetup(codex.input)
    // Assert
    assert.match(refusal, /already has an MCP server named codebook/)
    assert.equal(hasSkill, true)
    assert.deepEqual(removal, {
      skill: 'removed',
      mcpEntry: { entry: 'removed', hadPermissions: false },
    })
  },
)

// Value: protects=a window that closed right after the skill was placed: the next setup takes the skill for its own and adds the rest; fails_when=the half setup blocks the next one
test(
  'Codex setup goes on after a run that ended with the skill',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await deployCodexSkill(
      codex.input.extensionPath,
      codex.storageRoot,
      codex.homeRoot,
    )
    // Act
    await setUpCodex(codex.input)
    // Assert
    assert.equal(await isThere(codex.launcherPath), true)
    assert.deepEqual(await codex.verbs(), ['add'])
  },
)

// Value: protects=criterion "Removal" of Issue 559: a skill or a server that Codebook has to leave alone does not keep the other piece, and the learner reads what became of both; fails_when=the first refusal ends the removal, or a removed piece goes unsaid
test(
  'Codex removal tries the skill and the server, and says what became of each',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const editedSkill = await createCodexSetup(context)
    const foreignServer = await createCodexSetup(context)
    const both = await createCodexSetup(context)
    for (const codex of [editedSkill, foreignServer, both])
      await setUpCodex(codex.input)
    for (const codex of [editedSkill, both])
      await appendFile(codex.skillPath, 'My own line\n')
    for (const codex of [foreignServer, both])
      await codex.setConfig(FOREIGN_ENTRY)
    // Act
    const [skillKept, serverKept, bothKept] = await Promise.all(
      [editedSkill, foreignServer, both].map((codex) =>
        removeCodexSetup(codex.input).then(() => 'removed', thrownMessage),
      ),
    )
    // Assert
    assert.ok(skillKept!.endsWith(' The MCP server was removed.'), skillKept)
    assert.equal(await isThere(editedSkill.skillPath), true)
    assert.doesNotMatch(await editedSkill.config(), /codebook/)
    assert.equal(
      serverKept,
      `Codebook keeps the MCP server named codebook in ${foreignServer.place.configPath}: it is not the one Codebook added, or it was changed since. If you want it gone, remove it in Codex (gear, MCP servers). The skill was removed.`,
    )
    assert.equal(await isThere(foreignServer.skillPath), false)
    assert.equal(await foreignServer.config(), FOREIGN_ENTRY)
    assert.match(bothKept!, /Codebook keeps the MCP server named codebook in /)
    assert.doesNotMatch(bothKept!, / was removed\.$/)
  },
)

// Value: protects=a learner whose Codex extension lost its program can still take the skill away and reads how the server goes; fails_when=the removal fails before it tried the skill, or claims to have removed the server
test(
  'Codex removal without the extension’s program removes the skill and names the way for the server',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await setUpCodex(codex.input)
    await rm(codex.program)
    // Act
    const refusal = await removeCodexSetup(codex.input).then(
      () => 'removed',
      thrownMessage,
    )
    // Assert
    assert.equal(
      refusal,
      `Codebook could not take its MCP server named codebook out of ${codex.place.configPath}: the Codex extension's own program does not answer. Remove the server in Codex (gear, MCP servers), then run Codebook: Remove Managed Codex Setup again. The skill was removed.`,
    )
    assert.equal(await isThere(codex.skillPath), false)
  },
)

// Value: protects=an update of Codebook reaches Codex's chats at window load without a start of Codex; a window that never set Codex up changes nothing; fails_when=the launcher keeps starting the removed installation, the skill stays old, or codex runs in every window
test(
  'a window load brings the Codex setup to the updated Codebook and runs no program',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    const neverSetUp = await createCodexSetup(context)
    await setUpCodex(codex.input)
    const callsBefore = (await codex.allCalls()).length
    await writeFile(join(codex.bundled, 'SKILL.md'), skillText('1.0.1'))
    const { pointer } = codex
    await writeFile(
      join(codex.storageRoot, 'codex-mcp', 'current.json'),
      '{"bridge":"/removed/dist/claudeMcpBridge.js"}',
    )
    // Act
    const refreshed = await refreshCodex(codex.input)
    const none = await refreshCodex(neverSetUp.input)
    // Assert
    assert.equal(refreshed, 'refreshed')
    assert.equal(
      await pointer(),
      join(codex.input.extensionPath, 'dist', 'claudeMcpBridge.js'),
    )
    assert.match(await readFile(codex.skillPath, 'utf8'), /version: "1\.0\.1"/)
    assert.equal((await codex.allCalls()).length, callsBefore)
    assert.equal(none, 'none')
    assert.deepEqual(await readdir(neverSetUp.storageRoot), [])
  },
)

// Value: protects=a learner whose Node.js was upgraded away reads at window load why Codex has no Codebook, and one who replaced the entry by a server of their own is not warned about it; fails_when=the dead command goes unsaid, or Codebook's old record speaks for a server that is not there
test(
  'a window load warns of a Node.js that is gone only while Codebook’s own entry needs it',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    const node = join(codex.directory, 'node')
    await writeFile(node, '#!/bin/sh\n', { mode: 0o755 })
    const input = { ...codex.input, resolveNode: async () => node }
    await setUpCodex(input)
    await rm(node)
    // Act
    const warning = await refreshCodex(input).then(() => 'fine', thrownMessage)
    await codex.setConfig(FOREIGN_ENTRY)
    const afterReplacement = await refreshCodex(input)
    // Assert
    assert.equal(
      warning,
      "The Node.js program that Codebook's MCP server in Codex runs on is no longer there. Run Codebook: Set Up AI Chat again.",
    )
    assert.equal(afterReplacement, 'refreshed')
  },
)

// Value: protects=a learner who takes the setup away by hand, as the README describes: they remove the server in Codex and the command takes the skill, but no file that they put beside it; fails_when=the command deletes the whole folder, or keeps the skill because the server is gone already
test(
  'after the server was removed by hand, Remove Managed Codex Setup takes the skill away and keeps a file of the learner',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await setUpCodex(codex.input)
    const skillFolder = dirname(codex.skillPath)
    const note = join(skillFolder, 'references', 'notes.md')
    await writeFile(note, 'my own notes\n')
    await codex.setConfig('')
    // Act
    const removal = await removeCodexSetup(codex.input)
    const afterwards = await refreshCodex(codex.input)
    // Assert
    assert.deepEqual(removal, { skill: 'removed', mcpEntry: { entry: 'gone' } })
    assert.deepEqual(await readdir(skillFolder), ['references'])
    assert.deepEqual(await readdir(dirname(note)), ['notes.md'])
    assert.equal(await readFile(note, 'utf8'), 'my own notes\n')
    assert.equal(afterwards, 'refreshed')
  },
)

// Value: protects=a learner who deleted the skill's folder by hand: the removal command ends the warning of every window load; fails_when=Codebook's records stay after the command, so each window warns about a skill that the learner deleted
test(
  'after the skill’s folder was deleted by hand, Remove Managed Codex Setup ends the warning of the window load',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    await setUpCodex(codex.input)
    await codex.setConfig('')
    // not cleanup: the learner deletes the skill's folder by hand.
    await rm(dirname(codex.skillPath), { recursive: true })
    // Act
    const warning = await refreshCodex(codex.input).then(
      () => 'fine',
      thrownMessage,
    )
    const removal = await removeCodexSetup(codex.input)
    const afterwards = await refreshCodex(codex.input)
    // Assert
    assert.match(warning, /Nothing stands at that path\./)
    assert.equal(removal.mcpEntry.entry, 'gone')
    assert.equal(afterwards, 'refreshed')
    assert.equal(await isThere(codex.skillPath), false)
  },
)

// Value: protects=an LLM Wiki request to Codex readies the skill alone, also without Node.js or a program, and a stopped one places nothing; fails_when=the Wiki asks for a runtime setup, or a request the learner stopped still writes the skill
test(
  'the skill step of a Wiki request places Codex’s skill alone, and nothing once the request was stopped',
  POSIX_ONLY,
  async (context) => {
    // Arrange
    const codex = await createCodexSetup(context)
    const stopped = await createCodexSetup(context)
    // Act
    await ensureCodexWikiSkill({ ...codex.input, isAborted: () => false })
    const refusal = await ensureCodexWikiSkill({
      ...stopped.input,
      isAborted: () => true,
    }).then(() => 'placed', thrownMessage)
    // Assert
    assert.equal(await isThere(codex.skillPath), true)
    assert.equal(await isThere(codex.launcherPath), false)
    assert.deepEqual(await codex.allCalls(), [])
    assert.equal(refusal, 'Codex skill step aborted.')
    assert.deepEqual(await readdir(stopped.homeRoot), [])
  },
)

// Value: protects=the learner reads what the removal did and nothing else, with the permissions that went with the server; fails_when=a piece that was not there is reported as removed, or the lost permissions go unsaid
test('the message of the Codex removal names what was removed, what was gone, or that nothing was set up', () => {
  // Act
  const messages = [
    codexRemovalMessage({
      skill: 'removed',
      mcpEntry: { entry: 'removed', hadPermissions: true },
    }),
    codexRemovalMessage({
      skill: 'not-installed',
      mcpEntry: { entry: 'removed', hadPermissions: false },
    }),
    codexRemovalMessage({ skill: 'removed', mcpEntry: { entry: 'gone' } }),
    codexRemovalMessage({
      skill: 'not-installed',
      mcpEntry: { entry: 'not-installed' },
    }),
  ]
  // Assert
  assert.deepEqual(messages, [
    'Codebook removed its skill from Codex. Codebook removed its MCP server from the configuration of Codex, together with the permissions you gave its tools there. A Codex chat that is already open keeps the server until you start a new chat.',
    'Codebook removed its MCP server from the configuration of Codex. A Codex chat that is already open keeps the server until you start a new chat.',
    "Codebook removed its skill from Codex. Codebook's MCP server was already gone from the configuration of Codex, so Codebook cleared its record of it.",
    'Codebook had set up nothing in Codex.',
  ])
})
