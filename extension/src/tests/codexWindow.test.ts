import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, type TestContext } from 'node:test'

import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import { sideChatWindow } from './utils/sideChatWindow'

const SET_UP = 'codebook.setupAiChat'
const REMOVE = 'codebook.removeManagedCodexSetup'
/** The button of the removal's modal question. */
const REMOVAL_ACTION = 'Remove Codex setup'

/** Gives the test a `CODEX_HOME` of its own, or none, and puts the real one back afterwards. @example setCodexHome(context, '/work/codex') */
function setCodexHome(
  context: TestContext,
  codexHome: string | undefined,
): void {
  const before = process.env.CODEX_HOME
  const write = (value: string | undefined): void => {
    if (value === undefined) delete process.env.CODEX_HOME
    else process.env.CODEX_HOME = value
  }
  write(codexHome)
  context.after(() => write(before))
}

// Value: protects=criterion "Setup" of Issue 559: one run of Set Up AI Chat prepares all three chats of a VS Code window, one after the other, and tells the learner how to start in Codex; fails_when=Codex is left out, gets other folders than the window's, ignores the CODEX_HOME that Codex itself uses, or its message sends the learner to /codebook, which is no command there; no_claim=the setup's own work (codexSetup tests; a stand-in here)
test('Set Up AI Chat sets up Copilot Chat, Claude Code and Codex in this order and names the next step in each', async (context) => {
  // Arrange
  setCodexHome(context, '/work/codex-home')
  const window = await sideChatWindow(context, {
    isClaudeCodeInstalled: true,
    isCodexInstalled: true,
    nodeSetting: '/custom/node',
    openedFolders: ['/work/app', '/work/library'],
  })
  // Act
  await window.commands.get(SET_UP)!()
  // Assert
  assert.deepEqual(window.chatSteps, ['set up Claude Code', 'set up Codex'])
  assert.deepEqual(window.codexCalls.setUp, [
    {
      extensionPath: window.extensionPath,
      storageRoot: window.storageRoot,
      codexExtensionPath: '/codex',
      codexHome: '/work/codex-home',
      workspaceFolders: ['/work/app', '/work/library'],
      node: 'resolved:/custom/node',
    },
  ])
  assert.equal(window.informations.length, 3)
  assert.match(window.informations[0] ?? '', /^Codebook AI chat is ready/)
  assert.match(window.informations[1] ?? '', /Claude Code extension/)
  assert.equal(
    window.informations[2],
    'Codebook skill and MCP server saved for the Codex extension. Start a new Codex chat in this window, then type $codebook with your question. A chat that was already open may not find the new server. The server stands in /home/me/.codex/config.toml.',
  )
  assert.deepEqual(window.warnings, [])
})

// Value: protects=the order in which Set Up AI Chat works on the chats: Codex begins once Claude Code's setup has ended; fails_when=both are set up at the same time, so both ask for the same Node and their messages come mixed
test('Set Up AI Chat begins with Codex only after the setup of Claude Code has ended', async (context) => {
  // Arrange
  let didClaudeCodeBegin = false
  const releasedClaudeCode = defer<void>()
  const window = await sideChatWindow(context, {
    isClaudeCodeInstalled: true,
    isCodexInstalled: true,
    claudeSetUpHold: {
      reached: () => {
        didClaudeCodeBegin = true
      },
      released: releasedClaudeCode.promise,
    },
  })
  // Act
  const setup = window.commands.get(SET_UP)!()
  let codexCallsWhileHeld: unknown[] | undefined
  try {
    await waitUntil(
      () => didClaudeCodeBegin,
      'the setup of Claude Code to begin',
    )
    await window.settle()
    codexCallsWhileHeld = [...window.codexCalls.setUp]
  } finally {
    // A wait that failed must not leave the setup parked at the gate.
    releasedClaudeCode.resolve()
    await Promise.allSettled([setup])
  }
  await setup
  // Assert
  assert.deepEqual(codexCallsWhileHeld, [])
  assert.deepEqual(window.chatSteps, ['set up Claude Code', 'set up Codex'])
})

// Value: protects=a learner who uninstalled the chat's extension and still has its setup: Set Up AI Chat skips that chat and the removal command is hidden, so the warning says that the extension has to come back first; fails_when=the warning names only a step that changes nothing, and comes back at every window load
test('a window load whose Codex setup is broken says to bring the Codex extension back when it is gone', async (context) => {
  // Arrange
  const refreshFailure = new Error('The Node.js program is no longer there.')
  const warningsOf = async (areExtensionsInstalled: boolean) => {
    const window = await sideChatWindow(context, {
      isClaudeCodeInstalled: areExtensionsInstalled,
      isCodexInstalled: areExtensionsInstalled,
      refreshFailure,
    })
    await waitUntil(
      () => window.warnings.length === 2,
      'the warnings of both chats',
    )
    return window.warnings
  }
  // Act
  const withExtensions = await warningsOf(true)
  const withoutExtensions = await warningsOf(false)
  // Assert
  assert.deepEqual(withExtensions, [
    'Codebook could not refresh its Claude Code setup: The Node.js program is no longer there. Run Codebook: Set Up AI Chat again.',
    'Codebook could not refresh its Codex setup: The Node.js program is no longer there. Run Codebook: Set Up AI Chat again.',
  ])
  assert.deepEqual(withoutExtensions, [
    'Codebook could not refresh its Claude Code setup: The Node.js program is no longer there. Run Codebook: Set Up AI Chat again. The Claude Code extension is uninstalled or turned off here, so bring it back first: then Codebook: Set Up AI Chat repairs the setup, and Codebook: Remove Managed Claude Code Setup takes the skill away and says how the server goes.',
    'Codebook could not refresh its Codex setup: The Node.js program is no longer there. Run Codebook: Set Up AI Chat again. The Codex extension is uninstalled or turned off here, so bring it back first: then Codebook: Set Up AI Chat repairs the setup, and Codebook: Remove Managed Codex Setup takes it away.',
  ])
})

// Value: protects=criterion "Not installed, unsupported" of Issue 559: a learner without the Codex extension gets no skill, no entry and no word about Codex, and Cursor and Devin Desktop never touch it although the extension can be installed there; fails_when=the setup places a skill in the home folder of a learner who has no Codex, or another editor's window refreshes or removes the setup of VS Code
test('a window without the Codex extension, and every window that is not VS Code, leaves Codex alone', async (context) => {
  // Arrange
  const withoutCodex = await sideChatWindow(context)
  const cursor = await sideChatWindow(context, {
    appName: 'Cursor',
    isCodexInstalled: true,
  })
  const devin = await sideChatWindow(context, {
    appName: 'Devin',
    uriScheme: 'devin',
    isCodexInstalled: true,
  })
  // Act
  await withoutCodex.commands.get(SET_UP)!()
  const refusal = await cursor.commands.get(REMOVE)!().then(
    () => 'removed',
    (error: Error) => error.message,
  )
  await Promise.all([cursor.settle(), devin.settle()])
  // Assert
  assert.deepEqual(withoutCodex.codexCalls.setUp, [])
  assert.equal(withoutCodex.informations.length, 1)
  assert.equal(refusal, 'This command is available in VS Code only.')
  assert.deepEqual(
    [cursor, devin].map(({ codexCalls }) => codexCalls),
    [
      { setUp: [], refresh: [], remove: [] },
      { setUp: [], refresh: [], remove: [] },
    ],
  )
})

// Value: protects=a Codebook update reaching Codex: at window load the setup of an earlier version is brought to this installation; fails_when=nobody asks for the refresh, so the launcher's pointer names the bridge of a folder that the update deleted
test('a VS Code window brings an earlier Codex setup to this installation at load', async (context) => {
  // Arrange / Act
  setCodexHome(context, undefined)
  const window = await sideChatWindow(context, { isCodexInstalled: true })
  await waitUntil(
    () => window.codexCalls.refresh[0]?.node,
    'the refresh at load to name its Node',
  )
  // Assert
  assert.deepEqual(window.codexCalls.refresh, [
    {
      extensionPath: window.extensionPath,
      storageRoot: window.storageRoot,
      codexExtensionPath: '/codex',
      codexHome: undefined,
      workspaceFolders: [],
      node: 'resolved:node',
    },
  ])
})

// Value: protects=a learner whose Codex setup is refused (a server of their own named codebook) or half useful (another server wins in one project): the chats before it stay set up, and one warning says what is the matter; fails_when=the refusal fails the whole command or is swallowed, the ready message follows a refusal, or the notices of the projects are dropped
test('a refused Codex setup is one warning beside two finished chats, and a project with another server is named after the ready message', async (context) => {
  // Arrange
  const refused = await sideChatWindow(context, {
    isClaudeCodeInstalled: true,
    isCodexInstalled: true,
    codexSetUp: () =>
      Promise.reject(new Error('A server named codebook stands there.')),
  })
  const shadowed = await sideChatWindow(context, {
    isCodexInstalled: true,
    codexSetUp: async () => ({
      configPath: '/home/me/.codex/config.toml',
      useNotices: ['IN APP', 'IN LIBRARY'],
    }),
  })
  // Act
  await refused.commands.get(SET_UP)!()
  await shadowed.commands.get(SET_UP)!()
  // Assert
  assert.equal(refused.informations.length, 2)
  assert.deepEqual(refused.warnings, [
    'Codebook could not set up the Codex extension: A server named codebook stands there. Run Codebook: Set Up AI Chat again.',
  ])
  assert.match(
    shadowed.shown[1] ?? '',
    /^information: Codebook skill and MCP server saved for the Codex extension\./,
  )
  assert.deepEqual(shadowed.shown.slice(2), [
    'warning: IN APP',
    'warning: IN LIBRARY',
  ])
})

// Value: protects=criterion "Removal" of Issue 559: the skill and the server that other agents and Codex sessions share go only after a confirmed question that names them, and Claude Code's setup stays; fails_when=the question is skipped or hides who else reads the skill, a dismissed question removes, or the Claude Code setup goes too
test('Remove Managed Codex Setup asks first, removes nothing when dismissed, and reports what it removed', async (context) => {
  // Arrange
  const window = await sideChatWindow(context, {
    isClaudeCodeInstalled: true,
    isCodexInstalled: true,
  })
  // Act
  await window.commands.get(REMOVE)!()
  const stepsAfterDismissal = [...window.chatSteps]
  window.answerRemovalWith(REMOVAL_ACTION)
  await window.commands.get(REMOVE)!()
  // Assert
  assert.deepEqual(stepsAfterDismissal, [])
  assert.deepEqual(window.questions[1], {
    message:
      'Remove the Codebook skill and MCP server from Codex? The skill is in ~/.agents/skills, which other agents read too, and every Codex session of yours shares the server. Codebook removes only what it placed.',
    options: { modal: true },
    actions: ['Remove Codex setup'],
  })
  assert.deepEqual(window.chatSteps, ['remove Codex'])
  assert.deepEqual(window.informations, [
    'Codebook removed its skill from Codex. Codebook removed its MCP server from the configuration of Codex. A Codex chat that is already open keeps the server until you start a new chat.',
  ])
})

// Value: protects=a learner whose last command was the removal: a Set Up AI Chat run that is still at its Copilot Chat part ends first, its Codex step included, so nothing is installed after the removal said it is gone; fails_when=the removal waits for the running step alone, or for the Claude Code step but not the Codex step after it
test('a removal confirmed while Set Up AI Chat still runs removes the Codex setup after that run placed it', async (context) => {
  // Arrange
  let didReachServerStart = false
  const releasedServerStart = defer<void>()
  const window = await sideChatWindow(context, {
    isClaudeCodeInstalled: true,
    isCodexInstalled: true,
    serverStartHold: {
      reached: () => {
        didReachServerStart = true
      },
      released: releasedServerStart.promise,
    },
  })
  window.answerRemovalWith(REMOVAL_ACTION)
  // Act
  const setup = window.commands.get(SET_UP)!()
  let removal: Promise<unknown> | undefined
  let stepsWhileHeld: string[] | undefined
  try {
    await waitUntil(
      () => didReachServerStart,
      'Set Up AI Chat to reach its server start',
    )
    removal = window.commands.get(REMOVE)!()
    await waitUntil(
      () => window.questions.length > 0,
      'the removal to ask its question',
    )
    stepsWhileHeld = [...window.chatSteps]
  } finally {
    // A wait that failed must not leave the setup parked at the gate.
    releasedServerStart.resolve()
    await Promise.allSettled([setup, removal])
  }
  await Promise.all([setup, removal])
  // Assert
  assert.deepEqual(stepsWhileHeld, [])
  assert.deepEqual(window.chatSteps, [
    'set up Claude Code',
    'set up Codex',
    'remove Codex',
  ])
})

// Value: protects=the way out of the setup: a learner with the Codex extension finds Codebook: Remove Managed Codex Setup in the Command Palette, and nobody else is offered it; fails_when=the window sets another key than the manifest reads, the command has no entry in the manifest, or every editor lists a command that refuses to run there; no_claim=that the editor hides the entry (a native check opens the palette)
test('the Command Palette offers Remove Managed Codex Setup only in a window with the Codex extension', async (context) => {
  // Arrange
  const withCodex = await sideChatWindow(context, { isCodexInstalled: true })
  const withoutCodex = await sideChatWindow(context)
  const manifest: {
    contributes: {
      commands: Array<{ command: string; title: string }>
      menus: { commandPalette: Array<{ command: string; when?: string }> }
    }
  } = JSON.parse(
    await readFile(resolve(__dirname, '../../package.json'), 'utf8'),
  )
  // Act
  await Promise.all([withCodex.settle(), withoutCodex.settle()])
  const declared = manifest.contributes.commands.filter(
    ({ command }) => command === REMOVE,
  )
  const listed = manifest.contributes.menus.commandPalette.filter(
    ({ command }) => command === REMOVE,
  )
  // Assert
  assert.equal(withCodex.contextKeys['codebook.hasCodex'], true)
  assert.equal(withoutCodex.contextKeys['codebook.hasCodex'], undefined)
  assert.deepEqual(declared, [
    { command: REMOVE, title: 'Codebook: Remove Managed Codex Setup' },
  ])
  assert.deepEqual(listed, [{ command: REMOVE, when: 'codebook.hasCodex' }])
})
