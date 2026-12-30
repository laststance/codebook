import { join } from 'node:path'

import {
  claudeProgramMissingSentence,
  ensureClaudeMcpEntry,
  locateClaudeProgram,
  readReceipt,
  removeByHandSentence,
  removeClaudeMcpEntry,
  type ClaudeMcpEntryRemoval,
  type ClaudeMcpEntrySpec,
} from './claudeMcpEntry'
import {
  claudeBridgePath,
  claudeLauncherPath,
  claudeMcpFolder,
  placeClaudeLauncher,
  refreshClaudeLauncher,
} from './claudeMcpLauncher'
import { AGENT_STORAGE_DIRECTORY, CLAUDE_MCP_SERVER_NAME } from './constants'
import {
  deployClaudeSkill,
  hasInstalledClaudeSkill,
  removeManagedClaudeSkill,
  verifyManagedClaudeSkill,
} from './cursorSkillDeployment'
import { captureSkillRemoval } from './utils/captureSkillRemoval'
import { createStepOrder } from './utils/createStepOrder'
import { declaresProjectMcpServer } from './utils/declaresProjectMcpServer'
import { isCommandStartable } from './utils/isCommandStartable'
import { missingNodeSentence } from './utils/missingNodeSentence'
import { nodeFailureSentenceOf } from './utils/nodeFailureSentenceOf'
import {
  refreshSetupPieces,
  type SetupRefreshResult,
} from './utils/refreshSetupPieces'
import { underSetupLock } from './utils/underSetupLock'

/** What the setup of the Claude Code extension needs from the running window; tests pass their own. */
export interface ClaudeCodeSetupInput {
  /** The install folder of Codebook, which holds `dist/claudeMcpBridge.js` and the bundled skill. */
  extensionPath: string
  /** Codebook's private storage, which holds the agent folder and the records of what Codebook installed. */
  storageRoot: string
  /** The install folder of the Claude Code extension, or `undefined` when it is not installed. */
  claudeExtensionPath: string | undefined
  /** Resolves the external Node the bridge runs on (the `codebook.nodeExecutable` setting). */
  resolveNode: () => Promise<string>
  /** The folders of the opened workspace; the setup looks in each for a `.mcp.json` that declares a `codebook` server of its own. */
  workspaceFolders?: readonly string[]
  /** The home folder; tests pass a temporary one. */
  homeRoot?: string
  /** The folder where an organization deploys Claude Code's managed files (`managed-mcp.json`, `managed-settings.json`); tests pass a temporary one, so no file of the machine they run on decides. */
  managedFolder?: string
  /** The operating system; tests pass their own. */
  platform?: NodeJS.Platform
  /** Opt-in flag from `codebook.skill.allowHomeDirectorySymlinks` (machine-local user setting only) allowing verified in-`$HOME` ancestor directory symlinks for managed skill operations. */
  allowHomeDirectorySymlinks?: boolean
}

/** What the learner reads on Windows, before anything is placed: the bridge names its window from the process listing, which Windows lacks. */
export const CLAUDE_WINDOWS_SENTENCE =
  "Codebook's Claude Code setup needs macOS or Linux in this version: the bridge names its VS Code window from the process listing, which Windows does not have. Nothing was installed for Claude Code."

/** What the learner reads when no external Node.js 24 or later could be resolved; the failure's own text can carry the program's stderr, so it never reaches the learner. */
export const CLAUDE_NODE_FAILURE_SENTENCE = missingNodeSentence(
  'Claude Code',
  'VS Code',
)

/** What the learner reads when another window is changing the Claude Code setup at this moment; the setup command and the removal command both end with it, so it names neither. */
const CLAUDE_SETUP_BUSY_SENTENCE =
  'Another Codebook window is changing the Claude Code setup right now. Wait a moment, then run the command again.'

/** What the learner reads at window load when the external Node that the recorded Claude Code entry runs on can no longer be started (it was upgraded or removed): no path in it, and the one way out. */
const CLAUDE_NODE_GONE_SENTENCE =
  "The Node.js program that Codebook's Claude Code server runs on is no longer there. Run Codebook: Set Up AI Chat again."

/** What the learner reads after a finished setup when an opened project declares its own `codebook` MCP server: Claude Code uses a project's server before the user's one of the same name, so it would not use Codebook's. A local-scope server of that name hides Codebook's too, and no process-free check finds it. */
export const CLAUDE_PROJECT_SERVER_SENTENCE = `This project's .mcp.json declares an MCP server named ${CLAUDE_MCP_SERVER_NAME}, and Claude Code uses it in this project instead of Codebook's. Rename or remove it in .mcp.json to let Claude Code use Codebook's server.`

/** What a finished setup reports to the window besides the ready message. */
export interface ClaudeCodeSetupResult {
  /** {@link CLAUDE_PROJECT_SERVER_SENTENCE} when an opened project's `.mcp.json` declares a `codebook` server, else `undefined`. */
  projectServerNotice: string | undefined
}

/**
 * Builds the stdio entry the Claude Code extension runs for each chat session: the launcher in Codebook's own storage, given the folder where every window's descriptor stands.
 * The entry names no folder of this installation, so an update of Codebook never changes it: the launcher reads which bridge to start from a pointer that every window load keeps current ({@link placeClaudeLauncher}).
 * @param storageRoot - Codebook's private storage.
 * @param nodeExecutable - The absolute external Node.
 * @returns The command and arguments of the entry.
 * @example claudeEntrySpec('/storage', '/usr/bin/node') // => { command: '/usr/bin/node', args: ['/storage/claude-mcp/launcher.cjs', '/storage/agent'] }
 */
export function claudeEntrySpec(
  storageRoot: string,
  nodeExecutable: string,
): ClaudeMcpEntrySpec {
  return {
    command: nodeExecutable,
    args: [
      claudeLauncherPath(storageRoot),
      join(storageRoot, AGENT_STORAGE_DIRECTORY),
    ],
  }
}

/** Runs one Claude Code step after every earlier step of this window ended, whatever its outcome; a setup, a refresh and a removal of one window never run at once (the storage lock keeps other windows apart). @example await inStepOrder(() => setUpClaudeCode(input)) */
const inStepOrder = createStepOrder()

/**
 * Runs a whole setup or a whole removal under the one lock of the Claude Code setup, so another window's setup or removal never changes the skill, the launcher or the entry between two steps of this one.
 * The steps inside take no lock of this folder again (a second hold of one lock waits for the first). Another window's hold is told as one sentence, and so is a lock of the skill that another window holds.
 * @param storageRoot - Codebook's private storage.
 * @param operation - The setup's or the removal's steps.
 * @returns What the operation returned.
 * @throws {@link CLAUDE_SETUP_BUSY_SENTENCE} while another window holds the lock; what the operation throws.
 * @example await claudeSetupLock('/storage', () => removeUnderLock(input, program))
 */
const claudeSetupLock = <Value>(
  storageRoot: string,
  operation: () => Promise<Value>,
): Promise<Value> =>
  underSetupLock(
    claudeMcpFolder(storageRoot),
    CLAUDE_SETUP_BUSY_SENTENCE,
    operation,
  )

/**
 * Resolves the external Node for the entry and builds the entry; the failure of the lookup is one fixed sentence.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns The entry this installation wants.
 * @throws {@link CLAUDE_NODE_FAILURE_SENTENCE} when no external Node.js 24 or later resolves.
 * @example await entryFor(input) // => { command: '/usr/bin/node', args: [...] }
 */
async function entryFor(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeMcpEntrySpec> {
  const node = await input.resolveNode().catch((error: unknown) => {
    throw new Error(nodeFailureSentenceOf(error, CLAUDE_NODE_FAILURE_SENTENCE))
  })
  return claudeEntrySpec(input.storageRoot, node)
}

/**
 * Sets the Claude Code extension up for Codebook: the bundled skill in Claude Code's personal skills, the launcher in Codebook's storage and the stdio MCP entry that runs it in Claude Code's user scope.
 * Called by **Codebook: Set Up AI Chat** in a VS Code window that has the Claude Code extension; setup is repeatable. The three steps run under one lock across windows, so a removal in another window never leaves one of them placed. The skill comes first: a skill or entry the learner owns is kept and refused with a sentence, and a refused skill leaves nothing half-installed. Without any Claude Code program the skill and the launcher are still placed, and the learner reads the command that adds the entry by hand.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns Once the skill, the launcher and the entry stand: a notice when an opened project's `.mcp.json` declares a `codebook` server that Claude Code would use first ({@link CLAUDE_PROJECT_SERVER_SENTENCE}).
 * @throws {@link CLAUDE_WINDOWS_SENTENCE} on Windows before anything is placed, {@link CLAUDE_NODE_FAILURE_SENTENCE}, the busy sentence while another window changes the setup, the refusal sentence of the skill deployment or of the entry, or {@link claudeProgramMissingSentence} (with the exact manual command) when no Claude Code program can be found.
 * @example await setUpClaudeCode({ extensionPath, storageRoot, claudeExtensionPath, resolveNode }) // => { projectServerNotice: undefined }
 */
export function setUpClaudeCode(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeSetupResult> {
  return inStepOrder(() => setUpInOrder(input))
}

/** The body of {@link setUpClaudeCode}, run when no other step of this window runs. */
async function setUpInOrder(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeSetupResult> {
  if ((input.platform ?? process.platform) === 'win32')
    throw new Error(CLAUDE_WINDOWS_SENTENCE)
  const spec = await entryFor(input)
  // The program lookup can run `claude --version`: it happens before the lock, which no other window should wait on.
  const program = await locateClaudeProgram(input.claudeExtensionPath)
  await claudeSetupLock(input.storageRoot, async () => {
    await deployClaudeSkill(
      input.extensionPath,
      input.storageRoot,
      input.homeRoot,
      { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
    )
    // Placed also without a program: the command the learner runs by hand names this launcher.
    await placeClaudeLauncher(
      input.storageRoot,
      claudeBridgePath(input.extensionPath),
    )
    if (!program) throw new Error(claudeProgramMissingSentence(spec))
    await ensureClaudeMcpEntry(
      program,
      spec,
      input.storageRoot,
      input.homeRoot,
      input.managedFolder,
    )
  })
  const declaring = await Promise.all(
    (input.workspaceFolders ?? []).map((folder) =>
      declaresProjectMcpServer(folder, CLAUDE_MCP_SERVER_NAME),
    ),
  )
  return {
    projectServerNotice: declaring.includes(true)
      ? CLAUDE_PROJECT_SERVER_SENTENCE
      : undefined,
  }
}

/**
 * Readies Codebook's skill for an LLM Wiki request in Claude Code: a placed skill is brought to this installation, a missing one is installed. Nothing else of the setup runs.
 * Why: the Wiki needs no runtime connection, so a learner whose Codebook server cannot start, or who has no external Node.js, still gets a Wiki from Claude Code.
 * Called by the skill step of a Wiki generation, update or question that goes to Claude Code, in the same step order and under the same lock as the setup and the removal.
 * @param input - The parts of {@link ClaudeCodeSetupInput} the skill needs, and `isAborted`, asked before each write so a stopped or timed-out step places nothing.
 * @returns Once the skill of this installation (or of a newer window) stands.
 * @throws {@link CLAUDE_WINDOWS_SENTENCE} on Windows, the busy sentence while another window changes the setup, and the deployment's refusal for a skill the learner owns or edited, which stays as it is.
 * @example await ensureClaudeWikiSkill({ extensionPath, storageRoot, isAborted: () => signal.aborted })
 */
export function ensureClaudeWikiSkill(
  input: Pick<
    ClaudeCodeSetupInput,
    | 'extensionPath'
    | 'storageRoot'
    | 'homeRoot'
    | 'platform'
    | 'allowHomeDirectorySymlinks'
  > & { isAborted: () => boolean },
): Promise<void> {
  return inStepOrder(async () => {
    if ((input.platform ?? process.platform) === 'win32')
      throw new Error(CLAUDE_WINDOWS_SENTENCE)
    if (input.isAborted()) throw new Error('Claude Code skill step aborted.')
    const skill = [
      input.extensionPath,
      input.storageRoot,
      input.homeRoot,
      { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
    ] as const
    await claudeSetupLock(input.storageRoot, async () => {
      // Asked again under the lock: the check itself brings an outdated skill to this version, and a request stopped while the lock waited changes nothing.
      if (input.isAborted()) throw new Error('Claude Code skill step aborted.')
      return verifyManagedClaudeSkill(...skill).catch(
        async (verifyError: unknown) => {
          if (input.isAborted()) throw verifyError
          // A missing or outdated skill is deployed; one the learner owns or edited refuses with the deployment's own sentence.
          return deployClaudeSkill(...skill)
        },
      )
    })
  })
}

/**
 * Brings an earlier Claude Code setup to this installation after an extension update, with no `claude` command and no Node lookup.
 * Called once at activation. The entry names the launcher in Codebook's storage, which an update never moves, so only the launcher's pointer follows this installation, and only when a setup placed a launcher (the learner's own entry that runs it, added by hand, follows too). A window whose storage never ran the setup changes nothing. The skill is checked only while its receipt says it is installed, so a skill the learner removed with the removal command is never reported. When the entry's record exists, the Node it names is checked for being startable. The pieces are independent: every piece is tried, and the first failure is thrown once all were tried.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns `'none'` when this storage holds neither a launcher nor an installed skill, no piece failed, or this is Windows; `'refreshed'` after the pieces were checked and brought current.
 * @throws The first failure: the launcher's lock or pointer, the sentence for a recorded Node that is gone ({@link CLAUDE_NODE_GONE_SENTENCE}), or the skill's refusal (an edited or deleted skill is the learner's choice, shown as one warning; a skill record that cannot be read too).
 * @example await refreshClaudeCode(input) // => 'none'
 */
export function refreshClaudeCode(
  input: ClaudeCodeSetupInput,
): Promise<SetupRefreshResult> {
  return inStepOrder(() => refreshInOrder(input))
}

/**
 * Checks that the external Node recorded for Codebook's Claude Code entry can still be started: an upgrade or removal of a versioned Node (Homebrew, nvm, fnm, volta) leaves the entry with a command that no longer exists, and Claude Code then cannot start the server.
 * Called by the window-load refresh only; it reads one file and runs no program.
 * @param storageRoot - Codebook's private storage.
 * @throws {@link CLAUDE_NODE_GONE_SENTENCE} when the entry's record names a command that cannot be executed; nothing when no record exists.
 * @example await verifyRecordedNode('/storage') // resolves while /usr/bin/node exists
 */
async function verifyRecordedNode(storageRoot: string): Promise<void> {
  const record = await readReceipt(storageRoot)
  if (record === undefined) return
  if (!(await isCommandStartable(record.command)))
    throw new Error(CLAUDE_NODE_GONE_SENTENCE)
}

/** The body of {@link refreshClaudeCode}, run when no other step of this window runs. */
function refreshInOrder(
  input: ClaudeCodeSetupInput,
): Promise<SetupRefreshResult> {
  if ((input.platform ?? process.platform) === 'win32')
    return Promise.resolve('none')
  return refreshSetupPieces({
    refreshLauncher: () =>
      refreshClaudeLauncher(
        input.storageRoot,
        claudeBridgePath(input.extensionPath),
      ),
    verifyRecordedNode: () => verifyRecordedNode(input.storageRoot),
    skill: {
      isInstalled: () =>
        hasInstalledClaudeSkill(input.storageRoot, input.homeRoot),
      verify: () =>
        verifyManagedClaudeSkill(
          input.extensionPath,
          input.storageRoot,
          input.homeRoot,
          { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
        ),
    },
  })
}

/** What **Codebook: Remove Managed Claude Code Setup** did: the state of the entry (`manual-removal-needed` while Codebook's entry still stands: Codebook never removes it itself, and the result then names the file the learner's command must act on) and of the skill. */
type ClaudeCodeRemoval = ClaudeMcpEntryRemoval & {
  skill: Awaited<ReturnType<typeof removeManagedClaudeSkill>>['status']
}

/**
 * Removes what Codebook installed for the Claude Code extension: its skill, and its record of the MCP entry once the entry is gone. Codebook never removes the entry itself and never deletes the launcher.
 * Called by the removal command after the learner confirmed. The two steps run under one lock across windows. The skill and the entry are independent: both are tried, and a refusal of one is thrown after the other was attempted, saying so. The entry is only read (as data, with no `claude` command and so with no program lookup): while the entry Codebook added stands, it and its record stay and the learner reads the command that removes it ({@link claudeRemovalMessage}); the next removal finds it gone and clears the record. The launcher stays in Codebook's own storage: it starts nothing by itself, and an entry in another configuration, or one an earlier release added, may still point to it; the next setup rewrites it.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns The state of the entry and of the skill after removal.
 * @throws The refusal (an edited skill, a server Codebook does not own, a file that gives no answer, the busy sentence), after the other piece was attempted; when both pieces refuse, one error with both refusals, the skill's first.
 * @example await removeClaudeCodeSetup(input) // => { entry: 'manual-removal-needed', place: { configPath: '/home/me/.claude.json', configFolder: undefined }, skill: 'removed' }
 */
export function removeClaudeCodeSetup(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeRemoval> {
  return inStepOrder(() =>
    claudeSetupLock(input.storageRoot, () => removeUnderLock(input)),
  )
}

/** The body of {@link removeClaudeCodeSetup}, run under the lock. */
async function removeUnderLock(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeRemoval> {
  const { status: skill, failure: skillFailure } = await captureSkillRemoval(
    () =>
      removeManagedClaudeSkill(input.storageRoot, input.homeRoot, {
        allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks,
      }),
  )
  let entryFailure: Error | undefined
  const removal = await removeClaudeMcpEntry(
    input.storageRoot,
    input.homeRoot,
  ).catch((error: Error): ClaudeMcpEntryRemoval => {
    entryFailure = error
    return { entry: 'not-installed' }
  })
  // Both pieces were refused: the learner reads both refusals, the skill's first, so the second is not met only at the next run.
  if (skillFailure && entryFailure)
    throw new Error(`${skillFailure.message} ${entryFailure.message}`)
  // A single refusal says what happened to the other piece.
  if (skillFailure)
    throw new Error(`${skillFailure.message}${otherPieceSentence(removal)}`)
  if (entryFailure)
    throw new Error(
      `${entryFailure.message}${skill === 'removed' ? ' The skill was removed.' : ''}`,
    )
  return { ...removal, skill }
}

/**
 * Words what became of the MCP entry behind a refusal of the skill, for {@link removeUnderLock}.
 * @param removal - How the entry's step ended.
 * @returns The sentence with a leading space; empty when the entry's step has nothing to tell.
 * @example otherPieceSentence({ entry: 'removed' }) // => ' The MCP server was removed.'
 */
function otherPieceSentence(removal: ClaudeMcpEntryRemoval): string {
  if (removal.entry === 'removed') return ' The MCP server was removed.'
  return removal.entry === 'manual-removal-needed'
    ? ` ${removeByHandSentence(removal.place)}`
    : ''
}

/** What the learner reads about the MCP entry when the removal left nothing to take away by hand: the entry is gone and the record was cleared (`removed`), a record of an earlier release was cleared without showing a removal (`record-cleared`: it names no file, so the sentence claims no more than the file in effect holds), the entry Codebook added was edited or replaced and the record was cleared while the learner's server stays (`record-cleared-entry-kept`: nothing was removed), or there was nothing to clear (`not-installed`, no sentence). */
const SETTLED_ENTRY_SENTENCES: Record<
  Exclude<ClaudeMcpEntryRemoval['entry'], 'manual-removal-needed'>,
  string | undefined
> = {
  removed:
    "Codebook's Claude Code MCP server named codebook is gone, so Codebook cleared its record of it. A Claude Code chat that is already open keeps the server until you start a new chat.",
  'record-cleared':
    'Codebook cleared its record of a Claude Code MCP server named codebook that an earlier release added: the configuration file Claude Code uses now holds no such server, and the record names no file, so Codebook cannot tell whether that server still stands in another configuration file.',
  'record-cleared-entry-kept':
    'Codebook cleared its record of the Claude Code MCP server named codebook that it added: the configuration file Claude Code uses now holds a server of that name that is not the one Codebook added (it was changed or replaced since), so that server is yours, Codebook keeps it, and nothing was removed.',
  'not-installed': undefined,
}

/**
 * Words what the learner reads after **Codebook: Remove Managed Claude Code Setup** ended, naming only what the removal did. Codebook never removes its MCP server, so no sentence says it did: an entry found gone is the learner's removal, and Codebook only cleared its record of it.
 * @param removal - What {@link removeClaudeCodeSetup} did.
 * @returns Nothing set up; or the skill removed, the record of an entry the learner already removed cleared (or the record of an earlier release, with no claim that the entry is gone), or both; and while Codebook's MCP server still stands, the command that removes it, the configuration file that command must edit (with the `CLAUDE_CONFIG_DIR` of Codebook's own reads) and the removal to run again.
 * @example claudeRemovalMessage({ entry: 'removed', skill: 'not-installed' }) // => "Codebook's Claude Code MCP server named codebook is gone, so Codebook cleared its record of it. A Claude Code chat that is already open keeps the server until you start a new chat."
 */
export function claudeRemovalMessage(removal: ClaudeCodeRemoval): string {
  const skillSentence =
    removal.skill === 'removed'
      ? 'Codebook removed its skill from the Claude Code extension.'
      : undefined
  const entrySentence =
    removal.entry === 'manual-removal-needed'
      ? removeByHandSentence(removal.place)
      : SETTLED_ENTRY_SENTENCES[removal.entry]
  const sentences = [skillSentence, entrySentence].filter(
    (sentence) => sentence !== undefined,
  )
  // Nothing was done: say so, so the command never looks like it did nothing silently.
  if (sentences.length === 0)
    return 'Codebook had set up nothing in the Claude Code extension.'
  return sentences.join(' ')
}
