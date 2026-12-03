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
}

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

/**
 * Sets the Claude Code extension up for Codebook: the bundled skill in Claude Code's personal skills and the stdio MCP entry in its user scope.
 * Called by **Codebook: Set Up AI Chat** in a VS Code window that has the Claude Code extension; setup is repeatable, and a skill or entry the learner owns is kept and refused with a sentence.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns `undefined` once the skill and the entry stand.
 * @throws The refusal sentence of the skill deployment or of the entry, or {@link claudeProgramMissingSentence} (with the exact manual command) when no Claude Code program can be found.
 * @example await setUpClaudeCode({ extensionPath, storageRoot, claudeExtensionPath, resolveNode }) // => undefined
 */
export async function setUpClaudeCode(
  input: ClaudeCodeSetupInput,
): Promise<void> {
  const node = await input.resolveNode()
  const spec = claudeEntrySpec(input.extensionPath, input.storageRoot, node)
  const program = await locateClaudeProgram(input.claudeExtensionPath)
  if (!program) throw new Error(claudeProgramMissingSentence(spec))
  await deployClaudeSkill(
    input.extensionPath,
    input.storageRoot,
    input.homeRoot,
  )
  await ensureClaudeMcpEntry(program, spec, input.storageRoot, input.homeRoot)
}

/**
 * Brings an earlier Claude Code setup to this installation after an extension update, because the entry names a path inside the versioned install folder.
 * Called once at activation, and does nothing for a window that never ran the setup (no record of an entry in this storage).
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns `'none'` when this storage holds no record of a setup, `'refreshed'` after the skill and the entry were checked and brought current.
 * @throws The same refusals as {@link setUpClaudeCode}; the caller shows them as one warning.
 * @example await refreshClaudeCode(input) // => 'none'
 */
export async function refreshClaudeCode(
  input: ClaudeCodeSetupInput,
): Promise<'none' | 'refreshed'> {
  if (!(await hasClaudeSetupRecord(input.storageRoot))) return 'none'
  const program = await locateClaudeProgram(input.claudeExtensionPath)
  // The Claude Code extension was uninstalled since: nothing to refresh, and no complaint.
  if (!program) return 'none'
  const spec = claudeEntrySpec(
    input.extensionPath,
    input.storageRoot,
    await input.resolveNode(),
  )
  // The skill is checked, not reinstalled: a deleted or edited skill is the learner's choice and reads as a warning, an outdated one is updated.
  await verifyManagedClaudeSkill(
    input.extensionPath,
    input.storageRoot,
    input.homeRoot,
  )
  await ensureClaudeMcpEntry(program, spec, input.storageRoot, input.homeRoot)
  return 'refreshed'
}

/**
 * Tells whether this storage holds the record of an entry Codebook added to Claude Code.
 * @param storageRoot - Codebook's private storage.
 * @returns `true` when the record file exists.
 * @example await hasClaudeSetupRecord('/storage') // => false
 */
async function hasClaudeSetupRecord(storageRoot: string): Promise<boolean> {
  return access(claudeEntryReceiptPath(storageRoot)).then(
    () => true,
    () => false,
  )
}

/** What **Codebook: Remove Managed Claude Code Setup** did: the state of the entry and of the skill. */
interface ClaudeCodeRemoval {
  entry: ClaudeMcpEntryRemoval
  skill: Awaited<ReturnType<typeof removeManagedClaudeSkill>>['status']
}

/**
 * Removes what Codebook installed for the Claude Code extension: its skill and its MCP entry, each only when Codebook's record names it.
 * Called by the removal command after the learner confirmed; the skill and the entry are independent, so a refusal of one leaves the other removed.
 * @param input - See {@link ClaudeCodeSetupInput}.
 * @returns The state of the entry and of the skill after removal.
 * @throws The entry's refusal sentence when a codebook server stands that Codebook did not add, after the skill was removed.
 * @example await removeClaudeCodeSetup(input) // => { entry: 'removed', skill: 'removed' }
 */
export async function removeClaudeCodeSetup(
  input: ClaudeCodeSetupInput,
): Promise<ClaudeCodeRemoval> {
  const skill = (
    await removeManagedClaudeSkill(input.storageRoot, input.homeRoot)
  ).status
  const program = await locateClaudeProgram(input.claudeExtensionPath)
  // Without a program nothing can be asked of Claude Code; the record is the only trace and the entry is the learner's to remove.
  if (!program) return { entry: 'not-installed', skill }
  const entry = await removeClaudeMcpEntry(
    program,
    input.storageRoot,
    input.homeRoot,
  )
  return { entry, skill }
}

/**
 * Words what the learner reads after **Codebook: Remove Managed Claude Code Setup** ended, naming only what was taken away.
 * @param removal - What {@link removeClaudeCodeSetup} did.
 * @returns One sentence: nothing set up, or the pieces removed (skill, MCP server, both).
 * @example claudeRemovalMessage({ entry: 'not-installed', skill: 'not-installed' }) // => 'Codebook had set up nothing in the Claude Code extension.'
 */
export function claudeRemovalMessage(removal: ClaudeCodeRemoval): string {
  const removed = [
    removal.skill === 'removed' ? 'its skill' : undefined,
    removal.entry === 'removed' ? 'its MCP server' : undefined,
  ].filter((piece) => piece !== undefined)
  // Neither piece was removed: say so, so the command never looks like it did nothing silently.
  if (removed.length === 0)
    return 'Codebook had set up nothing in the Claude Code extension.'
  return `Codebook removed ${removed.join(' and ')} from the Claude Code extension. A Claude Code chat that is already open keeps the server until you start a new chat.`
}
