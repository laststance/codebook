import { lstat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

import {
  ANTIGRAVITY_LAUNCHER_HOST,
  antigravityEntryOneLine,
  antigravityEntrySpec,
  antigravityFileText,
  antigravityMemberText,
  antigravityMcpConfigPath,
  antigravityServersMemberText,
  dropAntigravityEntryRecord,
  readAntigravityConfig,
  readAntigravityEntryRecord,
  writeAntigravityEntryRecord,
  type AntigravityConfigReading,
  type AntigravityEntryRecord,
  type AntigravityEntrySpec,
} from './antigravityMcpEntry'
import {
  claudeBridgePath,
  claudeMcpFolder,
  placeClaudeLauncher,
  refreshClaudeLauncher,
} from './claudeMcpLauncher'
import {
  AGENT_STORAGE_DIRECTORY,
  ANTIGRAVITY_MCP_CONFIG_LABEL,
  ANTIGRAVITY_MCP_REMOVE_COMMAND,
  CLAUDE_MCP_SERVER_NAME,
} from './constants'
import {
  deployAntigravitySkill,
  hasInstalledAntigravitySkill,
  removeManagedAntigravitySkill,
  verifyManagedAntigravitySkill,
} from './cursorSkillDeployment'
import { captureSkillRemoval } from './utils/captureSkillRemoval'
import { createStepOrder } from './utils/createStepOrder'
import { isCommandStartable } from './utils/isCommandStartable'
import { isInsideFolder } from './utils/isInsideFolder'
import { nodeFailureSentenceOf } from './utils/nodeFailureSentenceOf'
import { realOrSame } from './utils/realOrSame'
import {
  refreshSetupPieces,
  type SetupRefreshResult,
} from './utils/refreshSetupPieces'
import {
  PUT_FOLDER_IN_PLACE_OR_REMOVE_LINK,
  stepPastNoRealFolder,
} from './utils/stepPastNoRealFolder'
import { underSetupLock } from './utils/underSetupLock'

/** What the setup of Antigravity needs from the running window; tests pass their own. */
export interface AntigravitySetupInput {
  /** The install folder of Codebook, which holds `dist/claudeMcpBridge.js` and the bundled skill. */
  extensionPath: string
  /** Codebook's private storage, which holds the agent folder and the records of what Codebook placed. */
  storageRoot: string
  /** Resolves the external Node.js 24 or later the launcher and the bridge run on (the `codebook.nodeExecutable` setting), as the real path of the Node that passed the version check; the entry names exactly that path. */
  resolveNode: () => Promise<string>
  /** The folders this window opened; the setup refuses a Node inside one of them. */
  workspaceFolders?: readonly string[]
  /** The editor's `env.remoteName`: set in an SSH, WSL or container window, where the setup refuses and the window-load refresh does nothing. */
  remoteName?: string
  /** The home folder; tests pass a temporary one. */
  homeRoot?: string
  /** The operating system; tests pass their own. */
  platform?: NodeJS.Platform
  /** Opt-in flag from `codebook.skill.allowHomeDirectorySymlinks` (machine-local user setting only) allowing verified in-`$HOME` ancestor directory symlinks for managed skill operations. */
  allowHomeDirectorySymlinks?: boolean
}

/** What the learner reads on Windows, before anything is placed: the bridge names its window from the process listing, which Windows lacks. */
export const ANTIGRAVITY_WINDOWS_SENTENCE =
  "Codebook's Antigravity setup needs macOS or Linux in this version: the bridge names its Antigravity window from the process listing, which Windows does not have. Nothing was placed for Antigravity."

/** What the learner reads when no external Node.js 24 or later could be resolved; the failure's own text can carry the program's stderr, so it never reaches the learner. Nothing was placed. */
export const ANTIGRAVITY_NODE_FAILURE_SENTENCE =
  "Codebook could not find the program node, version 24 or later, which its Antigravity server runs on: Antigravity's own Node.js is older. Install Node.js 24 or later from nodejs.org (or set codebook.nodeExecutable to it), then run Codebook: Set Up AI Chat again. Nothing was placed for Antigravity."

/** What the learner reads in a remote window, before anything is placed: Codebook runs on the remote machine there, so the skill, the launcher and the record would be placed there, and the Agent panel on this machine can never start them. */
const ANTIGRAVITY_REMOTE_SENTENCE =
  "Codebook's Antigravity setup supports local windows only: in a remote window (SSH, WSL or a container) Codebook runs on the remote machine, where Antigravity's Agent panel cannot start its server. Nothing was placed for Antigravity."

/**
 * Refuses a Node that lies inside a folder this window opened: the entry names it in a user-wide file, so a reinstall of the project's dependencies that replaces or removes it changes what every Antigravity window starts.
 * Called by {@link setUpInOrder} once the Node passed its check, before anything is placed. Both sides are compared by their real paths, so a folder opened through a link counts too.
 * @param node - The Node the entry would name.
 * @param workspaceFolders - The folders this window opened.
 * @throws One sentence naming the program, that it lies inside the project, and the setting to change; nothing for a Node outside every opened folder.
 * @example await assertNodeOutsideProject('/usr/local/bin/node', ['/work/repo']) // resolves
 */
async function assertNodeOutsideProject(
  node: string,
  workspaceFolders: readonly string[],
): Promise<void> {
  const realNode = await realOrSame(node)
  const realFolders = await Promise.all(workspaceFolders.map(realOrSame))
  if (!realFolders.some((folder) => isInsideFolder(folder, realNode))) return
  throw new Error(
    `The Node.js program ${node} that Codebook's Antigravity server would run on lies inside the project you opened, where a reinstall of its dependencies can replace or remove it for every Antigravity window. Set Codebook: Node Executable to a Node.js 24 or later outside the project, then run Codebook: Set Up AI Chat again. Nothing was placed for Antigravity.`,
  )
}

/** What the learner reads when another window is changing the Antigravity setup at this moment. */
const ANTIGRAVITY_SETUP_BUSY_SENTENCE =
  'Another Codebook window is changing the Antigravity setup right now. Wait a moment, then run the command again.'

/** What the learner reads at window load when the external Node that the recorded Antigravity entry runs on can no longer be started (it was upgraded or removed): no path in it, and the one way out. */
const ANTIGRAVITY_NODE_GONE_SENTENCE =
  "The Node.js program that Codebook's Antigravity server runs on is no longer there. Run Codebook: Set Up AI Chat again."

/**
 * What a setup ended with. `ready`: the learner's file holds exactly the entry Codebook asks for. `waiting`: the file lacks it; Codebook placed its skill and launcher, wrote nothing in the file, and hands the learner the entry to put there.
 */
export type AntigravitySetupResult =
  | { state: 'ready' }
  | {
      state: 'waiting'
      /** The sentence of the notification: what was placed, the entry to paste and the next step. */
      message: string
      /** What **Copy Entry** copies: the whole file for a missing or empty one, the `mcpServers` member for a file of other settings, else the `codebook` member. */
      copyText: string
      /** The file **Open MCP Config** opens. */
      configPath: string
    }

/** Runs one Antigravity step after every earlier step of this window ended, whatever its outcome; a setup, a refresh and a removal of one window never run at once (the storage lock keeps other windows apart). @example await inStepOrder(() => setUpInOrder(input)) */
const inStepOrder = createStepOrder()

/**
 * Runs a whole setup or a whole removal under the one lock of the Antigravity setup, so another window's setup or removal never changes the skill, the launcher or the record between two steps of this one.
 * @param storageRoot - Codebook's private storage.
 * @param operation - The setup's or the removal's steps.
 * @returns What the operation returned.
 * @throws {@link ANTIGRAVITY_SETUP_BUSY_SENTENCE} while another window holds the lock; what the operation throws.
 * @example await antigravitySetupLock('/storage', () => removeUnderLock(input))
 */
const antigravitySetupLock = <Value>(
  storageRoot: string,
  operation: () => Promise<Value>,
): Promise<Value> =>
  underSetupLock(
    claudeMcpFolder(storageRoot, ANTIGRAVITY_LAUNCHER_HOST),
    ANTIGRAVITY_SETUP_BUSY_SENTENCE,
    operation,
  )

/**
 * Words the refusal for a `codebook` entry in the learner's file that is not the one Codebook asks for, and shows the entry that would be: what differs (never a value, which could be a credential), that Codebook changed nothing, and the two ways out.
 * @param differs - The parts of the entry that differ.
 * @param spec - The entry Codebook asks for.
 * @param wasHandedOut - Whether the record says Codebook handed out an entry that this one equals.
 * @param placed - Whether the skill and the launcher were placed before this look (the second look inside the lock), which the sentence says instead of "placed nothing".
 * @returns The error whose message is the sentence the learner reads; the file holds a server, so the member is what it names.
 * @example differentEntryRefusal(['its command'], spec, false, false).message // => 'The codebook entry in ~/.gemini/config/mcp_config.json is not the one Codebook needs (its command), and Codebook did not add it. …'
 */
function differentEntryRefusal(
  differs: string[],
  spec: AntigravityEntrySpec,
  wasHandedOut: boolean,
  placed: boolean,
): Error {
  const lead = wasHandedOut
    ? `The codebook entry in ${ANTIGRAVITY_MCP_CONFIG_LABEL} is the one Codebook handed out earlier, but it no longer matches this installation (${differs.join(', ')}).`
    : `The codebook entry in ${ANTIGRAVITY_MCP_CONFIG_LABEL} is not the one Codebook needs (${differs.join(', ')}), and Codebook did not add it.`
  const outcome = placed
    ? 'left the file as it is; its skill and launcher are already placed'
    : 'left the file as it is and placed nothing'
  return new Error(
    `${lead} Codebook ${outcome}. Replace the codebook server there with ${antigravityEntryOneLine(spec, 'servers')}, or delete that server (its key is "${CLAUDE_MCP_SERVER_NAME}" inside mcpServers), then run Codebook: Set Up AI Chat again.`,
  )
}

/**
 * Looks at the learner's file and refuses a `codebook` entry that is not the one Codebook asks for.
 * @param input - See {@link AntigravitySetupInput}.
 * @param spec - The entry Codebook asks for.
 * @param placed - Whether the skill and the launcher were placed before this look; a refusal then says they are, instead of "placed nothing".
 * @returns The reading, whose entry is `missing` or `expected`.
 * @throws The sentence of {@link readAntigravityConfig} for a file that cannot be used, or {@link differentEntryRefusal}.
 * @example await standingEntry(input, spec, false) // => { layout: 'empty', entry: 'missing' }
 */
async function standingEntry(
  input: AntigravitySetupInput,
  spec: AntigravityEntrySpec,
  placed: boolean,
): Promise<AntigravityConfigReading & { entry: 'missing' | 'expected' }> {
  const homeRoot = input.homeRoot ?? homedir()
  const purpose = placed ? 'setup-placed' : 'setup'
  const reading = await readAntigravityConfig(homeRoot, spec, purpose)
  if (reading.entry === 'missing' || reading.entry === 'expected')
    return { ...reading, entry: reading.entry }
  throw differentEntryRefusal(
    reading.entry.differs,
    spec,
    await isRecordedEntryStanding(input.storageRoot, homeRoot, purpose),
    placed,
  )
}

/**
 * Tells whether the `codebook` server in the learner's file is the entry Codebook handed out earlier, so a refusal words it as Codebook's own entry gone out of date and not as a server of the learner's.
 * Called by {@link standingEntry} for a server that differs from the entry this installation asks for. The record alone proves nothing: it says an entry was handed out, and the learner may have put a server of their own there since, so the file's server must equal the recorded entry too.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The home folder whose MCP config is read.
 * @param purpose - Which look of the setup this is, which words a refusal of the file.
 * @returns `true` when the record says `handed-out` and the file's `codebook` server equals the recorded command and arguments; `false` without a record, for a record that only waits and for a server that is not the recorded one.
 * @throws The sentence of {@link readAntigravityEntryRecord} for a record that cannot be read, or of {@link readAntigravityConfig} for a file that cannot be used.
 * @example await isRecordedEntryStanding('/storage', '/work/me', 'setup') // => false for a server of the learner's own
 */
async function isRecordedEntryStanding(
  storageRoot: string,
  homeRoot: string,
  purpose: Parameters<typeof readAntigravityConfig>[2],
): Promise<boolean> {
  const record = await readAntigravityEntryRecord(storageRoot)
  if (record?.state !== 'handed-out') return false
  const reading = await readAntigravityConfig(homeRoot, record, purpose)
  return reading.entry === 'expected'
}

/** What the learner reads at the end of every waiting sentence: the file must be saved, because Check Again reads the saved file and not the editor's unsaved text. */
const SAVE_THEN_CHECK_SENTENCE = 'Save the file, then choose Check Again.'

/** What the waiting sentence leads with when the answer before it was also waiting: the learner pressed Check Again (or ran the setup again) and the saved file still lacks the entry, most often because the paste was not saved. */
const STILL_WAITING_LEAD =
  "Check Again did not find Codebook's entry in the saved file. "

/**
 * Words what the learner reads while the entry is not in the file: what Codebook placed, what to put where, and the next step.
 * @param spec - The entry Codebook asks for.
 * @param layout - Which paste the learner needs: the whole file for a missing or empty one, the `mcpServers` member for a file of other settings, else the `codebook` member.
 * @param isStillWaiting - Whether the answer before this one was also waiting, so the sentence says the saved file still lacks the entry.
 * @returns The sentence, and the text **Copy Entry** copies.
 * @example describeWaiting(spec, 'empty', false) // => { message: 'Codebook placed its skill for Antigravity. To connect the Agent panel, put this in ~/.gemini/config/mcp_config.json, which is empty and which Codebook never writes: {...}. Copy Entry copies the whole file. Save the file, then choose Check Again.', copyText: '{\n  "mcpServers": {…' }
 */
function describeWaiting(
  spec: AntigravityEntrySpec,
  layout: AntigravityConfigReading['layout'],
  isStillWaiting: boolean,
): { message: string; copyText: string } {
  const lead = `${isStillWaiting ? STILL_WAITING_LEAD : ''}Codebook placed its skill for Antigravity.`
  const oneLine = antigravityEntryOneLine(spec, layout)
  if (layout === 'absent')
    return {
      message: `${lead} To connect the Agent panel, create ${ANTIGRAVITY_MCP_CONFIG_LABEL}, which does not exist yet and which Codebook never writes, with this content: ${oneLine}. Copy Entry copies the whole file. ${SAVE_THEN_CHECK_SENTENCE}`,
      copyText: antigravityFileText(spec),
    }
  if (layout === 'empty')
    return {
      message: `${lead} To connect the Agent panel, put this in ${ANTIGRAVITY_MCP_CONFIG_LABEL}, which is empty and which Codebook never writes: ${oneLine}. Copy Entry copies the whole file. ${SAVE_THEN_CHECK_SENTENCE}`,
      copyText: antigravityFileText(spec),
    }
  if (layout === 'other-settings')
    return {
      message: `${lead} Codebook left ${ANTIGRAVITY_MCP_CONFIG_LABEL} as it is, and never writes it. It holds no mcpServers yet, so to connect the Agent panel add this member at the top level of the file, beside your other settings: ${oneLine}. Copy Entry copies the member. ${SAVE_THEN_CHECK_SENTENCE}`,
      copyText: antigravityServersMemberText(spec),
    }
  return {
    message: `${lead} Codebook left ${ANTIGRAVITY_MCP_CONFIG_LABEL} as it is, and never writes it. To connect the Agent panel, add this member inside mcpServers there: ${oneLine}. Copy Entry copies the member. ${SAVE_THEN_CHECK_SENTENCE}`,
    copyText: antigravityMemberText(spec),
  }
}

/**
 * Sets Antigravity up for Codebook: the bundled skill in Antigravity's skills, the launcher in Codebook's storage, and a look at the learner's MCP config for the one `codebook` entry that starts it.
 * Called by **Codebook: Set Up AI Chat** in an Antigravity window, by **Check Again** and by every later setup; setup is repeatable. Codebook never writes the MCP config (the editor's own program overwrites a server of the same name without asking, so no write by Codebook can tell the learner's server from its own): when the entry is not there yet, the result carries the exact entry for the learner to paste. Before anything is placed the Node.js 24 or later check and the look at the file run, so a refusal leaves nothing behind; the skill comes first among the placements, so a refused skill leaves no launcher.
 * @param input - See {@link AntigravitySetupInput}.
 * @returns `ready` once the file holds exactly the entry (and the record says Codebook handed it out); `waiting` with the sentence and the text to copy while it does not (the record then says Codebook waits for that entry).
 * @throws {@link ANTIGRAVITY_REMOTE_SENTENCE} in a remote window, {@link ANTIGRAVITY_WINDOWS_SENTENCE} on Windows, {@link ANTIGRAVITY_NODE_FAILURE_SENTENCE}, the sentence of {@link assertNodeOutsideProject} for a Node inside an opened folder, the sentence for a file that cannot be used or a `codebook` entry that differs, the busy sentence, or the refusal sentence of the skill deployment.
 * @example await setUpAntigravity({ extensionPath, storageRoot, resolveNode }) // => { state: 'waiting', message: 'Codebook placed its skill for Antigravity. …', copyText: '{…}', configPath: '/work/me/.gemini/config/mcp_config.json' }
 */
export function setUpAntigravity(
  input: AntigravitySetupInput,
): Promise<AntigravitySetupResult> {
  return inStepOrder(() => setUpInOrder(input))
}

/** The body of {@link setUpAntigravity}, run when no other step of this window runs. */
async function setUpInOrder(
  input: AntigravitySetupInput,
): Promise<AntigravitySetupResult> {
  // An empty name is no remote.
  if (input.remoteName) throw new Error(ANTIGRAVITY_REMOTE_SENTENCE)
  if ((input.platform ?? process.platform) === 'win32')
    throw new Error(ANTIGRAVITY_WINDOWS_SENTENCE)
  // The entry names the Node that passed the version check by its real path, never a link of PATH: the entry goes into a user-wide file, and a link can lead somewhere else after a checkout or an install (Discussion 410).
  const node = await input.resolveNode().catch((error: unknown) => {
    throw new Error(
      nodeFailureSentenceOf(error, ANTIGRAVITY_NODE_FAILURE_SENTENCE),
    )
  })
  await assertNodeOutsideProject(node, input.workspaceFolders ?? [])
  const spec = antigravityEntrySpec(
    input.storageRoot,
    node,
    join(input.storageRoot, AGENT_STORAGE_DIRECTORY),
  )
  // The learner's file decides before anything is placed: a file that cannot be used, or a codebook server that is not Codebook's, leaves nothing behind.
  await standingEntry(input, spec, false)
  return antigravitySetupLock(input.storageRoot, async () => {
    const homeRoot = input.homeRoot ?? homedir()
    // What the answer before this setup was: a record that only waits means the learner was shown the entry and the saved file lacked it. A record that cannot be read stops the setup before anything is placed, so the new record never replaces it unseen.
    const isStillWaiting =
      (await readAntigravityEntryRecord(input.storageRoot))?.state === 'waiting'
    await deployAntigravitySkill(
      input.extensionPath,
      input.storageRoot,
      homeRoot,
      { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
    )
    await placeClaudeLauncher(
      input.storageRoot,
      claudeBridgePath(input.extensionPath),
      ANTIGRAVITY_LAUNCHER_HOST,
    )
    // Looked at again: the learner may have pasted the entry while the skill and the launcher were placed. A refusal now leaves them placed.
    const { layout, entry } = await standingEntry(input, spec, true)
    if (entry === 'expected') {
      await writeAntigravityEntryRecord(input.storageRoot, spec, 'handed-out')
      return { state: 'ready' }
    }
    await writeAntigravityEntryRecord(input.storageRoot, spec, 'waiting')
    return {
      state: 'waiting',
      configPath: antigravityMcpConfigPath(homeRoot),
      ...describeWaiting(spec, layout, isStillWaiting),
    }
  })
}

/**
 * Brings an earlier Antigravity setup to this installation after an extension update, with no program run and no Node lookup.
 * Called once at activation. The entry the learner pasted names the launcher in Codebook's storage, which an update never moves, so only the launcher's pointer follows this installation, and only when a setup placed a launcher. The skill is checked only while its receipt says it is installed, so a skill the learner removed with the removal command is never reported. When the entry's record says a look found the entry in the learner's file (a record that only waits is skipped, because nothing was pasted), the Node it names is checked for being startable: an upgrade or removal of a versioned Node leaves the entry with a command that no longer exists, and Antigravity then starts nothing and says nothing (Issue 412 experiment E1). Every piece is tried, and the first failure is thrown once all were tried.
 * @param input - See {@link AntigravitySetupInput}.
 * @returns `'none'` when this storage holds neither a launcher nor an installed skill, no piece failed, or this is a remote window or Windows; `'refreshed'` after the pieces were checked and brought current.
 * @throws The first failure: the launcher's lock or pointer, the sentence for a recorded Node that is gone ({@link ANTIGRAVITY_NODE_GONE_SENTENCE}), or the skill's refusal (an edited or deleted skill is the learner's choice, shown as one warning).
 * @example await refreshAntigravity(input) // => 'none'
 */
export function refreshAntigravity(
  input: AntigravitySetupInput,
): Promise<SetupRefreshResult> {
  return inStepOrder(() => refreshInOrder(input))
}

/**
 * Checks that the external Node recorded for Codebook's Antigravity entry can still be started.
 * Only an entry a look found in the learner's file (`handed-out`) is checked: while the record only waits, the learner never pasted the entry, so a gone Node is no failure of any server.
 * @param storageRoot - Codebook's private storage.
 * @throws {@link ANTIGRAVITY_NODE_GONE_SENTENCE} when the record names an entry found in the file whose command cannot be executed; nothing when no such record exists.
 * @example await verifyRecordedNode('/storage') // resolves while /usr/local/bin/node exists
 */
async function verifyRecordedNode(storageRoot: string): Promise<void> {
  const record = await readAntigravityEntryRecord(storageRoot)
  if (record?.state !== 'handed-out') return
  if (!(await isCommandStartable(record.command)))
    throw new Error(ANTIGRAVITY_NODE_GONE_SENTENCE)
}

/** The body of {@link refreshAntigravity}, run when no other step of this window runs. */
async function refreshInOrder(
  input: AntigravitySetupInput,
): Promise<SetupRefreshResult> {
  // A remote window's storage is the remote machine's, whose launcher and skill the Agent panel never starts.
  if (input.remoteName) return 'none'
  const homeRoot = input.homeRoot ?? homedir()
  // Windows does not run the runtime MCP bridge/launcher, but a Wiki-only skill placed by ensureAntigravityWikiSkill still needs its publisher path refreshed after extension upgrades; windows with no installed skill leave storage untouched and return 'none'.
  if ((input.platform ?? process.platform) === 'win32') {
    if (!(await hasInstalledAntigravitySkill(input.storageRoot, homeRoot)))
      return 'none'
    await verifyManagedAntigravitySkill(
      input.extensionPath,
      input.storageRoot,
      homeRoot,
      { allowHomeDirectorySymlinks: false },
    )
    return 'refreshed'
  }
  return refreshSetupPieces({
    refreshLauncher: () =>
      refreshClaudeLauncher(
        input.storageRoot,
        claudeBridgePath(input.extensionPath),
        ANTIGRAVITY_LAUNCHER_HOST,
      ),
    verifyRecordedNode: () => verifyRecordedNode(input.storageRoot),
    skill: {
      isInstalled: () =>
        hasInstalledAntigravitySkill(input.storageRoot, homeRoot),
      verify: () =>
        verifyManagedAntigravitySkill(
          input.extensionPath,
          input.storageRoot,
          homeRoot,
          { allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks },
        ),
    },
  })
}

/**
 * What the removal did with Codebook's record of its entry.
 * - `removed`: the entry is gone from the file, so Codebook forgot its record.
 * - `waiting-cleared`: the record only said Codebook waited for the entry, and the file holds none: Codebook stopped waiting.
 * - `record-cleared-entry-kept`: the file holds a `codebook` server that is not the one the record names (it was changed or replaced), so Codebook forgot its record and kept the learner's server.
 * - `waiting-cleared-entry-kept`: the record only said Codebook waited for the entry, and the file holds a `codebook` server that is not the one shown: Codebook stopped waiting and kept the learner's server.
 * - `manual-removal-needed`: the entry Codebook handed out or showed still stands; it and its record stay, and the learner removes the entry (Codebook never does) and runs the removal again.
 * - `not-installed`: no record existed.
 */
type AntigravityEntryRemoval = {
  entry:
    | 'removed'
    | 'waiting-cleared'
    | 'record-cleared-entry-kept'
    | 'waiting-cleared-entry-kept'
    | 'manual-removal-needed'
    | 'not-installed'
}

/** How the removal settles a record whose entry no longer stands in the file, by what the record said (Codebook only showed the entry, or a look found it there) and what the file holds now (no `codebook` server, or another one). */
const SETTLED_RECORD: Record<
  AntigravityEntryRecord['state'],
  Record<'missing' | 'other-server', AntigravityEntryRemoval['entry']>
> = {
  waiting: {
    missing: 'waiting-cleared',
    'other-server': 'waiting-cleared-entry-kept',
  },
  'handed-out': {
    missing: 'removed',
    'other-server': 'record-cleared-entry-kept',
  },
}

/** What **Codebook: Remove Antigravity Setup** did: the state of the entry and of the skill. */
type AntigravityRemoval = AntigravityEntryRemoval & {
  skill: Awaited<ReturnType<typeof removeManagedAntigravitySkill>>['status']
}

/**
 * Removes what Codebook placed for Antigravity: its skill, and its record of the MCP entry once the entry is gone. Codebook never removes the entry itself, never writes the MCP config and never runs the editor's program; the launcher stays in Codebook's own storage, where it starts nothing by itself.
 * Called by the removal command after the learner confirmed. The two steps run under one lock across windows. They are independent: both are tried, and a refusal of one is thrown after the other was attempted, saying so. The file is only read, and against the entry the record names (not against what this installation would ask for today).
 * @param input - See {@link AntigravitySetupInput}.
 * @returns The state of the entry and of the skill after removal.
 * @throws The first refusal (an edited skill, a file that cannot be read, the busy sentence), after the other piece was attempted; it says what became of that other piece: the skill removed, or the entry's record settled (forgotten, or kept while the entry stands, with the command that removes the entry).
 * @example await removeAntigravitySetup(input) // => { entry: 'manual-removal-needed', skill: 'removed' }
 */
export function removeAntigravitySetup(
  input: AntigravitySetupInput,
): Promise<AntigravityRemoval> {
  return inStepOrder(() =>
    antigravitySetupLock(input.storageRoot, () => removeUnderLock(input)),
  )
}

/** The folders on the way to the MCP config below the home folder, the upper one first; a link at one of them redirects the whole config. */
const ANTIGRAVITY_CONFIG_FOLDERS: readonly (readonly string[])[] = [
  ['.gemini'],
  ['.gemini', 'config'],
]

/** How a config folder is told apart before and after the read: its device and inode number, or this text for a folder that cannot be looked at (it is missing, or this account may not look at it). */
const CONFIG_FOLDER_NOT_THERE = 'not there'

/**
 * Refuses a removal whose way to the MCP config goes through a link, as the skill's removal refuses the same folders: the file the link leads to may not be the one Antigravity reads, so an entry found missing there proves nothing about the entry that stands in the real file. A link at `mcp_config.json` itself is no refusal (dotfiles tools keep the file as one, and {@link readAntigravityConfig} follows it).
 * Called by {@link settleEntryRecord} before the config is read, and again by {@link assertConfigFoldersUnchanged} after it. The sentence names the link as `~/…`, never a full path.
 * @param homeRoot - The home folder whose `.gemini/config` holds the MCP config.
 * @returns How each folder of the way stood, the upper one first, as the device and the inode number of the folder or `not there`; the caller compares them with a second look.
 * @throws One sentence naming the folder that is a link, saying that nothing was changed and the record was kept, with the step that frees the path; nothing for a folder that is a real folder, is missing or cannot be looked at (the read of the file words that).
 * @example await assertConfigFoldersNotRedirected('/work/me') // => ['12:3456', '12:3457'] unless /work/me/.gemini or /work/me/.gemini/config is a link
 */
async function assertConfigFoldersNotRedirected(
  homeRoot: string,
): Promise<string[]> {
  const standings: string[] = []
  for (const segments of ANTIGRAVITY_CONFIG_FOLDERS) {
    const status = await lstat(join(homeRoot, ...segments), {
      bigint: true,
    }).catch(() => undefined)
    // Only a link is refused here: a missing or unreadable folder is for the read of the file to word.
    if (!status?.isSymbolicLink()) {
      standings.push(
        status === undefined
          ? CONFIG_FOLDER_NOT_THERE
          : `${status.dev}:${status.ino}`,
      )
      continue
    }
    const step = stepPastNoRealFolder(
      status,
      PUT_FOLDER_IN_PLACE_OR_REMOVE_LINK,
      'Codebook: Remove Antigravity Setup',
    )
    throw new Error(
      `Codebook will not follow a redirected folder on the way to ${ANTIGRAVITY_MCP_CONFIG_LABEL}: ~/${segments.join('/')}. Codebook changed nothing and kept its record of the entry. ${step}`,
    )
  }
  return standings
}

/**
 * Refuses a removal whose way to the MCP config changed while the config was read: the read resolves the path on its own, so a folder swapped after the first look can make it find no entry in a place Antigravity does not read, and the record would be forgotten while the entry stands in the folder that was moved away.
 * Called by {@link settleEntryRecord} right after the read. A folder that became a link gets the sentence of {@link assertConfigFoldersNotRedirected}; one that is another folder than before, or is no longer there, or cannot be looked at now, gets the sentence that the folder changed.
 * @param homeRoot - The home folder whose `.gemini/config` holds the MCP config.
 * @param before - What {@link assertConfigFoldersNotRedirected} answered before the read.
 * @throws One sentence naming the folder that changed, saying that nothing was changed and the record was kept, and that the removal is to run again.
 * @example await assertConfigFoldersUnchanged('/work/me', before) // resolves while both folders are the ones the first look found
 */
async function assertConfigFoldersUnchanged(
  homeRoot: string,
  before: readonly string[],
): Promise<void> {
  const after = await assertConfigFoldersNotRedirected(homeRoot)
  for (const [index, segments] of ANTIGRAVITY_CONFIG_FOLDERS.entries()) {
    if (after[index] === before[index]) continue
    throw new Error(
      `A folder on the way to ${ANTIGRAVITY_MCP_CONFIG_LABEL} changed while Codebook read it: ~/${segments.join('/')}. Codebook changed nothing and kept its record of the entry. Run Codebook: Remove Antigravity Setup again.`,
    )
  }
}

/**
 * Settles Codebook's record against what the file holds now, without changing the file.
 * @param input - See {@link AntigravitySetupInput}.
 * @returns How the record ended ({@link AntigravityEntryRemoval}).
 * @throws The sentence of {@link readAntigravityConfig} for a file that cannot be used, of {@link assertConfigFoldersNotRedirected} for a config folder that is a link, or of {@link assertConfigFoldersUnchanged} for one that changed during the read; the record stays.
 * @example await settleEntryRecord(input) // => { entry: 'removed' } once the learner took the entry out
 */
async function settleEntryRecord(
  input: AntigravitySetupInput,
): Promise<AntigravityEntryRemoval> {
  const record = await readAntigravityEntryRecord(input.storageRoot)
  if (record === undefined) return { entry: 'not-installed' }
  const homeRoot = input.homeRoot ?? homedir()
  const foldersBefore = await assertConfigFoldersNotRedirected(homeRoot)
  const { entry } = await readAntigravityConfig(homeRoot, record, 'removal')
  // Checked before any outcome is acted on: the entry that was read may be from another folder than the one first looked at.
  await assertConfigFoldersUnchanged(homeRoot, foldersBefore)
  // The entry of the record still stands: only the learner (or their command) takes it away.
  if (entry === 'expected') return { entry: 'manual-removal-needed' }
  await dropAntigravityEntryRecord(input.storageRoot)
  return {
    entry:
      SETTLED_RECORD[record.state][
        entry === 'missing' ? 'missing' : 'other-server'
      ],
  }
}

/** The body of {@link removeAntigravitySetup}, run under the lock. */
async function removeUnderLock(
  input: AntigravitySetupInput,
): Promise<AntigravityRemoval> {
  const { status: skill, failure: skillFailure } = await captureSkillRemoval(
    () =>
      removeManagedAntigravitySkill(input.storageRoot, input.homeRoot, {
        allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks,
      }),
  )
  let entryFailure: Error | undefined
  const removal = await settleEntryRecord(input).catch(
    (error: Error): AntigravityEntryRemoval => {
      entryFailure = error
      return { entry: 'not-installed' }
    },
  )
  // Both pieces were refused: the learner reads both refusals, the skill's first, so the second is not met only at the next run.
  if (skillFailure && entryFailure)
    throw new Error(`${skillFailure.message} ${entryFailure.message}`)
  const failure = skillFailure ?? entryFailure
  if (failure) {
    // The refusal says what happened to the other piece: the entry's record is settled (and may be forgotten) even while the skill is refused.
    const entrySentence =
      skillFailure && !entryFailure
        ? ENTRY_REMOVAL_SENTENCES[removal.entry]
        : undefined
    const otherPiece =
      entryFailure && !skillFailure && skill === 'removed'
        ? ' The skill was removed.'
        : entrySentence === undefined
          ? ''
          : ` ${entrySentence}`
    throw new Error(`${failure.message}${otherPiece}`)
  }
  return { ...removal, skill }
}

/** What the learner reads about the entry once the removal settled Codebook's record of it: the entry is gone, or Codebook stopped waiting, or the server is the learner's now, worded by whether Codebook handed the entry out or only showed it (each with the record forgotten); or the entry still stands, with the command that removes it and the removal to run again. `not-installed` has no sentence. */
const ENTRY_REMOVAL_SENTENCES: Record<
  AntigravityEntryRemoval['entry'],
  string | undefined
> = {
  removed: `The codebook entry is gone from ${ANTIGRAVITY_MCP_CONFIG_LABEL}, so Codebook forgot its record of it.`,
  'waiting-cleared': `Codebook stopped waiting for the codebook entry it had shown you; ${ANTIGRAVITY_MCP_CONFIG_LABEL} holds none.`,
  'record-cleared-entry-kept': `Codebook forgot its record of the codebook entry it handed out: the codebook server in ${ANTIGRAVITY_MCP_CONFIG_LABEL} now is not that one (it was changed or replaced), so it is yours, Codebook keeps it, and nothing was removed.`,
  'waiting-cleared-entry-kept': `Codebook stopped waiting for the codebook entry it had shown you: the codebook server in ${ANTIGRAVITY_MCP_CONFIG_LABEL} is not that one, so it is yours, Codebook keeps it, and nothing was removed.`,
  'manual-removal-needed': `Codebook's codebook entry still stands in ${ANTIGRAVITY_MCP_CONFIG_LABEL}, and Codebook never removes it. Run ${ANTIGRAVITY_MCP_REMOVE_COMMAND} in a terminal, or delete that server from the file yourself; the Agent panel then loses Codebook's tools at the agent's next turn. Run Codebook: Remove Antigravity Setup again afterwards so Codebook forgets its record.`,
  'not-installed': undefined,
}

/**
 * Words what the learner reads after **Codebook: Remove Antigravity Setup** ended, naming only what the removal did. Codebook never removes its MCP entry, so no sentence says it did: an entry found gone is the learner's removal, and Codebook only forgot its record of it.
 * @param removal - What {@link removeAntigravitySetup} did.
 * @returns Nothing set up; or the skill removed, the record of an entry the learner already took out forgotten, or both; and while the entry still stands, the command that removes it (or deleting its key), when the Agent panel loses the tools, and the removal to run again.
 * @example antigravityRemovalMessage({ entry: 'removed', skill: 'not-installed' }) // => 'The codebook entry is gone from ~/.gemini/config/mcp_config.json, so Codebook forgot its record of it.'
 */
export function antigravityRemovalMessage(removal: AntigravityRemoval): string {
  const skillSentence =
    removal.skill === 'removed'
      ? 'Codebook removed its skill from Antigravity.'
      : undefined
  const sentences = [
    skillSentence,
    ENTRY_REMOVAL_SENTENCES[removal.entry],
  ].filter((sentence) => sentence !== undefined)
  // Nothing was done: say so, so the command never looks like it did nothing silently.
  if (sentences.length === 0)
    return 'Codebook had set up nothing in Antigravity.'
  return sentences.join(' ')
}

/**
 * Ensures Codebook's bundled skill is installed and current for Antigravity LLM Wiki runs without requiring or touching runtime/debug MCP setup or an external Node.js executable.
 *
 * Why: LLM Wiki generation and updates stay independent of live/replay MCP setup while sharing Antigravity's per-window step order and cross-window storage lock so a Wiki skill step never races with Set Up AI Chat, window-load refresh, or Remove Antigravity Setup. Remote windows refuse cleanly rather than pretending the local Agent panel's skill was verified or placed.
 * Trigger: called by `prepareManagedWikiSkill` in `extension.ts` before launching an Antigravity Wiki generate or update run.
 *
 * @param input.extensionPath - Installed extension directory holding the bundled skill.
 * @param input.storageRoot - Codebook's private global storage directory holding the skill receipt and setup lock.
 * @param input.remoteName - `vscode.env.remoteName`; when set, refuses with an actionable local-window sentence.
 * @param input.isAborted - Checked after verify fails and before deploying so an aborted step never writes the skill.
 * @param input.homeRoot - Optional home root override for tests.
 * @throws Local-window refusal in remote windows, ownership conflicts or unreadable receipt errors from {@link deployAntigravitySkill}, or {@link ANTIGRAVITY_SETUP_BUSY_SENTENCE} while another window holds the Antigravity setup lock.
 * @example await ensureAntigravityWikiSkill({ extensionPath, storageRoot, remoteName: undefined, isAborted: () => false })
 */
export function ensureAntigravityWikiSkill(input: {
  extensionPath: string
  storageRoot: string
  remoteName?: string
  isAborted: () => boolean
  homeRoot?: string
  allowHomeDirectorySymlinks?: boolean
}): Promise<void> {
  // In a remote window the extension runs on the remote host while Antigravity's Agent panel reads skills from the local machine's home directory, so Codebook cannot verify or place that skill here.
  if (input.remoteName)
    return Promise.reject(
      new Error(
        "Codebook's Antigravity LLM Wiki skill setup supports local windows only: in a remote window (SSH, WSL or a container) Codebook cannot verify or place Antigravity's local skill in ~/.gemini/config/skills/codebook/SKILL.md. Open a local Antigravity window to ready the skill, or ask the Agent panel manually.",
      ),
    )
  const homeRoot = input.homeRoot ?? homedir()
  const skillOptions = {
    allowHomeDirectorySymlinks: input.allowHomeDirectorySymlinks,
  }
  return inStepOrder(() => {
    // A step that was stopped or timed out while queued in this window must never acquire the lock or mutate the shared skill file.
    if (input.isAborted())
      return Promise.reject(new Error('Antigravity skill step aborted.'))
    return antigravitySetupLock(input.storageRoot, async () => {
      if (input.isAborted()) throw new Error('Antigravity skill step aborted.')
      try {
        await verifyManagedAntigravitySkill(
          input.extensionPath,
          input.storageRoot,
          homeRoot,
          skillOptions,
        )
      } catch (verifyError) {
        if (input.isAborted()) throw verifyError
        await deployAntigravitySkill(
          input.extensionPath,
          input.storageRoot,
          homeRoot,
          skillOptions,
        )
      }
    })
  })
}
