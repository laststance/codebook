import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rename,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  antigravityFileText,
  antigravityMcpConfigPath,
  writeAntigravityEntryRecord,
} from '../antigravityMcpEntry'
import type {
  AntigravitySetupInput,
  AntigravitySetupResult,
} from '../antigravitySetup'
import * as constants from '../constants'
import * as cursorSkillDeployment from '../cursorSkillDeployment'
import type * as ExtensionModule from '../extension'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import * as privateAgentFolder from '../utils/makePrivateAgentFolder'
import { readAntigravityEntryToCopy } from '../utils/readAntigravityEntryToCopy'

import { installBundledSkill } from './utils/installBundledSkill'
import { loadModule } from './utils/loadModule'
import { removeTestFolder } from './utils/removeTestFolder'
import { within } from './utils/within'

type Command = (...args: unknown[]) => Promise<unknown>

/** The editors this file opens a window as: the application name and URI scheme each reports. */
const EDITORS = {
  antigravity: { appName: 'Antigravity IDE', uriScheme: 'antigravity-ide' },
  vscode: { appName: 'Visual Studio Code', uriScheme: 'vscode' },
} as const

/** The button of the removal's modal question. */
const REMOVAL_ACTION = 'Remove Antigravity setup'

/** What the editor tells of one open document: whether it holds edits that are not saved, where it lives and what it holds. */
interface OpenDocument {
  isDirty: boolean
  uri: { scheme: string; fsPath: string }
  getText: () => string
}

/** What the stand-in of the Antigravity setup answers: the learner's file already holds the entry. */
const READY: AntigravitySetupResult = { state: 'ready' }

/** The entry the stand-in setup hands out: where the launcher stands and which folder holds the descriptors. */
const ENTRY_SPEC = {
  command: '/usr/local/bin/node',
  args: ['/storage/launcher.cjs', '/storage/agent', 'antigravity'],
}

/** What the stand-in of the Antigravity setup answers while the entry is missing from the file. */
const WAITING: AntigravitySetupResult = {
  state: 'waiting',
  message: 'THE ENTRY TO PASTE',
  copyText: 'THE TEXT TO COPY',
  configPath: '/work/learner/.gemini/config/mcp_config.json',
}

/**
 * Makes the repository folder a window opens: a temporary folder that holds only a `README.md`, removed when the test ends.
 * @param context - The test, which removes the folder afterwards.
 * @returns The folder's path.
 * @example const folder = await newRepository(context)
 */
async function newRepository(context: {
  after: (callback: () => Promise<void>) => void
}): Promise<string> {
  const repository = await mkdtemp(
    join(tmpdir(), 'codebook-editor-repository-'),
  )
  context.after(() => removeTestFolder(repository))
  await writeFile(join(repository, 'README.md'), 'A repository.\n')
  return repository
}

/**
 * Loads the real activation boundary as one editor window whose server, studies and readers are stand-ins, so a test reads what the window registered and what the learner was told, without touching a user profile.
 * @param context - The test, which deactivates the window and removes its temporary folder afterwards.
 * @param editor - Which editor the window is ({@link EDITORS}).
 * @param options - `isClaudeCodeInstalled` whether the Claude Code extension is installed; `setUpAnswers` what the stand-in Antigravity setup answers, one per call (a thrown value is rejected); `pressButtons` the button the learner presses on each notification with buttons, one per notification (none is a dismissed notification; a function runs first, as another tool of the learner's changing a file while the notice stays open, and answers the button); `removalAnswer` the button of the removal's modal question; `removalFailure` what the stand-in removal throws; `isSkillRemovedByRemoval` whether the stand-in removal also takes the skill's receipt away, as the real removal does (the receipt stands when left out); `isSkillRemovedBeforeLoad` whether the skill's receipt already says removed when the window loads, as a removal of an earlier load of the window left it (the receipt says installed when left out); `isSkillPlacedBySetUp` whether the stand-in setup writes the skill's receipt as installed when it begins, as the real setup does when it places the skill (the receipt stays as it is when left out); `isLoadReceiptReadHeld` whether the window's first read of the skill's receipt, the reconnect's at load, keeps its answer until `releaseLoadReceiptRead` is called: it answers what the receipt said when the read began, as a read the file system was slow to hand back; `skillReceiptFailure` what every read of the skill's receipt throws, as a receipt that cannot be read does (pair it with `refreshFailure` for the refresh at load, which reads the same receipt in the real setup); `learnerHome` the home folder whose `mcp_config.json` the Copy Entry button reads (the window's own home folder when none); `nodeSetting` the value of `codebook.nodeExecutable`; `refreshFailure` what the stand-in refresh at load throws; `folder` the repository folder an earlier window opened, which this window opens again (a new folder holding only `README.md` when none); `initialState` what the workspace storage holds when the window loads, as a window that was set up before holds its saved setup; `textDocuments` the documents the editor has open, which a test changes while a notice stays open (none when left out); `workspaceFolders` the folders the editor reports open (none when left out); `remoteName` the editor's `env.remoteName`, as an SSH, WSL or container window reports it (a local window when left out); `afterAgentFolderMade` what happens to the private agent folder once the real check made and limited it, before the start resolves its path; `duringServerStart` what happens while the stand-in server starts, after the start resolved that path and before it writes the descriptor; `savedSetupBudgetMs` how long a command of the window waits for a write of its saved setup before it answers (the product's own budget when left out), so a test of a write the storage never answers ends in a fraction of a second.
 * @returns The window's commands, the context keys it set, the provider registrations it made, what its Claude Code and Antigravity steps were asked, what the learner was shown and the clipboard; `directory` is the repository folder the window opened, and its extension and storage folders lie elsewhere, as an editor keeps them outside the repository.
 * @example const window = await editorWindow(context, 'antigravity', { setUpAnswers: [READY] })
 */
async function editorWindow(
  context: { after: (callback: () => Promise<void>) => void },
  editor: keyof typeof EDITORS,
  options: {
    isClaudeCodeInstalled?: boolean
    setUpAnswers?: Array<AntigravitySetupResult | Error>
    pressButtons?: Array<
      string | undefined | (() => Promise<string | undefined>)
    >
    removalAnswer?: string
    removalFailure?: Error
    isSkillRemovedByRemoval?: boolean
    isSkillRemovedBeforeLoad?: boolean
    isSkillPlacedBySetUp?: boolean
    isLoadReceiptReadHeld?: boolean
    skillReceiptFailure?: Error
    learnerHome?: string
    nodeSetting?: string
    refreshFailure?: Error
    folder?: string
    initialState?: Record<string, unknown>
    textDocuments?: OpenDocument[]
    workspaceFolders?: string[]
    remoteName?: string
    afterAgentFolderMade?: (agentFolder: string) => Promise<void>
    duringServerStart?: () => Promise<void>
    savedSetupBudgetMs?: number
  } = {},
) {
  const directory = options.folder ?? (await newRepository(context))
  const home = await mkdtemp(join(tmpdir(), 'codebook-editor-home-'))
  context.after(() => removeTestFolder(home))
  const extensionPath = join(home, 'extension'),
    storageRoot = join(home, 'storage')
  await mkdir(extensionPath)
  await installBundledSkill(extensionPath)
  await mkdir(storageRoot)
  /** The repository folder the window serves now; a test moves it with `changeFolder`. */
  let currentFolder = directory
  /** How many Study readers the window made: one at activation and one for each folder change it handled. */
  let studyReadersMade = 0
  /** How many held writes of the workspace storage have reached their wait. */
  let stateWritesWaiting = 0
  /** How many held reads of the skill's receipt have reached their wait. */
  let skillReceiptReadsWaiting = 0
  /** Whether the skill the setup placed still stands for Antigravity: another window's removal turns it off. */
  let isSkillInstalled = !options.isSkillRemovedBeforeLoad
  /** Lets the reconnect's held read of the skill's receipt at load answer (option `isLoadReceiptReadHeld`). */
  let releaseLoadReceiptRead = (): void => {}
  /** The hold of the reconnect's read at load, taken by the window's first read of the receipt; `undefined` once taken or when the option is off. */
  let loadReceiptReadHold = options.isLoadReceiptReadHeld
    ? new Promise<void>((resolve) => {
        releaseLoadReceiptRead = resolve
      })
    : undefined
  const commands = new Map<string, Command>(),
    state = new Map<string, unknown>(
      Object.entries(options.initialState ?? {}),
    ),
    folderListeners: Array<() => void> = [],
    heldSetUps: Array<Promise<void>> = [],
    heldRemovals: Array<Promise<void>> = [],
    heldStateWrites: Array<Promise<void>> = [],
    heldSkillReceiptReads: Array<Promise<void>> = [],
    failingStateWrites: unknown[] = [],
    heldReaderDisposals: Array<Promise<void>> = [],
    savedSetupWrites: unknown[] = []
  const contextKeys: Array<[string, unknown]> = [],
    executed: string[] = [],
    providerIds: string[] = [],
    claudeSetUps: string[] = [],
    serverStarts: string[] = [],
    openServers: string[] = [],
    openedDocuments: Array<{ scheme: string; fsPath: string }> = [],
    antigravityCalls: string[] = [],
    antigravitySetUpInputs: Array<AntigravitySetupInput & { node: string }> =
      [],
    antigravityRefreshInputs: AntigravitySetupInput[] = [],
    notices: Array<{ text: string; actions: string[] }> = [],
    questions: Array<{ message: string; actions: string[] }> = [],
    outputLines: string[] = [],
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
  /** Shows one notification as the editor does and answers the button the test's learner presses next; the press comes in a later turn of the event loop, as a learner's never comes in the turn that showed the notice (a Check Again pressed in that turn would join the setup that is just ending). */
  const showNotice = (text: string, ...actions: string[]) => {
    notices.push({ text, actions })
    if (actions.length === 0) return Promise.resolve(undefined)
    const pressed = pressButtons.shift()
    return new Promise<string | undefined>((answer) =>
      setImmediate(() => {
        if (typeof pressed === 'function') void pressed().then(answer)
        else answer(pressed)
      }),
    )
  }
  const vscode = {
    env: {
      ...EDITORS[editor],
      machineId: 'machine-of-this-editor',
      remoteName: options.remoteName,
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
        else {
          executed.push(
            key && typeof key === 'object' && 'fsPath' in key
              ? `${name} ${String(key.fsPath)}`
              : name,
          )
          // The editor cannot open a `file:` document whose file is missing; an untitled document bound to the path opens.
          if (
            name === 'vscode.open' &&
            key &&
            typeof key === 'object' &&
            'fsPath' in key &&
            'scheme' in key
          ) {
            if (key.scheme === 'file' && !existsSync(String(key.fsPath)))
              throw new Error(`Unable to open '${String(key.fsPath)}'`)
            openedDocuments.push({
              scheme: String(key.scheme),
              fsPath: String(key.fsPath),
            })
          }
        }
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
      workspaceFolders: options.workspaceFolders?.map((fsPath) => ({
        uri: { fsPath },
      })),
      textDocuments: options.textDocuments ?? [],
      onDidChangeWorkspaceFolders: (listener: () => void) => {
        folderListeners.push(listener)
        return { dispose(): void {} }
      },
      getConfiguration: () => ({
        get: (name: string, fallback: string) =>
          name === 'nodeExecutable'
            ? (options.nodeSetting ?? fallback)
            : fallback,
      }),
    },
    window: {
      // The plain lines the window writes to its Output (`info`) are kept; a failure line (`error`) is not one a test here reads.
      createOutputChannel: () => ({
        info(line: string): void {
          outputLines.push(line)
        },
        error(): void {},
        show(): void {},
        dispose(): void {},
      }),
      showInformationMessage: showNotice,
      showErrorMessage: (message: string, ...actions: string[]) =>
        showNotice(`error: ${message}`, ...actions),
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
    McpStdioServerDefinition: class {},
    Uri: {
      parse: (value: string) => value,
      file: (fsPath: string) => ({
        fsPath,
        scheme: 'file',
        with: (change: { scheme: string }) => ({
          fsPath,
          scheme: change.scheme,
        }),
      }),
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
      ...(options.savedSetupBudgetMs !== undefined && {
        './constants': {
          ...constants,
          DEVIN_SETUP_ROLLBACK_BUDGET_MS: options.savedSetupBudgetMs,
        },
      }),
      './service': { StudyService: Service },
      './environment': {
        requireWorkspace: () => currentFolder,
        createEnvironment: async () => ({
          workspace: currentFolder,
          dispose(): void {},
        }),
      },
      './server': {
        startServer: async (service: Service) => {
          const startedFolder = currentFolder
          serverStarts.push(startedFolder)
          openServers.push(startedFolder)
          await options.duringServerStart?.()
          return {
            listening: true,
            resourcesReleased: true,
            descriptor: {
              url: `http://127.0.0.1/${service.instanceId}/mcp`,
              token: 'test-token',
              instanceId: service.instanceId,
              workspace: currentFolder,
              apiVersion: '1.6',
            },
            close: async (): Promise<void> => {
              openServers.splice(openServers.indexOf(startedFolder), 1)
            },
          }
        },
      },
      './studyWorkspace': {
        StudyWorkspace: class {
          presentation = undefined
          constructor() {
            studyReadersMade += 1
          }
          async attach(): Promise<void> {}
          async retire(): Promise<void> {}
          // A test that holds this call keeps the handling of a folder change waiting, where the next setup's start joins it.
          async dispose(): Promise<void> {
            await heldReaderDisposals.shift()
          }
          releaseUnsavedStudies(): [] {
            return []
          }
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
      // The receipt of the skill belongs to the real setup, which a stand-in replaces; a test turns it off as another window's removal does, and holds a read where a stop or a folder change can reach the window.
      './cursorSkillDeployment': {
        ...cursorSkillDeployment,
        hasInstalledAntigravitySkill: async () => {
          if (options.skillReceiptFailure) throw options.skillReceiptFailure
          // The reconnect's read at load found the receipt as it was then; its answer comes back once the test releases it.
          const loadHold = loadReceiptReadHold
          if (loadHold) {
            loadReceiptReadHold = undefined
            const answerWhenRead = isSkillInstalled
            skillReceiptReadsWaiting += 1
            await loadHold
            return answerWhenRead
          }
          const held = heldSkillReceiptReads.shift()
          if (held) {
            skillReceiptReadsWaiting += 1
            await held
          }
          return isSkillInstalled
        },
      },
      // The real check of the agent folder runs; a test then acts on the folder as another process could before the start resolves its path.
      './utils/makePrivateAgentFolder': {
        ...privateAgentFolder,
        makePrivateAgentFolder: async (agentFolder: string) => {
          const limited =
            await privateAgentFolder.makePrivateAgentFolder(agentFolder)
          await options.afterAgentFolderMade?.(agentFolder)
          return limited
        },
      },
      // Copy Entry reads the learner's config again; the stand-in window reads the home folder of the test, not the machine's.
      './utils/readAntigravityEntryToCopy': {
        readAntigravityEntryToCopy: (
          input: Parameters<typeof readAntigravityEntryToCopy>[0],
        ) =>
          readAntigravityEntryToCopy({
            ...input,
            homeRoot: options.learnerHome ?? home,
          }),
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
          if (options.isSkillPlacedBySetUp) isSkillInstalled = true
          antigravitySetUpInputs.push({
            ...input,
            node: await input.resolveNode(),
          })
          // A test that holds this call keeps the setup inside its await, where a folder change or a stop can reach the window.
          await heldSetUps.shift()
          const answer = setUpAnswers.shift() ?? READY
          if (answer instanceof Error) throw answer
          return answer
        },
        refreshAntigravity: async (input: AntigravitySetupInput) => {
          antigravityCalls.push('refresh')
          antigravityRefreshInputs.push(input)
          if (options.refreshFailure) throw options.refreshFailure
          return 'none'
        },
        removeAntigravitySetup: async () => {
          antigravityCalls.push('remove')
          // A test that holds this call keeps the confirmed removal from the skill's receipt, where a setup run's late save can land first.
          const held = heldRemovals.shift()
          if (held) await held
          if (options.isSkillRemovedByRemoval) isSkillInstalled = false
          if (options.removalFailure) throw options.removalFailure
          return { entry: 'removed', skill: 'removed' }
        },
        antigravityRemovalMessage: () => 'THE REMOVAL MESSAGE',
      },
    },
  )
  const activated = loaded.activate({
    extensionPath,
    globalStorageUri: { fsPath: storageRoot },
    subscriptions: [],
    workspaceState: {
      get: (key: string) => state.get(key),
      update: async (key: string, value: unknown) => {
        // A test that holds this write keeps the editor's storage waiting, where a folder change can reach the window. Only the saved setup's writes are held: the server's start writes other keys (its orphan record) at times that depend on the start.
        const held =
          key === 'codebook.aiChatSetup' ? heldStateWrites.shift() : undefined
        const failure =
          key === 'codebook.aiChatSetup'
            ? failingStateWrites.shift()
            : undefined
        if (held) {
          stateWritesWaiting += 1
          await held
        }
        if (failure) throw failure
        // Copied into this test's realm when it lands, so a later write never changes what the log holds.
        if (key === 'codebook.aiChatSetup')
          savedSetupWrites.push(
            value === undefined ? undefined : JSON.parse(JSON.stringify(value)),
          )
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
    serverStarts,
    antigravityCalls,
    antigravitySetUpInputs,
    antigravityRefreshInputs,
    openedDocuments,
    notices,
    questions,
    outputLines,
    clipboard,
    directory,
    extensionPath,
    storageRoot,
    /** The setup this window saved for its workspace (`undefined` when none stands), copied into this test's realm so it compares with a plain value. */
    savedSetup: (): unknown => {
      const saved = state.get('codebook.aiChatSetup')
      return saved === undefined ? undefined : JSON.parse(JSON.stringify(saved))
    },
    /** Every value the storage saved for the saved setup (`undefined` for a clear), in the order the writes landed. */
    savedSetupWrites: (): unknown[] => [...savedSetupWrites],
    /** What the workspace storage holds now, for the window that loads next on the same repository. */
    savedState: (): Record<string, unknown> =>
      JSON.parse(JSON.stringify(Object.fromEntries(state))),
    /** Settles when the reconnect at activation ended: it started the server or decided not to. */
    whenReconnected: (): Promise<void> => activated.whenReconnected(),
    /** Keeps the next Antigravity setup of this window inside its await until the returned function is called. */
    holdNextSetUp: (): (() => void) => {
      let release = (): void => {}
      heldSetUps.push(
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return release
    },
    /** Keeps the next write of the saved setup (`codebook.aiChatSetup`) in the workspace storage waiting until the returned function is called; writes of other keys pass. */
    holdNextStateWrite: (): (() => void) => {
      let release = (): void => {}
      heldStateWrites.push(
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return release
    },
    /** How many held writes of the workspace storage are waiting now or were released. */
    waitingStateWrites: (): number => stateWritesWaiting,
    /** Makes the next write of the saved setup that the storage has not begun yet fail with `failure` (any thrown value, also one with no string form), as a storage that does not answer does; the value stays what it was. */
    failNextStateWrite: (failure: unknown): void => {
      failingStateWrites.push(failure)
    },
    /** Keeps the next removal of this window inside its stand-in, after the learner confirmed it and before it takes the skill's receipt, until the returned function is called. */
    holdNextRemoval: (): (() => void) => {
      let release = (): void => {}
      heldRemovals.push(
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return release
    },
    /** Keeps the next read of the skill's receipt waiting until the returned function is called, where the setup's last check of itself has not run yet. */
    holdNextSkillReceiptRead: (): (() => void) => {
      let release = (): void => {}
      heldSkillReceiptReads.push(
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return release
    },
    /** How many held reads of the skill's receipt are waiting now or were released, the reconnect's held read at load included. */
    waitingSkillReceiptReads: (): number => skillReceiptReadsWaiting,
    /** Lets the reconnect's read of the skill's receipt at load answer, when the window loaded with `isLoadReceiptReadHeld`. */
    releaseLoadReceiptRead: (): void => releaseLoadReceiptRead(),
    /** The folders the window's agent servers were started for and not closed yet. */
    openServerFolders: (): string[] => [...openServers],
    /** Keeps the handling of the next folder change inside its close of the Study reader until the returned function is called; a start that comes meanwhile waits for it. */
    holdNextReaderDisposal: (): (() => void) => {
      let release = (): void => {}
      heldReaderDisposals.push(
        new Promise<void>((resolve) => {
          release = resolve
        }),
      )
      return release
    },
    /** Turns off the skill's receipt as another window's removal does, so the setup of this window finds the skill gone. */
    removeSkillElsewhere: (): void => {
      isSkillInstalled = false
    },
    /** Turns the skill's receipt on as another window's setup does when it places the skill again, with no save in this window. */
    placeSkillElsewhere: (): void => {
      isSkillInstalled = true
    },
    /** Opens `folder` in this window as the editor does and returns at once, with the window's handling of the change still going: the window's folder is the new one before the listeners hear of the change. */
    beginFolderChange: (folder: string): void => {
      currentFolder = folder
      for (const listener of folderListeners) listener()
    },
    /** Opens `folder` in this window as the editor does when the learner changes its workspace folders: the window's folder is the new one before the listeners hear of the change; resolves once the window made the readers of the new folder, which ends its handling of the change. */
    changeFolder: async (folder: string): Promise<void> => {
      const readersBefore = studyReadersMade
      currentFolder = folder
      for (const listener of folderListeners) listener()
      await waitUntil(
        () => studyReadersMade > readersBefore,
        'the window to make the readers of the new folder',
      )
    },
    /** Closes the window as the editor does: the extension's shutdown ends the server and the readers. */
    close: (): Promise<void> => loaded.deactivate(),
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
    // The text of a file that does not exist, which the window's own home folder holds (the setup's record stands, as the real setup leaves it).
    setUpAnswers: [
      { ...WAITING, copyText: antigravityFileText(ENTRY_SPEC) },
      READY,
    ],
    pressButtons: ['Copy Entry', 'Open MCP Config', 'Check Again', undefined],
  })
  await writeAntigravityEntryRecord(window.storageRoot, ENTRY_SPEC, 'waiting')
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 4,
    'the notices of the paste route and of the check that passed',
  )
  // Assert
  assert.deepEqual(window.clipboard, [
    [
      '{',
      '  "mcpServers": {',
      '    "codebook": {',
      '      "command": "/usr/local/bin/node",',
      '      "args": [',
      '        "/storage/launcher.cjs",',
      '        "/storage/agent",',
      '        "antigravity"',
      '      ]',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  ])
  assert.deepEqual(window.executed, [
    'vscode.open /work/learner/.gemini/config/mcp_config.json',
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

// Value: protects=the two refusals that need to know the window: the Antigravity setup and the window-load refresh get the window's remote name (a remote window places nothing and refreshes nothing) and the folders it opened (a Node.js inside one is refused); fails_when=either step gets no remote name or no opened folders, so a remote window places its setup on the remote machine or a Node inside the project goes into the user-wide entry; no_claim=the refusals themselves (the setup tests)
test('an Antigravity window hands its setup and its load refresh its remote name and its opened folders', async (context) => {
  // Arrange
  const folder = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    folder,
    workspaceFolders: [folder],
    remoteName: 'ssh-remote',
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  // Assert
  const setUp = window.antigravitySetUpInputs[0]
  const refresh = window.antigravityRefreshInputs[0]
  assert.deepEqual(
    {
      setUpRemote: setUp?.remoteName,
      setUpFolders: [...(setUp?.workspaceFolders ?? [])],
      refreshRemote: refresh?.remoteName,
      refreshFolders: [...(refresh?.workspaceFolders ?? [])],
    },
    {
      setUpRemote: 'ssh-remote',
      setUpFolders: [folder],
      refreshRemote: 'ssh-remote',
      refreshFolders: [folder],
    },
  )
})

// Value: protects=the learner of a window whose earlier setup cannot be brought to this installation (an edited skill, a Node that is gone) reading one warning with the way out, while the window still activates; fails_when=the failure is swallowed, shown as an error that stops activation, or shown without the step to run; no_claim=the failures' own sentences (the setup tests)
test('a failed refresh of the Antigravity setup at load is one warning with the step to run', async (context) => {
  // Arrange / Act
  const window = await editorWindow(context, 'antigravity', {
    refreshFailure: new Error('THE REFRESH FAILURE'),
  })
  await waitUntil(
    () => window.notices.length === 1,
    'the warning of the failed refresh',
  )
  // Assert
  assert.deepEqual(window.notices, [
    {
      text: 'warning: Codebook could not refresh its Antigravity setup: THE REFRESH FAILURE. Run Codebook: Set Up AI Chat again.',
      actions: [],
    },
  ])
})

/** What the command of a setup answers when the window's folder changed while the setup ran. */
const FOLDER_CHANGED_SENTENCE =
  'The workspace folder of this window changed while Antigravity setup was running, so Codebook started no agent server and saved no setup for the folder now open. Run Codebook: Set Up AI Chat again in the window of the repository you want to set up.'

/** What the command of a setup answers when a stop of the agent server was asked for while it ran. */
const STOP_HONORED_SENTENCE =
  'Codebook honored a stop of the agent server that was asked for while Antigravity setup was running (Codebook: Stop Agent Server, or the window closing): the agent server stays stopped and no setup is saved. Run Codebook: Set Up AI Chat again to set up Antigravity again.'

/** What the learner reads when the agent server started again after a stop in a window that has the Antigravity setup. */
const SERVER_RESTARTED_SENTENCE =
  'Codebook restarted its agent server. Reload this window so the Agent panel connects to the new server.'

/** What a setup run ends with when the learner confirmed Remove Antigravity Setup in its window while it ran, whether or not that removal has run yet. */
const REMOVAL_CONFIRMED_HERE_SENTENCE =
  'You confirmed Codebook: Remove Antigravity Setup in this window, so this setup ended: nothing is ready and this window saved no setup.'

/**
 * Runs Set Up AI Chat in a window while its stand-in setup is held inside its await, lets `duringSetup` act on the window, then releases the setup.
 * @param window - An Antigravity window from {@link editorWindow}.
 * @param duringSetup - What happens to the window while the setup waits (a folder change, a stop).
 * @returns The message the command failed with, or `undefined` when it ended without failing.
 * @example const failure = await runSetUpWhile(window, () => window.changeFolder('/work/other'))
 */
async function runSetUpWhile(
  window: Awaited<ReturnType<typeof editorWindow>>,
  duringSetup: () => void | Promise<void>,
): Promise<string | undefined> {
  const release = window.holdNextSetUp()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to reach its await',
  )
  await duringSetup()
  release()
  return outcome
}

// Value: protects=the learner who runs Set Up AI Chat in one repository and opens another folder in the same window before it ends: Codebook starts no agent server and saves no setup for the folder now open, the command ends with the sentence that names what happened and where to run it again, and no ready sentence comes; fails_when=the server starts for the other folder, the other folder's setup is saved, or a ready sentence is shown; no_claim=the real setup (the setup tests), the readers and the server are stand-ins, and the folder change is the editor's event fired by the test
test('a folder change while Antigravity setup runs starts no server and saves no setup for the folder now open', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  // Act
  const failure = await runSetUpWhile(window, () =>
    window.changeFolder('/work/other-repository'),
  )
  // Assert
  assert.equal(failure, FOLDER_CHANGED_SENTENCE)
  assert.deepEqual(window.serverStarts, [])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the same refusal when the window leaves the repository and comes back to it before the setup ends (A to B to A): the folder is the same at the end, but the window was another folder in between, so its readers and server were replaced and the setup does not claim the folder; fails_when=the check compares only the folder's path, so a start and a saved setup follow; no_claim=the real setup, the readers and the server are stand-ins
test('a folder change and its return while Antigravity setup runs still starts no server and saves no setup', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const repository = window.directory
  // Act
  const failure = await runSetUpWhile(window, async () => {
    await window.changeFolder('/work/other-repository')
    await window.changeFolder(repository)
  })
  // Assert
  assert.equal(failure, FOLDER_CHANGED_SENTENCE)
  assert.deepEqual(window.serverStarts, [])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=a folder change that comes while the editor's storage is still saving the setup: the command ends with the folder sentence and no ready sentence, and the saved setup ends cleared (the folder change's own clear lands after the setup's write); fails_when=the setup says it is ready for a folder that closed, or the saved setup of the closed folder stays; no_claim=the storage's real timing; the write is held by a stand-in
test('a folder change while Antigravity setup is being saved ends it with no ready sentence and no saved setup', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseSetUp = window.holdNextSetUp()
  const releaseSave = window.holdNextStateWrite()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to reach its await',
  )
  releaseSetUp()
  await waitUntil(
    () => window.waitingStateWrites() === 1,
    "the setup's save to wait for the storage",
  )
  // Act
  await window.changeFolder('/work/other-repository')
  releaseSave()
  const failure = await outcome
  await waitUntil(
    () => window.savedSetup() === undefined,
    "the folder change's clear of the saved setup",
  )
  // Assert
  assert.equal(failure, FOLDER_CHANGED_SENTENCE)
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner's Stop Agent Server while Set Up AI Chat runs in Antigravity: the stop is honored, so the setup starts no agent server and saves no setup (a saved setup would start the server again at the next window load), and the command says so and how to set up again; fails_when=the server starts after the stop, the setup is saved, or the learner is told the setup is ready; no_claim=the real setup, the server and the readers are stand-ins
test('Stop Agent Server while Antigravity setup runs is honored: no server starts and no setup is saved', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  // Act
  const failure = await runSetUpWhile(window, () =>
    window.commands.get('codebook.stopAgentServer')!().then(() => undefined),
  )
  // Assert
  assert.equal(failure, STOP_HONORED_SENTENCE)
  assert.deepEqual(window.serverStarts, [])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=Set Up AI Chat run while the window is already closing: the shutdown's stop was asked for before the command began, so only the closing window itself tells the setup not to start a server; fails_when=a closing window starts an agent server or saves a setup; no_claim=the shutdown's own steps (their tests) and the real setup
test('Antigravity setup run while the window is closing starts no server and saves no setup', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  await window.close()
  // Act
  const failure = await window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, STOP_HONORED_SENTENCE)
  assert.deepEqual(window.serverStarts, [])
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=the bridge the Agent panel started at the window load keeping the stopped server's endpoint: after Stop Agent Server and a start in a window that has its setup, the learner is offered Reload Window with a sentence that names the Agent panel, and the button reloads; the window's first start at load offers nothing; fails_when=the restart is silent, the first start offers a reload, or the button does not reload; no_claim=that the reload reconnects the panel (native check), the server is a stand-in
test('after Stop Agent Server and a start, a window with its Antigravity setup offers Reload Window', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    pressButtons: ['Reload Window'],
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
  })
  await window.whenReconnected()
  const noticesAfterLoad = window.notices.length
  // Act
  await window.commands.get('codebook.stopAgentServer')!()
  await window.commands.get('codebook.startAgentServer')!()
  await waitUntil(
    () => window.executed.includes('workbench.action.reloadWindow'),
    'the Reload Window button to reload the window',
  )
  // Assert
  assert.equal(noticesAfterLoad, 0)
  assert.deepEqual(window.notices, [
    { text: SERVER_RESTARTED_SENTENCE, actions: ['Reload Window'] },
  ])
})

// Value: protects=a window that never ran the Antigravity setup staying quiet when its server stops and starts again, because it has no bridge of the Agent panel to reconnect; fails_when=the restart sentence is shown in a window without a saved setup; no_claim=the Agent panel's own bridge (native check)
test('a window without an Antigravity setup offers no reload after Stop Agent Server and a start', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity')
  await window.commands.get('codebook.startAgentServer')!()
  // Act
  await window.commands.get('codebook.stopAgentServer')!()
  await window.commands.get('codebook.startAgentServer')!()
  await window.settle()
  // Assert
  assert.equal(window.serverStarts.length, 2)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who runs Set Up AI Chat again after a Stop Agent Server reading one Reload Window sentence, the setup's own ready sentence, and not the restart sentence beside it, because the setup's end already offers the reload; fails_when=the restart sentence is shown as well, or the ready sentence is missing; no_claim=the ready sentence's words (its own test)
test('Set Up AI Chat after Stop Agent Server shows only the ready sentence, not also the restart sentence', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    setUpAnswers: [READY],
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
  })
  await window.whenReconnected()
  await window.commands.get('codebook.stopAgentServer')!()
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await window.settle()
  // Assert
  assert.equal(window.notices.length, 1)
  assert.match(window.notices[0]!.text, /^Codebook placed its skill in /)
  assert.deepEqual(window.notices[0]!.actions, ['Reload Window'])
})

// Value: protects=the next window load of an Antigravity repository: a window that loads with the saved setup starts its agent server before the Agent panel starts the bridge, and one that loads after the removal cleared the setup starts none; fails_when=the saved setup does not start the server, or the removal's clear leaves it starting; no_claim=that the Agent panel's bridge connects to that server (native check); both windows share one repository folder and keep their own storage
test('a window that loads with its Antigravity setup saved starts its agent server and one that loads after the removal starts none', async (context) => {
  // Arrange
  const first = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
  })
  await first.commands.get('codebook.setupAiChat')!()
  const stateAfterSetup = first.savedState()
  await first.commands.get('codebook.removeManagedAntigravitySetup')!()
  const stateAfterRemoval = first.savedState()
  // Act
  const afterSetup = await editorWindow(context, 'antigravity', {
    folder: first.directory,
    initialState: stateAfterSetup,
  })
  const afterRemoval = await editorWindow(context, 'antigravity', {
    folder: first.directory,
    initialState: stateAfterRemoval,
  })
  await Promise.all([
    afterSetup.whenReconnected(),
    afterRemoval.whenReconnected(),
  ])
  // Assert
  assert.deepEqual(stateAfterRemoval, {})
  assert.deepEqual(afterSetup.serverStarts, [first.directory])
  assert.deepEqual(afterRemoval.serverStarts, [])
})

// Value: protects=the learner whose Check Again meets a setup that fails (a `codebook` entry that is not Codebook's was pasted): one warning with the step and the way to run it again, no ready sentence and no further buttons; fails_when=the failure is swallowed, the buttons come back, or a ready sentence is shown; no_claim=the refusal's own sentence (the setup tests pin it; a stand-in throws it here)
test('a Check Again whose setup fails shows one warning with the way out and no ready sentence', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, new Error('A DIFFERENT CODEBOOK ENTRY STANDS')],
    pressButtons: ['Check Again'],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the paste notice and the warning of the failed check',
  )
  // Assert
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
  assert.deepEqual(window.notices[1], {
    text: 'warning: Codebook could not finish the Antigravity entry step: A DIFFERENT CODEBOOK ENTRY STANDS. Run Codebook: Set Up AI Chat again.',
    actions: [],
  })
})

// Value: protects=the paste route after a Check Again that still finds the entry missing: the learner reads the paste notice with its three buttons again, and dismissing it ends the offer without another check; fails_when=the notice does not come back, or a dismissed notice starts another check; no_claim=what the second look says about the file (the setup tests)
test('a Check Again that still finds the entry missing shows the paste notice again, and a dismissed notice ends the offer', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, WAITING],
    pressButtons: ['Check Again', undefined],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the paste notice and the notice after the second check',
  )
  await window.settle()
  // Assert
  const buttons = ['Copy Entry', 'Open MCP Config', 'Check Again']
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: buttons },
    { text: 'THE ENTRY TO PASTE', actions: buttons },
  ])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
})

// Value: protects=a removal that is run while Set Up AI Chat still works: the removal waits for the setup, so the setup cannot place again what the removal took away or save a setup after the removal cleared it, and the setup, which sees the confirmed removal at its next check, ends with the sentence that the learner confirmed the removal in this window (the removal has not run yet, so the sentence never says it removed anything), starts no agent server and offers no ready sentence; fails_when=the removal runs while the setup is held, the setup says ready or starts a server after the learner confirmed the removal, its sentence claims a removal that has not run, or the saved setup stands after both ended; no_claim=what the removal does to the files (the setup tests); the setup, the removal and the server are stand-ins
test('Remove Antigravity Setup waits for a setup that is still running, which ends with the confirmed-removal sentence, and clears its saved setup last', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
  })
  const release = window.holdNextSetUp()
  const setup = outcomeOf(window.commands.get('codebook.setupAiChat')!())
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to reach its await',
  )
  // Act
  const removal = outcomeOf(
    window.commands.get('codebook.removeManagedAntigravitySetup')!(),
  )
  await waitUntil(
    () => window.questions.length === 1,
    'the removal to ask its question',
  )
  await window.settle()
  const callsWhileSetupRuns = [...window.antigravityCalls]
  release()
  const answers = await Promise.all([setup, removal])
  // Assert
  assert.deepEqual(answers, [REMOVAL_CONFIRMED_HERE_SENTENCE, 'resolved'])
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.notices, [
    { text: 'THE REMOVAL MESSAGE', actions: [] },
  ])
  assert.deepEqual(callsWhileSetupRuns, ['refresh', 'set up'])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'remove'])
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=the project the learner opened (acceptance criterion 6 of Issue 412): the setup, a Check Again and the removal write no file into the repository folder, so a `git status` there stays clean; fails_when=any of the three leaves a file or folder in the repository; no_claim=what the real setup and the real server write (the setup tests keep them in the home folder; here they are stand-ins) and the native `git status`
test('setup, Check Again and removal write no file into the repository the window opened', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, READY],
    pressButtons: ['Check Again', undefined],
    removalAnswer: REMOVAL_ACTION,
  })
  const before = await readdir(window.directory, { recursive: true })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the paste notice and the ready sentence of the check',
  )
  await window.commands.get('codebook.removeManagedAntigravitySetup')!()
  const after = await readdir(window.directory, { recursive: true })
  // Assert
  assert.deepEqual(before, ['README.md'])
  assert.deepEqual(after, ['README.md'])
})

// Value: protects=a learner who runs Set Up AI Chat again (or presses its key twice) while the first run of this Antigravity window is still going: both commands answer from the one run, so the setup runs once, the server starts once and one ready sentence is shown; fails_when=the second command starts a second setup (the setup, the server start or the ready sentence happens twice); why_new=the removal test starts one setup only, so a window that ran every command as its own setup passes it; no_claim=what the setup does (the setup tests); seam=none
test('a second Set Up AI Chat in an Antigravity window joins the run that is going on', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY, READY],
  })
  const release = window.holdNextSetUp()
  const first = window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the first setup to reach its await',
  )
  // Act
  const second = window.commands.get('codebook.setupAiChat')!()
  await window.settle()
  release()
  await Promise.all([first, second])
  // Assert
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up'])
  assert.deepEqual(window.serverStarts, [window.directory])
  assert.equal(window.notices.length, 1)
  assert.deepEqual(window.notices[0]!.actions, ['Reload Window'])
})

/** What the command of a setup answers when another window removed Codebook's Antigravity setup while it ran. */
const REMOVED_ELSEWHERE_SENTENCE =
  "Another window removed Codebook's Antigravity setup while this window was setting it up, so nothing is ready and this window saved no setup. Run Codebook: Set Up AI Chat again to set up Antigravity again."

/** The three buttons of the paste notice. */
const PASTE_BUTTONS = ['Copy Entry', 'Open MCP Config', 'Check Again']

/**
 * Makes a temporary home folder for the learner's own files, removed when the test ends.
 * @param context - The test, which removes the folder afterwards.
 * @returns The folder's path.
 * @example const learnerHome = await newLearnerHome(context)
 */
async function newLearnerHome(context: {
  after: (callback: () => Promise<void>) => void
}): Promise<string> {
  const learnerHome = await mkdtemp(join(tmpdir(), 'codebook-learner-home-'))
  context.after(() => removeTestFolder(learnerHome))
  return learnerHome
}

// Value: protects=the learner's Stop Agent Server that comes while the editor's storage is still saving the Antigravity setup: the stop stays honored, so the command ends with the stop sentence, no ready sentence comes and the saved setup is cleared (a saved setup would start the stopped server again at the next window load); fails_when=the setup saves and offers Reload Window after the stop, or leaves its saved setup behind; no_claim=the storage's real timing (the write is held by a stand-in); the server, readers and setup are stand-ins
test('Stop Agent Server while Antigravity setup is being saved ends it with the stop sentence and no saved setup', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseSetUp = window.holdNextSetUp()
  const releaseSave = window.holdNextStateWrite()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to reach its await',
  )
  releaseSetUp()
  await waitUntil(
    () => window.waitingStateWrites() === 1,
    "the setup's save to wait for the storage",
  )
  // Act
  await window.commands.get('codebook.stopAgentServer')!()
  releaseSave()
  const failure = await outcome
  // Assert
  assert.equal(failure, STOP_HONORED_SENTENCE)
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who runs Set Up AI Chat while an earlier folder change is still being handled and changes the folder again: the start joins the handling and then brings a server up for the newest folder, which no one asked for, so the setup stops that server again and ends with the folder sentence, and no saved setup stands; fails_when=the server of the folder the command did not run in stays up; why_new=the folder-change tests above change the folder while the setup waits inside its own await, which its check after the setup already refuses before any server starts; no_claim=the real timing of the readers' handling (a held close of the Study reader stands in for it)
test('a server that Antigravity setup started for a folder it did not run in is stopped again', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseHandling = window.holdNextReaderDisposal()
  window.beginFolderChange('/work/first-other-repository')
  // Act
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to look at the learner config',
  )
  // The setup's microtasks end first: it is now inside its start, which joins the handling of the first change.
  await window.settle()
  window.beginFolderChange('/work/second-other-repository')
  releaseHandling()
  const failure = await outcome
  // Assert
  assert.equal(failure, FOLDER_CHANGED_SENTENCE)
  assert.deepEqual(window.serverStarts, ['/work/second-other-repository'])
  assert.deepEqual(window.openServerFolders(), [])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner whose skill was removed by another Codebook window of Antigravity between this setup's placing and its saving (the cross-window lock ends before the window starts its server and saves): the setup says so, saved nothing, offers no reload and no paste, and says to run it again; fails_when=the window says ready for a skill that is gone, or its saved setup stays; no_claim=the receipt's own reading (the skill deployment tests); the receipt answer is a stand-in
test('a removal by another window while Antigravity setup is being saved ends it with its own sentence and no saved setup', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseSetUp = window.holdNextSetUp()
  const releaseSave = window.holdNextStateWrite()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to reach its await',
  )
  releaseSetUp()
  await waitUntil(
    () => window.waitingStateWrites() === 1,
    "the setup's save to wait for the storage",
  )
  // Act
  window.removeSkillElsewhere()
  releaseSave()
  const failure = await outcome
  // Assert
  assert.equal(failure, REMOVED_ELSEWHERE_SENTENCE)
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who confirmed the removal of the Antigravity setup and meets a refusal (an edited skill, a config that cannot be used): the window's saved setup is cleared all the same, so the next window load starts no agent server, and the refusal reaches the learner as the command's failure; fails_when=the saved setup stays after a refused removal; no_claim=the refusal's own sentence (the setup tests); the removal is a stand-in that rejects
test('Remove Antigravity Setup clears the saved setup and shows the refusal when the removal refuses', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
    removalFailure: new Error('THE SKILL WAS EDITED'),
  })
  await window.commands.get('codebook.setupAiChat')!()
  // Act
  const failure = await window.commands.get(
    'codebook.removeManagedAntigravitySetup',
  )!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, 'THE SKILL WAS EDITED')
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=the learner whose MCP config gained another server (another window or tool) while the paste notice stayed open: Copy Entry reads the file when it is pressed and copies the `codebook` member for it, never the whole file prepared for an empty config (pasting that would erase the other server), and an information message names what was copied and where it goes; fails_when=Copy Entry copies the text prepared at the first look, or says nothing about the change; no_claim=the config's other layouts and its refusals (their own tests); the notice's first look is a stand-in, the file and the record are real
test('Copy Entry copies the member for a file that gained a server after the notice, and says what it copied', async (context) => {
  // Arrange
  const learnerHome = await newLearnerHome(context)
  const configPath = antigravityMcpConfigPath(learnerHome)
  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, '')
  const window = await editorWindow(context, 'antigravity', {
    learnerHome,
    setUpAnswers: [
      {
        state: 'waiting',
        message: 'THE ENTRY TO PASTE',
        copyText: antigravityFileText(ENTRY_SPEC),
        configPath,
      },
    ],
    pressButtons: [
      async () => {
        // Another tool of the learner's adds a server while the notice stays open.
        await writeFile(
          configPath,
          JSON.stringify({
            mcpServers: { other: { command: 'other-server' } },
          }),
        )
        return 'Copy Entry'
      },
      undefined,
    ],
  })
  await writeAntigravityEntryRecord(window.storageRoot, ENTRY_SPEC, 'waiting')
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.clipboard.length === 1 && window.notices.length >= 2,
    'Copy Entry to reach the clipboard and the notice to come again',
  )
  // Assert
  assert.deepEqual(window.clipboard, [
    [
      '"codebook": {',
      '  "command": "/usr/local/bin/node",',
      '  "args": [',
      '    "/storage/launcher.cjs",',
      '    "/storage/agent",',
      '    "antigravity"',
      '  ]',
      '}',
    ].join('\n'),
  ])
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    {
      text: '~/.gemini/config/mcp_config.json changed since this notice, so Copy Entry copied the "codebook" member: add it inside mcpServers there, beside the servers the file holds now.',
      actions: [],
    },
    {
      text: 'Entry copied. To connect the Agent panel, add this member inside mcpServers in ~/.gemini/config/mcp_config.json, beside the servers the file holds now: "codebook": {"command":"/usr/local/bin/node","args":["/storage/launcher.cjs","/storage/agent","antigravity"]}. Copy Entry copies the member. Save the file, then choose Check Again.',
      actions: PASTE_BUTTONS,
    },
  ])
})

// Value: protects=the learner on a machine whose MCP config does not exist yet: Open MCP Config opens an untitled document bound to that path (the editor cannot open a missing file), so Save creates the file, and the notice stays with its three buttons including Check Again; fails_when=the open of a missing file fails and the notice loses its buttons; no_claim=that Save creates the file and its folders (native check); the editor's open is a stand-in that fails for a missing `file:` document as the editor does
test('Open MCP Config for a config that does not exist opens an untitled document and keeps the three buttons', async (context) => {
  // Arrange
  const learnerHome = await newLearnerHome(context)
  const configPath = antigravityMcpConfigPath(learnerHome)
  const window = await editorWindow(context, 'antigravity', {
    learnerHome,
    setUpAnswers: [{ ...WAITING, configPath }],
    pressButtons: ['Open MCP Config', undefined],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the notice and the notice again after the open',
  )
  // Assert
  assert.deepEqual(window.openedDocuments, [
    { scheme: 'untitled', fsPath: configPath },
  ])
  assert.deepEqual(
    window.notices.map(({ actions }) => actions),
    [PASTE_BUTTONS, PASTE_BUTTONS],
  )
})

// Value: protects=the normal case of Open MCP Config: a config that exists opens as the file itself, not as an untitled copy that Save would ask a name for; fails_when=an existing file is opened as an untitled document; no_claim=what the editor shows
test('Open MCP Config for a config that exists opens the file itself', async (context) => {
  // Arrange
  const learnerHome = await newLearnerHome(context)
  const configPath = antigravityMcpConfigPath(learnerHome)
  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, '')
  const window = await editorWindow(context, 'antigravity', {
    learnerHome,
    setUpAnswers: [{ ...WAITING, configPath }],
    pressButtons: ['Open MCP Config', undefined],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the notice and the notice again after the open',
  )
  // Assert
  assert.deepEqual(window.openedDocuments, [
    { scheme: 'file', fsPath: configPath },
  ])
})

// Value: protects=the private agent folder of every editor: a link at that folder would send the mode change and the bearer descriptor to wherever it leads, so the start refuses it with one sentence that names the folder and leaves the linked folder as it was; fails_when=the start follows the link, changes the target's mode or writes into it; no_claim=Windows junctions, and Windows itself (a link there needs a right the test runner may lack, and its folder modes are not POSIX modes); the server is a stand-in
test(
  'Start Agent Server refuses a link at the private agent folder and leaves the linked folder untouched',
  { skip: process.platform === 'win32' },
  async (context) => {
    // Arrange
    const window = await editorWindow(context, 'antigravity')
    const elsewhere = await mkdtemp(join(tmpdir(), 'codebook-linked-folder-'))
    context.after(() => removeTestFolder(elsewhere))
    await chmod(elsewhere, 0o755)
    const agentFolder = join(window.storageRoot, 'agent')
    await symlink(elsewhere, agentFolder)
    // Act
    const failure = await window.commands.get(
      'codebook.startAgentServer',
    )!().then(
      () => undefined,
      (error: Error) => error.message,
    )
    // Assert
    assert.equal(
      failure,
      `Agent folder is not a regular directory: ${agentFolder}. That path is a link, and Codebook writes through no link. Put the folder it points to in the link's place, or remove the link (Codebook then makes an empty folder there), then try again.`,
    )
    assert.equal((await stat(elsewhere)).mode & 0o777, 0o755)
    assert.deepEqual(await readdir(elsewhere), [])
    assert.deepEqual(window.serverStarts, [])
  },
)

/** What the command of a setup answers after its refusal when the saved setup it wrote could not be cleared again. */
const SAVED_SETUP_NOT_CLEARED_SENTENCE =
  "Codebook could not clear this window's saved Antigravity setup, so the next window load may start the agent server; run Codebook: Remove Antigravity Setup to clear it."

/** What Copy Entry says when the file holds edits the editor has not saved. */
const UNSAVED_EDITS_SENTENCE =
  'Copy Entry copied nothing because ~/.gemini/config/mcp_config.json has unsaved edits in the editor; save the file first, then press Copy Entry again.'

// Value: protects=the learner who presses Start Agent Server while Set Up AI Chat's own start is still going: the server that start brought up is the learner's too, so it stays running when the setup then ends with the folder sentence, and no saved setup stands; fails_when=the setup stops a server another start asked for; why_new=the test above has no start of its own beside the setup's, so a setup that stops every server it brought up passes it; no_claim=the real timing of the readers' handling (a held close of the Study reader stands in for it)
test('a server that Start Agent Server also asked for stays running when the Antigravity setup ends with the folder sentence', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseHandling = window.holdNextReaderDisposal()
  window.beginFolderChange('/work/first-other-repository')
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to look at the learner config',
  )
  // The setup's microtasks end first: it is now inside its start, which joins the handling of the first change.
  await window.settle()
  // Act
  const learnerStart = window.commands.get('codebook.startAgentServer')!()
  window.beginFolderChange('/work/second-other-repository')
  releaseHandling()
  const failure = await outcome
  await learnerStart
  // Assert
  assert.equal(failure, FOLDER_CHANGED_SENTENCE)
  assert.deepEqual(window.openServerFolders(), [
    '/work/second-other-repository',
  ])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner's Stop Agent Server that comes while the setup reads the skill's receipt for the last time: the stop is honored, so the command ends with the stop sentence, no ready sentence comes and the saved setup is cleared; fails_when=the setup checks stops only before that read, so it offers Reload Window after the stop and leaves the saved setup behind; why_new=the tests above stop the server while the setup waits or while its save is held, both before the receipt read; no_claim=the receipt's own reading (the skill deployment tests); the read is held by a stand-in
test('Stop Agent Server while Antigravity setup reads the skill receipt ends it with the stop sentence and no saved setup', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseRead = window.holdNextSkillReceiptRead()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.waitingSkillReceiptReads() === 1,
    "the setup's last read of the skill receipt to wait",
  )
  // Act
  await window.commands.get('codebook.stopAgentServer')!()
  releaseRead()
  const failure = await outcome
  // Assert
  assert.equal(failure, STOP_HONORED_SENTENCE)
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner whose editor storage cannot clear the saved setup of a setup that ended in a refusal: the command's sentence says the saved setup stays and that the next window load may start the agent server, and names the command that clears it, after the sentence of the refusal itself; fails_when=the failed clear is only logged, so the learner reads the stop sentence alone and believes nothing was saved; no_claim=the storage's real failures; the write is made to fail by a stand-in
test('a saved Antigravity setup that cannot be cleared is told after the refusal, with the command that clears it', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseSetUp = window.holdNextSetUp()
  const releaseSave = window.holdNextStateWrite()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to reach its await',
  )
  releaseSetUp()
  await waitUntil(
    () => window.waitingStateWrites() === 1,
    "the setup's save to wait for the storage",
  )
  // Act
  await window.commands.get('codebook.stopAgentServer')!()
  window.failNextStateWrite(new Error('THE STORAGE DID NOT ANSWER'))
  releaseSave()
  const failure = await outcome
  // Assert
  assert.equal(
    failure,
    `${STOP_HONORED_SENTENCE} ${SAVED_SETUP_NOT_CLEARED_SENTENCE}`,
  )
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who edited the MCP config in the editor and did not save: Copy Entry copies nothing (the text for the file on disk would not fit the text in the editor) and says to save first and press it again, and the notice comes back with its three buttons; fails_when=Copy Entry copies text for the saved file while the editor holds other edits; no_claim=what an untitled document reports (the empty-untitled test below); the open document is a stand-in
test('Copy Entry copies nothing while the MCP config has unsaved edits in the editor', async (context) => {
  // Arrange
  const learnerHome = await newLearnerHome(context)
  const configPath = antigravityMcpConfigPath(learnerHome)
  await mkdir(dirname(configPath), { recursive: true })
  await writeFile(configPath, '')
  const window = await editorWindow(context, 'antigravity', {
    learnerHome,
    textDocuments: [
      {
        isDirty: true,
        uri: { scheme: 'file', fsPath: configPath },
        getText: () => '{"mcpServers":{"other":{"command":"other-server"}}}',
      },
    ],
    setUpAnswers: [
      {
        state: 'waiting',
        message: 'THE ENTRY TO PASTE',
        copyText: antigravityFileText(ENTRY_SPEC),
        configPath,
      },
    ],
    pressButtons: ['Copy Entry', undefined],
  })
  await writeAntigravityEntryRecord(window.storageRoot, ENTRY_SPEC, 'waiting')
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 3,
    'the notice, the warning and the notice again',
  )
  // Assert
  assert.deepEqual(window.clipboard, [])
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: `warning: ${UNSAVED_EDITS_SENTENCE}`, actions: [] },
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
  ])
})

// Value: protects=the learner on a machine without an MCP config who pressed Open MCP Config and then Copy Entry: the untitled document the editor made holds nothing yet, so Copy Entry still copies the whole file to paste into it; fails_when=an empty untitled document counts as unsaved edits and Copy Entry refuses, which would make the missing-file route impossible; no_claim=what the editor reports for the untitled document's dirty flag (native check); the open document is a stand-in
test('Copy Entry still copies the whole file while the untitled MCP config holds nothing', async (context) => {
  // Arrange
  const learnerHome = await newLearnerHome(context)
  const configPath = antigravityMcpConfigPath(learnerHome)
  const window = await editorWindow(context, 'antigravity', {
    learnerHome,
    textDocuments: [
      {
        isDirty: true,
        uri: { scheme: 'untitled', fsPath: configPath },
        getText: () => '',
      },
    ],
    setUpAnswers: [
      {
        state: 'waiting',
        message: 'THE ENTRY TO PASTE',
        copyText: antigravityFileText(ENTRY_SPEC),
        configPath,
      },
    ],
    pressButtons: ['Copy Entry', undefined],
  })
  await writeAntigravityEntryRecord(window.storageRoot, ENTRY_SPEC, 'waiting')
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.clipboard.length === 1 && window.notices.length === 2,
    'Copy Entry to reach the clipboard and the notice to come again',
  )
  // Assert
  assert.deepEqual(window.clipboard, [
    [
      '{',
      '  "mcpServers": {',
      '    "codebook": {',
      '      "command": "/usr/local/bin/node",',
      '      "args": [',
      '        "/storage/launcher.cjs",',
      '        "/storage/agent",',
      '        "antigravity"',
      '      ]',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  ])
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: 'Entry copied. THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
  ])
})

/**
 * Runs Set Up AI Chat in a window and holds its save of the saved setup until `whileSaving` acted on the window, as a setup whose storage answers late meets another window's removal or a stop.
 * @param window - An Antigravity window from {@link editorWindow}.
 * @param whileSaving - What happens while the save waits for the storage.
 * @returns The message the command failed with, or `undefined` when it ended without failing.
 * @example const failure = await runSetUpWhileSaving(window, () => window.removeSkillElsewhere())
 */
async function runSetUpWhileSaving(
  window: Awaited<ReturnType<typeof editorWindow>>,
  whileSaving: () => void | Promise<void>,
): Promise<string | undefined> {
  const releaseSave = window.holdNextStateWrite()
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.waitingStateWrites() === 1,
    "the setup's save to wait for the storage",
  )
  await whileSaving()
  releaseSave()
  return outcome
}

// Value: protects=the learner told that nothing is ready after another window removed Codebook's Antigravity setup during this window's save: the agent server this setup alone started is stopped again, so no endpoint stays up for a bridge that is still configured; fails_when=the take-back clears only the saved setup and the setup's own server keeps listening; why_new=the removal test above asserts the sentence and the saved setup only; no_claim=the bridge's own discovery (its tests); the server is a stand-in
test('a server that Antigravity setup alone started is stopped again when another window removes the setup during its save', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  // Act
  const failure = await runSetUpWhileSaving(window, () =>
    window.removeSkillElsewhere(),
  )
  // Assert
  assert.equal(failure, REMOVED_ELSEWHERE_SENTENCE)
  assert.deepEqual(window.openServerFolders(), [])
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=a chat of a window whose setup failed and was taken back being told at once that AI chat is not set up there; fails_when=the window leaves its mark only when the server stops, while the setup that failed is still saved, so the bridge waits 15 seconds and answers nothing; no_claim=the bridge's answer (claudeMcpBridgeIdleWindow.test.ts)
test('a window whose failed Antigravity setup is taken back says again that AI chat is not set up there', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const agentFolder = join(window.storageRoot, 'agent')
  let releaseClear = (): void => undefined
  // Act
  const setUp = runSetUpWhileSaving(window, () => {
    window.removeSkillElsewhere()
    releaseClear = window.holdNextStateWrite()
  })
  await waitUntil(
    () => window.waitingStateWrites() === 2,
    'the clear of the saved setup, after the server stopped',
  )
  // What the stop itself says about the window is out by then.
  await delay(100)
  releaseClear()
  await setUp
  // Assert
  await waitUntil(
    async () =>
      (await readdir(agentFolder)).includes(`${process.pid}.idle.json`),
    'the mark of the window without a setup',
  )
})

// Value: protects=the learner whose editor storage refuses the setup's save: the command ends with the storage's failure and the agent server this setup alone started is stopped again, since nothing was saved for it; fails_when=the failed save leaves the setup's own server running; no_claim=the storage's real failures (a stand-in rejects the write)
test('a server that Antigravity setup alone started is stopped again when its save fails', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  window.failNextStateWrite(new Error('THE STORAGE DID NOT ANSWER'))
  // Act
  const failure = await window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, 'THE STORAGE DID NOT ANSWER')
  assert.deepEqual(window.openServerFolders(), [])
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=the learner's own agent server, started before Set Up AI Chat: a setup that then ends because another window removed the setup leaves that server running, as the setup did not start it; fails_when=the take-back stops every server that runs when the setup fails; why_new=pairs the two tests above, so a take-back that always stops is caught; no_claim=the stand-in server's own behavior
test('a server that ran before Antigravity setup stays running when another window removes the setup during its save', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  await window.commands.get('codebook.startAgentServer')!()
  // Act
  const failure = await runSetUpWhileSaving(window, () =>
    window.removeSkillElsewhere(),
  )
  // Assert
  assert.equal(failure, REMOVED_ELSEWHERE_SENTENCE)
  assert.deepEqual(window.openServerFolders(), [window.directory])
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=the learner's Start Agent Server that already waits for the handling of a folder change when Set Up AI Chat begins its own start: the start the setup joins is the learner's, so the server stays running when the setup ends with the folder sentence; fails_when=the setup takes the shared server for its own because the learner's start was counted before the setup looked; why_new=the Start Agent Server test above runs the learner's start after the setup's, which the count of starts already catches; no_claim=the real timing of the readers' handling (a held close of the Study reader stands in for it)
test('a server that Start Agent Server asked for before the Antigravity setup started stays running when the setup ends with the folder sentence', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
  })
  const releaseHandling = window.holdNextReaderDisposal()
  window.beginFolderChange('/work/first-other-repository')
  const learnerStart = window.commands.get('codebook.startAgentServer')!()
  // Act
  const outcome = window.commands.get('codebook.setupAiChat')!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('set up'),
    'the setup to look at the learner config',
  )
  // The setup's microtasks end first: it is now inside its start, which waits beside the learner's.
  await window.settle()
  window.beginFolderChange('/work/second-other-repository')
  releaseHandling()
  const failure = await outcome
  await learnerStart
  // Assert
  assert.equal(failure, FOLDER_CHANGED_SENTENCE)
  assert.deepEqual(window.openServerFolders(), [
    '/work/second-other-repository',
  ])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who presses Check Again on the paste notice and then runs Stop Agent Server while that check runs: the first look already saved the setup, so the stop clears it (else the next window load starts the stopped server again), and the check ends with the stop sentence; fails_when=the stop ends the check before any take-back and the earlier saved setup stays; no_claim=the real setup (a stand-in answers waiting, then ready)
test('Stop Agent Server during Check Again clears the setup the first look saved and ends with the stop sentence', async (context) => {
  // Arrange
  let releaseCheck = (): void => {}
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, READY],
    pressButtons: [
      async () => {
        releaseCheck = window.holdNextSetUp()
        return 'Check Again'
      },
    ],
  })
  await window.commands.get('codebook.setupAiChat')!()
  const savedAfterFirstLook = window.savedSetup()
  await waitUntil(
    () => window.antigravityCalls.length === 3,
    'Check Again to run the setup a second time',
  )
  // Act
  await window.commands.get('codebook.stopAgentServer')!()
  releaseCheck()
  await waitUntil(
    () => window.notices.length === 2,
    'the warning of the stopped check',
  )
  // Assert
  assert.deepEqual(savedAfterFirstLook, { workspace: window.directory })
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.openServerFolders(), [])
  assert.deepEqual(window.notices[1], {
    text: `warning: Codebook could not finish the Antigravity entry step: ${STOP_HONORED_SENTENCE}`,
    actions: [],
  })
})

/** What Check Again answers when its paste notice no longer belongs to this window's setup. */
const OUTDATED_NOTICE_SENTENCE =
  'This notice belongs to the folder it was shown for, and this window changed its folder or removed that setup since, so Check Again checked nothing; run Codebook: Set Up AI Chat in the window of the repository you want to set up.'

// Value: protects=the learner who leaves a paste notice open, opens another folder in the same window and then presses that notice's Check Again: the notice belongs to the folder it was shown for, so the press runs no setup, saves no setup for the folder now open and says in one sentence where to run the setup instead; fails_when=the press runs the setup for the folder now open and saves that folder's setup from the first folder's notice; no_claim=the real setup (a stand-in answers waiting, then ready) and the editor's folder event (sent by the test)
test('a Check Again pressed after a folder change runs no setup and saves none for the folder now open', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, READY],
    pressButtons: [
      async () => {
        await window.changeFolder('/work/other-repository')
        return 'Check Again'
      },
    ],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the paste notice and the answer of its Check Again',
  )
  await window.settle()
  // Assert
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up'])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: `warning: ${OUTDATED_NOTICE_SENTENCE}`, actions: [] },
  ])
})

// Value: protects=the learner who removes the Antigravity setup while a paste notice stays open and then presses that notice's Check Again: the notice belongs to the setup that was removed, so the press runs no setup and saves none (which would bring the removed setup back for the next window load) and says in one sentence where to run Set Up AI Chat instead; fails_when=Check Again runs the setup again after the removal and saves it; no_claim=what the removal does to the files (the setup tests; a stand-in answers here)
test('a Check Again pressed after Remove Antigravity Setup runs no setup and leaves the setup removed', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, READY],
    removalAnswer: REMOVAL_ACTION,
    pressButtons: [
      async () => {
        await window.commands.get('codebook.removeManagedAntigravitySetup')!()
        return 'Check Again'
      },
    ],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 3,
    'the paste notice, the removal result and the answer of the Check Again',
  )
  await window.settle()
  // Assert
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'remove'])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    { text: 'THE REMOVAL MESSAGE', actions: [] },
    { text: `warning: ${OUTDATED_NOTICE_SENTENCE}`, actions: [] },
  ])
})

/** What Set Up AI Chat answers once a write of the window's saved setup outlasted its budget. */
const SAVE_PENDING_SENTENCE =
  "The editor's storage has not answered Codebook's write of this window's saved Antigravity setup for 10 seconds and the write goes on, so wait until Codebook's Output shows the line \"Codebook's Antigravity setup ended\" (until then Codebook: Set Up AI Chat refuses in this window), then run Codebook: Set Up AI Chat again, or reload the window."

/** What Remove Antigravity Setup adds after its result once its clear of the window's saved setup outlasted its budget. */
const CLEAR_PENDING_SENTENCE =
  "The editor's storage has not answered Codebook's clear of this window's saved Antigravity setup for 10 seconds and the clear goes on, so wait, then run Codebook: Remove Antigravity Setup again."

/**
 * Words what a command of the window ended with, so a test can wait for it within a bound.
 * @param command - The command's run.
 * @returns `resolved`, or the message the command failed with.
 * @example await within(outcomeOf(window.commands.get('codebook.setupAiChat')!()), 5_000) // => 'resolved'
 */
function outcomeOf(command: Promise<unknown>): Promise<string> {
  return command.then(
    () => 'resolved',
    (error: Error) => error.message,
  )
}

// Value: protects=the learner whose editor storage never answers the save of the Antigravity setup: Set Up AI Chat answers once the save outlasted its budget with one sentence that names the pending save and what to do, a second Set Up AI Chat joins that answer, and Remove Antigravity Setup is held by neither: it removes, and answers with its result and the sentence of its own pending clear; once the storage answers, the setup's late save lands before the removal's clear, so the removal is never overwritten, and the late setup, which sees the removal confirmed meanwhile, takes itself back (its clear lands last and its server is stopped) and shows nothing; fails_when=the command waits for the save for ever (and the second command and the removal with it), the late save lands after the removal's clear, or a saved setup stands once every write landed; no_claim=the 10-second budget itself (a stand-in constant shortens it to 300 ms, while the sentences name the product's 10 seconds); the storage is a stand-in that holds the write
test("a save the storage never answers ends Set Up AI Chat and the removal within the budget, and lands before the removal's clear", async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
    savedSetupBudgetMs: 300,
  })
  const releaseSave = window.holdNextStateWrite()
  // Act
  const first = within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  await waitUntil(
    () => window.waitingStateWrites() === 1,
    "the setup's save to wait for the storage",
  )
  const second = within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  const setupAnswers = await Promise.all([first, second])
  const removalAnswer = await within(
    outcomeOf(window.commands.get('codebook.removeManagedAntigravitySetup')!()),
    5_000,
  )
  const writesWhileHeld = window.savedSetupWrites()
  releaseSave()
  await waitUntil(
    () => window.outputLines.length >= 2,
    "the removal's clear and the late setup's take-back to reach the Output",
  )
  await window.settle()
  // Assert
  assert.deepEqual(setupAnswers, [SAVE_PENDING_SENTENCE, SAVE_PENDING_SENTENCE])
  assert.equal(removalAnswer, 'resolved')
  assert.deepEqual(writesWhileHeld, [])
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    undefined,
    undefined,
  ])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.openServerFolders(), [])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'remove'])
  assert.deepEqual(window.notices, [
    { text: `THE REMOVAL MESSAGE ${CLEAR_PENDING_SENTENCE}`, actions: [] },
  ])
})

/** What Set Up AI Chat answers at once while the run of an earlier setup of the window, whose command answered at a lapse of its save, still waits on the editor's storage. */
const EARLIER_SETUP_PENDING_SENTENCE =
  "An earlier Antigravity setup of this window is still waiting on the editor's storage, so Codebook started no new setup. Wait until Codebook's Output shows the line \"Codebook's Antigravity setup ended\", then run Codebook: Set Up AI Chat again, or reload the window."

// Value: protects=the learner whose Antigravity setup answered at a lapse of its save and who then runs Stop Agent Server and Set Up AI Chat again in the same folder: that second setup refuses at once, while the first save is still held, with one sentence that says to wait for the earlier setup's line in the Output and run the setup again; once the storage answered and the first run took itself back, a third Set Up AI Chat says ready and its save still stands after every queued write landed, so the next window load starts the agent server; fails_when=the second setup runs, its save queues behind the first one, and the first run's late take-back clears the saved setup of the same folder after that save, so the window said ready and the next load starts no agent server (Issue 415, Defect 2); no_claim=two windows on one workspace (the guard is window-local) or the 10-second budget itself (a stand-in constant shortens it to 300 ms); the Output is a stand-in channel that keeps the window's plain lines, where the earlier setup's late end line (its stop sentence) is read; the storage is a stand-in that holds the write, and the server and the setup are stand-ins
test('a Set Up AI Chat while an earlier Antigravity setup still waits on storage refuses, so that setup never erases a later save', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY, READY, READY],
    savedSetupBudgetMs: 300,
  })
  const releaseFirstSave = window.holdNextStateWrite()
  const firstAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  await window.commands.get('codebook.stopAgentServer')!()
  // Act
  const secondAnswers: string[] = []
  void outcomeOf(window.commands.get('codebook.setupAiChat')!()).then(
    (answer) => secondAnswers.push(answer),
  )
  await waitUntil(
    () => secondAnswers.length === 1,
    'the second Set Up AI Chat to answer',
  )
  const writesWhileHeld = window.savedSetupWrites()
  // Assert
  assert.equal(firstAnswer, SAVE_PENDING_SENTENCE)
  assert.deepEqual(secondAnswers, [EARLIER_SETUP_PENDING_SENTENCE])
  assert.deepEqual(writesWhileHeld, [])
  // Act
  releaseFirstSave()
  await waitUntil(
    () => window.savedSetupWrites().length === 2,
    "the first setup's late save and its take-back's clear to land",
  )
  await window.settle()
  const thirdAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  await window.settle()
  // Assert
  assert.equal(thirdAnswer, 'resolved')
  assert.deepEqual(window.outputLines, [
    `Codebook's Antigravity setup ended after the editor's storage answered: ${STOP_HONORED_SENTENCE}`,
  ])
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    undefined,
    { workspace: window.directory },
  ])
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
  assert.deepEqual(window.notices, [
    {
      text: 'Codebook placed its skill in ~/.gemini/config/skills/codebook and found its codebook entry in ~/.gemini/config/mcp_config.json. Antigravity loads a new MCP server only when a window loads, so reload this window, then open the Agent panel and type /codebook with your question.',
      actions: ['Reload Window'],
    },
  ])
})

// Value: protects=the learner who removes the Antigravity setup after Stop Agent Server while an earlier setup of the window, whose command answered at a lapse of its save, still waits on the editor's storage: the refusal that guards a second setup does not hold the removal, which removes and answers while the save is still held, with its result and the sentence of its own pending clear; once the storage answered, the late save, the removal's clear and the earlier setup's take-back land in that order and no saved setup remains, so the next window load starts no agent server; fails_when=the removal is refused or waits for the earlier setup's run, or a saved setup stands once every queued write landed; no_claim=the 10-second budget itself (a stand-in constant shortens it to 300 ms) or the removal's own result (a stand-in answers); the storage is a stand-in that holds the write, and the server and the setup are stand-ins
test('Remove Antigravity Setup still runs while an earlier Antigravity setup waits on storage, and no saved setup remains', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
    savedSetupBudgetMs: 300,
  })
  const releaseSave = window.holdNextStateWrite()
  const setupAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  await window.commands.get('codebook.stopAgentServer')!()
  // Act
  const removalAnswer = await within(
    outcomeOf(window.commands.get('codebook.removeManagedAntigravitySetup')!()),
    5_000,
  )
  const writesWhileHeld = window.savedSetupWrites()
  releaseSave()
  await waitUntil(
    () => window.savedSetupWrites().length === 3,
    "the late save, the removal's clear and the take-back's clear to land",
  )
  await window.settle()
  // Assert
  assert.equal(setupAnswer, SAVE_PENDING_SENTENCE)
  assert.equal(removalAnswer, 'resolved')
  assert.deepEqual(writesWhileHeld, [])
  assert.deepEqual(window.notices, [
    { text: `THE REMOVAL MESSAGE ${CLEAR_PENDING_SENTENCE}`, actions: [] },
  ])
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    undefined,
    undefined,
  ])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'remove'])
})

// Value: protects=the learner who leaves a paste notice open, runs Set Up AI Chat again while the editor's storage holds that setup's save (the command answers with the save-pending sentence) and then presses the old notice's Check Again: Check Again is refused at once as Set Up AI Chat is, with one warning that carries the earlier-setup sentence, runs no third setup, and lands no saved setup while the save is held; once the storage answered, the late run's one save lands; fails_when=Check Again reaches the setup run (a third `set up`, or a save that queues behind the held write and is cleared by the earlier run's late take-back) or ends with no warning; why_new=the tests above press no Check Again during the pending run, so a change that routes Check Again to the setup run directly keeps them green (Issue 415, Defect 2, caller Check Again); no_claim=the 10-second budget itself (a stand-in constant shortens it to 300 ms) and the real setup (a stand-in answers waiting, then ready); the storage is a stand-in that holds the write
test('a Check Again pressed while an earlier Antigravity setup waits on storage shows one warning and runs no setup', async (context) => {
  // Arrange
  let releaseSave = (): void => {}
  let secondAnswer = ''
  let writesBeforeHold: unknown[] = []
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [WAITING, READY],
    savedSetupBudgetMs: 300,
    pressButtons: [
      async () => {
        writesBeforeHold = window.savedSetupWrites()
        releaseSave = window.holdNextStateWrite()
        secondAnswer = await within(
          outcomeOf(window.commands.get('codebook.setupAiChat')!()),
          5_000,
        )
        return 'Check Again'
      },
    ],
  })
  // Act
  await window.commands.get('codebook.setupAiChat')!()
  await waitUntil(
    () => window.notices.length === 2,
    'the paste notice and the warning of the refused Check Again',
  )
  await window.settle()
  const writesWhileHeld = window.savedSetupWrites()
  const callsWhileHeld = [...window.antigravityCalls]
  releaseSave()
  await waitUntil(
    () => window.outputLines.length >= 1,
    "the earlier setup's late end to reach the Output",
  )
  // Assert
  assert.equal(secondAnswer, SAVE_PENDING_SENTENCE)
  assert.deepEqual(window.notices, [
    { text: 'THE ENTRY TO PASTE', actions: PASTE_BUTTONS },
    {
      text: `warning: Codebook could not finish the Antigravity entry step: ${EARLIER_SETUP_PENDING_SENTENCE}`,
      actions: [],
    },
  ])
  assert.deepEqual(writesBeforeHold, [{ workspace: window.directory }])
  assert.deepEqual(writesWhileHeld, writesBeforeHold)
  assert.deepEqual(callsWhileHeld, ['refresh', 'set up', 'set up'])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    { workspace: window.directory },
  ])
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
})

// Value: protects=the learner whose Antigravity setup answered at a lapse of its save and whose editor storage then answered with no Stop Agent Server in between: the late run ends ready on its own, Codebook's Output says so, and the refusal that guarded the window lifts, so the next Set Up AI Chat runs and says ready and its save stands; fails_when=the refusal lifts only when the late run fails (a run that resolved ready keeps Set Up AI Chat refused until the window reloads), or the new setup's save does not stand; why_new=the guard test above ends its earlier run with a stop, which rejects it, so a guard lifted on rejection only passes it (Issue 415, Defect 2, the common case); no_claim=the 10-second budget itself (a stand-in constant shortens it to 300 ms) and the real setup (a stand-in answers); the storage is a stand-in that holds the write
test('Set Up AI Chat runs again once an earlier Antigravity setup that waited on storage ended ready, and its save stands', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY, READY],
    savedSetupBudgetMs: 300,
  })
  const releaseFirstSave = window.holdNextStateWrite()
  const firstAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  // Act
  releaseFirstSave()
  await waitUntil(
    () => window.outputLines.length >= 1,
    "the earlier setup's late end to reach the Output",
  )
  const secondAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  await window.settle()
  // Assert
  assert.equal(firstAnswer, SAVE_PENDING_SENTENCE)
  assert.deepEqual(window.outputLines, [
    "Codebook's Antigravity setup ended now that the editor's storage answered; run Codebook: Set Up AI Chat again to see where it stands.",
  ])
  assert.equal(secondAnswer, 'resolved')
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    { workspace: window.directory },
  ])
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
  assert.deepEqual(window.notices, [
    {
      text: 'Codebook placed its skill in ~/.gemini/config/skills/codebook and found its codebook entry in ~/.gemini/config/mcp_config.json. Antigravity loads a new MCP server only when a window loads, so reload this window, then open the Agent panel and type /codebook with your question.',
      actions: ['Reload Window'],
    },
  ])
})

// Value: protects=the learner who confirms Remove Antigravity Setup in this window while that window's earlier setup, whose command answered at a lapse of its save, still waits on the editor's storage (no Stop Agent Server): once the storage answered, the setup's run ends and the line it writes to the Output says that the learner confirmed the removal in this window, with no word of another window and no invitation to run the setup again; the saved setup is cleared and the server the setup alone started is stopped; fails_when=the line blames another window's removal or asks the learner to set up again what the learner just removed; why_new=the removal test above stops the agent server first, so its run ends with the stop sentence and never reaches the sentence of a skill that is gone; no_claim=the 10-second budget itself (a stand-in constant shortens it to 300 ms), the removal's own result (a stand-in answers) and the skill's receipt (a stand-in turns it off as the real removal does); the storage is a stand-in that holds the write
test("the Output line of an Antigravity setup that this window's own removal ended does not blame another window", async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
    isSkillRemovedByRemoval: true,
    savedSetupBudgetMs: 300,
  })
  const releaseSave = window.holdNextStateWrite()
  const setupAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  const removalAnswer = await within(
    outcomeOf(window.commands.get('codebook.removeManagedAntigravitySetup')!()),
    5_000,
  )
  // Act
  releaseSave()
  await waitUntil(
    () => window.outputLines.length >= 2,
    "the removal's clear and the setup's late end to reach the Output",
  )
  await window.settle()
  // Assert
  assert.equal(setupAnswer, SAVE_PENDING_SENTENCE)
  assert.equal(removalAnswer, 'resolved')
  assert.deepEqual(window.outputLines, [
    "Codebook's clear of the saved Antigravity setup ended now that the editor's storage answered; run Codebook: Remove Antigravity Setup again to see where it stands.",
    `Codebook's Antigravity setup ended after the editor's storage answered: ${REMOVAL_CONFIRMED_HERE_SENTENCE}`,
  ])
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    undefined,
    undefined,
  ])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.openServerFolders(), [])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'remove'])
})

// Value: protects=the learner who confirms Remove Antigravity Setup in this window while that window's earlier setup, whose command answered at a lapse of its save, still waits on the editor's storage, when the save lands before the removal took the skill's receipt (the receipt still says installed when the setup reads it): the setup's run still ends on the confirmed removal, so its Output line says that the learner confirmed the removal here and the agent server it alone started is stopped before the removal goes on, and once the removal ran no saved setup remains; fails_when=the run decides by the receipt alone, takes the success path ("ended now that the editor's storage answered") and leaves its server running after the removal cleared the saved setup (Cycle 0164 pass 1, Codex outside voice finding 6 and structured review P1); why_new=the test above lets the removal take the receipt before the save lands, so a run that honors the removal only through a skill that is gone passes it; no_claim=the 10-second budget itself (a stand-in constant shortens it to 300 ms), the removal's own result (a stand-in answers) and the skill's receipt (a stand-in that the held removal turns off only once released); the storage is a stand-in that holds the write
test('a removal confirmed here ends an earlier Antigravity setup that waited on storage and stops its server, also when the save lands before the removal takes the skill', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
    isSkillRemovedByRemoval: true,
    savedSetupBudgetMs: 300,
  })
  const releaseSave = window.holdNextStateWrite()
  const setupAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  const releaseRemoval = window.holdNextRemoval()
  const removal = within(
    outcomeOf(window.commands.get('codebook.removeManagedAntigravitySetup')!()),
    5_000,
  )
  await waitUntil(
    () => window.antigravityCalls.includes('remove'),
    'the confirmed removal to reach its hold before the skill receipt',
  )
  // Act
  releaseSave()
  await waitUntil(
    () => window.outputLines.length >= 1,
    "the earlier setup's late end to reach the Output",
  )
  const linesBeforeRemovalRan = [...window.outputLines]
  const serversBeforeRemovalRan = window.openServerFolders()
  releaseRemoval()
  // The removal answers once its own clear landed, within the budget: nothing holds the storage any more.
  const removalAnswer = await removal
  // Assert
  assert.equal(setupAnswer, SAVE_PENDING_SENTENCE)
  assert.deepEqual(linesBeforeRemovalRan, [
    `Codebook's Antigravity setup ended after the editor's storage answered: ${REMOVAL_CONFIRMED_HERE_SENTENCE}`,
  ])
  assert.deepEqual(serversBeforeRemovalRan, [])
  assert.equal(removalAnswer, 'resolved')
  assert.deepEqual(window.savedSetupWrites(), [
    { workspace: window.directory },
    undefined,
    undefined,
  ])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.openServerFolders(), [])
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'remove'])
})

// Value: protects=the learner who reloads an Antigravity window after a removal took the skill while its clear of the saved setup still waited behind a save the editor's storage did not answer (the reload drops that queue, so the saved setup outlives the removal): the window that loads starts no agent server for the removed setup, clears that saved setup and says so in one Output line that names the way back; fails_when=the window starts the agent server from the saved setup without reading the skill's receipt (Cycle 0164 pass 1, Codex outside voice finding 7), keeps the saved setup, or stays silent; no_claim=the receipt's own reading (the skill deployment tests; a stand-in says removed here) and that the Agent panel's bridge then finds no server (native check); the storage and the server are stand-ins
test('a window that loads with a saved Antigravity setup whose skill was removed starts no agent server and clears that setup', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  // Act
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
    isSkillRemovedBeforeLoad: true,
  })
  await window.whenReconnected()
  // Assert
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.savedSetupWrites(), [undefined])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.outputLines, [
    "Codebook's Antigravity setup was removed (its skill is no longer installed), so this window started no agent server for the setup it had saved and clears that saved setup. Run Codebook: Set Up AI Chat to set up Antigravity again.",
  ])
  assert.deepEqual(window.notices, [])
})

/**
 * Loads an Antigravity window whose earlier load saved its setup for the repository it opens, with the reconnect's read of the skill's receipt held; lets `duringRead` act on the window while that read waits, then lets the read answer what it found (installed) and waits for the reconnect to end.
 * @param context - The test, which closes the window and removes its folders afterwards.
 * @param duringRead - What the learner does while the reconnect waits on the receipt: a stop, a folder change, a removal.
 * @param options - More options of {@link editorWindow}, such as the removal's answer.
 * @returns The window, once its reconnect started the agent server or decided not to.
 * @example const window = await reconnectAfterReceiptReadWhile(context, (loading) => loading.commands.get('codebook.stopAgentServer')!())
 */
async function reconnectAfterReceiptReadWhile(
  context: { after: (callback: () => Promise<void>) => void },
  duringRead: (
    loading: Awaited<ReturnType<typeof editorWindow>>,
  ) => Promise<unknown>,
  options: Parameters<typeof editorWindow>[2] = {},
): Promise<Awaited<ReturnType<typeof editorWindow>>> {
  const repository = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    ...options,
    folder: repository,
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
    isLoadReceiptReadHeld: true,
  })
  await waitUntil(
    () => window.waitingSkillReceiptReads() === 1,
    "the reconnect's read of the skill receipt at load to wait",
  )
  await duringRead(window)
  window.releaseLoadReceiptRead()
  await window.whenReconnected()
  return window
}

// Value: protects=the learner who runs Codebook: Stop Agent Server while an Antigravity window that loads with its saved setup still reads the skill's receipt: once the read answers installed, the reconnect sees the stop asked for meanwhile, as Devin Desktop's reconnect does, and starts no agent server, so the learner's stop is not undone; the saved setup stays for the next window load; fails_when=the reconnect checks nothing after its wait and starts the agent server the learner just stopped (Cycle 0164 pass 2, Codex outside voice finding 3, structured review P1, specialist finding 1); no_claim=the receipt's own reading (a stand-in answers installed, held until the test releases it) and that the Agent panel's bridge then finds no server (native check); the storage and the server are stand-ins
test('Stop Agent Server while a window loading its saved Antigravity setup reads the skill receipt keeps the agent server stopped', async (context) => {
  // Arrange / Act
  const window = await reconnectAfterReceiptReadWhile(context, (loading) =>
    loading.commands.get('codebook.stopAgentServer')!(),
  )
  await window.settle()
  // Assert
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who opens another folder in an Antigravity window while it loads with the saved setup of its first folder and still reads the skill's receipt: once the read answers installed, the reconnect sees that the saved setup no longer names the folder now open and starts no agent server, for neither folder; fails_when=the reconnect checks nothing after its wait and starts an agent server for the folder now open, which never ran the setup (Cycle 0164 pass 2, Codex outside voice finding 3, structured review P1, specialist finding 1); no_claim=the receipt's own reading (a stand-in answers installed, held until the test releases it); the folder change is the editor's event fired by the test, and the readers, the storage and the server are stand-ins
test('a folder change while a window loading its saved Antigravity setup reads the skill receipt starts no agent server', async (context) => {
  // Arrange / Act
  const window = await reconnectAfterReceiptReadWhile(context, (loading) =>
    loading.changeFolder('/work/other-repository'),
  )
  await window.settle()
  // Assert
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner who confirms Codebook: Remove Antigravity Setup while an Antigravity window that loads with its saved setup still reads the skill's receipt, with the read finding the skill still installed and the removal's clear of the saved setup still waiting on the editor's storage when the read answers: the reconnect sees the removal confirmed meanwhile and starts no agent server, and once the storage answered no saved setup remains; fails_when=the reconnect decides by the receipt and the saved setup alone, both of which still read as set, and starts the agent server of the setup the learner just removed (Cycle 0164 pass 2, Codex outside voice finding 3, structured review P1, specialist finding 1); no_claim=the removal's own result (a stand-in answers and takes the skill's receipt, after the held read found it installed) and the 10-second budget (the clear is released well within it); the storage and the server are stand-ins
test('a removal confirmed while a window loading its saved Antigravity setup reads the skill receipt starts no agent server', async (context) => {
  // Arrange
  let releaseRemovalClear = (): void => {}
  let removal: Promise<string> = Promise.resolve('not run')
  // Act
  const window = await reconnectAfterReceiptReadWhile(
    context,
    async (loading) => {
      releaseRemovalClear = loading.holdNextStateWrite()
      removal = outcomeOf(
        loading.commands.get('codebook.removeManagedAntigravitySetup')!(),
      )
      await waitUntil(
        () => loading.waitingStateWrites() === 1,
        "the removal's clear of the saved setup to wait on the storage",
      )
    },
    { removalAnswer: REMOVAL_ACTION, isSkillRemovedByRemoval: true },
  )
  const startsWhileClearWaits = [...window.serverStarts]
  const savedSetupWhileClearWaits = window.savedSetup()
  releaseRemovalClear()
  const removalAnswer = await within(removal, 5_000)
  // Assert
  assert.deepEqual(savedSetupWhileClearWaits, { workspace: window.directory })
  assert.deepEqual(startsWhileClearWaits, [])
  assert.equal(removalAnswer, 'resolved')
  assert.deepEqual(window.serverStarts, [])
  assert.equal(window.savedSetup(), undefined)
})

// Value: protects=the learner who runs Set Up AI Chat in an Antigravity window while that window, loading with a saved setup whose skill a removal took, has read the receipt (removed) and not yet cleared that setup: the new setup saves first, so the clear at load, which counts the saves of this window's setups across its look, keeps that save and writes no Output line that it cleared a setup, and the next window load starts the agent server; fails_when=the clear at load trusts its first look and erases the save of the setup that said ready after it (Cycle 0164 pass 2, specialist finding 2 and Codex structured review P2: this branch had no test), or the Output says the saved setup was cleared when it was kept (Cycle 0164 pass 3, specialist, Codex outside voice finding 6, structured review P2); no_claim=the receipt's own reading (a stand-in: the held read at load answers removed as it found it, and the stand-in setup writes it installed again); the storage, the server and the setup are stand-ins
test('a setup run while a window loading a removed Antigravity setup reads the skill receipt keeps its save', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
    setUpAnswers: [READY],
    isSkillRemovedBeforeLoad: true,
    isLoadReceiptReadHeld: true,
    isSkillPlacedBySetUp: true,
  })
  await waitUntil(
    () => window.waitingSkillReceiptReads() === 1,
    "the reconnect's read of the skill receipt at load to wait",
  )
  await window.commands.get('codebook.setupAiChat')!()
  const writesAfterSetup = window.savedSetupWrites()
  // Act
  window.releaseLoadReceiptRead()
  await window.whenReconnected()
  await window.settle()
  // Assert
  assert.deepEqual(writesAfterSetup, [{ workspace: repository }])
  assert.deepEqual(window.savedSetupWrites(), [{ workspace: repository }])
  assert.deepEqual(window.savedSetup(), { workspace: repository })
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up'])
  assert.deepEqual(window.outputLines, [])
})

// Value: protects=the learner who removed the Antigravity setup in a window whose clear of the saved setup a reload dropped, while another window places the skill again: the window that loads with that removed setup still starts no agent server, clears that saved setup and says so in its one Output line, because no setup of this window saved since its look at the receipt, so the next window load starts nothing for the setup the learner removed; fails_when=the clear at load reads the shared receipt again in its turn, finds the skill another window placed and keeps the removed setup, which reconnects at the next window load (Cycle 0164 pass 3, Codex structured review P1); no_claim=the receipt's own reading (a stand-in: the held read at load answers removed as it found it, then the test turns it installed as another window's setup would) and the other window itself (no second window runs); the storage and the server are stand-ins
test("another window's setup that places the Antigravity skill again while a window loads its removed setup does not keep that setup", async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
    isSkillRemovedBeforeLoad: true,
    isLoadReceiptReadHeld: true,
  })
  await waitUntil(
    () => window.waitingSkillReceiptReads() === 1,
    "the reconnect's read of the skill receipt at load to wait",
  )
  window.placeSkillElsewhere()
  // Act
  window.releaseLoadReceiptRead()
  await window.whenReconnected()
  await window.settle()
  // Assert
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.savedSetupWrites(), [undefined])
  assert.equal(window.savedSetup(), undefined)
  assert.deepEqual(window.outputLines, [
    "Codebook's Antigravity setup was removed (its skill is no longer installed), so this window started no agent server for the setup it had saved and clears that saved setup. Run Codebook: Set Up AI Chat to set up Antigravity again.",
  ])
  assert.deepEqual(window.notices, [])
})

// Value: protects=the learner whose Antigravity window loads with a saved setup whose skill a removal took, while the editor's storage refuses the clear of that setup: the Output names the failure (and never says the setup was cleared), the window starts no agent server and shows no notice, and the saved setup stays stored, so the next window load reads the receipt again; fails_when=the Output says the saved setup was cleared before the clear ran and then that it could not be cleared (Cycle 0164 pass 3, specialist, Codex outside voice finding 6), the failed clear starts the agent server, or it turns into a warning (Cycle 0164 pass 3, adversarial review finding 5: this branch had no test); no_claim=the receipt's own reading (a stand-in answers removed) and how the editor's storage fails (a stand-in throws once); the server is a stand-in
test('a window loading a removed Antigravity setup whose storage refuses the clear writes the failure to the Output, starts no agent server and keeps the saved setup', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
    isSkillRemovedBeforeLoad: true,
    isLoadReceiptReadHeld: true,
  })
  await waitUntil(
    () => window.waitingSkillReceiptReads() === 1,
    "the reconnect's read of the skill receipt at load to wait",
  )
  window.failNextStateWrite(new Error('THE STORAGE REFUSED THE CLEAR'))
  // Act
  window.releaseLoadReceiptRead()
  await window.whenReconnected()
  await window.settle()
  // Assert
  assert.deepEqual(window.outputLines, [
    "Codebook could not clear this window's saved Antigravity setup: THE STORAGE REFUSED THE CLEAR",
  ])
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.notices, [])
  assert.deepEqual(window.savedSetupWrites(), [])
  assert.deepEqual(window.savedSetup(), { workspace: repository })
})

// Value: protects=the learner who adds a second folder to an Antigravity window while it loads with the saved setup of its first folder and still reads the skill's receipt, with the editor's storage refusing that folder change's clear of the saved setup: once the read answers installed, the reconnect sees the folder change that ended during its check and starts no agent server, although the saved setup still names the first folder, which stays the window's folder; fails_when=the reconnect only compares the saved setup with the folder open now, finds them equal after the folder change ended, and starts the agent server (Cycle 0164 pass 3, Codex structured review P1); no_claim=the receipt's own reading (a stand-in answers installed, held until the test releases it), the folder change's own notice of its failed clear (the folder change tests) and a real multi-root window (the test fires the editor's event with the first folder kept); the readers, the storage and the server are stand-ins
test('a second folder added while a window loading its saved Antigravity setup reads the skill receipt starts no agent server, also when the folder change could not clear the saved setup', async (context) => {
  // Arrange / Act
  const window = await reconnectAfterReceiptReadWhile(context, (loading) => {
    loading.failNextStateWrite(new Error('THE STORAGE REFUSED THE CLEAR'))
    // A second folder is added: the first folder stays the one the window serves.
    return loading.changeFolder(loading.directory)
  })
  await window.settle()
  // Assert
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.serverStarts, [])
})

// Value: protects=the learner whose Antigravity window loads with a saved setup while Codebook's receipt of the skill cannot be read: one warning with the step to run, no agent server and the saved setup kept; the refresh at load reads the same receipt and warns, so the reconnect adds no second warning of the same failure, while a receipt that only the reconnect could not read still gets the reconnect's own warning; fails_when=the learner reads two warnings of one failure, the reconnect starts the agent server without the receipt, or a failure the refresh did not meet goes unsaid (Cycle 0164 pass 2, specialist finding 2 and Codex structured review P2: this branch had no test); no_claim=the receipt's own refusal sentence (a stand-in throws it) and that the real refresh fails on the same receipt (the stand-in refresh is told to throw the same failure, as the real refresh throws the receipt's failure when its other pieces passed); the storage and the server are stand-ins
test('a skill receipt that cannot be read when an Antigravity window loads its saved setup is one warning and starts no agent server', async (context) => {
  // Arrange
  const receiptFailure = new Error('THE RECEIPT CANNOT BE READ')
  const refreshedRepository = await newRepository(context)
  const reconnectedRepository = await newRepository(context)
  // Act
  const refreshAlsoFails = await editorWindow(context, 'antigravity', {
    folder: refreshedRepository,
    initialState: {
      'codebook.aiChatSetup': { workspace: refreshedRepository },
    },
    skillReceiptFailure: receiptFailure,
    refreshFailure: receiptFailure,
  })
  const onlyReconnectFails = await editorWindow(context, 'antigravity', {
    folder: reconnectedRepository,
    initialState: {
      'codebook.aiChatSetup': { workspace: reconnectedRepository },
    },
    skillReceiptFailure: receiptFailure,
  })
  await Promise.all([
    refreshAlsoFails.whenReconnected(),
    onlyReconnectFails.whenReconnected(),
  ])
  await Promise.all([refreshAlsoFails.settle(), onlyReconnectFails.settle()])
  // Assert
  assert.deepEqual(refreshAlsoFails.notices, [
    {
      text: 'warning: Codebook could not refresh its Antigravity setup: THE RECEIPT CANNOT BE READ. Run Codebook: Set Up AI Chat again.',
      actions: [],
    },
  ])
  assert.deepEqual(onlyReconnectFails.notices, [
    {
      text: 'warning: Codebook AI chat did not reconnect: THE RECEIPT CANNOT BE READ. Run Codebook: Set Up AI Chat.',
      actions: [],
    },
  ])
  assert.deepEqual(refreshAlsoFails.serverStarts, [])
  assert.deepEqual(onlyReconnectFails.serverStarts, [])
  assert.deepEqual(refreshAlsoFails.savedSetupWrites(), [])
  assert.deepEqual(onlyReconnectFails.savedSetupWrites(), [])
})

// Value: protects=the learner whose Antigravity window loads with a saved setup while the refresh at load fails for one cause (the launcher) and Codebook's receipt of the skill cannot be read for another: two warnings, each naming its own cause and the step to run, no agent server and the saved setup kept; fails_when=the reconnect stays silent because the refresh warned of anything, so the unreadable receipt goes unsaid (Cycle 0164 pass 3, Codex outside voice finding 5, structured review P2, adversarial review finding 1); no_claim=the receipt's and the launcher's own refusal sentences (stand-ins throw them) and a real refresh that reads the receipt (the stand-in refresh throws its own failure); the storage and the server are stand-ins
test('a failed launcher refresh and an unreadable skill receipt when an Antigravity window loads its saved setup are two warnings, each naming its cause', async (context) => {
  // Arrange
  const repository = await newRepository(context)
  // Act
  const window = await editorWindow(context, 'antigravity', {
    folder: repository,
    initialState: { 'codebook.aiChatSetup': { workspace: repository } },
    refreshFailure: new Error('THE LAUNCHER CANNOT BE REFRESHED'),
    skillReceiptFailure: new Error('THE RECEIPT CANNOT BE READ'),
  })
  await window.whenReconnected()
  await window.settle()
  // Assert
  assert.deepEqual(window.notices, [
    {
      text: 'warning: Codebook could not refresh its Antigravity setup: THE LAUNCHER CANNOT BE REFRESHED. Run Codebook: Set Up AI Chat again.',
      actions: [],
    },
    {
      text: 'warning: Codebook AI chat did not reconnect: THE RECEIPT CANNOT BE READ. Run Codebook: Set Up AI Chat.',
      actions: [],
    },
  ])
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(window.savedSetupWrites(), [])
})

// Value: protects=the learner whose Antigravity setup answered at a lapse of its save and whose late run then failed with a value Codebook cannot put into words (a thrown value with no string form): the refusal that guards the window still lifts, the Output still shows the line the learner was told to wait for, and the next Set Up AI Chat runs and says ready; fails_when=wording the failure throws inside the run's late end, so the guard stays set (Set Up AI Chat refuses until the window reloads), the line never comes and the rejection goes unhandled (Cycle 0164 pass 1, adversarial review finding 4); no_claim=how the editor's storage could fail that way (a stand-in throws a prototype-less object), the 10-second budget itself (a stand-in constant shortens it to 300 ms) and the real setup (a stand-in answers)
test('an earlier Antigravity setup whose late failure has no words still writes its line and lets Set Up AI Chat run again', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY, READY],
    savedSetupBudgetMs: 300,
  })
  const releaseFirstSave = window.holdNextStateWrite()
  window.failNextStateWrite(Object.create(null))
  const firstAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  // Act
  releaseFirstSave()
  await waitUntil(
    () => window.outputLines.length >= 1,
    "the earlier setup's late end to reach the Output",
  )
  const secondAnswer = await within(
    outcomeOf(window.commands.get('codebook.setupAiChat')!()),
    5_000,
  )
  await window.settle()
  // Assert
  assert.equal(firstAnswer, SAVE_PENDING_SENTENCE)
  assert.deepEqual(window.outputLines, [
    "Codebook's Antigravity setup ended now that the editor's storage answered; run Codebook: Set Up AI Chat again to see where it stands.",
  ])
  assert.equal(secondAnswer, 'resolved')
  assert.deepEqual(window.savedSetupWrites(), [{ workspace: window.directory }])
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
  assert.deepEqual(window.antigravityCalls, ['refresh', 'set up', 'set up'])
})

// Value: protects=the learner whose removal of the Antigravity setup succeeded while the editor's storage refused the clear of the saved setup: the result still names what became of the skill and the entry, followed by the sentence that the saved setup stands and how to clear it; fails_when=the storage's failure replaces the removal's result, so the learner never reads the command that removes the entry; no_claim=the result's own words (the setup tests; a stand-in answers here)
test('a removal whose clear of the saved setup fails still shows its result, then says the saved setup stands', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
  })
  await window.commands.get('codebook.setupAiChat')!()
  window.failNextStateWrite(new Error('THE STORAGE DID NOT ANSWER'))
  // Act
  const failure = await window.commands.get(
    'codebook.removeManagedAntigravitySetup',
  )!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(window.notices.at(-1), {
    text: `THE REMOVAL MESSAGE ${SAVED_SETUP_NOT_CLEARED_SENTENCE}`,
    actions: [],
  })
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
})

// Value: protects=the learner whose removal refused a piece (an edited skill) while the editor's storage refused the clear of the saved setup: the refusal still ends the command, followed by the sentence that the saved setup stands; fails_when=the storage's failure replaces the refusal; no_claim=the refusal's own words (the setup tests; a stand-in rejects here)
test('a refused removal whose clear of the saved setup fails ends with the refusal, then says the saved setup stands', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    setUpAnswers: [READY],
    removalAnswer: REMOVAL_ACTION,
    removalFailure: new Error('THE SKILL WAS EDITED'),
  })
  await window.commands.get('codebook.setupAiChat')!()
  window.failNextStateWrite(new Error('THE STORAGE DID NOT ANSWER'))
  // Act
  const failure = await window.commands.get(
    'codebook.removeManagedAntigravitySetup',
  )!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(
    failure,
    `THE SKILL WAS EDITED ${SAVED_SETUP_NOT_CLEARED_SENTENCE}`,
  )
  assert.deepEqual(window.savedSetup(), { workspace: window.directory })
})

/**
 * Puts another folder in the place of a folder, as another process of the learner's could between two looks of Codebook: the folder moves aside and an empty one takes its path.
 * @param folder - The folder to replace.
 * @returns Once the empty folder stands at the path.
 * @example await replaceFolder('/storage/agent')
 */
async function replaceFolder(folder: string): Promise<void> {
  await rename(folder, `${folder}-moved-aside`)
  await mkdir(folder)
}

/**
 * Words the refusal of a start whose private agent folder was replaced by another folder after its check.
 * @param agentFolder - The agent folder's path.
 * @returns The sentence the start fails with.
 * @example replacedAgentFolderSentence('/storage/agent') // => 'Agent folder is not a regular directory: /storage/agent. What stands at that path is not a folder. Rename it or move it elsewhere, then try again.'
 */
function replacedAgentFolderSentence(agentFolder: string): string {
  return `Agent folder is not a regular directory: ${agentFolder}. What stands at that path is not a folder. Rename it or move it elsewhere, then try again.`
}

// Value: protects=the bearer descriptor of every editor's agent server: a folder put in the place of the private agent folder after its check and before the start resolves the path is refused, so no server starts with a descriptor in a folder nobody limited; fails_when=the start resolves the path again and goes on without comparing the folder with the one it limited; no_claim=a replacement between the last comparison and the write itself (the file system offers no write through a checked folder); the server is a stand-in
test('Start Agent Server refuses a private agent folder replaced after its check and starts no server', async (context) => {
  // Arrange
  const window = await editorWindow(context, 'antigravity', {
    afterAgentFolderMade: replaceFolder,
  })
  const agentFolder = join(window.storageRoot, 'agent')
  // Act
  const failure = await window.commands.get(
    'codebook.startAgentServer',
  )!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, replacedAgentFolderSentence(agentFolder))
  assert.deepEqual(window.serverStarts, [])
  assert.deepEqual(await readdir(agentFolder), [])
})

// Value: protects=the same descriptor when the folder is replaced while the server starts, after the start resolved its path: the start compares the folder once more right before it writes the descriptor, refuses, and closes the server it brought up; fails_when=the descriptor is written into the folder that took the path; no_claim=a replacement between that comparison and the write itself; the server is a stand-in
test('Start Agent Server refuses a private agent folder replaced while the server starts and writes no descriptor', async (context) => {
  // Arrange
  let agentFolder = ''
  const window = await editorWindow(context, 'antigravity', {
    duringServerStart: () => replaceFolder(agentFolder),
  })
  agentFolder = join(window.storageRoot, 'agent')
  // Act
  const failure = await window.commands.get(
    'codebook.startAgentServer',
  )!().then(
    () => undefined,
    (error: Error) => error.message,
  )
  // Assert
  assert.equal(failure, replacedAgentFolderSentence(agentFolder))
  assert.deepEqual(window.openServerFolders(), [])
  assert.deepEqual(await readdir(agentFolder), [])
})
