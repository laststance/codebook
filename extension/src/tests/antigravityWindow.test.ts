import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import type {
  AntigravitySetupInput,
  AntigravitySetupResult,
} from '../antigravitySetup'
import type * as ExtensionModule from '../extension'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

type Command = (...args: unknown[]) => Promise<unknown>

/** The editors this file opens a window as: the application name and URI scheme each reports. */
const EDITORS = {
  antigravity: { appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' },
  vscode: { appName: 'Visual Studio Code', uriScheme: 'vscode' },
} as const

/** The button of the removal's modal question. */
const REMOVAL_ACTION = 'Remove Antigravity setup'

/** What the stand-in of the Antigravity setup answers: the learner's file already holds the entry. */
const READY: AntigravitySetupResult = { state: 'ready' }

/** What the stand-in of the Antigravity setup answers while the entry is missing from the file. */
const WAITING: AntigravitySetupResult = {
  state: 'waiting',
  message: 'THE ENTRY TO PASTE',
  copyText: 'THE TEXT TO COPY',
  configPath: '/home/learner/.gemini/config/mcp_config.json',
}

/**
 * Loads the real activation boundary as one editor window whose server, studies and readers are stand-ins, so a test reads what the window registered and what the learner was told, without touching a user profile.
 * @param context - The test, which deactivates the window and removes its temporary folder afterwards.
 * @param editor - Which editor the window is ({@link EDITORS}).
 * @param options - `isClaudeCodeInstalled` whether the Claude Code extension is installed; `setUpAnswers` what the stand-in Antigravity setup answers, one per call (a thrown value is rejected); `pressButtons` the button the learner presses on each notification with buttons, one per notification (none is a dismissed notification); `removalAnswer` the button of the removal's modal question; `nodeSetting` the value of `codebook.nodeExecutable`; `refreshFailure` what the stand-in refresh at load throws.
 * @returns The window's commands, the context keys it set, the provider registrations it made, what its Claude Code and Antigravity steps were asked, what the learner was shown and the clipboard.
 * @example const window = await editorWindow(context, 'antigravity', { setUpAnswers: [READY] })
 */
async function editorWindow(
  context: { after: (callback: () => Promise<void>) => void },
  editor: keyof typeof EDITORS,
  options: {
    isClaudeCodeInstalled?: boolean
    setUpAnswers?: Array<AntigravitySetupResult | Error>
    pressButtons?: Array<string | undefined>
    removalAnswer?: string
    nodeSetting?: string
    refreshFailure?: Error
  } = {},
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
    executed: string[] = [],
    providerIds: string[] = [],
    claudeSetUps: string[] = [],
    antigravityCalls: string[] = [],
    antigravitySetUpInputs: Array<AntigravitySetupInput & { node: string }> =
      [],
    notices: Array<{ text: string; actions: string[] }> = [],
    questions: Array<{ message: string; actions: string[] }> = [],
    clipboard: string[] = []
  const setUpAnswers = [...(options.setUpAnswers ?? [])],
    pressButtons = [...(options.pressButtons ?? [])]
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
  /** Shows one notification as the editor does and answers the button the test's learner presses next. */
  const showNotice = (text: string, ...actions: string[]) => {
    notices.push({ text, actions })
    return Promise.resolve(
      actions.length > 0 ? pressButtons.shift() : undefined,
    )
  }
  const vscode = {
    env: {
      ...EDITORS[editor],
      machineId: 'machine-of-this-editor',
      clipboard: {
        writeText: async (text: string): Promise<void> => {
          clipboard.push(text)
        },
      },
    },
    commands: {
      registerCommand(name: string, action: Command) {
        commands.set(name, action)
        return { dispose(): void {} }
      },
      executeCommand: async (
        name: string,
        key?: unknown,
        value?: unknown,
      ): Promise<void> => {
        if (name === 'setContext') contextKeys.push([String(key), value])
        else
          executed.push(
            key && typeof key === 'object' && 'fsPath' in key
              ? `${name} ${String(key.fsPath)}`
              : name,
          )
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
        get: (name: string, fallback: string) =>
          name === 'nodeExecutable'
            ? (options.nodeSetting ?? fallback)
            : fallback,
      }),
    },
    window: {
      showInformationMessage: showNotice,
      showWarningMessage(message: string, ...rest: unknown[]) {
        // The modal question carries `{ modal: true }` before its buttons; a notification carries buttons only.
        if (typeof rest[0] === 'object' && rest[0] !== null) {
          questions.push({ message, actions: rest.slice(1).map(String) })
          return Promise.resolve(options.removalAnswer)
        }
        return showNotice(`warning: ${message}`, ...rest.map(String))
      },
    },
    EventEmitter: Emitter,
    McpHttpServerDefinition: HttpDefinition,
    Uri: {
      parse: (value: string) => value,
      file: (fsPath: string) => ({ fsPath }),
    },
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
      // The lookup answers with the setting it was given, so a test sees which setting reached it.
      './utils/resolveExternalNodeExecutable': {
        resolveExternalNodeExecutable: async (setting: string) =>
          `resolved:${setting}`,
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
      './antigravitySetup': {
        setUpAntigravity: async (input: AntigravitySetupInput) => {
          antigravityCalls.push('set up')
          antigravitySetUpInputs.push({
            ...input,
            node: await input.resolveNode(),
          })
          const answer = setUpAnswers.shift() ?? READY
          if (answer instanceof Error) throw answer
          return answer
        },
        refreshAntigravity: async () => {
          antigravityCalls.push('refresh')
          if (options.refreshFailure) throw options.refreshFailure
          return 'none'
        },
        removeAntigravitySetup: async () => {
          antigravityCalls.push('remove')
          return { entry: 'removed', skill: 'removed' }
        },
        antigravityRemovalMessage: () => 'THE REMOVAL MESSAGE',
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
    executed,
    providerIds,
    claudeSetUps,
    antigravityCalls,
    antigravitySetUpInputs,
    notices,
    questions,
    clipboard,
    directory,
    extensionPath,
    storageRoot,
    /** The setup this window saved for its workspace (`undefined` when none stands), copied into this test's realm so it compares with a plain value. */
    savedSetup: (): unknown => {
      const saved = state.get('codebook.aiChatSetup')
      return saved === undefined ? undefined : JSON.parse(JSON.stringify(saved))
    },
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

// Value: protects=an Antigravity window with the Claude Code extension installed starts no Claude Code setup and offers no Claude Code removal (decision D5 of Issue 412), turns on only its own removal command's context key, and its Set Up AI Chat shows no Copilot sentence, while a VS Code window with the extension still sets Claude Code up; fails_when=the Antigravity window sets `codebook.hasClaudeCode`, runs the Claude Code step, shows the Copilot or Claude Code sentence, or fails to turn its own key on; no_claim=the Claude Code setup's own work (a recorder stands in for it)
test('an Antigravity window with the Claude Code extension installed never offers or runs the Claude Code setup and never says a Copilot sentence', async (context) => {
  // Arrange
  const antigravity = await editorWindow(context, 'antigravity', {
    isClaudeCodeInstalled: true,
    setUpAnswers: [READY],
  })
  const vscode = await editorWindow(context, 'vscode', {
    isClaudeCodeInstalled: true,
  })
  // Act
  await antigravity.commands.get('codebook.setupAiChat')!()
  await vscode.commands.get('codebook.setupAiChat')!()
  await Promise.all([antigravity.settle(), vscode.settle()])
  // Assert
  assert.deepEqual(antigravity.contextKeys, [['codebook.isAntigravity', true]])
  assert.deepEqual(antigravity.claudeSetUps, [])
  assert.equal(
    antigravity.notices.some(({ text }) => /Copilot|Local session/.test(text)),
    false,
  )
  assert.deepEqual(vscode.contextKeys, [['codebook.hasClaudeCode', true]])
  assert.deepEqual(vscode.claudeSetUps, ['set up'])
})

// Value: protects=the end of a finished Antigravity setup: the window gives the setup its own folders and the learner's Node setting, starts its agent server and saves the setup for this workspace (so the next window load starts the server before Antigravity starts the bridge), and tells the learner what was written, that the Agent panel loads Codebook after a reload, and what to type, with a Reload Window button that reloads the window; fails_when=the server is not started or not saved, the notice is another editor's sentence, the button is missing or does not reload; no_claim=the real setup (the setup tests) and that the Agent panel loads the server (native check)
test('Set Up AI Chat in Antigravity ends with its own sentence and a Reload Window button that reloads', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    pressButtons: ['Reload Window'],
    nodeSetting: '/custom/node',
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.executed.includes('workbench.action.reloadWindow'),
    'the Reload Window button to reload the window',
  )
  // Assert
  assert.equal(window.antigravitySetUpInputs.length, 1)
  assert.deepEqual(
    {
      extensionPath: window.antigravitySetUpInputs[0]!.extensionPath,
      storageRoot: window.antigravitySetUpInputs[0]!.storageRoot,
      node: window.antigravitySetUpInputs[0]!.node,
    },
    {
      extensionPath: window.extensionPath,
      storageRoot: window.storageRoot,
      node: 'resolved:/custom/node',
    },
  )
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.notices, [
    {
      text: 'Codebook placed its skill in ~/.gemini/config/skills/codebook and found its codebook entry in ~/.gemini/config/mcp_config.json. Antigravity loads a new MCP server only when a window loads, so reload this window, then open the Agent panel and type /codebook with your question.',
      actions: ['Reload Window'],
    },
  ])
})

// Value: protects=the paste route's three buttons: while the learner's config lacks the entry the notice shows the entry with Copy Entry, Open MCP Config and Check Again; Copy Entry puts the exact text on the clipboard and the notice stays, Open MCP Config opens the learner's file, Check Again runs the setup once more, and no ready sentence comes before that check passes; fails_when=a button does nothing or another thing, the notice disappears after Copy Entry, or ready is said while the entry is missing; no_claim=the file's own state (the setup tests read it); the editor's clipboard and `vscode.open` are stand-ins
test('while the entry is missing the notice offers Copy Entry, Open MCP Config and Check Again, and says ready only after the check passes', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, READY],
    pressButtons: ['Copy Entry', 'Open MCP Config', 'Check Again', undefined],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 4,
    'the notices of the paste route and of the check that passed',
  )
  // Assert
  assert.deepEqual(window.clipboard, ['THE TEXT TO COPY'])
  assert.deepEqual(window.executed, [
    'vscode.open /home/learner/.gemini/config/mcp_config.json',
  ])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
  const buttons = ['Copy Entry', 'Open MCP Config', 'Check Again']
  assert.deepEqual(window.notices.slice(0, 3), [
    { text: 'THE ENTRY TO PASTE', actions: buttons },
    { text: 'Entry copied. THE ENTRY TO PASTE', actions: buttons },
    { text: 'Entry copied. THE ENTRY TO PASTE', actions: buttons },
  ])
  assert.match(window.notices[3]!.text, /^Codebook placed its skill in /)
  assert.deepEqual(window.notices[3]!.actions, ['Reload Window'])
})

// Value: protects=a refused setup (no Node 24, a codebook server that is not Codebook's, a foreign skill) leaving this window with no saved setup, no started server's saved record and no ready sentence, and the refusal reaching the learner as the command's failure; fails_when=the window saves a setup or says a ready sentence after the setup refused; no_claim=the refusal sentences (the setup tests pin them)
test('a refused Antigravity setup saves nothing and shows no ready sentence', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [new Error('THE REFUSAL')],
  })
  // Act
  const failure = await window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, 'THE REFUSAL')
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the removal command of an Antigravity window: it asks first (naming that the skill is shared and that Codebook never removes the MCP server itself), removes nothing when the question is dismissed, and after the learner confirms it removes, clears this workspace's saved setup (so the next activation starts no agent server) and shows the removal's sentence; fails_when=a dismissed question removes something, the saved setup stays, or the command runs in another editor; no_claim=what the removal does to the files (the setup tests)
test('Remove Antigravity Setup asks first, clears the saved setup after confirmation, and runs only in Antigravity', async (context) => {
  // Arrange
  const dismissed = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const confirmed = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
  })
  const vscode = await editorWindow(context, 'vscode')
  await dismissed.commands.get('codebook.setupAiChat')!()
  await confirmed.commands.get('codebook.setupAiChat')!()
  // Act
  await dismissed.commands.get('codebook.removeManagedAntigravitySetup')!()
  await confirmed.commands.get('codebook.removeManagedAntigravitySetup')!()
  const elsewhere = await vscode.commands.get(
    'codebook.removeManagedAntigravitySetup',
  )!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.deepEqual(dismissed.antigravityCalls, ['refresh', 'set up'])
  assert.deepEqual(dismissed.savedSetup(), { workspace: dismissed.directory })
  assert.deepEqual(confirmed.antigravityCalls, ['refresh', 'set up', 'remove'])
  assert.equal(confirmed.savedSetup(), undefined)
  assert.deepEqual(confirmed.questions, [
    {
      message:
        "Remove the Codebook skill from Antigravity? Antigravity's App, CLI and IDE share it. Codebook never removes its MCP server or edits ~/.gemini/config/mcp_config.json; the result names the command that does.",
      actions: [REMOVAL_ACTION],
    },
  ])
  assert.equal(confirmed.notices.at(-1)?.text, 'THE REMOVAL MESSAGE')
  assert.equal(elsewhere, 'This command is available in Antigravity only.')
})

// Value: protects=an extension update reaching an Antigravity window: activation asks the setup to bring its launcher, skill and recorded Node to this installation, and a VS Code window never does; a failure is one warning with the way out, and the window still activates; fails_when=activation never asks, a VS Code window asks, or a failed refresh stops the window or shows no warning; no_claim=the refresh's own work (the setup tests)
test('an Antigravity window refreshes its setup at load and a VS Code window does not', async (context) => {
  // Arrange / Act
  const antigravity = await editorWindow(context, 'antigravity')
  const vscode = await editorWindow(context, 'vscode')
  await Promise.all([antigravity.settle(), vscode.settle()])
  // Assert
  assert.deepEqual(antigravity.antigravityCalls, ['refresh'])
  assert.deepEqual(vscode.antigravityCalls, [])
})

// Value: protects=the learner of a window whose earlier setup cannot be brought to this installation (an edited skill, a Node that is gone) reading one warning with the way out, while the window still activates; fails_when=the failure is swallowed, shown as an error that stops activation, or shown without the step to run; no_claim=the failures' own sentences (the setup tests)
test('a failed refresh of the Antigravity setup at load is one warning with the step to run', async (context) => {
  // Arrange / Act
  const window = await editorWindow(context, 'antigravity', {
    refreshFailure: new Error('THE REFRESH FAILURE'),
  })
  await window.settle()
  // Assert
  assert.deepEqual(window.notices, [
    {
      text: 'warning: Codebook could not refresh its Antigravity setup: THE REFRESH FAILURE. Run Codebook: Set Up AI Chat again.',
      actions: [],
    },
  ])
})
