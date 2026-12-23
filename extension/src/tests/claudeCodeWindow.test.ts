import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  claudeRemovalMessage,
  type ClaudeCodeSetupInput,
} from '../claudeCodeSetup'
import type * as ExtensionModule from '../extension'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { defer } from './utils/defer'
import { installBundledSkill } from './utils/installBundledSkill'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'

type Command = () => Promise<unknown>

/** What the stand-in of the Claude Code setup saw of one call: the folders the window passed and the Node its lookup answered (filled in once the lookup ended). */
type ClaudeCall = Pick<
  ClaudeCodeSetupInput,
  'extensionPath' | 'storageRoot' | 'claudeExtensionPath'
> & { node: string | undefined }

/** The button of the removal's modal question. */
const REMOVAL_ACTION = 'Remove Claude Code setup'

/**
 * Loads the real activation boundary as one editor window whose Claude Code steps are recorders, so a test reads what the window asked of them and what the learner was told, without touching a user profile.
 * The Copilot Chat setup runs as in the editor with the server, the studies and the readers replaced; the Claude Code extension's folder is `/claude-code` when it is installed.
 * @param context - The test, which deactivates the window and removes its temporary folder afterwards.
 * @param options - `appName` the editor's name (VS Code when left out); `uriScheme` its URI scheme (`devin` makes a Devin Desktop window); `isClaudeCodeInstalled` whether the Claude Code extension is installed; `nodeSetting` the value of `codebook.nodeExecutable`; `openedFolders` the paths of the folders the window has open; `setUpFailure` what the Claude Code setup throws; `projectServerNotice` the notice the Claude Code setup resolves with; `serverStartHold` holds the Copilot Chat part of Set Up AI Chat at its server start (`reached` is called when it got there, it goes on once `released` settles).
 * @returns The window's commands and folders, what its Claude Code steps were asked, the order those steps ran in (`claudeSteps`), what the learner was shown (also in order), `answerRemovalWith`, which sets the button the removal's modal question answers (none at first), and `withdrawMcpProviderRegistration`, after which every Set Up AI Chat run that starts ends at once with a failure.
 * @example const window = await claudeWindow(context, { isClaudeCodeInstalled: true })
 */
async function claudeWindow(
  context: { after: (callback: () => Promise<void>) => void },
  options: {
    appName?: string
    uriScheme?: string
    isClaudeCodeInstalled?: boolean
    nodeSetting?: string
    openedFolders?: string[]
    setUpFailure?: Error
    projectServerNotice?: string
    serverStartHold?: { reached: () => void; released: Promise<void> }
  } = {},
) {
  const directory = await mkdtemp(join(tmpdir(), 'codebook-claude-window-'))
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
  // The folders each setup was given, apart from the calls so their records stay as they were.
  const setUpWorkspaceFolders: Array<readonly string[] | undefined> = []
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
      executeCommand: async (): Promise<void> => {},
    },
    extensions: {
      getExtension: (id: string) =>
        id === 'anthropic.claude-code' && options.isClaudeCodeInstalled
          ? { extensionPath: '/claude-code' }
          : undefined,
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
          claudeSteps.push('set up')
          setUpWorkspaceFolders.push(input.workspaceFolders)
          if (options.setUpFailure) throw options.setUpFailure
          return { projectServerNotice: options.projectServerNotice }
        },
        refreshClaudeCode: async (input: ClaudeCodeSetupInput) => {
          await recordCall(refreshCalls, input)
          return 'refreshed'
        },
        removeClaudeCodeSetup: async (input: ClaudeCodeSetupInput) => {
          await recordCall(removeCalls, input)
          claudeSteps.push('remove')
          return { entry: 'removed', skill: 'removed' }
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

// Value: protects=a Codebook update reaching Claude Code: a VS Code window with the Claude Code extension asks for the refresh at load with this installation's folder, its storage, the Claude Code extension's folder and the learner's Node setting, and a Cursor or Devin Desktop window never touches Claude Code; fails_when=activation stops asking (the launcher's pointer then names the deleted bridge of the old version), swaps the two folders or ignores the Node setting, or a Cursor or Devin Desktop window asks; why_new=claudeCodeSetup.test.ts runs the refresh itself and claudeCodeContext.test.ts asserts only context keys, so nothing ran this wiring; seam=none; no_claim=the refresh's own work (claudeCodeSetup tests; here a stand-in) and a real Claude Code extension
test('a VS Code window brings an earlier Claude Code setup to this installation at load, and a Cursor or Devin Desktop window leaves Claude Code alone', async (context) => {
  // Arrange / Act
  const vscodeWindow = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
    nodeSetting: '/custom/node',
  })
  const cursorWindow = await claudeWindow(context, {
    appName: 'Cursor',
    isClaudeCodeInstalled: true,
  })
  const devinWindow = await claudeWindow(context, {
    appName: 'Devin',
    uriScheme: 'devin',
    isClaudeCodeInstalled: true,
  })
  await waitUntil(
    () => vscodeWindow.refreshCalls[0]?.node,
    'the refresh at load to name its Node',
  )
  await Promise.all([cursorWindow.settle(), devinWindow.settle()])
  // Assert
  assert.deepEqual(vscodeWindow.refreshCalls, [
    {
      extensionPath: vscodeWindow.extensionPath,
      storageRoot: vscodeWindow.storageRoot,
      claudeExtensionPath: '/claude-code',
      node: 'resolved:/custom/node',
    },
  ])
  assert.deepEqual(cursorWindow.refreshCalls, [])
  assert.deepEqual(devinWindow.refreshCalls, [])
})

// Value: protects=the one setup command preparing both chats of a VS Code window: with the Claude Code extension installed, Set Up AI Chat also sets Claude Code up (this window's folders, the learner's Node setting) after the Copilot Chat setup and then tells the learner to start a new Claude Code chat, and without the extension it asks Claude Code for nothing; fails_when=the Claude Code step is dropped from the command, runs in a window without the extension (it would place a skill in the home of a learner who has no Claude Code), or its ready sentence is missing or comes first; why_new=claudeCodeSetup.test.ts runs setUpClaudeCode itself; the Copilot setup tests run windows without the extension; seam=none; no_claim=the setup's own work (stand-in here) and the Copilot Chat setup's details (editorChatOnboarding tests)
test('Set Up AI Chat in a VS Code window also sets Claude Code up when its extension is installed, and only then', async (context) => {
  // Arrange
  const withClaudeCode = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
    nodeSetting: '/custom/node',
  })
  const withoutClaudeCode = await claudeWindow(context)
  // Act
  await withClaudeCode.commands.get('codebook.setupAiChat')!()
  await withoutClaudeCode.commands.get('codebook.setupAiChat')!()
  // Assert
  assert.deepEqual(withClaudeCode.setUpCalls, [
    {
      extensionPath: withClaudeCode.extensionPath,
      storageRoot: withClaudeCode.storageRoot,
      claudeExtensionPath: '/claude-code',
      node: 'resolved:/custom/node',
    },
  ])
  assert.equal(withClaudeCode.informations.length, 2)
  assert.match(
    withClaudeCode.informations[0] ?? '',
    /^Codebook AI chat is ready for this workspace\./,
  )
  assert.equal(
    withClaudeCode.informations[1],
    'Codebook skill and MCP server saved for the Claude Code extension. Start a new Claude Code chat in this window, then type /codebook. A chat that was already open does not load the new server.',
  )
  assert.deepEqual(withoutClaudeCode.setUpCalls, [])
  assert.equal(withoutClaudeCode.informations.length, 1)
})

// Value: protects=a learner whose opened project declares its own codebook MCP server (Claude Code uses it before Codebook's): the window passes its opened folders to the Claude Code setup and shows the setup's notice as one warning after the ready messages, and a window whose setup reports no notice shows none; fails_when=the folders are not passed (the check never runs), the notice is dropped, shown before the ready message, or a warning appears without a notice; why_new=claudeCodeSetup.test.ts asserts what the setup resolves with, not what the window shows; seam=none; no_claim=the .mcp.json check itself (claudeCodeSetup tests; here a stand-in resolves the notice)
test('Set Up AI Chat shows the project server notice as one warning after the Claude Code ready message', async (context) => {
  // Arrange
  const declaring = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
    openedFolders: ['/work/app', '/work/library'],
    projectServerNotice: 'THE NOTICE',
  })
  const clean = await claudeWindow(context, { isClaudeCodeInstalled: true })
  // Act
  await declaring.commands.get('codebook.setupAiChat')!()
  await clean.commands.get('codebook.setupAiChat')!()
  // Assert
  // The folders come from the extension's own realm; their JSON text compares with a plain value.
  assert.equal(
    JSON.stringify(declaring.setUpWorkspaceFolders),
    '[["/work/app","/work/library"]]',
  )
  assert.equal(declaring.shown.length, 3)
  assert.match(
    declaring.shown[0] ?? '',
    /^information: Codebook AI chat is ready for this workspace\./,
  )
  assert.match(
    declaring.shown[1] ?? '',
    /^information: Codebook skill and MCP server saved for the Claude Code extension\./,
  )
  assert.equal(declaring.shown[2], 'warning: THE NOTICE')
  assert.equal(JSON.stringify(clean.setUpWorkspaceFolders), '[[]]')
  assert.deepEqual(clean.warnings, [])
})

// Value: protects=a learner whose Claude Code setup is refused (a skill folder of their own, no external Node): one warning that names the reason and Set Up AI Chat, with the Copilot Chat setup finished and saved and no ready sentence for Claude Code; fails_when=the refusal rejects Set Up AI Chat (the Copilot Chat setup then reads as failed), is swallowed without a warning, or the ready sentence for Claude Code follows it; why_new=claudeCodeSetup.test.ts asserts what setUpClaudeCode throws, not what the window shows; seam=none; no_claim=the refusal's own sentences (claudeCodeSetup tests; here a stand-in throws one)
test('a refused Claude Code setup shows one warning and leaves the Copilot Chat setup finished', async (context) => {
  // Arrange
  const window = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
    setUpFailure: new Error(
      'A codebook skill directory already exists in Claude Code: /home/me/.claude/skills/codebook.',
    ),
  })
  // Act
  const outcome = await window.commands.get('codebook.setupAiChat')!().then(
    () => 'finished',
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(outcome, 'finished')
  assert.deepEqual(window.warnings, [
    'Codebook could not set up the Claude Code extension: A codebook skill directory already exists in Claude Code: /home/me/.claude/skills/codebook. Run Codebook: Set Up AI Chat again.',
  ])
  assert.equal(window.informations.length, 1)
  assert.match(
    window.informations[0] ?? '',
    /^Codebook AI chat is ready for this workspace\./,
  )
  // The saved value belongs to the extension's own realm; its JSON text compares with a plain object's.
  assert.equal(
    JSON.stringify(window.state.get('codebook.aiChatSetup')),
    JSON.stringify({ workspace: window.directory }),
  )
})

// Value: protects=Remove Managed Claude Code Setup never removing the skill and the MCP server that every Claude Code session of the learner shares without a confirmed question that says so, and telling the learner what the removal did; fails_when=the question is skipped, a dismissed question still removes, the removal runs in Cursor, or the sentence is not the one of what was removed; why_new=claudeCodeSetup.test.ts runs removeClaudeCodeSetup itself; no test ran the command registered in the window; seam=none; no_claim=the removal's own work (claudeCodeSetup tests; here a stand-in answers a removal of both pieces)
test('Remove Managed Claude Code Setup asks first, removes nothing when the question is dismissed, and reports the removal once confirmed', async (context) => {
  // Arrange
  const vscodeWindow = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
  })
  const cursorWindow = await claudeWindow(context, {
    appName: 'Cursor',
    isClaudeCodeInstalled: true,
  })
  const question = {
    message:
      'Remove the Codebook skill from the Claude Code extension? Every Claude Code session of yours shares it. Codebook never removes its MCP server; the result names the command that does.',
    options: { modal: true },
    actions: [REMOVAL_ACTION],
  }
  // Act
  vscodeWindow.answerRemovalWith(undefined)
  await vscodeWindow.commands.get('codebook.removeManagedClaudeSetup')!()
  const afterDismissal = {
    removals: [...vscodeWindow.removeCalls],
    informations: [...vscodeWindow.informations],
  }
  vscodeWindow.answerRemovalWith(REMOVAL_ACTION)
  await vscodeWindow.commands.get('codebook.removeManagedClaudeSetup')!()
  const cursorOutcome = await cursorWindow.commands.get(
    'codebook.removeManagedClaudeSetup',
  )!().then(
    () => 'finished',
    (error: Error) => error.message,
  )
  // Assert
  assert.deepEqual(afterDismissal, { removals: [], informations: [] })
  assert.deepEqual(vscodeWindow.questions, [question, question])
  assert.deepEqual(vscodeWindow.removeCalls, [
    {
      extensionPath: vscodeWindow.extensionPath,
      storageRoot: vscodeWindow.storageRoot,
      claudeExtensionPath: '/claude-code',
      node: 'resolved:node',
    },
  ])
  assert.deepEqual(vscodeWindow.informations, [
    "Codebook removed its skill from the Claude Code extension. Codebook's Claude Code MCP server named codebook is gone, so Codebook cleared its record of it. A Claude Code chat that is already open keeps the server until you start a new chat.",
  ])
  assert.equal(cursorOutcome, 'This command is available in VS Code only.')
  assert.deepEqual(cursorWindow.questions, [])
  assert.deepEqual(cursorWindow.removeCalls, [])
})

// Value: protects=a learner whose last command was Remove Managed Claude Code Setup ending with Codebook's skill and MCP server not installed: when the removal is confirmed while the Copilot Chat part of Set Up AI Chat still runs, the removal waits for that setup's Claude Code step and then removes, so the last Claude Code step is the removal and its message is the last one shown; fails_when=the removal runs at once (the earlier setup then installs the skill and the entry again after the removal reported them gone), or waits for the setup before the learner confirmed; why_new=the removal test above runs it with no setup in flight, and claudeCodeSetup.test.ts queues steps that already started, so none held the Copilot Chat part open; seam=none; no_claim=the steps' own work (stand-ins here) and two windows (the storage lock tests)
test('Remove Managed Claude Code Setup confirmed during Set Up AI Chat removes after the setup, so the removal is the last Claude Code step', async (context) => {
  // Arrange
  let didReachServerStart = false
  const releasedServerStart = defer<void>()
  const window = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
    serverStartHold: {
      reached: () => {
        didReachServerStart = true
      },
      released: releasedServerStart.promise,
    },
  })
  window.answerRemovalWith(REMOVAL_ACTION)
  // Act
  const setup = window.commands.get('codebook.setupAiChat')!()
  let removal: Promise<unknown> | undefined
  let whileCopilotPartHeld:
    { questions: number; claudeSteps: string[]; shown: string[] } | undefined
  try {
    await waitUntil(
      () => didReachServerStart,
      'Set Up AI Chat to reach its server start',
    )
    removal = window.commands.get('codebook.removeManagedClaudeSetup')!()
    // The gate stays closed: a question that waited for the setup is never recorded and the wait times out; a removal that ran at once shows in the order of steps asserted below.
    await waitUntil(
      () => window.questions.length > 0,
      'the removal to ask its question',
    )
    whileCopilotPartHeld = {
      questions: window.questions.length,
      claudeSteps: [...window.claudeSteps],
      shown: [...window.shown],
    }
  } finally {
    // A wait that failed must not leave the setup parked at the gate.
    releasedServerStart.resolve()
    await Promise.allSettled([setup, removal])
  }
  await Promise.all([setup, removal])
  // Assert
  assert.deepEqual(window.claudeSteps, ['set up', 'remove'])
  assert.equal(window.shown.length, 3)
  assert.match(
    window.shown[0] ?? '',
    /^information: Codebook AI chat is ready for this workspace\./,
  )
  assert.match(
    window.shown[1] ?? '',
    /^information: Codebook skill and MCP server saved for the Claude Code extension\./,
  )
  assert.match(
    window.shown[2] ?? '',
    /^information: Codebook removed its skill from the Claude Code extension\. Codebook's Claude Code MCP server named codebook is gone, so Codebook cleared its record of it\./,
  )
  // The question was asked and answered while the Copilot Chat part was held, and the removal had not run.
  assert.deepEqual(whileCopilotPartHeld, {
    questions: 1,
    claudeSteps: [],
    shown: [],
  })
})

// Value: protects=a learner whose last command was Remove Managed Claude Code Setup still ending with Codebook's skill and MCP server not installed when a second Set Up AI Chat run of the window ended early while the first run still runs: the removal waits for every setup run of the window, so the first run's Claude Code step comes before the removal; fails_when=the removal waits for the latest setup run only (the second run's early failure lets it remove at once, and the first run then installs the skill and the entry again after the removal reported them gone); why_new=the test above holds one run, so its latest run was its only run; seam=none; no_claim=the steps' own work (stand-ins here) and two windows (the storage lock tests)
test('Remove Managed Claude Code Setup confirmed while an earlier Set Up AI Chat still runs and a later one already failed removes after the earlier one', async (context) => {
  // Arrange
  let didReachServerStart = false
  const releasedServerStart = defer<void>()
  const window = await claudeWindow(context, {
    isClaudeCodeInstalled: true,
    serverStartHold: {
      reached: () => {
        didReachServerStart = true
      },
      released: releasedServerStart.promise,
    },
  })
  window.answerRemovalWith(REMOVAL_ACTION)
  // Act
  const firstSetup = window.commands.get('codebook.setupAiChat')!()
  let secondSetupOutcome: string | undefined
  let secondSetupEnded: Promise<void> | undefined
  let removal: Promise<unknown> | undefined
  let whileFirstSetupHeld: string[] | undefined
  try {
    await waitUntil(
      () => didReachServerStart,
      'the first Set Up AI Chat run to reach its server start',
    )
    window.withdrawMcpProviderRegistration()
    secondSetupEnded = window.commands.get('codebook.setupAiChat')!().then(
      () => {
        secondSetupOutcome = 'finished'
      },
      (error: Error) => {
        secondSetupOutcome = error.message
      },
    )
    // A second run that passes the provider check waits at the same gate as the first, so its end is waited for with a budget.
    await waitUntil(
      () => secondSetupOutcome,
      'the second Set Up AI Chat run to end at once',
    )
    removal = window.commands.get('codebook.removeManagedClaudeSetup')!()
    // The gate stays closed: a question that waited for the setup is never recorded and the wait times out; a removal that ran at once shows in the order of steps asserted below.
    await waitUntil(
      () => window.questions.length > 0,
      'the removal to ask its question',
    )
    whileFirstSetupHeld = [...window.claudeSteps]
  } finally {
    // A wait that failed must not leave either setup run parked at the gate.
    releasedServerStart.resolve()
    await Promise.allSettled([firstSetup, secondSetupEnded, removal])
  }
  await Promise.all([firstSetup, removal])
  // Assert
  assert.equal(
    secondSetupOutcome,
    'This VS Code version cannot register the Codebook MCP provider. Update VS Code.',
  )
  assert.deepEqual(whileFirstSetupHeld, [])
  assert.deepEqual(window.claudeSteps, ['set up', 'remove'])
})
