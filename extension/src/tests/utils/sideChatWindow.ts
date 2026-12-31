import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import {
  claudeRemovalMessage,
  type ClaudeCodeSetupInput,
} from '../../claudeCodeSetup'
import { codexRemovalMessage, type CodexSetupInput } from '../../codexSetup'
import type * as ExtensionModule from '../../extension'

import { installBundledSkill } from './installBundledSkill'
import { loadModule } from './loadModule'
import { removeTestFolder } from './removeTestFolder'

type Command = () => Promise<unknown>

/** What the stand-in of the Claude Code setup saw of one call: the folders the window passed and the Node its lookup answered (filled in once the lookup ended). */
type ClaudeCall = Pick<
  ClaudeCodeSetupInput,
  'extensionPath' | 'storageRoot' | 'claudeExtensionPath'
> & { node: string | undefined }

/** What the stand-in of the Codex setup saw of one call, as {@link ClaudeCall}. */
type CodexCall = Pick<
  CodexSetupInput,
  | 'extensionPath'
  | 'storageRoot'
  | 'codexExtensionPath'
  | 'codexHome'
  | 'workspaceFolders'
> & { node: string | undefined }

/**
 * Loads the real activation boundary as one editor window whose Claude Code and Codex steps are recorders, so a test reads what the window asked of them and what the learner was told, without touching a user profile.
 * The Copilot Chat setup runs as in the editor with the server, the studies and the readers replaced; the Claude Code extension's folder is `/claude-code` when it is installed, the Codex extension's `/codex`.
 * @param context - The test, which deactivates the window and removes its temporary folder afterwards.
 * @param options - `appName` the editor's name (VS Code when left out); `uriScheme` its URI scheme (`devin` makes a Devin Desktop window); `isClaudeCodeInstalled` whether the Claude Code extension is installed; `isCodexInstalled` the same for the Codex extension; `codexSetUp` what the Codex setup does instead of ending at once without a notice; `claudeSetUpHold` holds the Claude Code setup, as `serverStartHold` does the Copilot Chat part; `refreshFailure` what the refresh of both chats throws at window load; `nodeSetting` the value of `codebook.nodeExecutable`; `openedFolders` the paths of the folders the window has open; `setUpFailure` what the Claude Code setup throws; `projectServerNotice` the notice the Claude Code setup resolves with; `serverStartHold` holds the Copilot Chat part of Set Up AI Chat at its server start (`reached` is called when it got there, it goes on once `released` settles).
 * @returns The window's commands and folders, what its Claude Code steps were asked, the order those steps ran in (`claudeSteps`), the same for the Codex extension (`codexCalls`, and `chatSteps` for the order of both), the context keys it set, what the learner was shown (also in order), `answerRemovalWith`, which sets the button the removal's modal question answers (none at first), and `withdrawMcpProviderRegistration`, after which every Set Up AI Chat run that starts ends at once with a failure.
 * @example const window = await sideChatWindow(context, { isClaudeCodeInstalled: true })
 */
export async function sideChatWindow(
  context: { after: (callback: () => Promise<void>) => void },
  options: {
    appName?: string
    uriScheme?: string
    isClaudeCodeInstalled?: boolean
    isCodexInstalled?: boolean
    codexSetUp?: () => Promise<{ configPath: string; useNotices: string[] }>
    claudeSetUpHold?: { reached: () => void; released: Promise<void> }
    refreshFailure?: Error
    nodeSetting?: string
    openedFolders?: string[]
    setUpFailure?: Error
    projectServerNotice?: string
    serverStartHold?: { reached: () => void; released: Promise<void> }
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-side-chat-window-'))
  context.after(() => removeTestFolder(directory))
  // Two different folders, so a window that passes one for the other is seen.
  const extensionPath = join(directory, 'extension'),
    storageRoot = join(directory, 'storage')
  await mkdir(extensionPath)
  await installBundledSkill(extensionPath)
  await mkdir(storageRoot)
  const commands = new Map<string, Command>(),
    state = new Map<string, unknown>()
  const setUpCalls: ClaudeCall[] = [],
    refreshCalls: ClaudeCall[] = [],
    removeCalls: ClaudeCall[] = []
  // The Claude Code steps in the order they ran, one word each.
  const claudeSteps: Array<'set up' | 'remove'> = []
  const codexCalls: Record<'setUp' | 'refresh' | 'remove', CodexCall[]> = {
    setUp: [],
    refresh: [],
    remove: [],
  }
  // The steps of both chats in the order they ran.
  const chatSteps: string[] = []
  // The folders each setup was given, apart from the calls so their records stay as they were.
  const setUpWorkspaceFolders: Array<readonly string[] | undefined> = []
  // The keys the Command Palette reads for its `when` conditions.
  const contextKeys: Record<string, unknown> = {}
  // What the learner was shown, in the order it was shown.
  const shown: string[] = []
  const informations: string[] = [],
    warnings: string[] = [],
    questions: Array<{
      message: string
      options: unknown
      actions: string[]
    }> = []
  let removalAnswer: string | undefined
  // The editor's MCP provider registration, which a Set Up AI Chat run reads when it starts.
  const languageModels: {
    registerMcpServerDefinitionProvider?: () => { dispose(): void }
  } = { registerMcpServerDefinitionProvider: () => ({ dispose(): void {} }) }
  let instance = 0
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
    instanceId = `instance-${++instance}`
    repository: unknown
    repositoryReader: unknown
    repositoryPublished: unknown
    constructor(
      public environment: { workspace: string; dispose: () => void },
    ) {}
  }
  /** Records one call of a Claude Code step at once and fills in the Node once the window's lookup of it answered. */
  const recordCall = async (
    calls: ClaudeCall[],
    input: ClaudeCodeSetupInput,
  ): Promise<void> => {
    const call: ClaudeCall = {
      extensionPath: input.extensionPath,
      storageRoot: input.storageRoot,
      claudeExtensionPath: input.claudeExtensionPath,
      node: undefined,
    }
    calls.push(call)
    call.node = await input.resolveNode()
  }
  /** Records one call of a Codex step, as {@link recordCall} does for Claude Code. */
  const recordCodexCall = async (
    calls: CodexCall[],
    input: CodexSetupInput,
  ): Promise<void> => {
    const call: CodexCall = {
      extensionPath: input.extensionPath,
      storageRoot: input.storageRoot,
      codexExtensionPath: input.codexExtensionPath,
      codexHome: input.codexHome,
      // The array belongs to the extension's own realm; a copy compares equal with a plain one.
      workspaceFolders: [...(input.workspaceFolders ?? [])],
      node: undefined,
    }
    calls.push(call)
    call.node = await input.resolveNode()
  }
  const vscode = {
    env: {
      appName: options.appName ?? 'Visual Studio Code',
      uriScheme: options.uriScheme,
      machineId: 'machine-of-this-editor',
    },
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
        if (name === 'setContext' && key !== undefined) contextKeys[key] = value
      },
    },
    extensions: {
      getExtension: (id: string) => {
        if (id === 'anthropic.claude-code' && options.isClaudeCodeInstalled)
          return { extensionPath: '/claude-code' }
        return id === 'openai.chatgpt' && options.isCodexInstalled
          ? { extensionPath: '/codex' }
          : undefined
      },
      onDidChange: () => ({ dispose(): void {} }),
    },
    workspace: {
      workspaceFolders: options.openedFolders?.map((fsPath) => ({
        uri: { fsPath },
      })),
      onDidChangeWorkspaceFolders: () => ({ dispose(): void {} }),
      getConfiguration: () => ({
        get: (name: string, fallback: string) =>
          name === 'nodeExecutable'
            ? (options.nodeSetting ?? fallback)
            : fallback,
      }),
    },
    window: {
      showInformationMessage(message: string) {
        informations.push(message)
        shown.push(`information: ${message}`)
        return Promise.resolve(undefined)
      },
      showWarningMessage(message: string, ...rest: unknown[]) {
        // The modal question carries `{ modal: true }` before its buttons; a notification carries buttons only.
        const [first] = rest
        if (typeof first === 'object' && first !== null) {
          // The editor's options object belongs to the extension's own realm; a copy compares equal with a plain one.
          questions.push({
            message,
            options: JSON.parse(JSON.stringify(first)),
            actions: rest.slice(1).map(String),
          })
          return Promise.resolve(removalAnswer)
        }
        warnings.push(message)
        shown.push(`warning: ${message}`)
        return Promise.resolve(undefined)
      },
    },
    EventEmitter: Emitter,
    McpHttpServerDefinition: HttpDefinition,
    McpStdioServerDefinition: class {},
    Uri: { parse: (value: string) => value },
    lm: languageModels,
  }
  const loaded = await loadModule<typeof ExtensionModule>(
    resolve(__dirname, '../../extension.js'),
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
          options.serverStartHold?.reached()
          await options.serverStartHold?.released
          return {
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
      // The lookup answers with the setting it was given, so a test sees which setting reached it.
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async (setting: string) =>
          `resolved:${setting}`,
      },
      './claudeCodeSetup': {
        claudeRemovalMessage,
        setUpClaudeCode: async (input: ClaudeCodeSetupInput) => {
          await recordCall(setUpCalls, input)
          options.claudeSetUpHold?.reached()
          await options.claudeSetUpHold?.released
          claudeSteps.push('set up')
          chatSteps.push('set up Claude Code')
          setUpWorkspaceFolders.push(input.workspaceFolders)
          if (options.setUpFailure) throw options.setUpFailure
          return { projectServerNotice: options.projectServerNotice }
        },
        refreshClaudeCode: async (input: ClaudeCodeSetupInput) => {
          await recordCall(refreshCalls, input)
          if (options.refreshFailure) throw options.refreshFailure
          return 'refreshed'
        },
        removeClaudeCodeSetup: async (input: ClaudeCodeSetupInput) => {
          await recordCall(removeCalls, input)
          claudeSteps.push('remove')
          chatSteps.push('remove Claude Code')
          return { entry: 'removed', skill: 'removed' }
        },
      },
      './codexSetup': {
        codexRemovalMessage,
        setUpCodex: async (input: CodexSetupInput) => {
          await recordCodexCall(codexCalls.setUp, input)
          chatSteps.push('set up Codex')
          return (
            (await options.codexSetUp?.()) ?? {
              configPath: '/home/me/.codex/config.toml',
              useNotices: [],
            }
          )
        },
        refreshCodex: async (input: CodexSetupInput) => {
          await recordCodexCall(codexCalls.refresh, input)
          if (options.refreshFailure) throw options.refreshFailure
          return 'refreshed'
        },
        removeCodexSetup: async (input: CodexSetupInput) => {
          await recordCodexCall(codexCalls.remove, input)
          chatSteps.push('remove Codex')
          return {
            skill: 'removed',
            mcpEntry: { entry: 'removed', hadPermissions: false },
          }
        },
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
    state,
    directory,
    extensionPath,
    storageRoot,
    setUpCalls,
    setUpWorkspaceFolders,
    refreshCalls,
    removeCalls,
    claudeSteps,
    codexCalls,
    chatSteps,
    contextKeys,
    informations,
    warnings,
    shown,
    questions,
    /** Lets what the activation started and did not await run to its end. */
    settle: (): Promise<void> => new Promise((done) => setImmediate(done)),
    /** Sets the button the removal's modal question answers; `undefined` is a dismissed question. */
    answerRemovalWith(answer: string | undefined): void {
      removalAnswer = answer
    },
    /** Takes the MCP provider registration away after the window loaded, so a Set Up AI Chat run that starts later fails before its server start. */
    withdrawMcpProviderRegistration(): void {
      delete languageModels.registerMcpServerDefinitionProvider
    },
  }
}
