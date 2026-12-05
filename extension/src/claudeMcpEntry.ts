import { execFile } from 'node:child_process'
import {
  access,
  constants as fileModes,
  mkdir,
  readdir,
  readlink,
  realpath,
  rm,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'

import { z } from 'zod'

import { claudeMcpFolder } from './claudeMcpLauncher'
import {
  BYTES_PER_MIB,
  CLAUDE_CLI_TIMEOUT_MS,
  CLAUDE_CONFIG_LINK_HOPS_MAX,
  CLAUDE_MANAGED_FILE_MAX_BYTES,
  CLAUDE_MCP_RECORD_LIMIT_BYTES,
  CLAUDE_MCP_SERVER_NAME,
  CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES,
  CLAUDE_SETUP_CHECK_ENV,
  CLAUDE_USER_CONFIG_MAX_BYTES,
  claudeManagedExclusiveSentence,
  PRIVATE_DIRECTORY_MODE,
} from './constants'
import { atomicPrivateBytes } from './utils/atomicPrivateBytes'
import {
  readLinkedFileWithinLimit,
  refusalOfFailure,
  type LinkedFileRefusal,
} from './utils/readLinkedFileWithinLimit'
import { readRegularFileWithinLimit } from './utils/readRegularFileWithinLimit'
import { systemErrorCode } from './utils/systemErrorCode'

const executeFile = promisify(execFile)

/** The fields of the error `execFile` throws when a command exits non-zero, was killed or never started. */
const execFailureSchema = z.object({
  code: z.unknown(),
  killed: z.boolean().optional(),
  stdout: z.string().default(''),
  stderr: z.string().default(''),
})

/** The command and arguments of a stdio MCP entry, as Codebook asks Claude Code to run it. */
export interface ClaudeMcpEntrySpec {
  command: string
  args: string[]
}

/** What the record of the entry Codebook added holds: the entry, and the Claude Code configuration file it was added to (`configPath` as Codebook spelled it, `configTarget` with every link resolved). Both file fields are absent in a record written before they existed: that record never proves that Codebook added an entry ({@link isRecordedEntry}), because it cannot say which file it was written for; it only lets Codebook clear a record whose entry is gone from the one file it could mean ({@link receiptNamesConfig}). `pending` marks a record written before `claude mcp add` ran: it says what Codebook is about to add, not that it added it, and only a successful add with a read-back of the entry replaces it with a record without the mark ({@link settleSuccessfulAdd}); a record that still carries the mark never proves that Codebook added an entry either. */
export interface ClaudeMcpReceipt extends ClaudeMcpEntrySpec {
  configPath?: string
  configTarget?: string
  pending?: true
}

/** Which scope above the user scope declares a server named codebook, which Claude Code then uses in place of the user-scope one: `none`; `learner` for the learner's own scopes (the local scope of the home folder, the home `.mcp.json`), which the learner removes with `claude mcp remove` (said only while no `managed-mcp.json` stands: under one Claude Code loads none of them, {@link ClaudeMcpInspection.exclusiveManagedFile}); `organization` for a managed file, which Claude Code does not let the learner remove and which wins over the learner's scopes. */
type ShadowingScope = 'none' | 'learner' | 'organization'

/** What one look at Claude Code's MCP entries found: the entry named codebook, the configuration file it was read from, the scope that takes its place, and the `managed-mcp.json` that takes the user scope out of use. */
interface ClaudeMcpInspection {
  /** `'other'` while a scope above the user scope declares `codebook` (Claude Code uses that server first), whatever the user scope holds. */
  entry: ClaudeMcpEntrySpec | 'missing' | 'other'
  config: ClaudeConfigIdentity
  /** Which scope above the user scope declares `codebook`; a managed file wins over the learner's scopes ({@link readScopesAboveUser}). */
  shadowedBy: ShadowingScope
  /** The path of a readable `managed-mcp.json` that stands while no managed file declares `codebook`: Claude Code then loads no user-scope server at all, and none of the learner's other scopes either (the entry above stays as the file holds it). `undefined` when no such file stands. */
  exclusiveManagedFile: string | undefined
}

/** What the read of Claude Code's configuration file alone found: the file in effect, the entry in its user scope as the file holds it (whatever another scope declares), and whether the local scope of the home folder, which the same file keeps, declares `codebook`. The read after the confirmed record was written settles against this reading ({@link settleSuccessfulAdd}): a server of another scope neither holds nor hides the entry the record names, so no other file is read for it; the first read-back after `claude mcp add` and the removal read the user scope alone ({@link readUserEntryAlone}). */
interface ClaudeUserScopeReading {
  config: ClaudeConfigIdentity
  userEntry: ClaudeMcpEntrySpec | 'missing' | 'other'
  hasLocalEntry: boolean
}

/** What the look at the scopes above the user scope found: which of them declares `codebook`, and the `managed-mcp.json` that takes the user scope out of use ({@link ClaudeMcpInspection.exclusiveManagedFile}). */
interface ScopesAboveUser {
  shadowedBy: ShadowingScope
  exclusiveManagedFile: string | undefined
}

/**
 * What {@link ensureClaudeMcpEntry} did.
 * - `added`: no entry stood, and Codebook added its own.
 * - `current`: the entry already was the one wanted; a record that names it stays, and no record is written (when none named it, the learner added or changed the entry, and it stays the learner's; a record of another entry in the file in effect is deleted, because it names an entry that is gone, while a record of another file stays, because its entry may stand there). It is also the answer after a `claude mcp add` that exited non-zero and left an equal entry in the file it was aimed at: that entry is present, and no record claims it (an equal entry that stands only in another file is no result of that add: the setup refuses and says that the file changed).
 */
type ClaudeMcpEntryChange = 'added' | 'current'

/**
 * How {@link removeClaudeMcpEntry} ended. Codebook never runs `claude mcp remove`, so it never removes the entry itself.
 * - `removed`: the entry is gone from the file the record names, so Codebook cleared its record.
 * - `record-cleared`: a record of an earlier release, which names no file, was cleared because the file in effect holds no `codebook` server; the record cannot say which file the entry was added to, so Codebook cannot tell whether the entry is gone or stands in another configuration file, and it reports no removal.
 * - `record-cleared-entry-kept`: the record names the file in effect, but the server named `codebook` that stands there is no longer the entry Codebook added (the learner edited or replaced it), so the record named an entry that is gone: Codebook cleared the record, left the learner's server exactly as it is, and reports no removal.
 * - `manual-removal-needed`: the entry Codebook added still stands; it and its record stay, and the learner removes the entry with `claude mcp remove` (acting on the file `place` names) and runs the removal again.
 * - `not-installed`: no entry and no record existed (also a record that proved nothing, cleared).
 */
export type ClaudeMcpEntryRemoval =
  | {
      entry:
        | 'removed'
        | 'record-cleared'
        | 'record-cleared-entry-kept'
        | 'not-installed'
    }
  | { entry: 'manual-removal-needed'; place: ManualRemovalPlace }

/**
 * The file in Codebook's private storage that records the entry Codebook added to Claude Code.
 * @param storageRoot - Codebook's private storage.
 * @returns The record's path.
 * @example claudeEntryReceiptPath('/storage') // => '/storage/claude-mcp/entry.json'
 */
export const claudeEntryReceiptPath = (storageRoot: string): string =>
  join(claudeMcpFolder(storageRoot), 'entry.json')

/**
 * Quotes one argument for the manual command a refusal shows, so a path with a space or a shell character still pastes into a POSIX shell.
 * @param value - One argument of the entry.
 * @returns The value, in single quotes when it holds anything but letters, digits and `_@%+=:,./-`.
 * @example shellWord("/Library/Application Support/agent") // => "'/Library/Application Support/agent'"
 */
const shellWord = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`

/**
 * The command a learner can run by hand when Codebook cannot run `claude mcp add` itself.
 * @param spec - The entry Codebook wanted to add.
 * @returns The full `claude mcp add` command line.
 * @example manualAddCommand({ command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'] }) // => 'claude mcp add --scope user codebook -- /usr/bin/node /ext/dist/claudeMcpBridge.js /private/agent'
 */
export const manualAddCommand = (spec: ClaudeMcpEntrySpec): string =>
  `claude mcp add --scope user ${CLAUDE_MCP_SERVER_NAME} -- ${[spec.command, ...spec.args].map(shellWord).join(' ')}`

/** What the learner reads when no Claude Code program could be found; the exact manual command, in backticks and followed by more text, makes the setup finishable by hand. */
export const claudeProgramMissingSentence = (
  spec: ClaudeMcpEntrySpec,
): string =>
  `Codebook placed its skill but could not find the Claude Code program: it is not inside the Claude Code extension and no claude command is on PATH. Update the Claude Code extension, or add Codebook's MCP server yourself with \`${manualAddCommand(spec)}\` in a terminal.`

/** What the learner reads when a server named codebook exists that Codebook did not add, changed after it added it (an environment variable or any other field too), that lives outside the user scope or that stands in another Claude Code configuration file than the one Codebook added it to; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE = `A Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} already exists that Codebook did not add (or that was changed after it did, that lives outside the user scope, or that stands in another Claude Code configuration file than the one Codebook added it to), so Codebook keeps it. To let Codebook set it up, remove that server yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope), then run Codebook: Set Up AI Chat again.`

/** What the learner reads when Remove Managed Claude Code Setup meets a server that Codebook does not own; Codebook keeps it. */
export const CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE = `Codebook keeps the Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME}: it did not add it, it was changed after Codebook added it, it lives outside the user scope, or it stands in another Claude Code configuration file than the one Codebook added it to. Remove it yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope) if you want it gone.`

/** What the learner reads when one claude mcp command failed; the command's own output is left out on purpose. */
const cliFailedSentence = (verb: string): string =>
  `Codebook could not run claude mcp ${verb} for Claude Code. Run that command yourself to see why, then run Codebook: Set Up AI Chat again.`

/** The title of the setup command, which the refusal names when the setup (also after its failed `claude mcp add`) could not read Claude Code's configuration file. */
const SET_UP_COMMAND_TITLE = 'Codebook: Set Up AI Chat'

/** The title of the removal command, which the refusal names when the removal could not read Claude Code's configuration file. */
const REMOVE_COMMAND_TITLE = 'Codebook: Remove Managed Claude Code Setup'

/** The command a refusal tells the learner to run again: the one that ended with it. */
type RetryCommandTitle =
  typeof SET_UP_COMMAND_TITLE | typeof REMOVE_COMMAND_TITLE

/** The command that takes Codebook's server out of Claude Code's user scope. Codebook never runs it: `claude mcp remove` deletes by name, so it would delete whichever server holds that name when it runs, and only the learner knows that the server is the one to go. */
const MANUAL_REMOVE_COMMAND = `claude mcp remove ${CLAUDE_MCP_SERVER_NAME} --scope user`

/** What the learner reads when a managed file of the learner's organization provides a server named codebook: Claude Code uses it in place of a user-scope server of that name and does not let a learner remove a server an organization provides (https://code.claude.com/docs/en/managed-mcp), so no `claude mcp remove` is a way out, and Codebook adds nothing and keeps what stands. */
export const CLAUDE_MCP_ENTRY_ORGANIZATION_SENTENCE = `Your organization provides a Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} in a managed file, and Claude Code uses it in place of a server of that name in your user scope, so Codebook adds nothing and keeps your organization's server. Claude Code does not let you remove a server your organization provides: contact your administrator about it, then run Codebook: Set Up AI Chat again.`

/** Where the learner's manual `claude mcp remove` has to act so that it edits the file Codebook settled against: the configuration file as Codebook spells it, and the folder `CLAUDE_CONFIG_DIR` names for Codebook's own reads (the environment of the extension host), which a terminal may not share. */
interface ManualRemovalPlace {
  configPath: string
  /** The folder `CLAUDE_CONFIG_DIR` names (a relative one taken from the home folder); `undefined` when the variable is unset or empty. */
  configFolder: string | undefined
}

/**
 * Where the manual removal of an entry that stands in the configuration file in effect must act.
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry}, which hold the file they read and give the learner a command for it.
 * @param configPath - The configuration file in effect, as Codebook spells it.
 * @param homeRoot - The home folder, from which a relative `CLAUDE_CONFIG_DIR` is taken.
 * @returns The file and the folder `CLAUDE_CONFIG_DIR` names now.
 * @example manualRemovalPlace('/data/claude/.claude.json', '/home/me') // => { configPath: '/data/claude/.claude.json', configFolder: '/data/claude' } with CLAUDE_CONFIG_DIR=/data/claude
 */
const manualRemovalPlace = (
  configPath: string,
  homeRoot: string,
): ManualRemovalPlace => ({
  configPath,
  configFolder: claudeConfigPaths(homeRoot).namedFolder,
})

/**
 * Words the manual removal command together with the file it edits, so a terminal with another `CLAUDE_CONFIG_DIR` does not remove a server of another configuration file (and the learner's own `codebook` server there) while Codebook's stands on.
 * Called by {@link removeByHandSentence}, {@link replaceByHandSentence} and {@link unprovenEntrySentence}. With `CLAUDE_CONFIG_DIR` set for Codebook the command starts with that variable and its folder (quoted when it needs it, {@link shellWord}); without it the learner is told to run the command where the variable is not set.
 * @param place - The file the command must edit and the folder `CLAUDE_CONFIG_DIR` names.
 * @returns The clause that starts with "run", names the command, and ends with the file it edits in parentheses.
 * @example manualRemoveSteps({ configPath: '/data/claude/.claude.json', configFolder: '/data/claude' }) // => 'run CLAUDE_CONFIG_DIR=/data/claude claude mcp remove codebook --scope user in a terminal (it edits /data/claude/.claude.json, the file that holds the server)'
 * @example manualRemoveSteps({ configPath: '/home/me/.claude.json', configFolder: undefined }) // => 'run claude mcp remove codebook --scope user in a terminal where CLAUDE_CONFIG_DIR is not set (it edits /home/me/.claude.json, the file that holds the server)'
 */
function manualRemoveSteps(place: ManualRemovalPlace): string {
  const edits = `it edits ${place.configPath}, the file that holds the server`
  return place.configFolder === undefined
    ? `run ${MANUAL_REMOVE_COMMAND} in a terminal where CLAUDE_CONFIG_DIR is not set (${edits})`
    : `run CLAUDE_CONFIG_DIR=${shellWord(place.configFolder)} ${MANUAL_REMOVE_COMMAND} in a terminal (${edits})`
}

/**
 * What the learner reads after Remove Managed Claude Code Setup when the entry Codebook added still stands: Codebook keeps the entry and its record, and the learner removes the entry (in the file it stands in) and runs the removal again, which clears the record.
 * Called by {@link claudeRemovalMessage} through the removal's result, and by the removal that is refused after it kept the entry.
 * @param place - The file that holds the entry and the folder `CLAUDE_CONFIG_DIR` names.
 * @returns The sentence.
 * @example removeByHandSentence({ configPath: '/home/me/.claude.json', configFolder: undefined }) // => 'Codebook keeps its Claude Code MCP server named codebook, because it never removes a server itself: run claude mcp remove codebook --scope user in a terminal where CLAUDE_CONFIG_DIR is not set (it edits /home/me/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again so Codebook clears its record.'
 */
export const removeByHandSentence = (place: ManualRemovalPlace): string =>
  `Codebook keeps its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME}, because it never removes a server itself: ${manualRemoveSteps(place)}, then run ${REMOVE_COMMAND_TITLE} again so Codebook clears its record.`

/**
 * What the learner reads when Set Up AI Chat meets the entry Codebook added, which differs from the one this installation wants (another Node or storage): Codebook keeps it, because it never removes or replaces a server itself.
 * Called by {@link ensureClaudeMcpEntry}.
 * @param place - The file that holds the entry and the folder `CLAUDE_CONFIG_DIR` names.
 * @returns The sentence.
 * @example replaceByHandSentence({ configPath: '/home/me/.claude.json', configFolder: undefined }) // => "Codebook's Claude Code MCP server named codebook runs another Node or another storage than this setup wants, and Codebook never removes or replaces a server itself: run claude mcp remove codebook --scope user in a terminal where CLAUDE_CONFIG_DIR is not set (it edits /home/me/.claude.json, the file that holds the server), then run Codebook: Set Up AI Chat again."
 */
const replaceByHandSentence = (place: ManualRemovalPlace): string =>
  `Codebook's Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} runs another Node or another storage than this setup wants, and Codebook never removes or replaces a server itself: ${manualRemoveSteps(place)}, then run ${SET_UP_COMMAND_TITLE} again.`

/**
 * Words the refusal for a `codebook` server that equals Codebook's record, when the record cannot show that Codebook added it: it names no configuration file (an earlier release wrote it) or it was written before the add and never confirmed (Codebook stopped before it read the result). Codebook keeps the server and the record, and says it cannot tell who added the server, never that it did not add it.
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry} through {@link isUnprovenEntry}.
 * @param retryCommand - The command that ended with this refusal, which the learner runs again after the manual removal.
 * @param place - The file that holds the server and the folder `CLAUDE_CONFIG_DIR` names.
 * @returns The sentence, which names the manual command with the file it edits and the command to run again.
 * @example unprovenEntrySentence('Codebook: Remove Managed Claude Code Setup', { configPath: '/home/me/.claude.json', configFolder: undefined }) // => 'Codebook keeps the Claude Code MCP server named codebook and its record: … To take it away, run claude mcp remove codebook --scope user in a terminal where CLAUDE_CONFIG_DIR is not set (it edits /home/me/.claude.json, the file that holds the server), then run Codebook: Remove Managed Claude Code Setup again.'
 */
const unprovenEntrySentence = (
  retryCommand: RetryCommandTitle,
  place: ManualRemovalPlace,
): string =>
  `Codebook keeps the Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} and its record: the record cannot show that Codebook added this server (an earlier release wrote it without a configuration file, or Codebook stopped before it confirmed its own add), so Codebook cannot tell whether an earlier release added the server or you did. To take it away, ${manualRemoveSteps(place)}, then run ${retryCommand} again.`

/** How a refusal that a record names another configuration file than the one in effect spells the two files, and what the learner does to switch from one to the other. */
interface OtherConfigWords {
  /** The file the record names, as the sentence calls it. */
  recorded: string
  /** The file Claude Code uses now, as the sentence calls it. */
  active: string
  /** What the learner does to make the recorded file the one in effect again. */
  makeRecordedCurrent: string
  /** What the learner does to put the file in effect now back in effect after that. */
  makeActiveCurrent: string
}

/**
 * Words the two files of a refusal that a record names another configuration file than the one in effect, and the steps between them.
 * Called by {@link otherFileSentence} and {@link otherConfigSetupSentence}. When the two files have the same path (a dotfiles link was re-pointed), naming that path twice would send the learner to a place where `CLAUDE_CONFIG_DIR` cannot bring the recorded file back, so each file is named by what the link leads to, and the way back is to make the link lead there again.
 * @param recordedPath - The configuration file the record names, as Codebook spelled it.
 * @param recordedTarget - The file behind the links of `recordedPath` when the record was written (`undefined` only for a record that names no file, which no caller passes).
 * @param active - The configuration file Claude Code uses now.
 * @returns The words of both files and of the two steps.
 * @example otherConfigWords('/home/me/.claude.json', '/data/a.json', { path: '/home/me/.claude.json', target: '/data/b.json', fileId: '1:2' }).makeRecordedCurrent // => 'make /home/me/.claude.json lead to /data/a.json again'
 */
function otherConfigWords(
  recordedPath: string,
  recordedTarget: string | undefined,
  active: ClaudeConfigIdentity,
): OtherConfigWords {
  if (recordedPath === active.path && recordedTarget !== undefined)
    return {
      recorded: `${recordedTarget} (reached through ${recordedPath})`,
      active: `${active.target} (reached through ${active.path})`,
      makeRecordedCurrent: `make ${recordedPath} lead to ${recordedTarget} again`,
      makeActiveCurrent: `make ${active.path} lead to ${active.target} again`,
    }
  return {
    recorded: recordedPath,
    active: active.path,
    makeRecordedCurrent: `make ${recordedPath} the configuration file Claude Code uses (point CLAUDE_CONFIG_DIR back at its folder, or move the other file aside)`,
    makeActiveCurrent: `make ${active.path} the configuration file Claude Code uses again`,
  }
}

/**
 * Words the refusal of a removal whose record names another configuration file than the one Claude Code uses now: the entry may still stand in the recorded file, so Codebook does not clear the record, whatever the file in effect holds.
 * Called by {@link removeClaudeMcpEntry}. When the file in effect holds a `codebook` server, the sentence says that this server is not Codebook's and that Codebook leaves it alone: removing it settles nothing of the record, so the way out is the recorded file, never the server in front of the learner. The sentence never names the manual `claude mcp remove`: Codebook has not read the recorded file, and a server of the learner's own may have replaced the entry there while another file was in effect, which that command would delete by name. It sends the learner back to Codebook's own removal in the recorded file, which checks the entry ({@link isRecordedEntry}) and only then shows the command ({@link manualRemoveSteps}).
 * @param recordedPath - The configuration file the record names.
 * @param recordedTarget - The file behind the links of `recordedPath` that the record names.
 * @param active - The configuration file Claude Code uses now.
 * @param hasServerInActive - `true` when the user scope of the file in effect holds a server named codebook (of any shape), `false` when it holds none.
 * @returns The sentence, which names the file that must be in effect for the removal: the recorded path, or, when the same path now leads to another file, the file the link has to lead to again.
 * @example otherFileSentence('/home/me/.claude.json', '/home/me/.claude.json', { path: '/home/me/.claude/.config.json', target: '/home/me/.claude/.config.json', fileId: '1:2' }, false) // => 'Codebook added its Claude Code MCP server named codebook to /home/me/.claude.json, but Claude Code uses /home/me/.claude/.config.json now, where no such server stands, …'
 */
const otherFileSentence = (
  recordedPath: string,
  recordedTarget: string | undefined,
  active: ClaudeConfigIdentity,
  hasServerInActive: boolean,
): string => {
  const words = otherConfigWords(recordedPath, recordedTarget, active)
  const inActive = hasServerInActive
    ? `where a server named ${CLAUDE_MCP_SERVER_NAME} stands that is not Codebook's, so Codebook leaves that server alone, cannot tell whether its own still stands, and keeps its record`
    : `where no such server stands, so Codebook cannot tell whether it still stands and keeps its record`
  return `Codebook added its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} to ${words.recorded}, but Claude Code uses ${words.active} now, ${inActive}: ${words.makeRecordedCurrent}, then run ${REMOVE_COMMAND_TITLE} again there. Codebook shows the command that takes its server away only once that run has checked that the server standing in that file is the one Codebook added.`
}

/**
 * Words the refusal of a setup that would add the entry while the record names another configuration file than the one Claude Code uses now: a second add would overwrite the one record, and the entry in the recorded file would lose it.
 * Called by {@link ensureClaudeMcpEntry}. The way out has more steps than the removal's: the removal runs in the recorded file first, so that Codebook checks the entry there before it shows the command that takes it away (the sentence never names `claude mcp remove` itself, see {@link otherFileSentence}), and runs again after the entry is gone, while that file is in effect, because it is the removal that clears the record; a setup run there instead adds the entry to the recorded file again, and a setup run in the other file stays refused while the record stands.
 * @param recordedPath - The configuration file the record names.
 * @param recordedTarget - The file behind the links of `recordedPath` that the record names.
 * @param active - The configuration file Claude Code uses now.
 * @returns The sentence, which names the recorded file and tells the learner to make it the one in effect, run Codebook's removal there, run the command it shows, run the removal again so that it clears the record, and only then set up in the file in effect now.
 * @example otherConfigSetupSentence('/home/me/.claude.json', '/home/me/.claude.json', { path: '/data/claude-b/.claude.json', target: '/data/claude-b/.claude.json', fileId: '1:2' }) // => 'Codebook added its Claude Code MCP server named codebook to /home/me/.claude.json and still holds its record of it …'
 */
const otherConfigSetupSentence = (
  recordedPath: string,
  recordedTarget: string | undefined,
  active: ClaudeConfigIdentity,
): string => {
  const words = otherConfigWords(recordedPath, recordedTarget, active)
  return `Codebook added its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} to ${words.recorded} and still holds its record of it, but Claude Code uses ${words.active} now, so Codebook adds nothing there: a second server would overwrite that record. To set up there instead, ${words.makeRecordedCurrent}, run ${REMOVE_COMMAND_TITLE} there (it checks that the server standing in that file is the one Codebook added, and only then shows the command that takes it away), run that command, run ${REMOVE_COMMAND_TITLE} again while that file is in effect so that Codebook clears its record, then ${words.makeActiveCurrent} and run ${SET_UP_COMMAND_TITLE}.`
}

/** What the read of Claude Code's configuration file says about the file when it gives no answer, each as the end of "its configuration file <path> …": one clause for the one case that happened. */
const CONFIG_FILE_NO_READ_RIGHT_CLAUSE = 'is not readable by your account'
const CONFIG_FILE_NOT_REGULAR_CLAUSE = 'is not a regular file'
const CONFIG_FILE_NOT_JSON_CLAUSE = 'is not JSON'
const CONFIG_FILE_WRONG_SHAPE_CLAUSE =
  "is not shaped like Claude Code's configuration"
const CONFIG_FILE_FAILED_READ_CLAUSE = 'could not be read'
const CONFIG_FILE_CHANGED_CLAUSE =
  'was replaced, or linked to another file, while Codebook worked on it'
const CONFIG_FILE_CHANGED_WHILE_READ_CLAUSE = 'changed while Codebook read it'

/** What the learner does after a refusal: `fix-or-move` suits a file that can be repaired or put aside, `fix-in-place` Claude Code's own configuration file when it exists but gives no answer (it holds the learner's other servers, sign-in and per-project state, so it is repaired where it stands or restored from a backup to the same path, never moved), `leave-in-place` the same file when it is only too large, `run-again` a file that was fine and only changed under Codebook's hands. */
type ConfigRemedy =
  'fix-or-move' | 'fix-in-place' | 'leave-in-place' | 'run-again'

/**
 * Words what the learner does after a refusal, as the sentence that ends it.
 * Called by {@link unreadableConfigError}. A move of `.claude.json` signs the learner out of Claude Code and drops its other servers and per-project state, so no refusal about that file that stands and holds data tells the learner to move it: a file that is too large is made smaller, any other is repaired where it stands or restored from a backup to the same path.
 * @param remedy - Which way out the refusal names.
 * @param retryCommand - The command that ended with the refusal, which the learner runs again.
 * @returns The closing sentence.
 * @example remedyWords('run-again', 'Codebook: Set Up AI Chat') // => 'Run Codebook: Set Up AI Chat again.'
 */
function remedyWords(
  remedy: ConfigRemedy,
  retryCommand: RetryCommandTitle,
): string {
  if (remedy === 'run-again') return `Run ${retryCommand} again.`
  if (remedy === 'fix-in-place')
    return `Do not move it: Claude Code keeps your other servers, your sign-in and its per-project state in that file, and a moved file signs you out. Fix it where it stands, or restore it from a backup to the same path, then run ${retryCommand} again.`
  if (remedy === 'leave-in-place')
    return `Do not move it: Claude Code keeps your sign-in and its per-project state in that file, and a moved file signs you out. Make it smaller (its per-project history is what grows it), then run ${retryCommand} again.`
  return `Fix or move that file, then run ${retryCommand} again.`
}

/**
 * Words the refusal for a Claude Code configuration file that gives no answer: Codebook cannot tell whether Claude Code holds a server named codebook, at the start of a setup or a removal (the entry and the file stay as they are) and after a failed `claude mcp add` (the entry may or may not stand, so Codebook keeps its record of it and a second setup settles it). The same sentence refuses a `.mcp.json` of the home folder and a managed file of an organization that give no answer.
 * Called by the reads of Claude Code's files ({@link readClaudeJsonFile}, {@link declarationInJsonFile}, {@link dropInFileNames}, {@link inspectClaudeMcp}) and by the checks around `claude mcp add` ({@link confirmStillMissing}, {@link settleSuccessfulAdd}), which know the file and the case that happened; the remedy is one that can work ({@link remedyWords}).
 * @param path - The file as Codebook spells it (a link is named, not its target).
 * @param clause - The one case that happened: one of the `CONFIG_FILE_…_CLAUSE` texts, or the clause of {@link refusalWords}.
 * @param retryCommand - The command that ended with this refusal, which the learner runs again.
 * @param remedy - The way out the sentence names; `fix-or-move` unless the file is Claude Code's own configuration file (`fix-in-place`, `leave-in-place` when it is too large) or only changed meanwhile (`run-again`).
 * @returns The error whose message is the sentence the learner reads.
 * @example unreadableConfigError('/home/me/.mcp.json', 'is not JSON', 'Codebook: Set Up AI Chat').message // => "Codebook could not tell whether Claude Code has a server named codebook: its configuration file /home/me/.mcp.json is not JSON. Fix or move that file, then run Codebook: Set Up AI Chat again."
 * @example unreadableConfigError('/home/me/.claude.json', 'is not JSON', 'Codebook: Set Up AI Chat', 'fix-in-place').message // => "… its configuration file /home/me/.claude.json is not JSON. Do not move it: … Fix it where it stands, or restore it from a backup to the same path, then run Codebook: Set Up AI Chat again."
 */
const unreadableConfigError = (
  path: string,
  clause: string,
  retryCommand: RetryCommandTitle,
  remedy: ConfigRemedy = 'fix-or-move',
): Error =>
  new Error(
    `Codebook could not tell whether Claude Code has a server named ${CLAUDE_MCP_SERVER_NAME}: its configuration file ${path} ${clause}. ${remedyWords(remedy, retryCommand)}`,
  )

/** The size limit and the remedies of one kind of JSON file that Codebook reads of Claude Code. */
interface JsonFileKind {
  limitBytes: number
  /** The way out when the file is a regular file that stands and gives no answer (no read right, a failed read, no JSON, not shaped like Claude Code's). */
  damagedRemedy: ConfigRemedy
  tooLargeRemedy: ConfigRemedy
}

/** Claude Code's own configuration file: large because it keeps per-project history, and never to be moved (the sign-in, the learner's other servers and the per-project state live in it): a damaged one is fixed where it stands or restored from a backup to the same path. */
const CLAUDE_CONFIG_KIND: JsonFileKind = {
  limitBytes: CLAUDE_USER_CONFIG_MAX_BYTES,
  damagedRemedy: 'fix-in-place',
  tooLargeRemedy: 'leave-in-place',
}

/** A `.mcp.json` of the home folder, which holds a few servers. */
const HOME_MCP_FILE_KIND: JsonFileKind = {
  limitBytes: CLAUDE_PROJECT_MCP_FILE_LIMIT_BYTES,
  damagedRemedy: 'fix-or-move',
  tooLargeRemedy: 'fix-or-move',
}

/** A managed file of an organization (`managed-mcp.json`, `managed-settings.json`, a file of `managed-settings.d`). */
const MANAGED_FILE_KIND: JsonFileKind = {
  limitBytes: CLAUDE_MANAGED_FILE_MAX_BYTES,
  damagedRemedy: 'fix-or-move',
  tooLargeRemedy: 'fix-or-move',
}

/**
 * Words why a file that exists gave no bytes, as the clause and the remedy of its refusal.
 * Called by {@link readClaudeJsonFile}.
 * @param refusal - What {@link readLinkedFileWithinLimit} found.
 * @param kind - The kind of file, which names its size limit and the remedies of a file that is damaged and of one that is too large.
 * @returns The end of "its configuration file <path> …" and the way out.
 * @example refusalWords('too-large', HOME_MCP_FILE_KIND) // => { clause: 'is larger than 1 MiB', remedy: 'fix-or-move' }
 */
function refusalWords(
  refusal: LinkedFileRefusal,
  kind: JsonFileKind,
): { clause: string; remedy: ConfigRemedy } {
  if (refusal === 'no-read-right')
    return {
      clause: CONFIG_FILE_NO_READ_RIGHT_CLAUSE,
      remedy: kind.damagedRemedy,
    }
  // A folder, a pipe or a device at the path holds none of the learner's data, so putting it aside costs nothing.
  if (refusal === 'not-regular')
    return { clause: CONFIG_FILE_NOT_REGULAR_CLAUSE, remedy: 'fix-or-move' }
  if (refusal === 'too-large')
    return {
      clause: `is larger than ${kind.limitBytes / BYTES_PER_MIB} MiB`,
      remedy: kind.tooLargeRemedy,
    }
  // A file that kept changing under the read is no file to fix or move: Claude Code rewrites its own file, so the command only needs to run again.
  if (refusal === 'changed')
    return {
      clause: CONFIG_FILE_CHANGED_WHILE_READ_CLAUSE,
      remedy: 'run-again',
    }
  return { clause: CONFIG_FILE_FAILED_READ_CLAUSE, remedy: kind.damagedRemedy }
}

/**
 * Finds the Claude Code program that can manage MCP entries: the one the Claude Code extension ships, else a `claude` command on PATH.
 * Called by the Claude Code setup and its removal; the extension's own copy is preferred because it is the version of the chat the learner uses.
 * @param extensionPath - The install folder of the Claude Code extension, or `undefined` when it is not installed.
 * @param platform - The operating system; tests pass their own.
 * @returns The path of the extension's program, `claude` when PATH has one, `undefined` when neither runs.
 * @example await locateClaudeProgram('/ext/anthropic.claude-code-2.1.335-darwin-arm64') // => '/ext/anthropic.claude-code-2.1.335-darwin-arm64/resources/native-binary/claude'
 */
export async function locateClaudeProgram(
  extensionPath: string | undefined,
  platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
  if (extensionPath) {
    const shipped = join(
      extensionPath,
      'resources',
      'native-binary',
      platform === 'win32' ? 'claude.exe' : 'claude',
    )
    const isRunnable = await access(shipped, fileModes.X_OK).then(
      () => true,
      () => false,
    )
    if (isRunnable) return shipped
  }
  // The learner's own command: only a program that answers --version counts.
  const onPath = await executeFile('claude', ['--version'], {
    timeout: CLAUDE_CLI_TIMEOUT_MS,
    killSignal: 'SIGKILL',
    windowsHide: true,
  }).then(
    () => true,
    () => false,
  )
  return onPath ? 'claude' : undefined
}

/**
 * Runs one `claude mcp` command from the home folder, so a project's own `.mcp.json` is never read or written.
 * Called by {@link addRecordedEntry}, for `add` only: Codebook never runs `claude mcp remove`, which deletes by name whatever server holds the name when it runs. The entry is never read through a command ({@link readClaudeMcpEntry} reads Claude Code's configuration file), because `claude mcp get` and `claude mcp list` start every server they show.
 * Every call carries {@link CLAUDE_SETUP_CHECK_ENV}: the bridge that sees this variable ends at once instead of waiting 15 seconds for a window it cannot name, should Claude Code start the entry's server as a health check.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param args - The arguments after `claude mcp`.
 * @param homeRoot - The folder the command runs in.
 * @returns The command's stdout and stderr, also when it exited non-zero (`claude mcp add` of a name that exists does).
 * @throws A fixed sentence naming the verb, when the command could not start or timed out.
 * @example await runClaudeMcp('claude', ['add', '--scope', 'user', 'codebook', '--', '/usr/bin/node', '/storage/claude-mcp/launcher.cjs'], '/home/me') // => { output: 'Added stdio MCP server codebook to user config', failed: false }
 */
async function runClaudeMcp(
  program: string,
  args: string[],
  homeRoot: string,
): Promise<{ output: string; failed: boolean }> {
  try {
    const { stdout, stderr } = await executeFile(program, ['mcp', ...args], {
      cwd: homeRoot,
      timeout: CLAUDE_CLI_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      windowsHide: true,
      env: { ...process.env, [CLAUDE_SETUP_CHECK_ENV]: '1' },
    })
    return { output: `${stdout}\n${stderr}`, failed: false }
  } catch (error) {
    const result = execFailureSchema.safeParse(error)
    // A command that ran and exited non-zero still answered; one that never started or was killed did not.
    if (
      !result.success ||
      typeof result.data.code !== 'number' ||
      result.data.killed
    )
      throw new Error(cliFailedSentence(args[0] ?? ''))
    return {
      output: `${result.data.stdout}\n${result.data.stderr}`,
      failed: true,
    }
  }
}

/** The user scope of Claude Code's configuration file (`.claude.json`): the top-level `mcpServers` (Claude Code's MCP documentation, "Find your configuration on disk"). A key that is present and no object makes the file unreadable here; every other key, `projects` included, is left alone. */
const claudeUserScopeSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
})

/** The parts of Claude Code's configuration file (`.claude.json`) that hold MCP servers: the user scope ({@link claudeUserScopeSchema}) and the local scope of each folder under `projects.<folder>.mcpServers`. A key that is present and no object makes the file unreadable here; every other key is left alone. */
const claudeConfigSchema = claudeUserScopeSchema.extend({
  projects: z.record(z.string(), z.unknown()).optional(),
})

/** A JSON object of any keys: the top level of a `.mcp.json` or a managed file, and the table of servers in it. A list, a text or a number is no such object. */
const jsonObjectSchema = z.record(z.string(), z.unknown())

/** One folder's entry of `projects` in Claude Code's configuration file; only its local-scope servers matter here. */
const claudeProjectSchema = z.object({
  mcpServers: z.record(z.string(), z.unknown()).optional(),
})

/** The user-scope server named codebook when it is a stdio server Codebook could have added: `type` is absent or `stdio`, `command` is a string, `args` is absent or a list of strings, and `env` is absent or an object (an object with a key is checked after the parse). Strict: a key other than these four (`alwaysLoad`, `headers`, …) is a learner's edit, and a server that carries one is not Codebook's shape, so no setup replaces it and no removal deletes it. `claude mcp add --scope user` writes exactly `type`, `command`, `args` and `env` (Claude Code 2.1.336). */
const claudeUserServerSchema = z.strictObject({
  type: z.literal('stdio').optional(),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.unknown()).optional(),
})

/** What the look at Claude Code's configuration file found: whether the home folder's local scope holds a server named codebook, and the user-scope servers by name. */
interface ClaudeConfigServers {
  hasLocalEntry: boolean
  userServers: Record<string, unknown>
}

/** The two files Claude Code can keep its configuration in for a run in the home folder: the older name and the current one, and the folder `CLAUDE_CONFIG_DIR` names when it is set. */
interface ClaudeConfigPaths {
  olderPath: string
  currentPath: string
  /** The folder `CLAUDE_CONFIG_DIR` names (a relative one taken from the home folder); `undefined` when the variable is unset or empty. */
  namedFolder: string | undefined
}

/** Which configuration file is in effect, and what shows that it is still that file: `path` as Codebook spells it, `target` with every link resolved (for a file that does not exist yet, the real path of its folder plus its name), and `fileId` (device and inode number) of the file that was read, `undefined` when no file stands. */
interface ClaudeConfigIdentity {
  path: string
  target: string
  fileId: string | undefined
}

/** One JSON file of Claude Code after it was read: where it is, which file it is and its parsed JSON, whose shape is not checked yet. */
interface ClaudeJsonFile {
  path: string
  target: string
  fileId: string
  json: unknown
}

/** The configuration file Claude Code uses, after it was read: its identity and its parsed JSON (an empty object when no file exists). */
interface ClaudeConfigFile {
  identity: ClaudeConfigIdentity
  json: unknown
}

/**
 * The paths of the files Claude Code can keep its configuration in, as the `claude` program resolves them for a run in the home folder (Claude Code's "Two Claude Code config files exist" help): `.config.json` in the configuration folder, an older name that Claude Code uses in place of `.claude.json` whenever that file exists, and `.claude.json` in the folder `CLAUDE_CONFIG_DIR` names (the environment Codebook gives the program is its own), else in the home folder. The configuration folder is `CLAUDE_CONFIG_DIR` when that variable is set, else `.claude` in the home folder.
 * Called by {@link readClaudeConfig}, {@link receiptNamesConfig} and {@link manualRemovalPlace}.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands; a relative `CLAUDE_CONFIG_DIR` is taken from it.
 * @returns The older and the current path, and the folder `CLAUDE_CONFIG_DIR` names (`undefined` when the variable is unset or empty).
 * @example claudeConfigPaths('/home/me') // => { olderPath: '/home/me/.claude/.config.json', currentPath: '/home/me/.claude.json', namedFolder: undefined } (with CLAUDE_CONFIG_DIR unset)
 */
function claudeConfigPaths(homeRoot: string): ClaudeConfigPaths {
  const configFolder = process.env.CLAUDE_CONFIG_DIR
  const namedFolder = configFolder ? resolve(homeRoot, configFolder) : undefined
  return {
    olderPath: join(namedFolder ?? join(homeRoot, '.claude'), '.config.json'),
    currentPath: join(namedFolder ?? homeRoot, '.claude.json'),
    namedFolder,
  }
}

/**
 * Reads one JSON file of Claude Code through a link at its path, as the file {@link readLinkedFileWithinLimit} found: the resolved path is opened once and refuses a link swapped in after the resolution. Codebook writes nothing there, so a dotfiles link is read, never replaced.
 * Called for Claude Code's configuration file ({@link readClaudeConfig}), the home folder's `.mcp.json` and the managed files ({@link declarationInJsonFile}). Every way the file gives no answer (a folder, a pipe, no read right, a size over the limit, an empty file, text that is no JSON, a file that vanished after its resolution) is a refusal.
 * @param path - The file's path as Codebook spells it.
 * @param kind - The size limit and the remedy of a file that is too large.
 * @param retryCommand - The command a refusal names.
 * @param mayBeAbsent - `true` when nothing at the path is no failure (the answer is `undefined`); `false` when the caller saw the file stand a moment ago, so its absence is a change under Codebook's hands and refuses.
 * @returns The path, its resolved path, the identity of the opened file and its parsed JSON (its shape is not checked here), or `undefined` for a path with nothing behind it when `mayBeAbsent` is `true`.
 * @throws The refusal of {@link unreadableConfigError}, worded for the case that happened.
 * @example await readClaudeJsonFile('/home/me/.claude.json', CLAUDE_CONFIG_KIND, 'Codebook: Set Up AI Chat', true) // => { path: '/home/me/.claude.json', target: '/data/dotfiles/claude.json', fileId: '16777230:9786241', json: { mcpServers: {} } }
 */
async function readClaudeJsonFile(
  path: string,
  kind: JsonFileKind,
  retryCommand: RetryCommandTitle,
  mayBeAbsent: boolean,
): Promise<ClaudeJsonFile | undefined> {
  const read = await readLinkedFileWithinLimit(path, kind.limitBytes)
  if (read.status === 'absent') {
    if (mayBeAbsent) return undefined
    throw unreadableConfigError(
      path,
      CONFIG_FILE_CHANGED_CLAUSE,
      retryCommand,
      'run-again',
    )
  }
  if (read.status === 'refused') {
    const { clause, remedy } = refusalWords(read.refusal, kind)
    throw unreadableConfigError(path, clause, retryCommand, remedy)
  }
  try {
    return {
      path,
      target: read.target,
      fileId: read.fileId,
      json: JSON.parse(read.bytes.toString('utf8')),
    }
  } catch {
    throw unreadableConfigError(
      path,
      CONFIG_FILE_NOT_JSON_CLAUSE,
      retryCommand,
      kind.damagedRemedy,
    )
  }
}

/**
 * Tells whether a path exists the way Claude Code asks (`existsSync`): through links, and any failure (a missing parent, a link loop, no right to look) reads as "not there".
 * Called by {@link readClaudeConfig} to choose between the two names of the configuration file as Claude Code does.
 * @param path - The path to look at.
 * @returns `true` when the path can be reached, else `false`.
 * @example await pathExists('/home/me/.claude/.config.json') // => false for a `.claude` that is a file
 */
const pathExists = (path: string): Promise<boolean> =>
  access(path, fileModes.F_OK).then(
    () => true,
    () => false,
  )

/**
 * The real path of a file that does not exist: where it will stand once Claude Code creates it, so a record can name it before it exists.
 * Called by {@link readClaudeConfig} for a configuration file that is not there. A path that is a dotfiles link to a file that is not created yet leads Claude Code's write to the link's own target, so the links are followed (a relative link from the real folder that holds it, as the system does) up to {@link CLAUDE_CONFIG_LINK_HOPS_MAX}; the real path of the last folder plus its name is the answer.
 * @param path - A path with nothing behind it, or a link to nothing.
 * @param hopsLeft - How many more links may be followed; the callers leave the limit.
 * @returns The path with the links of its folders resolved and a dangling link followed to its end; the path as given when its folder cannot be resolved either; the last path reached when the chain of links is longer than the limit or loops.
 * @example await absentTarget('/tmp/home/.claude.json') // => '/private/tmp/home/.claude.json' on macOS
 * @example await absentTarget('/home/me/.claude.json') // => '/data/dotfiles/claude.json' when .claude.json is a link to /data/dotfiles/claude.json that does not exist yet
 */
async function absentTarget(
  path: string,
  hopsLeft = CLAUDE_CONFIG_LINK_HOPS_MAX,
): Promise<string> {
  const folder = await realpath(dirname(path)).catch(() => dirname(path))
  const here = join(folder, basename(path))
  const link = await readlink(here).catch(() => undefined)
  // Nothing links further, or the chain is too long (or loops): the file is taken to stand here.
  if (link === undefined || hopsLeft === 0) return here
  return absentTarget(resolve(folder, link), hopsLeft - 1)
}

/**
 * Reads the configuration file Claude Code uses: `.config.json` of the configuration folder when it exists, else `.claude.json`.
 * Called by {@link inspectClaudeMcp}. Claude Code picks the older `.config.json` by whether it exists (`existsSync`, so any failure to reach it means "not there") and then uses it in place of `.claude.json`, so what the other file holds is not in effect. Once that file is chosen, a failure to read it is no answer and never falls back to `.claude.json`, which would judge the entry by a file Claude Code does not use; so does a file that vanishes after it was chosen.
 * @param homeRoot - The home folder.
 * @param retryCommand - The command a refusal names.
 * @returns The active file with its parsed JSON and its identity; an empty object at the current path when neither file exists, because Claude Code then holds no server of any scope.
 * @throws The refusal of {@link unreadableConfigError} for a chosen file that gives no answer.
 * @example await readClaudeConfig('/home/me', 'Codebook: Set Up AI Chat') // => { identity: { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: undefined }, json: {} } with neither file
 */
async function readClaudeConfig(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
): Promise<ClaudeConfigFile> {
  const { olderPath, currentPath } = claudeConfigPaths(homeRoot)
  // The older name wins whenever it can be reached, so the current name is not read then.
  const isOlderChosen = await pathExists(olderPath)
  const file = await readClaudeJsonFile(
    isOlderChosen ? olderPath : currentPath,
    CLAUDE_CONFIG_KIND,
    retryCommand,
    !isOlderChosen,
  )
  if (file === undefined)
    return {
      identity: {
        path: currentPath,
        target: await absentTarget(currentPath),
        fileId: undefined,
      },
      json: {},
    }
  const { json, ...identity } = file
  return { identity, json }
}

/**
 * Refuses a `claude mcp add` when what the command would change is no longer what the read looked at: the configuration file in effect is another file or another version of it (a dotfiles tool re-linked the path, a program replaced the file), a `codebook` entry stands in it now (the learner added one), or an organization's `managed-mcp.json` that declares no `codebook` stands now, so that an entry the command adds would never load.
 * Called by {@link addRecordedEntry} immediately before the command, twice. The file is read again in full ({@link inspectClaudeMcp}), under the rules of the first read, managed files included: the first read's answer about them is no longer current.
 * @param homeRoot - The home folder.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}).
 * @param before - The configuration file the first read looked at, in which no `codebook` entry stood.
 * @throws The refusal of {@link unreadableConfigError}, worded as a change, when the file in effect or the entry in it differs; {@link claudeManagedExclusiveSentence} when a `managed-mcp.json` that names no `codebook` stands; the refusal of the read when the file gives no answer now.
 * @example await confirmStillMissing('/home/me', '/etc/claude-code', config)
 */
async function confirmStillMissing(
  homeRoot: string,
  managedFolder: string,
  before: ClaudeConfigIdentity,
): Promise<void> {
  const {
    config: now,
    entry,
    exclusiveManagedFile,
  } = await inspectClaudeMcp(homeRoot, SET_UP_COMMAND_TITLE, managedFolder)
  const isSameFile =
    now.path === before.path &&
    now.target === before.target &&
    now.fileId === before.fileId
  if (!isSameFile || entry !== 'missing')
    throw unreadableConfigError(
      before.path,
      CONFIG_FILE_CHANGED_CLAUSE,
      SET_UP_COMMAND_TITLE,
      'run-again',
    )
  // A managed-mcp.json that arrived after the first read takes the user scope out of use: an entry added now would never load.
  if (exclusiveManagedFile !== undefined)
    throw new Error(claudeManagedExclusiveSentence(exclusiveManagedFile))
}

/**
 * The folder where an organization deploys Claude Code's managed files on an operating system (Claude Code's "Control MCP server access for your organization": `/Library/Application Support/ClaudeCode` on macOS, `/etc/claude-code` on Linux and WSL, `C:\\Program Files\\ClaudeCode` on Windows).
 * Called by {@link readClaudeMcpEntry} and {@link ensureClaudeMcpEntry} as the default of their `managedFolder`; tests pass a temporary folder. The removal reads no managed file.
 * @param platform - The operating system; tests pass their own.
 * @returns The folder that holds `managed-mcp.json`, `managed-settings.json` and the `managed-settings.d` folder.
 * @example claudeManagedFolder('darwin') // => '/Library/Application Support/ClaudeCode'
 */
export function claudeManagedFolder(
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform === 'darwin') return '/Library/Application Support/ClaudeCode'
  if (platform === 'win32') return 'C:\\Program Files\\ClaudeCode'
  return '/etc/claude-code'
}

/** What a JSON file of Claude Code says about a server named codebook: no file stands there (`absent`), the file holds one under the key (`declares`), or the file stands and holds none (`silent`). */
type ServerDeclaration = 'absent' | 'declares' | 'silent'

/**
 * Tells whether a JSON file of Claude Code declares a server named codebook under one key, and whether the file stands at all.
 * Called for the home folder's `.mcp.json` (key `mcpServers`), a managed `managed-mcp.json` (key `mcpServers`) and the managed settings (key `managedMcpServers`). The file is read through a link ({@link readClaudeJsonFile}).
 * @param path - The file's path.
 * @param serversKey - The top-level key that holds the servers by name.
 * @param kind - The size limit and the remedy of a file that is too large.
 * @param retryCommand - The command a refusal names.
 * @returns `'declares'` when the file holds `<serversKey>.codebook`; `'absent'` when no file stands there; `'silent'` when the file stands and holds no such server (also with no `serversKey` at all).
 * @throws The refusal of {@link unreadableConfigError} when the file exists and gives no answer: no read right, no regular file, too large, no JSON, a top level or a `serversKey` that is no object.
 * @example await declarationInJsonFile('/home/me/.mcp.json', 'mcpServers', HOME_MCP_FILE_KIND, 'Codebook: Set Up AI Chat') // => 'declares' for { "mcpServers": { "codebook": { "command": "node" } } }
 */
async function declarationInJsonFile(
  path: string,
  serversKey: 'mcpServers' | 'managedMcpServers',
  kind: JsonFileKind,
  retryCommand: RetryCommandTitle,
): Promise<ServerDeclaration> {
  const file = await readClaudeJsonFile(path, kind, retryCommand, true)
  if (file === undefined) return 'absent'
  const wrongShape = () =>
    unreadableConfigError(
      path,
      CONFIG_FILE_WRONG_SHAPE_CLAUSE,
      retryCommand,
      kind.damagedRemedy,
    )
  const top = jsonObjectSchema.safeParse(file.json)
  if (!top.success) throw wrongShape()
  // A file without the key declares nothing; a key that holds no object is a file that is not shaped like one of Claude Code's.
  if (!Object.hasOwn(top.data, serversKey)) return 'silent'
  const servers = jsonObjectSchema.safeParse(top.data[serversKey])
  if (!servers.success) throw wrongShape()
  return Object.hasOwn(servers.data, CLAUDE_MCP_SERVER_NAME)
    ? 'declares'
    : 'silent'
}

/**
 * Lists the files of a managed folder's `managed-settings.d` drop-in folder that Claude Code reads: every file whose name ends in `.json` and does not start with a dot (Claude Code's "Split a file-based policy across teams").
 * Called by {@link readManagedFolder}.
 * @param dropInFolder - The `managed-settings.d` folder.
 * @param retryCommand - The command a refusal names.
 * @returns The names of the files; none when the folder is not there.
 * @throws The refusal of {@link unreadableConfigError} when the folder exists and cannot be listed.
 * @example await dropInFileNames('/etc/claude-code/managed-settings.d', 'Codebook: Set Up AI Chat') // => ['10-telemetry.json', '20-security.json']
 */
async function dropInFileNames(
  dropInFolder: string,
  retryCommand: RetryCommandTitle,
): Promise<string[]> {
  try {
    const names = await readdir(dropInFolder)
    return names.filter(
      (name) => name.endsWith('.json') && !name.startsWith('.'),
    )
  } catch (error) {
    // A folder that is not there holds no file; any other failure to list it is no answer.
    if (systemErrorCode(error) === 'ENOENT') return []
    const { clause } = refusalWords(refusalOfFailure(error), MANAGED_FILE_KIND)
    throw unreadableConfigError(dropInFolder, clause, retryCommand)
  }
}

/** What the managed files of an organization mean for a user-scope `codebook` entry: one of them provides a server of that name (`declares-codebook`); a `managed-mcp.json` stands that provides none and so takes every user-scope server out of use (`exclusive-without-codebook`, with its path); or no managed file has any effect on the entry (`no-effect`). */
type ManagedFolderReading =
  | { kind: 'declares-codebook' }
  | { kind: 'exclusive-without-codebook'; path: string }
  | { kind: 'no-effect' }

/**
 * Reads the managed files of an organization that Claude Code applies before every other scope, and says what they mean for a user-scope `codebook` entry.
 * Called by {@link inspectClaudeMcp}. Claude Code connects a server an organization provides (`managedMcpServers` of the managed settings, or `mcpServers` of `managed-mcp.json`) in place of a user-scope server of the same name (Claude Code's "Scope hierarchy and precedence", https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence; "Control MCP server access for your organization", https://code.claude.com/docs/en/managed-mcp). A `managed-mcp.json` also gives the organization exclusive control: while any such file stands, even `{"mcpServers": {}}`, Claude Code loads only the servers it defines plus `managedMcpServers`, and `claude mcp add` fails (https://code.claude.com/docs/en/managed-mcp, "Exclusive control with managed-mcp.json"), so a user-scope entry never loads. Read here: `managed-mcp.json`, `managed-settings.json` and the files of `managed-settings.d`, each through a link and within {@link CLAUDE_MANAGED_FILE_MAX_BYTES}. Not read: a configuration profile or registry policy, server-managed settings and gateway policy (they are no files Codebook can open), plugins and connectors, and the managed allowlist and denylist (`allowedMcpServers`, `deniedMcpServers`).
 * @param managedFolder - The folder of the managed files ({@link claudeManagedFolder}).
 * @param retryCommand - The command a refusal names.
 * @returns `declares-codebook` as soon as one file declares the server; else `exclusive-without-codebook` when a readable `managed-mcp.json` stands (whatever it holds); else `no-effect`.
 * @throws The refusal of {@link unreadableConfigError} when a managed file exists and gives no answer.
 * @example await readManagedFolder('/etc/claude-code', 'Codebook: Set Up AI Chat') // => { kind: 'no-effect' } with no managed file
 */
async function readManagedFolder(
  managedFolder: string,
  retryCommand: RetryCommandTitle,
): Promise<ManagedFolderReading> {
  const dropInFolder = join(managedFolder, 'managed-settings.d')
  const exclusivePath = join(managedFolder, 'managed-mcp.json')
  const files: Array<[string, 'mcpServers' | 'managedMcpServers']> = [
    [exclusivePath, 'mcpServers'],
    [join(managedFolder, 'managed-settings.json'), 'managedMcpServers'],
    ...(await dropInFileNames(dropInFolder, retryCommand)).map(
      (name): [string, 'managedMcpServers'] => [
        join(dropInFolder, name),
        'managedMcpServers',
      ],
    ),
  ]
  let hasExclusiveFile = false
  for (const [path, serversKey] of files) {
    const declaration = await declarationInJsonFile(
      path,
      serversKey,
      MANAGED_FILE_KIND,
      retryCommand,
    )
    if (declaration === 'declares') return { kind: 'declares-codebook' }
    // A readable managed-mcp.json that declares nothing still takes the user scope out of use.
    if (path === exclusivePath && declaration === 'silent')
      hasExclusiveFile = true
  }
  return hasExclusiveFile
    ? { kind: 'exclusive-without-codebook', path: exclusivePath }
    : { kind: 'no-effect' }
}

/**
 * Every spelling of the home folder that a `projects` key of the configuration file can have: the folder as given, and its real path.
 * Called by {@link inspectClaudeMcp}. The `claude` program runs in the home folder and keys its local scope by the working folder it finds, which is the real path when the home folder is reached through a link.
 * @param homeRoot - The home folder as given.
 * @returns The folder, and its real path when that differs (a folder that cannot be resolved has the one spelling).
 * @example await homeFolderSpellings('/home/me') // => ['/home/me', '/data/home/me'] when /home/me is a link to /data/home/me
 */
async function homeFolderSpellings(homeRoot: string): Promise<string[]> {
  const realHome = await realpath(homeRoot).catch(() => homeRoot)
  return realHome === homeRoot ? [homeRoot] : [homeRoot, realHome]
}

/**
 * Picks the MCP servers out of Claude Code's parsed configuration: the user-scope ones, and whether the home folder's local scope names `codebook`.
 * Called by {@link inspectClaudeMcp}. The local scope of the home folder is `projects.<home>.mcpServers`, the one a `claude` run in the home folder resolves before the user scope; the key is matched under every spelling of the home folder ({@link homeFolderSpellings}).
 * @param config - The parsed JSON of the configuration file.
 * @param homeSpellings - The spellings of the home folder, the possible keys of the local scope.
 * @returns The servers, or `undefined` when the file is not shaped like Claude Code's: the top level is no object, or `mcpServers`, `projects`, `projects.<home>` or `projects.<home>.mcpServers` is present and no object.
 * @example serversOfClaudeConfig({ mcpServers: { codebook: { command: 'node' } } }, ['/home/me']) // => { hasLocalEntry: false, userServers: { codebook: { command: 'node' } } }
 */
function serversOfClaudeConfig(
  config: unknown,
  homeSpellings: readonly string[],
): ClaudeConfigServers | undefined {
  const top = claudeConfigSchema.safeParse(config)
  if (!top.success) return undefined
  const { projects = {}, mcpServers = {} } = top.data
  let hasLocalEntry = false
  for (const homeKey of homeSpellings) {
    // A folder that Claude Code never opened has no entry of `projects`: that is no local scope, not a failure.
    if (!Object.hasOwn(projects, homeKey)) continue
    const project = claudeProjectSchema.safeParse(projects[homeKey])
    if (!project.success) return undefined
    hasLocalEntry ||= Object.hasOwn(
      project.data.mcpServers ?? {},
      CLAUDE_MCP_SERVER_NAME,
    )
  }
  return { hasLocalEntry, userServers: mcpServers }
}

/**
 * Tells whether the raw server value carries an environment variable of any name: its `env` holds at least one own key.
 * Called by {@link userEntryOf} on the value as `JSON.parse` made it, before {@link claudeUserServerSchema} normalizes it: a record schema drops a key named `__proto__`, so an entry whose only variable has that name would otherwise read as one with no variable.
 * @param server - The value under the `codebook` key of the user-scope servers, as parsed.
 * @returns `true` when `server` is an object whose `env` is an object (or a list) with an own key; `false` otherwise (no `env`, an empty one, or a value that is no object, which the schema refuses on its own).
 * @example hasEnvironmentKey(JSON.parse('{"command":"node","env":{"__proto__":"x"}}')) // => true
 */
function hasEnvironmentKey(server: unknown): boolean {
  if (typeof server !== 'object' || server === null || !('env' in server))
    return false
  const { env } = server
  return typeof env === 'object' && env !== null && Object.keys(env).length > 0
}

/**
 * Reads the server named codebook out of the user-scope servers of the configuration file.
 * Called by {@link inspectClaudeMcp} once no other scope holds a server of that name.
 * @param userServers - The top-level `mcpServers` of the configuration file.
 * @returns `'missing'` when no server is named codebook; `'other'` when it is not Codebook's shape (no object, a `type` other than `stdio`, no string `command`, an `args` that is no list of strings, or an `env` with any key, also one named `__proto__`: Codebook's entry carries none, so one with a variable is the learner's); else its command and its arguments as the list in the file (an absent `args` is the empty list).
 * @example userEntryOf({ codebook: { type: 'stdio', command: '/usr/bin/node', args: ['/a', '/b'], env: {} } }) // => { command: '/usr/bin/node', args: ['/a', '/b'] }
 */
function userEntryOf(
  userServers: Record<string, unknown>,
): ClaudeMcpEntrySpec | 'missing' | 'other' {
  if (!Object.hasOwn(userServers, CLAUDE_MCP_SERVER_NAME)) return 'missing'
  const rawServer = userServers[CLAUDE_MCP_SERVER_NAME]
  const server = claudeUserServerSchema.safeParse(rawServer)
  if (!server.success || hasEnvironmentKey(rawServer)) return 'other'
  return { command: server.data.command, args: server.data.args ?? [] }
}

/**
 * Words the refusal for a configuration file of Claude Code that is JSON but not shaped like Claude Code's.
 * Called by {@link readUserScope} and {@link readUserEntryAlone}.
 * @param config - The configuration file in effect.
 * @param retryCommand - The command a refusal tells the learner to run again.
 * @returns The error whose message is the sentence the learner reads; the file is repaired where it stands, never moved.
 * @example configShapeError({ path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }, 'Codebook: Set Up AI Chat').message // => "Codebook could not tell whether Claude Code has a server named codebook: its configuration file /home/me/.claude.json is not shaped like Claude Code's configuration. Do not move it: …"
 */
const configShapeError = (
  config: ClaudeConfigIdentity,
  retryCommand: RetryCommandTitle,
): Error =>
  unreadableConfigError(
    config.path,
    CONFIG_FILE_WRONG_SHAPE_CLAUSE,
    retryCommand,
    CLAUDE_CONFIG_KIND.damagedRemedy,
  )

/**
 * Reads Claude Code's configuration file alone: which file is in effect, the entry named codebook in its user scope as the file holds it, and whether the local scope of the home folder declares `codebook`. No `.mcp.json` and no managed file is read, so a file that has nothing to do with the question cannot refuse it.
 * Called by {@link inspectClaudeMcp}, which adds the scopes above the user scope, and by the read of the settlement after an add that follows the write of the confirmed record ({@link settleSuccessfulAdd}), which decides whether Claude Code uses that entry. The first read-back after the add, which decides whether the record is confirmed, and the removal's settlement read the user scope still more narrowly ({@link readUserEntryAlone}). The file is read as data ({@link readClaudeConfig}), so no `claude` command runs and no server starts.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands.
 * @param retryCommand - The command a refusal tells the learner to run again: the setup, or the removal.
 * @returns The identity of the file in effect, the entry in its user scope (`'missing'`, `'other'` for a shape that is not Codebook's, or the command and arguments, {@link userEntryOf}) and whether the local scope of the home folder declares `codebook`.
 * @throws The refusal of {@link unreadableConfigError} when the configuration file cannot be read in full or is not shaped like Claude Code's.
 * @example await readUserScope('/home/me', 'Codebook: Set Up AI Chat') // => { config: { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '16777230:9786241' }, userEntry: 'missing', hasLocalEntry: false }
 */
async function readUserScope(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
): Promise<ClaudeUserScopeReading> {
  const config = await readClaudeConfig(homeRoot, retryCommand)
  const servers = serversOfClaudeConfig(
    config.json,
    await homeFolderSpellings(homeRoot),
  )
  if (servers === undefined)
    throw configShapeError(config.identity, retryCommand)
  return {
    config: config.identity,
    userEntry: userEntryOf(servers.userServers),
    hasLocalEntry: servers.hasLocalEntry,
  }
}

/**
 * Reads the entry named codebook in the user scope of Claude Code's configuration file and nothing else of it: which file is in effect and what its top-level `mcpServers` holds. The local scope of the home folder is neither read nor checked.
 * Called by {@link removeClaudeMcpEntry}, which settles a record against the user scope of the file the record names: a `projects` entry that is not shaped like Claude Code's says nothing about whether the recorded entry stands there, so it never keeps the record from being cleared; and by the first read-back of {@link settleSuccessfulAdd}, where such an entry never keeps the record from being confirmed. The setup reads the local scope afterwards ({@link readUserScope}), because it decides whether Claude Code uses the entry. The file is read as data ({@link readClaudeConfig}), so no `claude` command runs and no server starts.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands.
 * @param retryCommand - The command a refusal tells the learner to run again.
 * @returns The identity of the file in effect and the entry in its user scope (`'missing'`, `'other'` for a shape that is not Codebook's, or the command and arguments, {@link userEntryOf}).
 * @throws The refusal of {@link unreadableConfigError} when the configuration file cannot be read in full, or its top level or its `mcpServers` is not shaped like Claude Code's.
 * @example await readUserEntryAlone('/home/me', 'Codebook: Remove Managed Claude Code Setup') // => { config: { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '16777230:9786241' }, userEntry: 'missing' }
 */
async function readUserEntryAlone(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
): Promise<Pick<ClaudeUserScopeReading, 'config' | 'userEntry'>> {
  const config = await readClaudeConfig(homeRoot, retryCommand)
  const userScope = claudeUserScopeSchema.safeParse(config.json)
  if (!userScope.success) throw configShapeError(config.identity, retryCommand)
  return {
    config: config.identity,
    userEntry: userEntryOf(userScope.data.mcpServers ?? {}),
  }
}

/**
 * Looks at the scopes that Claude Code uses before the user scope: the local scope of the home folder, the home folder's own `.mcp.json` ({@link declarationInJsonFile}) and the managed files of an organization ({@link readManagedFolder}).
 * Called by {@link inspectClaudeMcp} and by {@link settleSuccessfulAdd}, which asks it only after the entry Codebook added was confirmed in the recorded file. The managed files are read whenever a managed folder is given, also when a scope of the learner declares `codebook`, because Claude Code connects an organization's server above all of the learner's scopes (https://code.claude.com/docs/en/mcp#scope-hierarchy-and-precedence) and loads none of their servers under a `managed-mcp.json`: removing the learner's own server would change nothing then, so the answer names the organization. No managed folder is given by the removal: a managed file the learner cannot read must not block a removal that changes no Claude Code file.
 * @param homeRoot - The home folder.
 * @param retryCommand - The command a refusal tells the learner to run again.
 * @param managedFolder - The folder of an organization's managed files; `undefined` reads none.
 * @param hasLocalEntry - Whether the local scope of the home folder declares `codebook` ({@link ClaudeUserScopeReading}).
 * @returns Which scope declares `codebook` (`organization` for a managed file, which wins over every scope of the learner; else `learner` for the local scope and the home `.mcp.json`), and the `managed-mcp.json` that takes the user scope out of use when no managed file declares `codebook` and a readable one stands (also while a scope of the learner declares `codebook`: it loads no more than the user scope does).
 * @throws The refusal of {@link unreadableConfigError} when a `.mcp.json` of the home folder or a managed file exists and cannot be read in full.
 * @example await readScopesAboveUser('/home/me', 'Codebook: Set Up AI Chat', '/etc/claude-code', false) // => { shadowedBy: 'none', exclusiveManagedFile: undefined }
 */
async function readScopesAboveUser(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
  managedFolder: string | undefined,
  hasLocalEntry: boolean,
): Promise<ScopesAboveUser> {
  const isInLearnerScope =
    hasLocalEntry ||
    (await declarationInJsonFile(
      join(homeRoot, '.mcp.json'),
      'mcpServers',
      HOME_MCP_FILE_KIND,
      retryCommand,
    )) === 'declares'
  const managed: ManagedFolderReading =
    managedFolder === undefined
      ? { kind: 'no-effect' }
      : await readManagedFolder(managedFolder, retryCommand)
  // A server of the organization outranks every scope of the learner, and the learner cannot remove it, so it decides before their own scopes are named.
  if (managed.kind === 'declares-codebook')
    return { shadowedBy: 'organization', exclusiveManagedFile: undefined }
  const exclusiveManagedFile =
    managed.kind === 'exclusive-without-codebook' ? managed.path : undefined
  // Under a managed-mcp.json Claude Code loads none of the learner's servers either: the file stays reported, and the callers refuse on it before they name the learner's own server.
  return {
    shadowedBy: isInLearnerScope ? 'learner' : 'none',
    exclusiveManagedFile,
  }
}

/**
 * Reads the entry named codebook the way Claude Code resolves it for a run in the home folder, from its configuration file as data, so no `claude` command runs and no server starts (`claude mcp get` and `claude mcp list` health-check, that is start, every server they show, a learner's own `codebook` server included).
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry} (without a record) before they decide anything, and by {@link confirmStillMissing} and {@link settleFailedAdd} around `claude mcp add`. The first step that answers decides: the configuration file ({@link readUserScope}); the local scope of the home folder, the home folder's own `.mcp.json` and the managed files of an organization ({@link readScopesAboveUser}), all `'other'` because Claude Code uses them before the user scope; the user scope. A readable `managed-mcp.json` that declares no `codebook` leaves the entry as the user scope holds it and is returned as `exclusiveManagedFile`, because Claude Code then loads no user-scope server: the setup refuses on it, and the removal, which passes no managed folder, reads no managed file and ignores it. A home `.mcp.json` or managed file that exists and cannot be read in full (no read right, no regular file, too large, no JSON) is no answer: the read refuses, so setup adds nothing beside a server it cannot see and removal deletes nothing on a guess.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands.
 * @param retryCommand - The command a refusal tells the learner to run again: the setup, or the removal.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}); `undefined` for the removal, which needs no managed file: a managed file the learner cannot read must not block a removal that changes no Claude Code file.
 * @returns The entry as {@link readClaudeMcpEntry} returns it, the identity of the configuration file it was read from, which scope above the user scope declares `codebook` (that makes the entry `'other'`), and the `managed-mcp.json` that takes the user scope out of use (none when no such file stands, or when another scope or a managed file declares `codebook`).
 * @throws The refusal of {@link unreadableConfigError}, naming the file and the case (no read right, no regular file, too large, no JSON, not shaped like Claude Code's), when a file that decides the answer cannot be read.
 * @example await inspectClaudeMcp('/home/me', 'Codebook: Set Up AI Chat', '/etc/claude-code') // => { entry: { command: '/usr/bin/node', args: [...] }, config: { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '16777230:9786241' }, shadowedBy: 'none', exclusiveManagedFile: undefined }
 */
async function inspectClaudeMcp(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
  managedFolder: string | undefined,
): Promise<ClaudeMcpInspection> {
  const { config, userEntry, hasLocalEntry } = await readUserScope(
    homeRoot,
    retryCommand,
  )
  const { shadowedBy, exclusiveManagedFile } = await readScopesAboveUser(
    homeRoot,
    retryCommand,
    managedFolder,
    hasLocalEntry,
  )
  return {
    entry: shadowedBy === 'none' ? userEntry : 'other',
    config,
    shadowedBy,
    exclusiveManagedFile,
  }
}

/**
 * Reads the entry named codebook the way Claude Code resolves it for a run in the home folder, from its configuration file as data, so no `claude` command runs and no server starts (`claude mcp get` and `claude mcp list` health-check, that is start, every server they show, a learner's own `codebook` server included).
 * Called by tests and by the commands through {@link inspectClaudeMcp}, which also keeps the identity of the file the entry was read from. A `managed-mcp.json` that declares no `codebook` is no part of this answer: {@link ensureClaudeMcpEntry} refuses on it, and {@link removeClaudeMcpEntry} ignores it.
 * @param homeRoot - The home folder, which is also the working folder of the claude commands.
 * @param retryCommand - The command a refusal tells the learner to run again: the setup, or the removal.
 * @param managedFolder - The folder of an organization's managed files; the system folder of this operating system by default.
 * @returns `'missing'` when no server of that name exists (also with no configuration file); `'other'` when one lives in the local scope, in the home `.mcp.json` or in a managed file, or in the user scope in a shape that is not Codebook's ({@link userEntryOf}); else the user-scope entry's command and arguments, the arguments as the list in the file.
 * @throws The refusal of {@link unreadableConfigError}, naming the file and the case, when a file that decides the answer cannot be read ({@link inspectClaudeMcp}).
 * @example await readClaudeMcpEntry('/home/me', 'Codebook: Set Up AI Chat') // => { command: '/usr/bin/node', args: ['/storage/claude-mcp/launcher.cjs', '/storage/agent'] }
 */
export async function readClaudeMcpEntry(
  homeRoot: string,
  retryCommand: RetryCommandTitle,
  managedFolder = claudeManagedFolder(),
): Promise<ClaudeMcpEntrySpec | 'missing' | 'other'> {
  return (await inspectClaudeMcp(homeRoot, retryCommand, managedFolder)).entry
}

/**
 * Tells whether an entry read back is the one a spec describes: the same command and the same arguments, element by element, so one argument that holds two words never equals two arguments.
 * @param entry - What {@link readClaudeMcpEntry} read, or a record (none is `undefined`).
 * @param spec - The entry Codebook added or wants to add, or another record.
 * @returns `true` when both are entries with an equal command and equal argument lists; `false` for `'missing'`, `'other'` and `undefined`.
 * @example isSameEntry({ command: 'node', args: ['a b'] }, { command: 'node', args: ['a', 'b'] }) // => false
 */
const isSameEntry = (
  entry: ClaudeMcpEntrySpec | 'missing' | 'other' | undefined,
  spec: ClaudeMcpEntrySpec | undefined,
): boolean =>
  typeof entry === 'object' &&
  spec !== undefined &&
  entry.command === spec.command &&
  entry.args.length === spec.args.length &&
  entry.args.every((argument, index) => argument === spec.args[index])

/** The system errors that tell Codebook holds no record at the record's path: nothing there (`ENOENT`), a link (`ELOOP`, which is never followed) and something that is no regular file on a system that cannot refuse it at the open (`ENOTREG`). Any other failure of the read leaves the record unknown. */
const RECORD_ABSENT_CODES: ReadonlySet<string> = new Set([
  'ENOENT',
  'ELOOP',
  'ENOTREG',
])

/**
 * Words the refusal for a record that exists and cannot be read, so the command stops with the record untouched instead of treating it as no record.
 * Called by {@link readRecordBytes}. A record that read as none would let a setup in another configuration file add its entry and overwrite the confirmed record of the first (the entry there would lose its owner), and would let a removal call Codebook's own entry the learner's.
 * @param path - The record's path.
 * @param code - The system error code of the failed read; empty when the failure had none.
 * @param retryCommand - The command that ended with this refusal, which the learner runs again.
 * @returns The error whose message is the sentence the learner reads.
 * @example unreadableRecordError('/private/claude-mcp/entry.json', 'EIO', 'Codebook: Set Up AI Chat').message // => 'Codebook could not read its record of its Claude Code MCP server named codebook (/private/claude-mcp/entry.json: EIO), so it changes nothing and keeps the record. Run Codebook: Set Up AI Chat again; if it fails again, make that file readable by your account.'
 */
const unreadableRecordError = (
  path: string,
  code: string,
  retryCommand: RetryCommandTitle,
): Error =>
  new Error(
    `Codebook could not read its record of its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} (${path}: ${code || 'read failed'}), so it changes nothing and keeps the record. Run ${retryCommand} again; if it fails again, make that file readable by your account.`,
  )

/**
 * Reads the bytes of the record through one open that follows no link and waits on no pipe ({@link readRegularFileWithinLimit}); called by {@link readReceipt}. {@link readLinkedFileWithinLimit} reads Claude Code's own configuration file through the same bounded open, but only after it resolved a link there, because Codebook writes nothing in that file; the record is Codebook's own file, so a link at it is never followed.
 * A link at the record would let a file the learner points it at name the entry Codebook owns, and a pipe would hold the read, the window-load refresh and every setup and removal queued behind it for ever. A record that exists and cannot be read (a disk error, no read right) is no such case: reading it as no record would let a setup in another configuration file add its entry and overwrite the confirmed record, so that read stops the command and leaves the file as it is.
 * @param path - The record's path ({@link claudeEntryReceiptPath}).
 * @param retryCommand - The command the refusal of an unreadable record names as the one to run again.
 * @returns The bytes of a regular file within {@link CLAUDE_MCP_RECORD_LIMIT_BYTES}; `undefined` for a missing file, a link, a pipe, a device, a folder and a larger file.
 * @throws The sentence of {@link unreadableRecordError} when the file system fails the read with any error but a missing path, a link or a non-regular file.
 * @example await readRecordBytes('/private/claude-mcp/entry.json', 'Codebook: Set Up AI Chat') // => <Buffer 7b 22 63 6f …> for a regular file; undefined for a link or a pipe at that path
 */
const readRecordBytes = (
  path: string,
  retryCommand: RetryCommandTitle,
): Promise<Buffer | undefined> =>
  readRegularFileWithinLimit(path, CLAUDE_MCP_RECORD_LIMIT_BYTES).catch(
    (error: unknown) => {
      const code = systemErrorCode(error)
      // Nothing at the path, a link or something that is no regular file holds no record of Codebook's.
      if (RECORD_ABSENT_CODES.has(code)) return undefined
      throw unreadableRecordError(path, code, retryCommand)
    },
  )

/** The shape of the record: the entry, the two fields of the configuration file it was added to, which stand together or not at all (a record of one without the other is no record), and the mark of a record written before the add ({@link ClaudeMcpReceipt}). */
const receiptSchema = z
  .object({
    command: z.string(),
    args: z.array(z.string()),
    configPath: z.string().optional(),
    configTarget: z.string().optional(),
    pending: z.literal(true).optional(),
  })
  .refine(
    ({ configPath, configTarget }) =>
      (configPath === undefined) === (configTarget === undefined),
  )

/**
 * Reads the record of the entry Codebook added to Claude Code's user scope.
 * Called by {@link ensureClaudeMcpEntry}, {@link removeClaudeMcpEntry} and the window-load check of the recorded Node. A record that exists and cannot be read is no answer: the read refuses ({@link unreadableRecordError}) and never reads as no record.
 * @param storageRoot - Codebook's private storage.
 * @param retryCommand - The command a refusal of an unreadable record names as the one to run again; the setup by default.
 * @returns The recorded command and arguments, the configuration file the entry was added to when the record names it, and `pending: true` when the record was written before the add and never confirmed; `undefined` when no record exists, the path holds no regular file (a link, a pipe, a folder), the file is larger than {@link CLAUDE_MCP_RECORD_LIMIT_BYTES} or it is not a record of this shape.
 * @throws The sentence of {@link unreadableRecordError} when the record exists and the file system fails its read (an `EIO`, an `EACCES`).
 * @example await readReceipt('/private') // => { command: '/usr/bin/node', args: ['/ext/dist/claudeMcpBridge.js', '/private/agent'], configPath: '/home/me/.claude.json', configTarget: '/home/me/.claude.json' }
 */
export async function readReceipt(
  storageRoot: string,
  retryCommand: RetryCommandTitle = SET_UP_COMMAND_TITLE,
): Promise<ClaudeMcpReceipt | undefined> {
  const bytes = await readRecordBytes(
    claudeEntryReceiptPath(storageRoot),
    retryCommand,
  )
  if (bytes === undefined) return undefined
  try {
    const parsed = receiptSchema.safeParse(JSON.parse(bytes.toString('utf8')))
    if (!parsed.success) return undefined
    const { command, args, configPath, configTarget, pending } = parsed.data
    return {
      command,
      args,
      ...(configPath === undefined || configTarget === undefined
        ? {}
        : { configPath, configTarget }),
      ...(pending === undefined ? {} : { pending }),
    }
  } catch {
    // A record that is no JSON owns nothing.
    return undefined
  }
}

/**
 * Tells whether the record names the configuration file now in effect: the entry Codebook added would stand in this file, not in another one.
 * Called by {@link isRecordedEntry}, which also asks for a record that names its file, by {@link isUnprovenEntry}, by {@link ensureClaudeMcpEntry} (to refuse an add while a record names another file, and to decide whether a record may be cleared because its entry is gone from the file it names) and by {@link removeClaudeMcpEntry} (to decide whether a record may be cleared because its entry is gone from the file it names). A record that names its file must name this file by its path and by its resolved path (a link re-pointed at another file is another file). A record of an earlier Codebook names none: every earlier release added the entry with `claude mcp add --scope user`, which writes `.claude.json` of the configuration folder unless the older `.config.json` exists, so such a record can only mean `.claude.json` of the configuration folder, as the folder is named now. That reading clears a record whose entry is gone from that file; it never proves that Codebook added an entry that stands there ({@link isRecordedEntry}), because the folder may have changed since the record was written.
 * @param receipt - The record.
 * @param config - The configuration file in effect.
 * @param homeRoot - The home folder, which gives the path of `.claude.json` of the configuration folder.
 * @returns `true` when the record names this file (for a record without a file: when this is `.claude.json` of the configuration folder).
 * @example receiptNamesConfig({ command: 'node', args: [] }, { path: '/home/me/.config.json', target: '/home/me/.config.json', fileId: '1:2' }, '/home/me') // => false
 */
function receiptNamesConfig(
  receipt: ClaudeMcpReceipt,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean {
  if (receipt.configPath === undefined)
    return config.path === claudeConfigPaths(homeRoot).currentPath
  return (
    receipt.configPath === config.path && receipt.configTarget === config.target
  )
}

/**
 * Tells whether an entry read back is the entry Codebook added: its command and arguments equal the record's, and the record names the configuration file the entry was read from, by path and by resolved path.
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry}; only an entry that passes is Codebook's. A record that names no file (written by an earlier Codebook) never passes: it cannot say which file it was written for, so an equal entry may be one the learner added after a change of `CLAUDE_CONFIG_DIR` or a link. A record that is still `pending` never passes either: it was written before the add, so it does not show that the add ran, and an equal entry may be one the learner added after Codebook stopped.
 * @param entry - What {@link inspectClaudeMcp} read.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file the entry was read from.
 * @param homeRoot - The home folder.
 * @returns `true` for an entry equal to the record in the file the record names; `false` for `'missing'`, `'other'`, no record, a record without a file, a pending record, another entry and the same entry in another file.
 * @example isRecordedEntry({ command: 'node', args: [] }, { command: 'node', args: [], configPath: '/home/me/.claude.json', configTarget: '/home/me/.claude.json' }, { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }, '/home/me') // => true
 */
const isRecordedEntry = (
  entry: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean =>
  receipt?.configPath !== undefined &&
  receipt.pending !== true &&
  isSameEntry(entry, receipt) &&
  receiptNamesConfig(receipt, config, homeRoot)

/**
 * Tells whether an entry read back equals a record that cannot show that Codebook added it: the record names no file (an earlier release wrote it) or is still `pending`, and its entry stands in the file it could mean.
 * Called by {@link ensureClaudeMcpEntry} and {@link removeClaudeMcpEntry} to word the refusal: for such an entry Codebook cannot tell who added it, so it keeps entry and record and never says that it did not add it.
 * @param entry - What {@link inspectClaudeMcp} read.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file the entry was read from.
 * @param homeRoot - The home folder.
 * @returns `true` for an entry equal to a record without a file or a pending record, in the file that record can mean.
 * @example isUnprovenEntry({ command: 'node', args: [] }, { command: 'node', args: [] }, { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }, '/home/me') // => true
 */
const isUnprovenEntry = (
  entry: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean =>
  receipt !== undefined &&
  (receipt.configPath === undefined || receipt.pending === true) &&
  isSameEntry(entry, receipt) &&
  receiptNamesConfig(receipt, config, homeRoot)

/**
 * Writes the record in one step, so a reader never sees half a file: a private temporary file beside it is renamed over it.
 * @param storageRoot - Codebook's private storage.
 * @param spec - The entry to record.
 * @param config - The configuration file the entry is added to, which the record names so that no other file's entry is ever taken for it.
 * @param state - `pending` before `claude mcp add` runs (the record then shows what Codebook is about to add, and proves nothing), `confirmed` once the command exited 0 and the entry was read back ({@link settleSuccessfulAdd}).
 * @example await writeReceipt('/private', spec, config, 'pending')
 */
async function writeReceipt(
  storageRoot: string,
  spec: ClaudeMcpEntrySpec,
  config: ClaudeConfigIdentity,
  state: 'pending' | 'confirmed',
): Promise<void> {
  const record: ClaudeMcpReceipt = {
    command: spec.command,
    args: spec.args,
    configPath: config.path,
    configTarget: config.target,
    ...(state === 'pending' ? { pending: true } : {}),
  }
  const path = claudeEntryReceiptPath(storageRoot)
  await mkdir(dirname(path), {
    recursive: true,
    mode: PRIVATE_DIRECTORY_MODE,
  })
  await atomicPrivateBytes(path, JSON.stringify(record))
}

/**
 * Deletes the record of the entry Codebook added; nothing happens when no record stands.
 * Called wherever a record stops naming a live entry or never named one: a refused add, a failed add, a removal that finds the entry gone, the clearing of a record whose entry is gone.
 * @param storageRoot - Codebook's private storage.
 * @example await dropReceipt('/private')
 */
const dropReceipt = (storageRoot: string): Promise<void> =>
  rm(claudeEntryReceiptPath(storageRoot), { force: true })

/** Where a `claude mcp add` runs and what the read before it recorded: the folder the command runs in, the managed folder the look at the result reads, and the configuration file the read looked at (no `codebook` entry stands in it). */
interface AddPlace {
  homeRoot: string
  managedFolder: string
  config: ClaudeConfigIdentity
}

/**
 * Tells whether a read found Claude Code using the configuration file that a `claude mcp add` was aimed at: the same path and the same resolved path.
 * Called by {@link holdsAddedEntry} and {@link settleFailedAdd}. The file itself may be another version of it: Claude Code writes by renaming a new file over the old one, so after a command the path and the resolved path stay and only the file's identity changes ({@link ClaudeConfigIdentity.fileId}, which is not compared).
 * @param now - The configuration file a read found in effect.
 * @param aimedAt - The configuration file the first read looked at, which the record names.
 * @returns `true` when both have the same path and the same resolved path.
 * @example isSameConfigFile({ path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:3' }, { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }) // => true
 */
const isSameConfigFile = (
  now: ClaudeConfigIdentity,
  aimedAt: ClaudeConfigIdentity,
): boolean => now.path === aimedAt.path && now.target === aimedAt.target

/**
 * Settles an `add` that exited non-zero: the entry is looked at first, then the record is dropped, and an entry equal to `spec` that stands now is reported present, never claimed.
 * Called by {@link addRecordedEntry}. A failed or killed command may have written the entry before it failed, and a learner who ran the documented manual `claude mcp add` meanwhile makes the command fail with "already exists" next to an equal entry: the two cannot be told apart, so neither is Codebook's to remove later. An entry never counts as present while an organization's `managed-mcp.json` that names no `codebook` stands: it would never load, and the command fails under that file. The record goes only once the look at the file gave an answer: a file that cannot be read says nothing about whether the entry stands, so the pending record stays (it proves no ownership, {@link isRecordedEntry}) and a second setup or a removal settles it.
 * @param spec - The entry that was to be added.
 * @param storageRoot - Codebook's private storage.
 * @param place - Where the command ran.
 * @returns `'present'` when an entry equal to `spec` stands in the file the add was aimed at.
 * @throws {@link claudeManagedExclusiveSentence} when a `managed-mcp.json` that names no `codebook` stands; the refusal of {@link unreadableConfigError}, worded as a change, when an entry equal to `spec` stands in another file than the one the add was aimed at (the record is already dropped: it was pending and the add failed); a fixed sentence when no entry equal to `spec` stands; the refusal of {@link unreadableConfigError} when the look at the entry fails (the pending record stays then).
 * @example await settleFailedAdd(spec, '/private', place) // => 'present'
 */
async function settleFailedAdd(
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  place: AddPlace,
): Promise<'present'> {
  // The look comes first: when it fails, nothing is known about the entry, so the pending record is left as it is.
  const standing = await inspectClaudeMcp(
    place.homeRoot,
    SET_UP_COMMAND_TITLE,
    place.managedFolder,
  )
  // The look answered: whatever stands, a non-zero exit never proves that Codebook added it.
  await dropReceipt(storageRoot)
  if (standing.exclusiveManagedFile !== undefined)
    throw new Error(
      claudeManagedExclusiveSentence(standing.exclusiveManagedFile),
    )
  if (isSameEntry(standing.entry, spec)) {
    // An equal entry of another file (a `.config.json` took over, or a link was moved) is no result of the add that was aimed at this one: the file the add was aimed at was never looked at, and the run again reads the file in effect on its own.
    if (!isSameConfigFile(standing.config, place.config))
      throw unreadableConfigError(
        place.config.path,
        CONFIG_FILE_CHANGED_CLAUSE,
        SET_UP_COMMAND_TITLE,
        'run-again',
      )
    return 'present'
  }
  throw new Error(cliFailedSentence('add'))
}

/**
 * Words the refusal of a setup whose `claude mcp add` worked but whose entry Claude Code does not use, because a server of the same name from another scope takes its place.
 * Called by {@link settleSuccessfulAdd}. The entry stands in the user scope of the recorded file and the record of it stays, so the sentence says that Codebook keeps both. A server of the learner's own scope (the local scope of the home folder, the home `.mcp.json`) is removed by the learner with `claude mcp remove`; a server that the learner's organization provides in a managed file cannot be removed by the learner (Claude Code does not allow it, https://code.claude.com/docs/en/managed-mcp), so that sentence names the administrator and no command.
 * @param configPath - The configuration file the entry was added to, as Codebook spells it.
 * @param shadowedBy - The scope whose server takes the place of Codebook's.
 * @returns The sentence, which names that file and the way out.
 * @example shadowedAddSentence('/home/me/.claude.json', 'learner') // => 'Codebook added its Claude Code MCP server named codebook to /home/me/.claude.json, but another server named codebook (in the local scope of your home folder or in a .mcp.json there) takes its place, …'
 */
const shadowedAddSentence = (
  configPath: string,
  shadowedBy: 'learner' | 'organization',
): string =>
  shadowedBy === 'organization'
    ? `Codebook added its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} to ${configPath}, but a server named ${CLAUDE_MCP_SERVER_NAME} that your organization provides (in a managed file) takes its place, so Claude Code does not use Codebook's server and Codebook does not report the setup done. Codebook keeps the entry it added and its record. Claude Code does not let you remove a server your organization provides: contact your administrator about it, then run ${SET_UP_COMMAND_TITLE} again.`
    : `Codebook added its Claude Code MCP server named ${CLAUDE_MCP_SERVER_NAME} to ${configPath}, but another server named ${CLAUDE_MCP_SERVER_NAME} (in the local scope of your home folder or in a .mcp.json there) takes its place, so Claude Code does not use Codebook's server and Codebook does not report the setup done. Codebook keeps the entry it added and its record: remove that other server yourself with claude mcp remove ${CLAUDE_MCP_SERVER_NAME} (in its own scope), then run ${SET_UP_COMMAND_TITLE} again.`

/**
 * Tells whether a read of Claude Code's configuration file shows the entry Codebook added: the file in effect is the one the record names (same path, same resolved path, maybe another version of it) and its user scope holds an entry equal to `spec`.
 * Called twice by {@link settleSuccessfulAdd}: on the read-back after `claude mcp add`, and on the second read after the confirmed record was written.
 * @param reading - What {@link readUserEntryAlone} or {@link readUserScope} found.
 * @param spec - The entry that was added.
 * @param config - The configuration file the record names.
 * @returns `true` when the entry stands, equal to `spec`, in the user scope of the recorded file.
 * @example holdsAddedEntry({ config, userEntry: { command: 'node', args: [] } }, { command: 'node', args: [] }, config) // => true
 */
const holdsAddedEntry = (
  reading: Pick<ClaudeUserScopeReading, 'config' | 'userEntry'>,
  spec: ClaudeMcpEntrySpec,
  config: ClaudeConfigIdentity,
): boolean =>
  isSameConfigFile(reading.config, config) &&
  isSameEntry(reading.userEntry, spec)

/**
 * Settles an `add` that exited 0 by reading the configuration file back: the record is confirmed only when the entry stands, equal to `spec`, in the user scope of the file the record names, and only then are the other scopes looked at.
 * Called by {@link addRecordedEntry}. The file must have the same path and the same resolved path as before the command, but may be another version of it: Claude Code writes through a link by renaming a new file over the link's target (Claude Code 2.1.336), so the path stays and only the inode changes. The pending record of {@link addRecordedEntry} becomes the confirmed one here and nowhere else. Ownership is decided first, on the user scope of that file alone ({@link readUserEntryAlone}), because that is where the command writes: neither a server of the same name from another scope that appeared meanwhile, nor a local scope of the home folder that is not shaped like Claude Code's, nor a home `.mcp.json` or a managed file that cannot be read, shows that the add failed, and a pending record left behind by such a file would be dropped by the next setup as one that never showed an add. Writing the record takes time and another Claude Code session may change the file meanwhile, so after the record is written the configuration file is read again ({@link readUserScope}) and that answer, never the earlier one, decides both whether the entry still stands and whether the local scope of the home folder declares `codebook`; the record stays confirmed in every outcome of that second read, and a file that gives no answer then refuses the way the other reads after the record is confirmed do. Whether Claude Code uses the entry is the second question ({@link readScopesAboveUser}): an entry that stands while an organization's `managed-mcp.json` that names no `codebook` stands, or while another scope declares a `codebook` server, is Codebook's and stays recorded, but it is not reported added (it would never load, or another server would be used in its place), and neither is an entry whose usability cannot be read.
 * @param spec - The entry that was added.
 * @param storageRoot - Codebook's private storage.
 * @param place - Where the command ran and the file the record names.
 * @returns `'added'` when the entry stands in the recorded file and Claude Code uses it.
 * @throws The refusal of {@link unreadableConfigError}, worded as a change, when the entry is not there or stands in another file (the record is dropped: it would name an entry Codebook did not add to that file); the refusal of the read when the configuration file gives no answer at the first read (it cannot be read in full, or its top level or its `mcpServers` is not shaped like Claude Code's: the record stays pending, the command exited 0, so the entry stands, and a second setup settles it); then, with the record confirmed: the refusal of the read when the configuration file gives no answer at the second read (a local scope of the home folder that is not shaped like Claude Code's included), and the refusal worded as a change when that read finds the entry gone or the file in effect changed (the record stays confirmed, the setup is not reported done, and a later setup or removal settles the record); {@link claudeManagedExclusiveSentence} when a `managed-mcp.json` that names no `codebook` stands; {@link shadowedAddSentence} when a server of another scope takes the entry's place, the local scope of the home folder as the second read found it included; the refusal of the read when a home `.mcp.json` or a managed file gives no answer (the record stays confirmed, the setup is not reported done, and a later setup finds the entry current).
 * @example await settleSuccessfulAdd(spec, '/private', place) // => 'added'
 */
async function settleSuccessfulAdd(
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  place: AddPlace,
): Promise<'added'> {
  const { homeRoot, managedFolder, config } = place
  // The first read-back asks the user scope alone: a local scope of the home folder that is not shaped like Claude Code's says nothing about whether the command wrote the entry, so it must not keep the record from being confirmed.
  const standing = await readUserEntryAlone(homeRoot, SET_UP_COMMAND_TITLE)
  if (!holdsAddedEntry(standing, spec, config)) {
    await dropReceipt(storageRoot)
    throw unreadableConfigError(
      config.path,
      CONFIG_FILE_CHANGED_CLAUSE,
      SET_UP_COMMAND_TITLE,
      'run-again',
    )
  }
  // The command exited 0 and the entry reads back in the user scope of the recorded file: only now the record shows that Codebook added it, whatever the other scopes hold or can be read at all.
  await writeReceipt(storageRoot, spec, config, 'confirmed')
  // The write takes time, and another Claude Code session may change the file meanwhile (a `codebook` server in the local scope of the home folder, the entry taken out): the answer of the read before the write is stale, so the file is read again and only that answer decides. The record stays confirmed whatever this read finds or cannot read.
  const latest = await readUserScope(homeRoot, SET_UP_COMMAND_TITLE)
  if (!holdsAddedEntry(latest, spec, config))
    throw unreadableConfigError(
      config.path,
      CONFIG_FILE_CHANGED_CLAUSE,
      SET_UP_COMMAND_TITLE,
      'run-again',
    )
  const { shadowedBy, exclusiveManagedFile } = await readScopesAboveUser(
    homeRoot,
    SET_UP_COMMAND_TITLE,
    managedFolder,
    latest.hasLocalEntry,
  )
  if (exclusiveManagedFile !== undefined)
    throw new Error(claudeManagedExclusiveSentence(exclusiveManagedFile))
  // The entry stands, but another scope's server of the same name is the one Claude Code uses: no setup done, and the record of what the file holds stays.
  if (shadowedBy !== 'none')
    throw new Error(shadowedAddSentence(config.path, shadowedBy))
  // `added` says what the last look at the file found, as every answer of this module does: Claude Code's file is no file Codebook can lock, and another session can change it at any moment after any look. A look after the scopes above were read would not close that window, only move it by the time of that look (the file is read and parsed in full, which takes at least as long as the reads of the scopes above it would follow), so none follows.
  return 'added'
}

/**
 * Adds Codebook's entry and keeps the record only as far as the result proves it: the file is looked at again before the command and again after it, the record is written before the command as `pending`, and a command that exited non-zero never claims the entry.
 * Before the command the file in effect must still be the file the read looked at, with no entry in it and no exclusive `managed-mcp.json` over it ({@link confirmStillMissing}), once before the pending record is written (a refusal leaves no new record) and once after it (the write takes time: a `.config.json` that appears meanwhile would receive the add while the record names `.claude.json`, and a `managed-mcp.json` that appears meanwhile would keep the entry from loading; the record is dropped then). After exit 0 the file is read back and the record is confirmed ({@link settleSuccessfulAdd}); after another exit ({@link settleFailedAdd}) the record is dropped once the file was read (a file that cannot be read leaves the pending record). This is the only command Codebook runs on Claude Code's entries: `claude mcp add` refuses a name that exists, so it never overwrites an entry.
 * @param program - The Claude Code program.
 * @param spec - The entry to add.
 * @param storageRoot - Codebook's private storage.
 * @param place - Where the command runs and what the read before it recorded.
 * @returns `'added'` when the command exited 0 and the entry stands in the recorded file, `'present'` when it exited non-zero and an entry equal to `spec` stands nevertheless in the file it was aimed at (no record claims it).
 * @throws The refusal of {@link unreadableConfigError} when the configuration file or the entry in it changed since the read, or does not hold the entry after exit 0 (nothing is recorded); {@link claudeManagedExclusiveSentence} when a `managed-mcp.json` that names no `codebook` stands before or after the command; {@link shadowedAddSentence} when the add worked and a server of another scope takes the entry's place (the record stays confirmed); the refusal worded as a change when an equal entry stands after a failed command only in another file than the one the add was aimed at; a fixed sentence when no entry equal to `spec` stands after a failed command; the refusal of {@link unreadableConfigError} when the look at the file fails (after a failed command the pending record stays then; after exit 0 the record is already confirmed when only a home `.mcp.json` or a managed file cannot be read, or when the configuration file gives no answer at the second read that follows the write of the confirmed record, and the setup is not reported done).
 * @example await addRecordedEntry('claude', spec, '/private', { homeRoot: '/home/me', managedFolder: '/etc/claude-code', config }) // => 'added'
 */
async function addRecordedEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  place: AddPlace,
): Promise<'added' | 'present'> {
  const { homeRoot, managedFolder, config } = place
  await confirmStillMissing(homeRoot, managedFolder, config)
  // The record comes first, so a crash between the two steps leaves a record without an entry and never an entry without a record; it is pending until the add is read back, so that record never proves ownership.
  await writeReceipt(storageRoot, spec, config, 'pending')
  try {
    await confirmStillMissing(homeRoot, managedFolder, config)
  } catch (error) {
    // Nothing was added: the record would name an entry that does not stand.
    await dropReceipt(storageRoot)
    throw error
  }
  const attempt = await runClaudeMcp(
    program,
    [
      'add',
      '--scope',
      'user',
      CLAUDE_MCP_SERVER_NAME,
      '--',
      spec.command,
      ...spec.args,
    ],
    homeRoot,
  ).catch(() => ({ output: '', failed: true }))
  return attempt.failed
    ? settleFailedAdd(spec, storageRoot, place)
    : settleSuccessfulAdd(spec, storageRoot, place)
}

/**
 * Tells whether a record names an entry that is gone: it is pending (it never showed that an entry was added), or it names the file in effect (an old record, the one file it can mean) and the entry there is another one.
 * Called by {@link ensureClaudeMcpEntry} next to an entry equal to its own. A confirmed record of another file stays, because its entry may still stand there.
 * @param existing - The entry in the file in effect.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file in effect.
 * @param homeRoot - The home folder.
 * @returns `true` for a pending record, and for a record that names the file in effect and another entry.
 * @example isRecordGone({ command: 'node', args: ['a'] }, { command: 'node', args: ['b'], configPath: '/home/me/.claude.json', configTarget: '/home/me/.claude.json' }, { path: '/home/me/.claude.json', target: '/home/me/.claude.json', fileId: '1:2' }, '/home/me') // => true
 */
const isRecordGone = (
  existing: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): boolean =>
  receipt !== undefined &&
  (receipt.pending === true ||
    (!isSameEntry(existing, receipt) &&
      receiptNamesConfig(receipt, config, homeRoot)))

/**
 * Makes sure Claude Code's user scope holds the entry `spec` describes, adding it when none stands. It never replaces or removes an entry: its only command is `claude mcp add`, which refuses a name that exists, and a replacement would need `claude mcp remove`, which deletes by name whatever entry holds it when it runs.
 * Runs only for the setup command, and without a lock of its own: the caller holds the lock of the whole setup ({@link setUpClaudeCode}), because the skill and the launcher change under it too. Ownership is the record: an entry is Codebook's only when its command and arguments equal the record and the record names the configuration file the entry stands in, and is no longer pending ({@link isRecordedEntry}); a record that names no file, or is pending, proves nothing. An entry equal to `spec` is current and no entry or record is written: with no record, or with a record that proves nothing, it stays unrecorded and the learner's, and a record that proves nothing, or that names the file in effect and another entry, is deleted (a confirmed record of another file stays: its entry may stand there). An entry the learner added by hand (with the manual command for one) or changed after Codebook added it stays the learner's. An entry with an environment variable (of any name) or any field beyond `type`, `command`, `args` and `env` is never equal to Codebook's. Codebook's own entry that differs from `spec` (another Node or storage) stays, and the learner reads the command that removes it. While a confirmed record names another configuration file than the one in effect, nothing is added: the one record would be overwritten and the entry in the recorded file would lose it.
 * @param program - The Claude Code program ({@link locateClaudeProgram}).
 * @param spec - The entry this installation wants.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in; tests pass a temporary one.
 * @param managedFolder - The folder of an organization's managed files ({@link claudeManagedFolder}); tests pass a temporary one.
 * @returns What happened ({@link ClaudeMcpEntryChange}).
 * @throws {@link claudeManagedExclusiveSentence} when a readable `managed-mcp.json` that declares no `codebook` stands, at the first read, before the add or after it (nothing is added, whether or not an entry already stands); {@link CLAUDE_MCP_ENTRY_ORGANIZATION_SENTENCE} when a managed file of the organization provides a `codebook` server (nothing is added, the learner is sent to the administrator, whatever the user scope holds); {@link CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE} for an entry that is the learner's (it stays); {@link replaceByHandSentence} for Codebook's own entry that differs from `spec` (it names the file the entry stands in); the unproven sentence for an entry that equals a record that cannot show that Codebook added it; the sentence that names the recorded file when a confirmed record names another file than the one in effect and no entry stands; the refusal of {@link unreadableConfigError} (it names the file and the case, and the setup command) when a file that decides the answer cannot be read or the configuration file or the entry changed under the setup; a fixed sentence when `claude mcp add` failed; and {@link unreadableRecordError} when the record exists and cannot be read (nothing is added and the record stays).
 * @example await ensureClaudeMcpEntry('claude', spec, '/private') // => 'added'
 */
export async function ensureClaudeMcpEntry(
  program: string,
  spec: ClaudeMcpEntrySpec,
  storageRoot: string,
  homeRoot = homedir(),
  managedFolder = claudeManagedFolder(),
): Promise<ClaudeMcpEntryChange> {
  const receipt = await readReceipt(storageRoot, SET_UP_COMMAND_TITLE)
  const {
    entry: existing,
    config,
    shadowedBy,
    exclusiveManagedFile,
  } = await inspectClaudeMcp(homeRoot, SET_UP_COMMAND_TITLE, managedFolder)
  // An entry in the user scope never loads while a managed-mcp.json stands: nothing is added, and an entry that stands is not reported ready (it keeps its record, so the removal still names the command that takes it away).
  if (exclusiveManagedFile !== undefined)
    throw new Error(claudeManagedExclusiveSentence(exclusiveManagedFile))
  // A server the organization provides takes the user scope's place, and a learner cannot remove it: the way out is the administrator, never `claude mcp remove`.
  if (shadowedBy === 'organization')
    throw new Error(CLAUDE_MCP_ENTRY_ORGANIZATION_SENTENCE)
  const place: AddPlace = { homeRoot, managedFolder, config }
  if (existing === 'missing') {
    // The add writes the one record: while a confirmed record names another file, that file's entry would lose it.
    if (
      receipt?.configPath !== undefined &&
      receipt.pending !== true &&
      !receiptNamesConfig(receipt, config, homeRoot)
    )
      throw new Error(
        otherConfigSetupSentence(
          receipt.configPath,
          receipt.configTarget,
          config,
        ),
      )
    const outcome = await addRecordedEntry(program, spec, storageRoot, place)
    return outcome === 'added' ? 'added' : 'current'
  }
  if (isSameEntry(existing, spec)) {
    // A record of another entry in this file names an entry that is not there, and a pending record never showed that one was added: it goes, and the live entry stays unrecorded, so it is the learner's and the removal keeps it.
    if (isRecordGone(existing, receipt, config, homeRoot))
      await dropReceipt(storageRoot)
    return 'current'
  }
  const removalPlace = manualRemovalPlace(config.path, homeRoot)
  if (isUnprovenEntry(existing, receipt, config, homeRoot))
    throw new Error(unprovenEntrySentence(SET_UP_COMMAND_TITLE, removalPlace))
  // Only the entry the record names, in the file the record names, is Codebook's.
  if (!isRecordedEntry(existing, receipt, config, homeRoot))
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_SENTENCE)
  // Codebook's own entry is out of date, and no command of Codebook's could replace it without deleting whichever entry holds the name at that moment.
  throw new Error(replaceByHandSentence(removalPlace))
}

/**
 * Picks the sentence of the refusal for an entry that is not Codebook's to remove.
 * Called by {@link removeClaudeMcpEntry}. An entry equal to a record that cannot show that Codebook added it (the record names no file, or is pending), in the one file such a record can mean, gets the sentence that says Codebook cannot tell who added it ({@link isUnprovenEntry}); every other entry gets the one that says Codebook did not add it.
 * @param existing - The entry read.
 * @param receipt - The record (none is `undefined`).
 * @param config - The configuration file in effect.
 * @param homeRoot - The home folder.
 * @returns The unproven sentence of the removal (it names the file the server stands in) or {@link CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE}.
 * @example unrecordedRemovalSentence({ command: 'node', args: [] }, undefined, config, '/home/me') // => CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE
 */
const unrecordedRemovalSentence = (
  existing: ClaudeMcpEntrySpec | 'missing' | 'other',
  receipt: ClaudeMcpReceipt | undefined,
  config: ClaudeConfigIdentity,
  homeRoot: string,
): string =>
  isUnprovenEntry(existing, receipt, config, homeRoot)
    ? unprovenEntrySentence(
        REMOVE_COMMAND_TITLE,
        manualRemovalPlace(config.path, homeRoot),
      )
    : CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE

/**
 * Settles Codebook's record of its MCP entry after an explicit removal command, and never changes Claude Code's files: it runs no `claude` command at all, because `claude mcp remove` deletes by name whichever entry holds it when it runs, and a check just before it cannot close that gap (another window or a dotfiles sync can change the entry or the file in between).
 * Runs without a lock of its own: the caller holds the lock of the whole removal ({@link removeClaudeCodeSetup}). The file in effect is read as data (the managed files of an organization are not read: the removal changes no file they govern). With a record, the removal reads the user scope of the configuration file alone ({@link readUserEntryAlone}), so a `.mcp.json` of the home folder that cannot be read, or a local scope of the home folder that is not shaped like Claude Code's, never keeps the record from being settled, and a server named codebook of another scope (the local scope of the home folder, the home `.mcp.json`) is not looked at: it neither holds the recorded entry nor hides that it is gone, and the removal touches nothing of it. A confirmed record that names another file than the one in effect is decided first: whatever that file holds (nothing, or a `codebook` server that is not Codebook's), the way out is the recorded file, never the server in front of the learner. When the user scope of the file the record names holds the entry the record names, Codebook keeps entry and record and the learner removes the entry by hand; once that user scope no longer holds it, the removal clears the record, and it clears it too when a server of that name stands there that is not the entry the record names (the learner edited it or replaced it): the entry Codebook added is gone, the server stays exactly as it is, and the removal reports `record-cleared-entry-kept`, never a removal. A record of an earlier release names no file, so it is cleared whenever the file in effect holds no entry, and it reports no removal ({@link ClaudeMcpEntryRemoval}). Without a record there is nothing to settle: every scope is read, and a server of any of them is one Codebook did not add. The launcher is never touched here: an entry in another configuration file, or one an earlier release added, may still run it.
 * @param storageRoot - Codebook's private storage, which holds the record.
 * @param homeRoot - The folder the claude commands run in.
 * @returns `manual-removal-needed` (with the file and `CLAUDE_CONFIG_DIR` the learner's command must act on) while the entry the record names stands (entry and record stay), `removed` when the entry is gone from the file the record names and the record was cleared, `record-cleared-entry-kept` when a confirmed record names the file in effect and the server that stands there is not the entry the record names (the record was cleared and the server was left alone), `record-cleared` when a record of an earlier release (it names no file) was cleared because the file in effect holds no entry (no removal is reported: the entry may stand in the file of another configuration folder), `not-installed` when neither an entry nor a record existed (a pending record, which proved nothing, is cleared too).
 * @throws {@link CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE} when an entry named codebook exists that the record does not name in the configuration file the record names, and the unproven sentence when the record names no file or is pending and its entry stands (it stays, with the record); a sentence that names the recorded file when a confirmed record names another file than the one in effect, whether the file in effect holds no server or a server that is not Codebook's (the record stays); the refusal of {@link unreadableConfigError} (it names the file and the case, and the removal command) when a file that decides the answer cannot be read; {@link unreadableRecordError} when the record exists and cannot be read (nothing is settled and the record stays).
 * @example await removeClaudeMcpEntry('/private') // => { entry: 'manual-removal-needed', place: { configPath: '/home/me/.claude.json', configFolder: undefined } } while the entry stands, { entry: 'removed' } once the learner removed it
 */
export async function removeClaudeMcpEntry(
  storageRoot: string,
  homeRoot = homedir(),
): Promise<ClaudeMcpEntryRemoval> {
  const receipt = await readReceipt(storageRoot, REMOVE_COMMAND_TITLE)
  if (receipt === undefined) {
    const { entry } = await inspectClaudeMcp(
      homeRoot,
      REMOVE_COMMAND_TITLE,
      undefined,
    )
    if (entry === 'missing') return { entry: 'not-installed' }
    throw new Error(CLAUDE_MCP_ENTRY_FOREIGN_REMOVAL_SENTENCE)
  }
  // A record settles against the user scope of the file it names: a server of another scope with the same name takes the entry's place for Claude Code, but it neither holds the recorded entry nor hides that it is gone, so the learner's removal of the recorded entry alone must clear the record, and no other file is read for it.
  const { config, userEntry } = await readUserEntryAlone(
    homeRoot,
    REMOVE_COMMAND_TITLE,
  )
  const { configPath, configTarget, pending } = receipt
  const isConfirmed = configPath !== undefined && pending !== true
  // A confirmed record of another file keeps its record whatever the file in effect holds, because the entry may still stand in the recorded file; the sentence is decided before the entry in front of the learner, which is never Codebook's here. A record of an earlier release or a pending one proves nothing, so it does not stop here.
  if (isConfirmed && !receiptNamesConfig(receipt, config, homeRoot))
    throw new Error(
      otherFileSentence(
        configPath,
        configTarget,
        config,
        userEntry !== 'missing',
      ),
    )
  if (userEntry === 'missing') {
    await dropReceipt(storageRoot)
    // A pending record never showed that an entry was added; a record without a file cannot say which file the entry was added to, so an empty file in effect shows no removal (the entry may stand in the file of another configuration folder).
    if (pending === true) return { entry: 'not-installed' }
    return {
      entry: configPath === undefined ? 'record-cleared' : 'removed',
    }
  }
  // A confirmed record of the file in effect, and a server there that is not the entry the record names (the learner edited it or replaced it): the entry Codebook added is gone, so the record is cleared, whatever the learner's server holds. The server stays as it is and is never reported removed. Keeping the record would hold a setup in another configuration file back for as long as the learner keeps their own server.
  if (isConfirmed && !isSameEntry(userEntry, receipt)) {
    await dropReceipt(storageRoot)
    return { entry: 'record-cleared-entry-kept' }
  }
  if (!isRecordedEntry(userEntry, receipt, config, homeRoot))
    throw new Error(
      unrecordedRemovalSentence(userEntry, receipt, config, homeRoot),
    )
  // Codebook's own entry stands: only the learner removes it, and the next removal finds it gone and clears the record.
  return {
    entry: 'manual-removal-needed',
    place: manualRemovalPlace(config.path, homeRoot),
  }
}
