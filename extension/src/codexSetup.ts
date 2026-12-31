import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'

import {
  claudeBridgePath,
  claudeLauncherPath,
  claudeMcpFolder,
  placeClaudeLauncher,
  refreshClaudeLauncher,
} from './claudeMcpLauncher'
import {
  codexConfigPath,
  ensureCodexMcpEntry,
  locateCodexProgram,
  ownCodexCommand,
  readCodexUse,
  removeCodexMcpEntry,
  type CodexEntryRemoval,
  type CodexPlace,
  type CodexUse,
} from './codexMcpEntry'
import { CODEX_LAUNCHER_HOST } from './codexMcpLauncherHost'
import {
  AGENT_STORAGE_DIRECTORY,
  CLAUDE_MCP_SERVER_NAME,
  CODEX_BRIDGE_ARGUMENT,
} from './constants'
import {
  deployCodexSkill,
  hasInstalledCodexSkill,
  removeManagedCodexSkill,
  verifyManagedCodexSkill,
} from './cursorSkillDeployment'
import { captureSkillRemoval } from './utils/captureSkillRemoval'
import { createStepOrder } from './utils/createStepOrder'
import { isCommandStartable } from './utils/isCommandStartable'
import { missingNodeSentence } from './utils/missingNodeSentence'
import { nodeFailureSentenceOf } from './utils/nodeFailureSentenceOf'
import {
  readyManagedSkill,
  type SkillStepInput,
} from './utils/readyManagedSkill'
import {
  refreshSetupPieces,
  type SetupRefreshResult,
} from './utils/refreshSetupPieces'
import { SET_UP_AI_CHAT_COMMAND } from './utils/startOverBy'
import type { StdioEntrySpec } from './utils/stdioEntry'
import { underSetupLock } from './utils/underSetupLock'

/** What the setup of the Codex extension needs from the running window; tests pass their own. */
export interface CodexSetupInput {
  /** The install folder of Codebook, which holds `dist/claudeMcpBridge.js` and the bundled skill. */
  extensionPath: string
  /** Codebook's private storage, which holds the agent folder and the records of what Codebook installed. */
  storageRoot: string
  /** The install folder of the Codex extension, or `undefined` when it is not installed. */
  codexExtensionPath: string | undefined
  /** The `CODEX_HOME` of the editor's environment, `undefined` when it is not set: the folder of the `config.toml` that Codex uses. */
  codexHome: string | undefined
  /** Resolves the external Node the bridge runs on (the `codebook.nodeExecutable` setting). */
  resolveNode: () => Promise<string>
  /** The folders of the opened workspace; the setup asks Codex in each which `codebook` server it uses there. */
  workspaceFolders?: readonly string[]
  /** The home folder; tests pass a temporary one. */
  homeRoot?: string
  /** The operating system; tests pass their own. */
  platform?: NodeJS.Platform
  /** The processor, as `process.arch` names it; tests pass their own. */
  arch?: string
  /** Opt-in flag from `codebook.skill.allowHomeDirectorySymlinks` (machine-local user setting only) allowing verified in-`$HOME` ancestor directory symlinks for managed skill operations. */
  allowHomeDirectorySymlinks?: boolean
}

/** What the learner reads on Windows, before anything is placed: the bridge names its window from the process listing, which Windows lacks. */
const CODEX_WINDOWS_SENTENCE =
  "Codebook's Codex setup needs macOS or Linux in this version: the bridge names its VS Code window from the process listing, which Windows does not have. Nothing was installed for Codex."

/** What the learner reads when no external Node.js 24 or later could be resolved; the failure's own text can carry the program's stderr, so it never reaches the learner. */
const CODEX_NODE_FAILURE_SENTENCE = missingNodeSentence('Codex', 'VS Code')

/** What the learner reads when another window is changing the Codex setup at this moment; the setup command and the removal command both end with it, so it names neither. */
const CODEX_SETUP_BUSY_SENTENCE =
  'Another Codebook window is changing the Codex setup right now. Wait a moment, then run the command again.'

/** What the learner reads at window load when the Node.js that Codebook's entry runs on can no longer be started (it was upgraded or removed): no path in it, and the one way out. */
const CODEX_NODE_GONE_SENTENCE = `The Node.js program that Codebook's MCP server in Codex runs on is no longer there. Run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What the learner reads when the Codex extension was updated or removed while the window stayed open: the window still knows the folder of the old version. */
const CODEX_EXTENSION_GONE_SENTENCE = `The Codex extension that this window loaded is no longer there; it was updated or removed. Nothing was installed for Codex. Reload the window (Developer: Reload Window), then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What the learner reads when the Codex extension stands, and its program is missing or does not answer. */
const CODEX_PROGRAM_MISSING_SENTENCE = `Codebook sets Codex up through the program that the Codex extension brings, and that program is missing or does not answer. Nothing was installed for Codex. Update or reinstall the Codex extension, reload the window, then run ${SET_UP_AI_CHAT_COMMAND} again.`

/** What a finished setup reports to the window besides the ready message. */
interface CodexSetupResult {
  /** The `config.toml` that holds Codebook's entry, which the ready message names. */
  configPath: string
  /** One sentence for each opened folder in which Codex does not use Codebook's server, or could not say. */
  useNotices: string[]
}

/** Names the folder and the file of Codex's configuration for this window. @example placeOf({ ...input, codexHome: undefined, homeRoot: '/home/me' }) // => { homeRoot: '/home/me', configPath: '/home/me/.codex/config.toml' } */
const placeOf = (
  input: Pick<CodexSetupInput, 'codexHome' | 'homeRoot'>,
): CodexPlace => {
  const homeRoot = input.homeRoot ?? homedir()
  return { homeRoot, configPath: codexConfigPath(input.codexHome, homeRoot) }
}

/** Runs one Codex step after every earlier step of this window ended, whatever its outcome; a setup, a refresh and a removal of one window never run at once (the storage lock keeps other windows apart). @example await inStepOrder(() => setUpInOrder(input)) */
const inStepOrder = createStepOrder()

/**
 * Runs a whole setup or a whole removal under the one lock of the Codex setup, so another window's setup or removal never changes the skill, the launcher or the entry between two steps of this one.
 * @param storageRoot - Codebook's private storage.
 * @param operation - The setup's or the removal's steps, which take no lock of this folder again.
 * @returns What the operation returned.
 * @throws {@link CODEX_SETUP_BUSY_SENTENCE} while another window holds the lock; what the operation throws.
 * @example await codexSetupLock('/storage', () => removeUnderLock(input, program))
 */
const codexSetupLock = <Value>(
  storageRoot: string,
  operation: () => Promise<Value>,
): Promise<Value> =>
  underSetupLock(
    claudeMcpFolder(storageRoot, CODEX_LAUNCHER_HOST),
    CODEX_SETUP_BUSY_SENTENCE,
    operation,
  )

/**
 * Builds the stdio entry that Codex runs for each chat: the launcher in Codebook's own storage, the folder where every window's descriptor stands, and the word that tells the bridge it serves Codex.
 * The entry names no folder of this installation, so an update of Codebook never changes it: the launcher reads which bridge to start from a pointer that every window load keeps current ({@link placeClaudeLauncher}).
 * @param storageRoot - Codebook's private storage.
 * @param nodeExecutable - The absolute external Node.
 * @returns The command and arguments of the entry.
 * @example codexEntrySpec('/storage', '/usr/bin/node') // => { command: '/usr/bin/node', args: ['/storage/codex-mcp/launcher.cjs', '/storage/agent', 'codex'] }
 */
const codexEntrySpec = (
  storageRoot: string,
  nodeExecutable: string,
): StdioEntrySpec => ({
  command: nodeExecutable,
  args: [
    claudeLauncherPath(storageRoot, CODEX_LAUNCHER_HOST),
    join(storageRoot, AGENT_STORAGE_DIRECTORY),
    CODEX_BRIDGE_ARGUMENT,
  ],
})

/**
 * Finds the program of the Codex extension for a setup, or says why there is none.
 * @param input - See {@link CodexSetupInput}.
 * @returns The program's path.
 * @throws {@link CODEX_EXTENSION_GONE_SENTENCE} when the extension's folder is gone, {@link CODEX_PROGRAM_MISSING_SENTENCE} when its program does not answer.
 * @example await programFor(input) // => '/ext/openai.chatgpt-26.1218.102019-darwin-arm64/bin/macos-aarch64/codex'
 */
async function programFor(input: CodexSetupInput): Promise<string> {
  const { codexExtensionPath, platform, arch } = input
  if (codexExtensionPath === undefined)
    throw new Error(CODEX_EXTENSION_GONE_SENTENCE)
  const program = await locateCodexProgram(codexExtensionPath, platform, arch)
  if (program) return program
  const isExtensionThere = await access(codexExtensionPath).then(
    () => true,
    () => false,
  )
  throw new Error(
    isExtensionThere
      ? CODEX_PROGRAM_MISSING_SENTENCE
      : CODEX_EXTENSION_GONE_SENTENCE,
  )
}

/** What the learner reads after a finished setup about one opened project in which Codex does not use Codebook's server, by Codex's answer; each takes the project's name. */
const USE_NOTICES: Record<
  Exclude<CodexUse, 'used'>,
  (project: string) => string
> = {
  'other-server': (project) =>
    `In ${project}, Codex uses another MCP server named ${CLAUDE_MCP_SERVER_NAME} than Codebook's: the project's .codex/config.toml or settings of your organization name one. Rename or remove that server to let Codex use Codebook's there.`,
  'turned-off': (project) =>
    `In ${project}, Codebook's MCP server is turned off for Codex by the project's .codex/config.toml or by settings of your organization, so a Codex chat has no Codebook there.`,
  unknown: (project) =>
    `Codebook could not ask Codex whether it uses Codebook's MCP server in ${project}. If a Codex chat there has no Codebook, look at the servers in Codex (gear, MCP servers).`,
}

/**
 * Asks Codex in every opened folder whether a chat there gets Codebook's server; called once the entry stands.
 * @param program - Codex's program.
 * @param folders - The folders of the opened workspace.
 * @param spec - Codebook's entry.
 * @param place - The learner's Codex configuration.
 * @returns The notices, in the order of the folders; none where Codex uses Codebook's server.
 * @example await useNoticesFor(program, ['/repo'], spec, place) // => []
 */
async function useNoticesFor(
  program: string,
  folders: readonly string[],
  spec: StdioEntrySpec,
  place: CodexPlace,
): Promise<string[]> {
  const uses = await Promise.all(
    folders.map(async (folder) => ({
      project: basename(folder),
      use: await readCodexUse(program, folder, spec, place),
    })),
  )
  return uses.flatMap(({ project, use }) =>
    use === 'used' ? [] : [USE_NOTICES[use](project)],
  )
}

/**
 * Sets the Codex extension up for Codebook: the bundled skill in the open skill folder of the home folder, the launcher in Codebook's storage and the stdio MCP entry in Codex's `config.toml`, written by Codex's own program.
 * Called by **Codebook: Set Up AI Chat** in a VS Code window that has the Codex extension; setup is repeatable. What can refuse without a trace comes first: the system, the Node.js and the program. The three steps then run under one lock across windows, the skill first, so a refused skill leaves no launcher and no entry; a refused entry leaves the skill and the launcher, and the next setup goes on from there.
 * @param input - See {@link CodexSetupInput}.
 * @returns See {@link CodexSetupResult}.
 * @throws {@link CODEX_WINDOWS_SENTENCE}, the sentence for a missing Node.js, those of {@link programFor}, the busy sentence while another window changes the setup, or the refusal of the skill deployment or of the entry ({@link ensureCodexMcpEntry}).
 * @example await setUpCodex({ extensionPath, storageRoot, codexExtensionPath, codexHome: process.env.CODEX_HOME, resolveNode }) // => { configPath: '/home/me/.codex/config.toml', useNotices: [] }
 */
export function setUpCodex(input: CodexSetupInput): Promise<CodexSetupResult> {
  return inStepOrder(() => setUpInOrder(input))
}

/** The body of {@link setUpCodex}, run when no other step of this window runs. */
async function setUpInOrder(input: CodexSetupInput): Promise<CodexSetupResult> {
  if ((input.platform ?? process.platform) === 'win32')
    throw new Error(CODEX_WINDOWS_SENTENCE)
  const node = await input.resolveNode().catch((error: unknown) => {
    throw new Error(nodeFailureSentenceOf(error, CODEX_NODE_FAILURE_SENTENCE))
  })
  const spec = codexEntrySpec(input.storageRoot, node)
  const program = await programFor(input)
  const place = placeOf(input)
  await codexSetupLock(input.storageRoot, async () => {
    await deployCodexSkill(
      input.extensionPath,
      input.storageRoot,
      input.homeRoot,
      { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
    )
    await placeClaudeLauncher(
      input.storageRoot,
      claudeBridgePath(input.extensionPath),
      CODEX_LAUNCHER_HOST,
    )
    await ensureCodexMcpEntry(program, spec, input.storageRoot, place)
  })
  return {
    configPath: place.configPath,
    useNotices: await useNoticesFor(
      program,
      input.workspaceFolders ?? [],
      spec,
      place,
    ),
  }
}

/**
 * Readies Codebook's skill for an LLM Wiki request in Codex: a placed skill is brought to this installation, a missing one is installed. Nothing else of the setup runs.
 * Called by the skill step of a Wiki generation, update or question that goes to Codex, in the same step order and under the same lock as the setup and the removal.
 * @param input - See {@link SkillStepInput}.
 * @returns Once the skill of this installation (or of a newer window) stands.
 * @throws {@link CODEX_WINDOWS_SENTENCE} on Windows, the busy sentence while another window changes the setup, and the deployment's refusal for a skill the learner owns or edited, which stays as it is.
 * @example await ensureCodexWikiSkill({ extensionPath, storageRoot, isAborted: () => signal.aborted })
 */
export const ensureCodexWikiSkill = (input: SkillStepInput): Promise<void> =>
  inStepOrder(() =>
    readyManagedSkill(input, {
      chat: 'Codex',
      windowsSentence: CODEX_WINDOWS_SENTENCE,
      underLock: codexSetupLock,
      verify: verifyManagedCodexSkill,
      deploy: deployCodexSkill,
    }),
  )

/**
 * Brings an earlier Codex setup to this installation after an extension update, with no program run: the launcher's pointer, the check of the Node.js that the entry runs on, and the skill.
 * Called once at activation. A window whose storage never ran the setup changes nothing, and a skill the learner removed with the removal command is never checked. Every piece is tried, and the first failure is thrown once all were.
 * @param input - See {@link CodexSetupInput}.
 * @returns `'none'` when this storage holds neither a launcher nor an installed skill, no piece failed, or this is Windows; `'refreshed'` after the pieces were checked and brought current.
 * @throws The first failure: the launcher's lock or pointer, {@link CODEX_NODE_GONE_SENTENCE}, or the skill's refusal.
 * @example await refreshCodex(input) // => 'none'
 */
export function refreshCodex(
  input: CodexSetupInput,
): Promise<SetupRefreshResult> {
  return inStepOrder(async () => {
    if ((input.platform ?? process.platform) === 'win32') return 'none'
    return refreshSetupPieces({
      refreshLauncher: () =>
        refreshClaudeLauncher(
          input.storageRoot,
          claudeBridgePath(input.extensionPath),
          CODEX_LAUNCHER_HOST,
        ),
      verifyRecordedNode: async () => {
        const command = await ownCodexCommand(
          input.storageRoot,
          placeOf(input).configPath,
        )
        if (command !== undefined && !(await isCommandStartable(command)))
          throw new Error(CODEX_NODE_GONE_SENTENCE)
      },
      skill: {
        isInstalled: () =>
          hasInstalledCodexSkill(input.storageRoot, input.homeRoot),
        verify: () =>
          verifyManagedCodexSkill(
            input.extensionPath,
            input.storageRoot,
            input.homeRoot,
            { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
          ),
      },
    })
  })
}

/** What **Codebook: Remove Managed Codex Setup** did with the skill and with the entry. */
interface CodexRemoval {
  skill: Awaited<ReturnType<typeof removeManagedCodexSkill>>['status']
  mcpEntry: CodexEntryRemoval
}

/**
 * Removes what Codebook installed for the Codex extension: its skill, and its MCP entry through Codex's own program.
 * Called by the removal command after the learner confirmed. Both are tried, also when one refuses. The launcher stays in Codebook's own storage: it starts nothing by itself, and an entry that the learner added by hand may still point to it.
 * @param input - See {@link CodexSetupInput}.
 * @returns See {@link CodexRemoval}.
 * @throws The refusal of either piece, which also says what became of the other; both refusals, the skill's first; the busy sentence while another window changes the setup.
 * @example await removeCodexSetup(input) // => { skill: 'removed', mcpEntry: { entry: 'removed', hadPermissions: false } }
 */
export function removeCodexSetup(
  input: CodexSetupInput,
): Promise<CodexRemoval> {
  return inStepOrder(async () => {
    // Before the lock, which no other window should wait on while the program starts.
    const program = await programFor(input).catch(() => undefined)
    return codexSetupLock(input.storageRoot, () =>
      removeUnderLock(input, program),
    )
  })
}

/** The body of {@link removeCodexSetup}, run under the lock; `program` is `undefined` when the extension's program does not answer. */
async function removeUnderLock(
  input: CodexSetupInput,
  program: string | undefined,
): Promise<CodexRemoval> {
  const skill = await captureSkillRemoval(() =>
    removeManagedCodexSkill(input.storageRoot, input.homeRoot, {
      allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks,
    }),
  )
  const entry = await removeCodexMcpEntry(
    program,
    input.storageRoot,
    placeOf(input),
  ).then(
    (removal) => ({ removal, failure: undefined }),
    (failure: Error) => ({ removal: undefined, failure }),
  )
  if (entry.removal && !skill.failure)
    return { skill: skill.status, mcpEntry: entry.removal }
  // A refusal of one piece says what became of the other, and two refusals are both told.
  const parts = [
    skill.failure?.message,
    entry.failure?.message,
    skill.status === 'removed' ? 'The skill was removed.' : undefined,
    entry.removal?.entry === 'removed'
      ? 'The MCP server was removed.'
      : undefined,
  ]
  throw new Error(parts.filter((part) => part !== undefined).join(' '))
}

/**
 * Words what the learner reads after **Codebook: Remove Managed Codex Setup** ended, naming only what the removal did.
 * @param removal - What {@link removeCodexSetup} did.
 * @returns The skill and the server that were removed, with the permissions that went with it; a record that was cleared because the server was gone already; or that nothing was set up.
 * @example codexRemovalMessage({ skill: 'removed', mcpEntry: { entry: 'gone' } }) // => "Codebook removed its skill from Codex. Codebook's MCP server was already gone from the configuration of Codex, so Codebook cleared its record of it."
 */
export function codexRemovalMessage({ skill, mcpEntry }: CodexRemoval): string {
  const sentences: string[] = []
  if (skill === 'removed')
    sentences.push('Codebook removed its skill from Codex.')
  if (mcpEntry.entry === 'removed')
    sentences.push(
      `Codebook removed its MCP server from the configuration of Codex${mcpEntry.hadPermissions ? ', together with the permissions you gave its tools there' : ''}. A Codex chat that is already open keeps the server until you start a new chat.`,
    )
  if (mcpEntry.entry === 'gone')
    sentences.push(
      "Codebook's MCP server was already gone from the configuration of Codex, so Codebook cleared its record of it.",
    )
  // Nothing was done: say so, so the command never looks like it did nothing silently.
  return sentences.length === 0
    ? 'Codebook had set up nothing in Codex.'
    : sentences.join(' ')
}
