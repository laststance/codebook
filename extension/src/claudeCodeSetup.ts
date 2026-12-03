import { access } from 'node:fs/promises'
import { join } from 'node:path'

import {
  claudeEntryReceiptPath,
  claudeProgramMissingSentence,
  ensureClaudeMcpEntry,
  locateClaudeProgram,
  removeClaudeMcpEntry,
  type ClaudeMcpEntryRemoval,
  type ClaudeMcpEntrySpec,
} from './claudeMcpEntry'
import { AGENT_STORAGE_DIRECTORY } from './constants'
import {
  deployClaudeSkill,
  removeManagedClaudeSkill,
  verifyManagedClaudeSkill,
} from './cursorSkillDeployment'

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
  /** The home folder; tests pass a temporary one. */
  homeRoot?: string
  /** The operating system; tests pass their own. */
  platform?: NodeJS.Platform
}

/** What the learner reads on Windows, before anything is placed: the bridge names its window from the process listing, which Windows lacks. */
export const CLAUDE_WINDOWS_SENTENCE =
  "Codebook's Claude Code setup needs macOS or Linux in this version: the bridge names its VS Code window from the process listing, which Windows does not have. Nothing was installed for Claude Code."

/** What the learner reads when no external Node.js 24 or later could be resolved; the failure's own text can carry the program's stderr, so it never reaches the learner. */
export const CLAUDE_NODE_FAILURE_SENTENCE =
  'Codebook could not find an external Node.js 24 or later for the Claude Code bridge. Set codebook.nodeExecutable to one, then run Codebook: Set Up AI Chat again.'

/**
 * Builds the stdio entry the Claude Code extension runs for each chat session: this installation's bridge, given the folder where every window's descriptor stands.
 * @param extensionPath - The install folder of Codebook.
 * @param storageRoot - Codebook's private storage.
 * @param nodeExecutable - The absolute external Node.
 * @returns The command and arguments of the entry.
 * @example claudeEntrySpec('/ext/codebook-0.2.156', '/storage', '/usr/bin/node') // => { command: '/usr/bin/node', args: ['/ext/codebook-0.2.156/dist/claudeMcpBridge.js', '/storage/agent'] }
 */
export function claudeEntrySpec(
  extensionPath: string,
  storageRoot: string,
  nodeExecutable: string,
): ClaudeMcpEntrySpec {
  return {
    command: nodeExecutable,
    args: [
      join(extensionPath, 'dist', 'claudeMcpBridge.js'),
      join(storageRoot, AGENT_STORAGE_DIRECTORY),
    ],
  }
}

/** The tail of this window's Claude Code steps; a setup, a refresh and a removal of one window never run at once (the storage locks keep other windows apart). */
let stepTail: Promise<unknown> = Promise.resolve()

/**
 * Runs one Claude Code step after every earlier step of this window ended, whatever its outcome.
 * @param step - The setup, refresh or removal.
 * @returns What the step returned.
 * @throws What the step throws; a failed step never blocks the next.
 * @example await inStepOrder(() => setUpClaudeCode(input))
 */
function inStepOrder<Value>(step: () => Promise<Value>): Promise<Value> {
  const run = stepTail.then(step, step)
  stepTail = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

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
  const node = await input.resolveNode().catch(() => {
    throw new Error(CLAUDE_NODE_FAILURE_SENTENCE)
  })
  return claudeEntrySpec(input.extensionPath, input.storageRoot, node)
}

/**
 * Sets the Claude Code extension up for Codebook: the bundled skill in Claude Code's personal skills and the stdio MCP entry in its user scope.
 * Called by **Codebook: Set Up AI Chat** in a VS Code window that has the Claude Code extension; setup is repeatable. The skill comes first: a skill or entry the learner owns is kept and refused with a sentence, and a refused skill leaves nothing half-installed. Without any Claude Code program the skill is still placed, and the learner reads the command that adds the entry by hand.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns `undefined` once the skill and the entry stand.
 * @throws {@link CLAUDE_WINDOWS_SENTENCE} on Windows before anything is placed, {@link CLAUDE_NODE_FAILURE_SENTENCE}, the refusal sentence of the skill deployment or of the entry, or {@link claudeProgramMissingSentence} (with the exact manual command) when no Claude Code program can be found.
 * @example await setUpClaudeCode({ extensionPath, storageRoot, claudeExtensionPath, resolveNode }) // => undefined
 */
export function setUpClaudeCode(input: ClaudeCodeSetupInput): Promise<void> {
  return inStepOrder(() => setUpInOrder(input))
}

/** The body of {@link setUpClaudeCode}, run when no other step of this window runs. */
async function setUpInOrder(input: ClaudeCodeSetupInput): Promise<void> {
  if ((input.platform ?? process.platform) === 'win32')
    throw new Error(CLAUDE_WINDOWS_SENTENCE)
  const spec = await entryFor(input)
  await deployClaudeSkill(
    input.extensionPath,
    input.storageRoot,
    input.homeRoot,
  )
  const program = await locateClaudeProgram(input.claudeExtensionPath)
  if (!program) throw new Error(claudeProgramMissingSentence(spec))
  await ensureClaudeMcpEntry(program, spec, input.storageRoot, input.homeRoot)
}

/**
 * Tells whether a file Codebook wrote for Claude Code exists.
 * @param path - The record's path.
 * @returns `true` when the file exists.
 * @example await hasRecord('/storage/claude-skill/receipt.json') // => false
 */
const hasRecord = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

/**
 * Brings an earlier Claude Code setup to this installation after an extension update, because the entry names a path inside the versioned install folder and the skill names this installation's publisher.
 * Called once at activation. A window whose storage never ran the setup changes nothing. The two pieces are independent: the entry is moved first and only when Codebook owns it (never added again after the learner removed it), the skill is checked after, and the first refusal is thrown once both were tried.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns `'none'` when this storage holds no record of a setup (or this is Windows), `'refreshed'` after the pieces were checked and brought current.
 * @throws The skill's refusal (an edited or deleted skill is the learner's choice, shown as one warning) or a failure of a `claude` command; an entry the learner owns is kept without a message.
 * @example await refreshClaudeCode(input) // => 'none'
 */
export function refreshClaudeCode(
  input: ClaudeCodeSetupInput,
): Promise<'none' | 'refreshed'> {
  return inStepOrder(() => refreshInOrder(input))
}

/** The body of {@link refreshClaudeCode}, run when no other step of this window runs. */
async function refreshInOrder(
  input: ClaudeCodeSetupInput,
): Promise<'none' | 'refreshed'> {
  if ((input.platform ?? process.platform) === 'win32') return 'none'
  const hasEntryRecord = await hasRecord(
    claudeEntryReceiptPath(input.storageRoot),
  )
  const hasSkillRecord = await hasRecord(
    join(input.storageRoot, 'claude-skill', 'receipt.json'),
  )
  if (!hasEntryRecord && !hasSkillRecord) return 'none'
  const failures: unknown[] = []
  const program = hasEntryRecord
    ? await locateClaudeProgram(input.claudeExtensionPath)
    : undefined
  // Without a program (the Claude Code extension was uninstalled since) there is nothing to ask, and no complaint.
  if (program)
    await entryFor(input)
      .then((spec) =>
        ensureClaudeMcpEntry(
          program,
          spec,
          input.storageRoot,
          input.homeRoot,
          'refresh',
        ),
      )
      .catch((error: unknown) => failures.push(error))
  // The skill is checked, not reinstalled: a deleted or edited skill is the learner's choice and reads as a warning, an outdated one is updated.
  if (hasSkillRecord)
    await verifyManagedClaudeSkill(
      input.extensionPath,
      input.storageRoot,
      input.homeRoot,
    ).catch((error: unknown) => failures.push(error))
  if (failures.length > 0) throw failures[0]
  return 'refreshed'
}

/** What **Codebook: Remove Managed Claude Code Setup** did: the state of the entry (`unreachable` when Codebook holds a record of it but found no Claude Code program to remove it with) and of the skill. */
interface ClaudeCodeRemoval {
  entry: ClaudeMcpEntryRemoval | 'unreachable'
  skill: Awaited<ReturnType<typeof removeManagedClaudeSkill>>['status']
}

/**
 * Removes what Codebook installed for the Claude Code extension: its skill and its MCP entry, each only when Codebook's record names it.
 * Called by the removal command after the learner confirmed. The two pieces are independent: both are tried, and a refusal of one is thrown after the other was removed, saying so.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns The state of the entry and of the skill after removal.
 * @throws The first refusal (an edited skill, a server Codebook does not own, a failed `claude` command), after the other piece was attempted.
 * @example await removeClaudeCodeSetup(input) // => { entry: 'removed', skill: 'removed' }
 */
export function removeClaudeCodeSetup(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeRemoval> {
  return inStepOrder(() => removeInOrder(input))
}

/** The body of {@link removeClaudeCodeSetup}, run when no other step of this window runs. */
async function removeInOrder(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeRemoval> {
  const program = await locateClaudeProgram(input.claudeExtensionPath)
  let skillFailure: Error | undefined, entryFailure: Error | undefined
  const skill = await removeManagedClaudeSkill(
    input.storageRoot,
    input.homeRoot,
  ).then(
    (removal) => removal.status,
    (error: Error) => {
      skillFailure = error
      return 'not-installed' as const
    },
  )
  let entry: ClaudeCodeRemoval['entry'] = 'not-installed'
  if (program)
    entry = await removeClaudeMcpEntry(
      program,
      input.storageRoot,
      input.homeRoot,
    ).catch((error: Error) => {
      entryFailure = error
      return 'not-installed' as const
    })
  // Without a program nothing can be asked of Claude Code: a record of the entry stays and the learner is told.
  else if (await hasRecord(claudeEntryReceiptPath(input.storageRoot)))
    entry = 'unreachable'
  const failure = skillFailure ?? entryFailure
  if (failure) {
    // The refusal says which other piece did go.
    const removedPiece =
      skillFailure && !entryFailure && entry === 'removed'
        ? ' The MCP server was removed.'
        : entryFailure && !skillFailure && skill === 'removed'
          ? ' The skill was removed.'
          : ''
    throw new Error(`${failure.message}${removedPiece}`)
  }
  return { entry, skill }
}

/**
 * Words what the learner reads after **Codebook: Remove Managed Claude Code Setup** ended, naming only what was taken away.
 * @param removal - What {@link removeClaudeCodeSetup} did.
 * @returns One sentence: nothing set up, or the pieces removed (skill, MCP server, both), and when the MCP server could not be reached, the command that removes it.
 * @example claudeRemovalMessage({ entry: 'not-installed', skill: 'not-installed' }) // => 'Codebook had set up nothing in the Claude Code extension.'
 */
export function claudeRemovalMessage(removal: ClaudeCodeRemoval): string {
  if (removal.entry === 'unreachable')
    return `Codebook ${removal.skill === 'removed' ? 'removed its skill, but ' : ''}could not find the Claude Code program to remove its MCP server. Remove it yourself with claude mcp remove codebook --scope user.`
  const removed = [
    removal.skill === 'removed' ? 'its skill' : undefined,
    removal.entry === 'removed' ? 'its MCP server' : undefined,
  ].filter((piece) => piece !== undefined)
  // Neither piece was removed: say so, so the command never looks like it did nothing silently.
  if (removed.length === 0)
    return 'Codebook had set up nothing in the Claude Code extension.'
  return `Codebook removed ${removed.join(' and ')} from the Claude Code extension. A Claude Code chat that is already open keeps the server until you start a new chat.`
}
