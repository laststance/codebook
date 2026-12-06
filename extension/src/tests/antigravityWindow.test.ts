import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type * as ExtensionModule from '../extension'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

type Command = () => Promise<unknown>

/** The editors this file opens a window as: the application name and URI scheme each reports. */
const EDITORS = {
  antigravity: { appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' },
  vscode: { appName: 'Visual Studio Code', uriScheme: 'vscode' },
} as const

/**
 * Loads the real activation boundary as one editor window whose server, studies and readers are stand-ins, so a test reads what the window registered and what the learner was told, without touching a user profile.
 * @param context - The test, which deactivates the window and removes its temporary folder afterwards.
 * @param editor - Which editor the window is ({@link EDITORS}).
 * @param options - `isClaudeCodeInstalled` whether the Claude Code extension is installed in the window.
 * @returns The window's commands, the context keys it set, the provider registrations it made, what its Claude Code steps were asked, and what the learner was shown.
 * @example const window = await editorWindow(context, 'antigravity')
 */
async function editorWindow(
  context: { after: (callback: () => Promise<void>) => void },
  editor: keyof typeof EDITORS,
  options: { isClaudeCodeInstalled?: boolean } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-editor-window-'))
  context.after(() => removeTestFolder(directory))
  const extensionPath = join(directory, 'extension'),
    storageRoot = join(directory, 'storage')
  await mkdir(extensionPath)
  await mkdir(storageRoot)
  const commands = new Map<string, Command>(),
    state = new Map<string, unknown>()
  const contextKeys: Array<[string, unknown]> = [],
    providerIds: string[] = [],
    claudeSetUps: string[] = [],
    shown: string[] = []
  class Emitter {
    event = (): void => {}
    fire(): void {}
    dispose(): void {}
  }
  class HttpDefinition {
    constructor(
      public label: string,
      public uri: string,
      public headers: Record<string, string>,
      public version?: string,
    ) {}
  }
  class Service {
    instanceId = 'instance-of-the-window'
    repository: unknown
    repositoryReader: unknown
    repositoryPublished: unknown
    constructor(
      public environment: { workspace: string; dispose: () => void },
    ) {}
  }
  const vscode = {
    env: { ...EDITORS[editor], machineId: 'machine-of-this-editor' },
    commands: {
      registerCommand(name: string, action: Command) {
        commands.set(name, action)
        return { dispose(): void {} }
      },
      executeCommand: async (
        name: string,
        key?: string,
        value?: unknown,
      ): Promise<void> => {
        if (name === 'setContext') contextKeys.push([String(key), value])
      },
    },
    extensions: {
      getExtension: (id: string) =>
        id === 'anthropic.claude-code' && options.isClaudeCodeInstalled
          ? { extensionPath: '/claude-code' }
          : undefined,
      onDidChange: () => ({ dispose(): void {} }),
    },
    workspace: {
      workspaceFolders: undefined,
      onDidChangeWorkspaceFolders: () => ({ dispose(): void {} }),
      getConfiguration: () => ({
        get: (_name: string, fallback: string) => fallback,
      }),
    },
    window: {
      showInformationMessage(message: string) {
        shown.push(`information: ${message}`)
        return Promise.resolve(undefined)
      },
      showWarningMessage(message: string) {
        shown.push(`warning: ${message}`)
        return Promise.resolve(undefined)
      },
    },
    EventEmitter: Emitter,
    McpHttpServerDefinition: HttpDefinition,
    Uri: { parse: (value: string) => value },
    lm: {
      registerMcpServerDefinitionProvider: (id: string) => {
        providerIds.push(id)
        return { dispose(): void {} }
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
        startServer: async (service: Service) => ({
          listening: true,
          resourcesReleased: true,
          descriptor: {
            url: `http://127.0.0.1/${service.instanceId}/mcp`,
            token: 'test-token',
            instanceId: service.instanceId,
            workspace: directory,
            apiVersion: '1.6',
          },
          close: async (): Promise<void> => {},
        }),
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
      './claudeCodeSetup': {
        setUpClaudeCode: async () => {
          claudeSetUps.push('set up')
          return { projectServerNotice: undefined }
        },
        refreshClaudeCode: async () => 'none',
        removeClaudeCodeSetup: async () => ({
          entry: 'not-installed',
          skill: 'not-installed',
        }),
        claudeRemovalMessage: () => '',
      },
    },
  )
  loaded.activate({
    extensionPath,
    globalStorageUri: { fsPath: storageRoot },
    subscriptions: [],
    workspaceState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => {
        state.set(key, value)
      },
    },
  })
  context.after(() => loaded.deactivate())
  return {
    commands,
    contextKeys,
    providerIds,
    claudeSetUps,
    shown,
    /** Lets what the activation started and did not await run to its end. */
    settle: (): Promise<void> => new Promise((done) => setImmediate(done)),
  }
}

// Value: protects=Antigravity's Agent panel is never offered the Copilot Chat route: the window registers no MCP server provider (the editor calls it once and starts no server, Issue 412 experiment E1) while a VS Code window still registers its provider; fails_when=an Antigravity window registers `laststance.codebook.currentWorkspace`, or the gating also drops VS Code's; no_claim=what the Agent panel does with a registered provider (measured natively), or the provider's own behavior (the Copilot setup tests); the server, studies and readers are stand-ins
test('an Antigravity window registers no MCP provider and a VS Code window registers its own', async (context) => {
  // Arrange / Act
  const antigravity = await editorWindow(context, 'antigravity')
  const vscode = await editorWindow(context, 'vscode')
  await Promise.all([antigravity.settle(), vscode.settle()])
  // Assert
  assert.deepEqual(antigravity.providerIds, [])
  assert.deepEqual(vscode.providerIds, ['laststance.codebook.currentWorkspace'])
})

// Value: protects=an Antigravity window with the Claude Code extension installed starts no Claude Code setup and offers no Claude Code removal (decision D5 of Issue 412), while a VS Code window with it still does; fails_when=the Antigravity window sets `codebook.hasClaudeCode` (the palette then shows Remove Managed Claude Code Setup there) or Set Up AI Chat runs the Claude Code step; no_claim=the Claude Code setup's own work (a recorder stands in for it); the Antigravity setup (the connection tests cover it)
test('an Antigravity window with the Claude Code extension installed never offers or runs the Claude Code setup', async (context) => {
  // Arrange
  const antigravity = await editorWindow(context, 'antigravity', {
    isClaudeCodeInstalled: true,
  })
  const vscode = await editorWindow(context, 'vscode', {
    isClaudeCodeInstalled: true,
  })
  // Act
  await antigravity.commands.get('codebook.setupAiChat')!().catch(() => {})
  await vscode.commands.get('codebook.setupAiChat')!()
  await Promise.all([antigravity.settle(), vscode.settle()])
  // Assert
  assert.deepEqual(antigravity.contextKeys, [])
  assert.deepEqual(antigravity.claudeSetUps, [])
  assert.deepEqual(vscode.contextKeys, [['codebook.hasClaudeCode', true]])
  assert.deepEqual(vscode.claudeSetUps, ['set up'])
})
