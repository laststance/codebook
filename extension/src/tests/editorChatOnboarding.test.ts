import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import os, { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import { checkInstalledSkill } from '../cursorSkillDeployment'
import type * as ExtensionModule from '../extension'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import * as storageOwner from '../utils/currentStorageOwner'
import { readProcessStart } from '../utils/readProcessStart'
import { thrownMessage } from '../utils/thrownMessage'

import { answerKernelBootId } from './utils/answerKernelBootId'
import { installBundledSkill } from './utils/installBundledSkill'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { within } from './utils/within'

type Command = () => Promise<unknown>
type Definition = {
  label: string
  uri: string
  headers: Record<string, string>
  version?: string
}
type ForwardedDefinition = {
  label: string
  command: string
  args: string[]
  env: Record<string, string>
  version?: string
}
type Provider = {
  provideMcpServerDefinitions: () => ForwardedDefinition[]
  resolveMcpServerDefinition: (
    definition: ForwardedDefinition,
  ) => Promise<Definition>
}

/** Loads the real activation boundary with isolated editor/server effects so chat setup cannot touch a user profile. @example await boundary(t, 'Cursor') */
async function boundary(
  context: { after: (callback: () => Promise<void>) => void },
  appName: 'Cursor' | 'Visual Studio Code',
  nodeReady = true,
  confirmRemoval = false,
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-chat-'))
  context.after(() => removeTestFolder(directory))
  // The window's installation holds the skill as the VSIX ships it: VS Code's setup checks those files before it starts the server.
  await installBundledSkill(directory)
  const commands = new Map<string, Command>(),
    state = new Map<string, unknown>()
  const registrations: {
      name: string
      server: { command: string; args: string[]; env: Record<string, string> }
    }[] = [],
    removals: string[] = []
  let provider: Provider | undefined,
    instance = 0,
    notices = 0,
    skillDeployments = 0,
    skillRemovals = 0,
    catalogRefreshes = 0,
    catalogRemovals = 0,
    failCatalogRefresh = false,
    skillPresent = false,
    catalogPresent = false,
    catalogGeneration = ''
  let deferredNode: { entered(): void; wait: Promise<void> } | undefined
  let deferredServer: { entered(): void; wait: Promise<void> } | undefined
  let deferredSetupSave: { entered(): void; wait: Promise<void> } | undefined
  // The next clear of the saved setup waits here when a test holds it, as a storage that stops answering.
  let deferredSetupClear: { entered(): void; wait: Promise<void> } | undefined
  // How many clears of the saved setup have landed, so a test waits for a held clear and the ones queued behind it.
  let setupClearsLanded = 0
  // The listeners the window registered for a change of the workspace's folders; `changeFolders` fires them as the editor does.
  const folderListeners: Array<() => void> = []
  let deferredCatalog: { entered(): void; wait: Promise<void> } | undefined
  let deferredCatalogRemoval:
    { entered(): void; wait: Promise<void> } | undefined
  let deferredSkillRemoval: { entered(): void; wait: Promise<void> } | undefined
  // The next check of the installed skill (VS Code's setup) waits here when a test holds it, as a slow disk.
  let deferredSkillCheck: { entered(): void; wait: Promise<void> } | undefined
  const warnings: string[] = []
  class Emitter {
    event = (): void => {}
    fire(): void {
      notices += 1
    }
    dispose(): void {}
  }
  class HttpDefinition implements Definition {
    constructor(
      public label: string,
      public uri: string,
      public headers: Record<string, string>,
      public version?: string,
    ) {}
  }
  class StdioDefinition implements ForwardedDefinition {
    constructor(
      public label: string,
      public command: string,
      public args: string[],
      public env: Record<string, string>,
      public version?: string,
    ) {}
  }
  class Service {
    instanceId = `instance-${++instance}`
    repository: unknown
    repositoryReader: unknown
    repositoryPublished: unknown
    constructor(
      public environment: { workspace: string; dispose: () => void },
    ) {}
  }
  const vscode = {
    env: { appName, machineId: 'machine-of-this-editor' },
    commands: {
      registerCommand(name: string, action: Command) {
        commands.set(name, action)
        return { dispose(): void {} }
      },
    },
    workspace: {
      onDidChangeWorkspaceFolders: (listener: () => void) => {
        folderListeners.push(listener)
        return { dispose(): void {} }
      },
      getConfiguration: () => ({
        get: (_name: string, fallback: string) => fallback,
      }),
    },
    window: {
      showInformationMessage() {
        return Promise.resolve(undefined)
      },
      showWarningMessage(message: string) {
        warnings.push(message)
        return Promise.resolve(
          confirmRemoval ? 'Remove managed skill' : undefined,
        )
      },
    },
    EventEmitter: Emitter,
    McpHttpServerDefinition: HttpDefinition,
    McpStdioServerDefinition: StdioDefinition,
    Uri: { parse: (value: string) => value },
    lm: {
      registerMcpServerDefinitionProvider(_id: string, received: Provider) {
        provider = received
        return { dispose(): void {} }
      },
    },
    cursor: {
      mcp: {
        registerServer(config: (typeof registrations)[number]): void {
          registrations.push(config)
        },
        unregisterServer(name: string): void {
          removals.push(name)
        },
      },
    },
  }
  const loaded = await loadModule<typeof ExtensionModule>(
    resolve(__dirname, '../extension.js'),
    {
      vscode,
      './service': { StudyService: Service },
      './environment': {
        requireWorkspace: () => directory,
        createEnvironment: async () => ({
          workspace: directory,
          dispose(): void {},
        }),
      },
      './server': {
        startServer: async (service: Service) => {
          const deferred = deferredServer
          deferredServer = undefined
          if (deferred) {
            deferred.entered()
            await deferred.wait
          }
          return {
            listening: true,
            resourcesReleased: true,
            descriptor: {
              url: `http://127.0.0.1/${service.instanceId}/mcp`,
              token: `token-${service.instanceId}`,
              instanceId: service.instanceId,
              workspace: directory,
              apiVersion: '1.6',
            },
            close: async (): Promise<void> => {},
          }
        },
      },
      './studyWorkspace': {
        StudyWorkspace: class {
          presentation = undefined
          async attach(): Promise<void> {}
          async retire(): Promise<void> {}
          async dispose(): Promise<void> {}
        },
      },
      './repositoryReader': {
        RepositoryReader: class {
          async storage(): Promise<void> {}
          async dispose(): Promise<void> {}
        },
      },
      './cursorSkillDeployment': {
        // The real check, so a test that takes a file out of the installation sees the setup's own answer.
        checkInstalledSkill: async (extensionPath: string) => {
          const deferred = deferredSkillCheck
          deferredSkillCheck = undefined
          if (deferred) {
            deferred.entered()
            await deferred.wait
          }
          return checkInstalledSkill(extensionPath)
        },
        deployCursorSkill: async () => {
          skillDeployments += 1
          skillPresent = true
          return { status: 'installed' }
        },
        removeManagedCursorSkill: async () => {
          skillRemovals += 1
          skillPresent = false
          const deferred = deferredSkillRemoval
          deferredSkillRemoval = undefined
          if (deferred) {
            deferred.entered()
            await deferred.wait
          }
          return { status: 'removed' }
        },
        verifyManagedCursorSkill: async () => {
          if (!skillPresent)
            throw new Error(
              'Cursor skill is missing or was changed: /home/user/.cursor/skills/codebook/SKILL.md. Run Codebook: Set Up AI Chat; Codebook will not overwrite another edit.',
            )
          return { status: 'current' }
        },
      },
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async () => {
          const deferred = deferredNode
          deferredNode = undefined
          if (deferred) {
            deferred.entered()
            await deferred.wait
          }
          if (!nodeReady) throw new Error('spawn node ENOENT')
          return '/external/node'
        },
      },
      './utils/refreshCursorMcpCatalog': {
        refreshCursorMcpCatalog: async () => {
          const deferred = deferredCatalog
          deferredCatalog = undefined
          if (deferred) {
            deferred.entered()
            await deferred.wait
          }
          catalogRefreshes += 1
          if (failCatalogRefresh) {
            failCatalogRefresh = false
            throw new Error('Injected Cursor catalog refresh failure')
          }
          catalogPresent = true
          catalogGeneration = `refresh-${catalogRefreshes}`
          return catalogGeneration
        },
        captureOwnedCursorMcpCatalogGeneration: async () => {
          if (!catalogPresent) return { unowned: 'not-owned' }
          catalogGeneration = `captured-${catalogRefreshes}`
          return { ownedGeneration: catalogGeneration }
        },
        removeOwnedCursorMcpCatalog: async (
          _storageRoot: string,
          _cursorDirectory?: string,
          expectedRefreshId?: string,
        ) => {
          const deferred = deferredCatalogRemoval
          deferredCatalogRemoval = undefined
          if (deferred) {
            deferred.entered()
            await deferred.wait
          }
          catalogRemovals += 1
          if (
            expectedRefreshId !== undefined &&
            expectedRefreshId !== catalogGeneration
          )
            return 'preserved'
          catalogPresent = false
          return 'removed'
        },
      },
    },
  )
  loaded.activate({
    extensionPath: directory,
    globalStorageUri: { fsPath: directory },
    subscriptions: [],
    workspaceState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => {
        const deferred =
          key === 'codebook.aiChatSetup' && value !== undefined
            ? deferredSetupSave
            : undefined
        if (deferred) {
          deferredSetupSave = undefined
          deferred.entered()
          await deferred.wait
        }
        const isSetupClear =
          key === 'codebook.aiChatSetup' && value === undefined
        const deferredClear = isSetupClear ? deferredSetupClear : undefined
        if (deferredClear) {
          deferredSetupClear = undefined
          deferredClear.entered()
          await deferredClear.wait
        }
        state.set(key, value)
        if (isSetupClear) setupClearsLanded += 1
      },
    },
  })
  return {
    loaded,
    commands,
    state,
    registrations,
    removals,
    directory,
    provider: () => provider,
    notices: () => notices,
    /** How many agent servers the window started (each start makes one study service). */
    serversStarted: () => instance,
    skillDeployments: () => skillDeployments,
    skillRemovals: () => skillRemovals,
    catalogRefreshes: () => catalogRefreshes,
    catalogRemovals: () => catalogRemovals,
    holdNextNodeResolution() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredNode = { entered, wait }
      return { started, release }
    },
    holdNextServerStart() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredServer = { entered, wait }
      return { started, release }
    },
    holdNextSetupSave() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredSetupSave = { entered, wait }
      return { started, release }
    },
    /** Holds the next clear of the saved setup (a folder change's, a removal's) until `release`, as a storage that stops answering. */
    holdNextSetupClear() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredSetupClear = { entered, wait }
      return { started, release }
    },
    /** How many clears of the saved setup have landed. */
    setupClearsLanded: () => setupClearsLanded,
    /** Fires the window's registered listeners for a change of the workspace's folders, as the editor does when a folder is added or removed. */
    changeFolders(): void {
      for (const listener of folderListeners) listener()
    },
    holdNextCatalogRefresh() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredCatalog = { entered, wait }
      return { started, release }
    },
    holdNextCatalogRemoval() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredCatalogRemoval = { entered, wait }
      return { started, release }
    },
    holdNextSkillRemoval() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredSkillRemoval = { entered, wait }
      return { started, release }
    },
    /** Holds the next check of the installed skill (VS Code's setup) until `release`. */
    holdNextSkillCheck() {
      let entered!: () => void, release!: () => void
      const started = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      deferredSkillCheck = { entered, wait }
      return { started, release }
    },
    removeSkillFromAnotherWindow(): void {
      skillPresent = false
      catalogPresent = false
    },
    restoreSkillInAnotherWindow(): void {
      skillPresent = true
      catalogPresent = true
      catalogGeneration = 'restored-in-another-window'
    },
    catalogPresent: () => catalogPresent,
    /** From now on no Node.js is found, as in an editor that started without it on its PATH. */
    loseNode(): void {
      nodeReady = false
    },
    failNextCatalogRefresh(): void {
      failCatalogRefresh = true
    },
    warnings: () => warnings,
  }
}

// Value: protects=the bearer token of a VS Code window: the Copilot harness copies the definition, headers included, into a file of mode 0644, and the Local harness gets the token in memory; fails_when=the definition carries the token, or lacks what the Copilot harness needs to start the bridge on its own (it never asks the resolver), so the first call ends in "MCP authentication required"
test('VS Code offers its chats a complete Codebook server without a credential, and gives the Local harness the current token only when it starts the server', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Visual Studio Code'),
    provider = editor.provider()
  assert.ok(provider)
  assert.equal(provider.provideMcpServerDefinitions().length, 0)
  try {
    // Act
    await editor.commands.get('codebook.setupAiChat')!()
    const initial = provider.provideMcpServerDefinitions()[0]!
    await editor.commands.get('codebook.stopAgentServer')!()
    const afterStop = provider.provideMcpServerDefinitions()
    const refreshed = await provider.resolveMcpServerDefinition(initial)
    const afterRestart = provider.provideMcpServerDefinitions()[0]!
    // Assert
    const agentFolder = join(await realpath(editor.directory), 'agent')
    assert.deepEqual(
      { label: initial.label, command: initial.command, env: initial.env },
      {
        label: 'Codebook',
        command: process.execPath,
        env: { ELECTRON_RUN_AS_NODE: '1' },
      },
    )
    assert.deepEqual(initial.args, [
      join(editor.directory, 'dist', 'cursorMcpBridge.js'),
      join(agentFolder, 'instance-1.connection.json'),
      'vscode',
    ])
    assert.equal(JSON.stringify(initial).includes('token-instance-1'), false)
    assert.equal(afterStop.length, 0)
    assert.equal(refreshed.label, 'Codebook')
    assert.equal(refreshed.uri, 'http://127.0.0.1/instance-2/mcp')
    assert.equal(refreshed.headers.Authorization, 'Bearer token-instance-2')
    // The restarted server's own descriptor: the changed definition is what makes VS Code connect an open chat again.
    assert.equal(
      afterRestart.args[1],
      join(agentFolder, 'instance-2.connection.json'),
    )
    const setup = editor.state.get('codebook.aiChatSetup')
    assert.equal(editor.skillDeployments(), 0)
    assert.equal(
      typeof setup === 'object' &&
        setup !== null &&
        'workspace' in setup &&
        typeof setup.workspace === 'string' &&
        setup.workspace.length > 0,
      true,
    )
    assert.ok(editor.notices() >= 3)
  } finally {
    await editor.loaded.deactivate()
  }
})

// Value: protects=a VS Code learner whose installed extension lost a reference file of the skill, once the chat that could not read it said to run Set Up AI Chat; fails_when=VS Code's setup starts the agent server, saves the setup and reports the chat ready without looking at the installation, so every run answers the same and never names the missing file; no_claim=the setup of Cursor, Devin Desktop, Claude Code and Antigravity (each host's skill deployment tests cover it), the reconnect at window load, which checks no reference in VS Code
test('VS Code’s Set Up AI Chat in an installation that lacks the DeepWiki reference names that file and the step to install the VSIX again, starts no agent server and saves no setup, and once the file is back the setup finishes', async (context) => {
  // Arrange: the window's installation lost one reference file of the bundled skill.
  const editor = await boundary(context, 'Visual Studio Code'),
    provider = editor.provider()!
  const deepWikiPath = join(
    editor.directory,
    'skills',
    'codebook',
    'references',
    'deepwiki.md',
  )
  const deepWiki = await readFile(deepWikiPath)
  await rm(deepWikiPath)
  try {
    // Act
    const refusal = await editor.commands.get('codebook.setupAiChat')!().then(
      () => 'ready',
      (error: unknown) => thrownMessage(error),
    )
    const afterTheRefusal = {
      refusal,
      serversStarted: editor.serversStarted(),
      hasSavedSetup: editor.state.has('codebook.aiChatSetup'),
      definitions: provider.provideMcpServerDefinitions().length,
    }
    // The sentence is followed to the letter: installing the VSIX again puts the file back.
    await writeFile(deepWikiPath, deepWiki)
    await editor.commands.get('codebook.setupAiChat')!()
    const afterTheReinstall = {
      serversStarted: editor.serversStarted(),
      hasSavedSetup: editor.state.has('codebook.aiChatSetup'),
      definitions: provider.provideMcpServerDefinitions().length,
    }

    // Assert
    assert.deepEqual(
      { afterTheRefusal, afterTheReinstall },
      {
        afterTheRefusal: {
          refusal: `This Codebook installation is missing its skill reference: ${join(editor.directory, 'skills', 'codebook', 'references', 'deepwiki.md')}. That path is part of the Codebook installation. Install the verified VSIX again (README, "Install the private VSIX"), then run Codebook: Set Up AI Chat again.`,
          serversStarted: 0,
          hasSavedSetup: false,
          definitions: 0,
        },
        afterTheReinstall: {
          serversStarted: 1,
          hasSavedSetup: true,
          definitions: 1,
        },
      },
    )
  } finally {
    await editor.loaded.deactivate()
  }
})

// Value: protects=the VS Code learner who runs Stop Agent Server while Set Up AI Chat still checks the installed skill: no server comes up afterwards, no setup is saved, the setup says why, and the next setup works; fails_when=the stop finds nothing running and the setup that waited goes on to start the server and save the setup once the check ends, so a server runs after the learner stopped it; why_new=Cycle 0169 final-range CodeRabbit CLI pass (major: the setup's new check had no stop check after it, as the wait in awaitReplacedReaders has); seam=the real activation boundary with the installed skill's check held open; no_claim=Cursor's setup, whose skill deployment comes before its start the same way, and the reconnect at window load, which checks no skill in VS Code
test('VS Code’s Set Up AI Chat does not go on when Stop Agent Server is run while it checks the installed skill: no agent server comes up, no setup is saved, the setup says why, and the next setup works', async (context) => {
  // Arrange: the learner's Set Up AI Chat waits for the check of the installed skill.
  const editor = await boundary(context, 'Visual Studio Code'),
    provider = editor.provider()!
  const skillCheck = editor.holdNextSkillCheck()
  try {
    const waitingSetup = editor.commands.get('codebook.setupAiChat')!().then(
      () => 'ready',
      (error: unknown) => thrownMessage(error),
    )
    await skillCheck.started
    // Act: the learner runs Stop Agent Server during the check; the check ends; then the learner runs Set Up AI Chat again.
    await editor.commands.get('codebook.stopAgentServer')!()
    skillCheck.release()
    const outcomeOfWaitingSetup = await waitingSetup
    const afterTheStop = {
      outcomeOfWaitingSetup,
      serversStarted: editor.serversStarted(),
      hasSavedSetup: editor.state.has('codebook.aiChatSetup'),
      definitions: provider.provideMcpServerDefinitions().length,
    }
    await editor.commands.get('codebook.setupAiChat')!()
    const afterTheNextSetup = {
      serversStarted: editor.serversStarted(),
      hasSavedSetup: editor.state.has('codebook.aiChatSetup'),
      definitions: provider.provideMcpServerDefinitions().length,
    }
    // Assert
    assert.deepEqual(
      { afterTheStop, afterTheNextSetup },
      {
        afterTheStop: {
          outcomeOfWaitingSetup:
            "Codebook server was not started: a stop was asked for while the setup checked Codebook's installed skill. Run Codebook: Start Agent Server to start it.",
          serversStarted: 0,
          hasSavedSetup: false,
          definitions: 0,
        },
        afterTheNextSetup: {
          serversStarted: 1,
          hasSavedSetup: true,
          definitions: 1,
        },
      },
    )
  } finally {
    skillCheck.release()
    await editor.loaded.deactivate()
  }
})

test('repeating Cursor setup keeps the active MCP bridge, while stop and setup register a fresh instance', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  assert.equal(editor.provider(), undefined)
  try {
    // Act
    await editor.commands.get('codebook.setupAiChat')!()
    const registration = editor.registrations[0]!
    await editor.commands.get('codebook.setupAiChat')!()
    const registrationsBeforeStop = editor.registrations.length,
      removalsBeforeStop = editor.removals.length
    await editor.commands.get('codebook.stopAgentServer')!()
    await editor.commands.get('codebook.setupAiChat')!()
    const nextRegistration = editor.registrations[1]!
    await editor.commands.get('codebook.stopAgentServer')!()
    // Assert
    assert.equal(editor.skillDeployments(), 3)
    assert.equal(registrationsBeforeStop, 1)
    assert.equal(editor.catalogRefreshes(), 4)
    assert.equal(removalsBeforeStop, 0)
    assert.equal(registration.name, 'codebook-instance-1')
    assert.equal(registration.server.command, '/external/node')
    assert.equal(
      registration.server.args[0],
      join(editor.directory, 'dist/cursorMcpBridge.js'),
    )
    assert.equal(
      registration.server.args[1],
      join(
        await realpath(join(editor.directory, 'agent')),
        'instance-1.connection.json',
      ),
    )
    assert.equal(Object.keys(registration.server.env).length, 0)
    assert.doesNotMatch(JSON.stringify(registration), /token-instance-1/)
    assert.equal(nextRegistration.name, 'codebook-instance-2')
    assert.deepEqual(editor.removals, [
      'codebook-instance-1',
      'codebook-instance-2',
    ])
  } finally {
    await editor.loaded.deactivate()
  }
})

test('two rapid Cursor setup commands install one skill and register one MCP connection', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  const held = editor.holdNextServerStart()
  try {
    const firstSetup = editor.commands.get('codebook.setupAiChat')!()
    await held.started

    // Act
    const secondSetup = editor.commands.get('codebook.setupAiChat')!()
    held.release()
    await Promise.all([firstSetup, secondSetup])

    // Assert
    assert.equal(editor.skillDeployments(), 1)
    assert.equal(editor.registrations.length, 1)
    assert.equal(editor.catalogRefreshes(), 1)
    assert.equal(editor.state.has('codebook.aiChatSetup'), true)
  } finally {
    held.release()
    await editor.loaded.deactivate()
  }
})

// Value: protects=a learner whose Cursor has no Node.js on its PATH reads what is missing and the two ways out, in Set Up AI Chat and at a window's start; fails_when=the lookup's own text (spawn node ENOENT) is shown, or a setup without Node.js deploys the skill or reports the chat ready; no_claim=which Node.js the real lookup accepts
test('Cursor without a Node.js says how to get one, in setup and when a set-up window starts its server', async (context) => {
  // Arrange
  const withoutNode = await boundary(context, 'Cursor', false)
  const reopened = await boundary(context, 'Cursor')
  try {
    await reopened.commands.get('codebook.setupAiChat')!()
    await reopened.commands.get('codebook.stopAgentServer')!()
    reopened.loseNode()

    // Act
    const refusal = await withoutNode.commands.get(
      'codebook.setupAiChat',
    )!().then(
      () => 'ready',
      (error: Error) => error.message,
    )
    await reopened.commands.get('codebook.startAgentServer')!()

    // Assert
    assert.equal(
      refusal,
      'Codebook found no Node.js 24 or later for its connection to Cursor. Install it from nodejs.org and restart Cursor, or enter its path in the setting codebook.nodeExecutable. Then run Codebook: Set Up AI Chat again.',
    )
    assert.equal(withoutNode.skillDeployments(), 0)
    assert.equal(withoutNode.registrations.length, 0)
    assert.equal(withoutNode.state.has('codebook.aiChatSetup'), false)
    assert.equal(
      reopened.warnings().at(-1),
      'Codebook agent server started, but Cursor MCP registration failed: Codebook found no Node.js 24 or later for its connection to Cursor. Install it from nodejs.org and restart Cursor, or enter its path in the setting codebook.nodeExecutable. Then run Codebook: Set Up AI Chat again.',
    )
  } finally {
    await withoutNode.loaded.deactivate()
    await reopened.loaded.deactivate()
  }
})

test('starting an already configured Cursor workspace after stop restores its MCP connection without rerunning setup', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    await editor.commands.get('codebook.stopAgentServer')!()
    // Act
    await editor.commands.get('codebook.startAgentServer')!()
    // Assert
    assert.equal(editor.registrations.length, 2)
    assert.equal(editor.registrations[1]?.name, 'codebook-instance-2')
    assert.equal(editor.skillDeployments(), 1)
    assert.deepEqual(editor.removals, ['codebook-instance-1'])
  } finally {
    await editor.loaded.deactivate()
  }
})

test('concurrent Cursor starts register one MCP bridge for the restarted server', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    await editor.commands.get('codebook.stopAgentServer')!()
    // Act
    await Promise.all([
      editor.commands.get('codebook.startAgentServer')!(),
      editor.commands.get('codebook.startAgentServer')!(),
    ])
    // Assert
    assert.equal(editor.registrations.length, 2)
    assert.equal(editor.registrations[1]?.name, 'codebook-instance-2')
    assert.deepEqual(editor.removals, ['codebook-instance-1'])
  } finally {
    await editor.loaded.deactivate()
  }
})

test('stopping Cursor while its Node resolves never registers a retired server descriptor', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  let release = (): void => {}
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    await editor.commands.get('codebook.stopAgentServer')!()
    const deferred = editor.holdNextNodeResolution()
    release = deferred.release
    const starting = editor.commands.get('codebook.startAgentServer')!()
    await deferred.started
    // Act
    await editor.commands.get('codebook.stopAgentServer')!()
    deferred.release()
    await assert.rejects(
      starting,
      /Codebook server changed|Codebook server stopped/,
    )
    // Assert
    assert.equal(editor.registrations.length, 1)
    assert.deepEqual(editor.removals, ['codebook-instance-1'])
  } finally {
    release()
    await editor.loaded.deactivate()
  }
})

// Value: protects=another window can tell this window's connection descriptor from one a crashed window left, also on storage two machines share, after a restart, and when another process has this window's process id; fails_when=the descriptor names a process id and no machine (Cycle 0044 row C-L1), so its owner is judged by a process id of whatever machine reads it, or it lacks the start of its process (Cycle 0046 rows 2 and 9), so a crashed window's descriptor counts for as long as any process has its id; why_new=the descriptor's content beyond the instance was never asserted; seam=the editor boundary, whose machine id the test names, the host name and the kernel boot id file
test('the connection descriptor of a started agent server names its process, its machine, its boot and the start of its process', async (context) => {
  // Arrange: a local editor window whose machine id is "machine-of-this-editor", on the host "workstation", under the kernel boot "boot-of-this-test".
  context.mock.method(os, 'hostname', () => 'workstation')
  answerKernelBootId(context, 'boot-of-this-test')
  const editor = await boundary(context, 'Visual Studio Code')
  try {
    // Act
    const descriptorPath = await editor.commands.get(
      'codebook.startAgentServer',
    )!()

    // Assert: the digests are the first 16 hex characters of the SHA-256 of "machine-of-this-editor" and of "workstation"; the start is the one the system names for this test process.
    assert.ok(typeof descriptorPath === 'string')
    const descriptor = JSON.parse(await readFile(descriptorPath, 'utf8'))
    const startOfThisProcess = await readProcessStart(process.pid)
    assert.equal(typeof startOfThisProcess, 'string')
    assert.deepEqual(descriptor, {
      url: 'http://127.0.0.1/instance-1/mcp',
      token: 'token-instance-1',
      instanceId: 'instance-1',
      workspace: editor.directory,
      apiVersion: '1.6',
      pid: process.pid,
      hostname: 'workstation',
      machineId: 'machine-of-this-editor',
      machineKey: '697e59dbdfe8f050',
      hostKey: 'd195d36bd79da7df',
      boot: { id: 'boot-of-this-test' },
      processStart: startOfThisProcess,
    })
    await editor.commands.get('codebook.stopAgentServer')!()
  } finally {
    await editor.loaded.deactivate()
  }
})

// Value: protects=the first storage lock of a window on macOS or Windows does not wait for the spawned query of this process's start; fails_when=activation no longer names the storage owner at its start, so the first write waits for ps or PowerShell, or names it before the editor's machine id is known (ER-11); why_new=the process start is read since Cycle 0046; seam=the storage owner module the activation loads
test('activation begins the read of this process’s start right after it took the editor’s machine id, before any command runs', async (context) => {
  // Arrange: every use of the storage owner module is recorded in order.
  const uses: string[] = []
  const takeMachineId = storageOwner.useEditorMachineId,
    nameOwner = storageOwner.currentStorageOwner
  context.mock.method(
    storageOwner,
    'useEditorMachineId',
    (...input: Parameters<typeof takeMachineId>) => {
      uses.push(`useEditorMachineId(${input[0]})`)
      takeMachineId(...input)
    },
  )
  context.mock.method(
    storageOwner,
    'currentStorageOwner',
    (...input: Parameters<typeof nameOwner>) => {
      uses.push('currentStorageOwner()')
      return nameOwner(...input)
    },
  )
  // Act: the window activates; no command runs.
  const editor = await boundary(context, 'Visual Studio Code')
  try {
    // Assert
    assert.deepEqual(uses, [
      'useEditorMachineId(machine-of-this-editor)',
      'currentStorageOwner()',
    ])
  } finally {
    await editor.loaded.deactivate()
  }
})

test('a failed Cursor MCP registration after server start keeps its descriptor available and warns the learner', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    await editor.commands.get('codebook.stopAgentServer')!()
    editor.failNextCatalogRefresh()

    // Act
    const descriptorPath = await editor.commands.get(
      'codebook.startAgentServer',
    )!()

    // Assert
    assert.ok(typeof descriptorPath === 'string')
    assert.match(descriptorPath, /instance-2\.connection\.json$/)
    assert.equal(
      JSON.parse(await readFile(descriptorPath, 'utf8')).instanceId,
      'instance-2',
    )
    assert.match(
      editor.warnings().at(-1) ?? '',
      /Cursor MCP.*failed.*Set Up AI Chat/,
    )
    assert.equal(editor.registrations.at(-1)?.name, 'codebook-instance-2')
    await editor.commands.get('codebook.stopAgentServer')!()
  } finally {
    await editor.loaded.deactivate()
  }
})

test('removing the managed Cursor skill also retires an unchanged Codebook-owned catalog config', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor', true, true)
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    // Act
    await editor.commands.get('codebook.removeManagedCursorSkill')!()
    // Assert
    assert.equal(editor.skillRemovals(), 1)
    assert.equal(editor.catalogRemovals(), 1)
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
    assert.deepEqual(editor.removals, ['codebook-instance-1'])
  } finally {
    await editor.loaded.deactivate()
  }
})

test('removing Cursor setup while its server starts cannot save a deleted skill as ready', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor', true, true)
  const held = editor.holdNextServerStart()
  try {
    const setup = editor.commands.get('codebook.setupAiChat')!()
    await held.started
    // Act
    const removal = editor.commands.get('codebook.removeManagedCursorSkill')!()
    held.release()
    const [setupResult, removalResult] = await Promise.allSettled([
      setup,
      removal,
    ])
    // Assert
    assert.equal(removalResult.status, 'fulfilled')
    assert.equal(setupResult.status, 'rejected')
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
    assert.equal(editor.skillRemovals(), 1)
    assert.equal(editor.registrations.length, 0)
  } finally {
    held.release()
    await editor.loaded.deactivate()
  }
})

test('removing Cursor setup while reconnecting cannot restore its MCP registration', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor', true, true)
  let release = (): void => {}
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    await editor.commands.get('codebook.stopAgentServer')!()
    const held = editor.holdNextNodeResolution()
    release = held.release
    const reconnecting = editor.commands.get('codebook.startAgentServer')!()
    await held.started
    // Act
    const removal = editor.commands.get('codebook.removeManagedCursorSkill')!()
    held.release()
    const [, removalResult] = await Promise.allSettled([reconnecting, removal])
    // Assert
    assert.equal(removalResult.status, 'fulfilled')
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
    assert.equal(editor.registrations.length, 1)
    assert.equal(editor.catalogRefreshes(), 1)
    assert.equal(editor.catalogRemovals(), 1)
  } finally {
    release()
    await editor.loaded.deactivate()
  }
})

test('Cursor setup does not report ready when another window removes its shared skill during server start', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  const held = editor.holdNextServerStart()
  try {
    const setup = editor.commands.get('codebook.setupAiChat')!()
    await held.started
    // Act
    editor.removeSkillFromAnotherWindow()
    held.release()
    const result = await Promise.allSettled([setup])
    // Assert
    assert.equal(result[0]?.status, 'rejected')
    assert.equal(editor.registrations.length, 0)
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
  } finally {
    held.release()
    await editor.loaded.deactivate()
  }
})

test('Cursor setup clears ready state when another window removes its skill during the saved setup write', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  const held = editor.holdNextSetupSave()
  try {
    const setup = editor.commands.get('codebook.setupAiChat')!()
    await held.started
    // Act
    editor.removeSkillFromAnotherWindow()
    held.release()
    const result = await Promise.allSettled([setup])
    // Assert
    assert.equal(result[0]?.status, 'rejected')
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
    assert.deepEqual(editor.removals, ['codebook-instance-1'])
  } finally {
    held.release()
    await editor.loaded.deactivate()
  }
})

test('Cursor setup retires its empty catalog when another window removes the skill during refresh', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  const held = editor.holdNextCatalogRefresh()
  try {
    const setup = editor.commands.get('codebook.setupAiChat')!()
    await held.started
    // Act
    editor.removeSkillFromAnotherWindow()
    held.release()
    const result = await Promise.allSettled([setup])
    // Assert
    assert.equal(result[0]?.status, 'rejected')
    assert.equal(editor.catalogPresent(), false)
    assert.equal(editor.catalogRemovals(), 1)
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
    assert.deepEqual(editor.removals, ['codebook-instance-1'])
  } finally {
    held.release()
    await editor.loaded.deactivate()
  }
})

test('failed Cursor setup preserves a newer window catalog restored before its cleanup', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor')
  const heldRefresh = editor.holdNextCatalogRefresh(),
    heldRemoval = editor.holdNextCatalogRemoval()
  try {
    const setup = editor.commands.get('codebook.setupAiChat')!()
    await heldRefresh.started
    editor.removeSkillFromAnotherWindow()
    heldRefresh.release()
    await heldRemoval.started
    // Act
    editor.restoreSkillInAnotherWindow()
    heldRemoval.release()
    const result = await Promise.allSettled([setup])
    // Assert
    assert.equal(result[0]?.status, 'rejected')
    assert.equal(editor.catalogPresent(), true)
    assert.equal(editor.catalogRemovals(), 1)
    assert.equal(editor.state.get('codebook.aiChatSetup'), undefined)
  } finally {
    heldRefresh.release()
    heldRemoval.release()
    await editor.loaded.deactivate()
  }
})

test('explicit Cursor removal preserves a catalog restored by another window after skill deletion', async (context) => {
  // Arrange
  const editor = await boundary(context, 'Cursor', true, true)
  const held = editor.holdNextSkillRemoval()
  try {
    await editor.commands.get('codebook.setupAiChat')!()
    const removal = editor.commands.get('codebook.removeManagedCursorSkill')!()
    await held.started
    // Act
    editor.restoreSkillInAnotherWindow()
    held.release()
    await removal
    // Assert
    assert.equal(editor.catalogPresent(), true)
    assert.equal(editor.catalogRemovals(), 1)
    assert.equal(editor.skillRemovals(), 1)
  } finally {
    held.release()
    await editor.loaded.deactivate()
  }
})

for (const appName of ['Visual Studio Code', 'Cursor'] as const) {
  // Value: protects=a Set Up AI Chat run in VS Code or Cursor while two changes of the workspace's folders still clear the saved setup (the first clear waits on storage, the second is queued behind it) stays saved once those clears land, so the next window load reconnects it; fails_when=the setup saves its value outside the queue of the saved setup's writes, so the queued folder-change clears land after it and erase the setup it reported ready (Cycle 0146 /ship pass 1, outside-voice 7 and codex-structured extension.ts:1070); why_new=only Devin Desktop's writes of the saved setup were queued and tested; seam=a held clear of the saved setup; no_claim=Devin Desktop (its own folder tests) and the real editor storage, which keeps its value in memory at once (the stand-in sets it when the write lands)
  test(`a ${appName} setup run while folder changes still clear the saved setup stays saved once those clears land`, async (context) => {
    // Arrange
    const editor = await boundary(context, appName)
    const heldClear = editor.holdNextSetupClear()
    try {
      editor.changeFolders()
      await heldClear.started
      // A second change queues its own clear behind the held one, as folders added and removed in a row do.
      editor.changeFolders()
      // Act
      const setup = editor.commands.get('codebook.setupAiChat')!().then(
        () => 'resolved',
        (error: Error) => error.message,
      )
      // Saved outside the queue, the setup saves and resolves within milliseconds while the clears still wait; a second without that shows its save waits behind them.
      const outcomeWhileClearHeld = await within(setup, 1_000)
      heldClear.release()
      const outcome = await setup
      await waitUntil(
        () => editor.setupClearsLanded() === 2,
        "both folder changes' clears of the saved setup to land",
      )
      // Assert
      // A copy of this realm, so the saved setup compares by value.
      assert.deepEqual(
        structuredClone(editor.state.get('codebook.aiChatSetup')),
        { workspace: editor.directory },
      )
      assert.equal(outcome, 'resolved')
      assert.equal(outcomeWhileClearHeld, 'still waiting')
    } finally {
      heldClear.release()
      await editor.loaded.deactivate()
    }
  })
}
