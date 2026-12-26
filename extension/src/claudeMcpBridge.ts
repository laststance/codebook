import { basename } from 'node:path'

import {
  CLAUDE_BRIDGE_CONNECT_TIMEOUT_MS,
  CLAUDE_BRIDGE_SELECT_TIMEOUT_MS,
} from './constants'
import { runCursorMcpBridge } from './cursorMcpBridge'
import {
  selectDevinDescriptor,
  type DevinSelectOptions,
} from './devinMcpBridge'
import type { LostWindowWords } from './utils/lostWindowToolResult'

/**
 * The three refusal lines of this bridge, which the editor whose entry starts it words for its own learner and agent: what failed, that nothing ran where it says so, and the next step.
 * The Claude Code extension and Antigravity IDE start the same bridge file ({@link runClaudeMcpBridge}); the entry's second argument says which of the two it serves.
 */
export interface BridgeWords {
  /** The bridge could not name its window: Windows has no process listing for it, and a wrapper around the editor's agent hides the parent. */
  windowUnknown: string
  /** No live Codebook instance of the window answered in time; takes the project folder. */
  notRunning: (projectDir: string) => string
  /** The instance was found but the connection failed; fixed on purpose, because a descriptor error can carry a credential. */
  connectFailed: string
  /** The sentences the agent reads once the window behind an established connection is gone; takes the window's folder and words only its last segment. Left out, the agent gets the transport's own failure, as the Claude Code extension's does. */
  lostWindow?: (workspaceDir: string) => LostWindowWords
  /** How the line the serving bridge writes to stderr names the window's folder; takes the folder's path. Left out, the full path, as every release of the Claude Code extension's line has it; Antigravity's words only the last segment, as its other sentences do. */
  workspaceLabel?: (workspaceDir: string) => string
}

/**
 * Names a folder by its last segment, so the path of a learner's home folder never reaches a sentence an agent, a log or a terminal keeps; called by the Antigravity words ({@link ANTIGRAVITY_BRIDGE_WORDS}) for every line that names the window's folder.
 * @param directory - The folder's path.
 * @returns The last segment of `directory`; the path itself when it has none (a file system root).
 * @example
 * folderNameOf('/Users/me/nextjs-dashboard') // => 'nextjs-dashboard'
 * folderNameOf('/')                           // => '/'
 */
function folderNameOf(directory: string): string {
  return basename(directory) || directory
}

/** What the learner reads when the bridge could not name its window: Windows has no process listing for it, and a wrapper around `claude` hides the parent. */
export const CLAUDE_WINDOW_UNKNOWN_SENTENCE =
  'Codebook cannot tell which VS Code window started this Claude Code session: the editor process that owns it was not found. Codebook supports Claude Code from the VS Code extension on macOS and Linux; a claudeProcessWrapper setting hides that process.'

/** What the learner reads when the instance was found but the connection failed; fixed on purpose, because a descriptor error can carry a credential. */
export const CLAUDE_CONNECT_FAILED_SENTENCE =
  'Codebook Claude Code bridge could not connect. Run Codebook: Set Up AI Chat in this VS Code window, then start a new Claude Code session.'

/** The Claude Code extension's lines, the ones every release had. */
export const CLAUDE_BRIDGE_WORDS: BridgeWords = {
  windowUnknown: CLAUDE_WINDOW_UNKNOWN_SENTENCE,
  notRunning: (projectDir) =>
    `Codebook is not running for ${projectDir} in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.`,
  connectFailed: CLAUDE_CONNECT_FAILED_SENTENCE,
}

/** What the learner reads in a Claude Code session of a terminal: no VS Code window owns it, so the lines above would send the learner to a window and a setup that are fine. */
export const CLAUDE_TERMINAL_SESSION_SENTENCE =
  'Codebook works with the Claude Code extension of VS Code, and this Claude Code session runs in a terminal. Open the project in VS Code and ask in a session of the extension there.'

/** The lines of a `claude` session in a terminal, where the entry in the user scope starts the bridge too. */
export const CLAUDE_TERMINAL_BRIDGE_WORDS: BridgeWords = {
  windowUnknown: CLAUDE_TERMINAL_SESSION_SENTENCE,
  notRunning: () => CLAUDE_TERMINAL_SESSION_SENTENCE,
  connectFailed: CLAUDE_CONNECT_FAILED_SENTENCE,
}

/** Antigravity's lines: each says what failed, that nothing ran, and the next step. The Agent panel shows none of the three refusals (Issue 412 experiment E1 found no line in the panel or in the logs for a server that exits at once), and where a serving bridge's stderr goes is not verified, so they are written for a terminal run of the entry; every line that names the window's folder uses its last segment alone, so no home folder's path lands in a log that keeps one. */
export const ANTIGRAVITY_BRIDGE_WORDS: BridgeWords = {
  windowUnknown:
    'Codebook cannot tell which Antigravity window started this server: the editor process that owns it was not found; nothing ran. Codebook supports Antigravity on macOS and Linux.',
  notRunning: (projectDir) =>
    `Codebook is not running for ${folderNameOf(projectDir)} in this Antigravity window; nothing ran. Open this folder in Antigravity with Codebook enabled, run Codebook: Set Up AI Chat, then reload the window and ask again.`,
  connectFailed:
    'Codebook Antigravity bridge could not connect; nothing ran. Run Codebook: Set Up AI Chat in this Antigravity window, reload the window, then ask again.',
  // Unlike the three lines above, these reach the agent: a tool call answers with them as an error result once the window behind a standing connection is gone (Issue 412).
  lostWindow: (workspaceDir) => {
    const folder = folderNameOf(workspaceDir)
    const fix = `open ${folder} in Antigravity, run Codebook: Set Up AI Chat if Codebook asks for it, reload the window`
    // A restart of the Codebook server is a cause of its own: Stop Agent Server and a later start leave this bridge on the old endpoint, and reloading the window starts a bridge that reads the new one.
    const causes =
      'the window was closed or reloaded, its extension host ended, or its Codebook server was restarted'
    return {
      closed: `Codebook Antigravity bridge for ${folder} has closed; the request did not run. Reload the Antigravity window, then ask again.`,
      notRun: `Codebook cannot reach the Antigravity window for ${folder}: ${causes}. This call did not run. To fix it, ${fix}, then ask again.`,
      outcomeUnknown: `Codebook lost the Antigravity window for ${folder} while this call was running: ${causes}. Whether the call ran is unknown. To fix it, ${fix}, then check the result with codebook_status before you repeat the call.`,
    }
  },
  // The line a serving bridge writes names the folder by its last segment too.
  workspaceLabel: folderNameOf,
}

/**
 * Connects one Claude Code session's stdio MCP server to the Codebook instance of the VS Code window that started it.
 * The entry `claude mcp add --scope user codebook` runs for every Claude Code session of the user, so each bridge names its own window by two facts: the project folder Claude Code exports (`CLAUDE_PROJECT_DIR`) and the extension host process that owns the session, which is the `pid` of exactly one window's connection descriptor.
 * Called by the bridge entry; reuses the descriptor selection and the stdio-to-HTTP bridge that the Devin Desktop and Cursor routes already run.
 * @param agentDir - The `agent` folder of Codebook's private storage, where each window's descriptor stands.
 * @param projectDir - The project folder of the Claude Code session.
 * @param hostPid - The extension host process id of the window that owns the session.
 * @param options - The selection options; `timeoutMs` bounds the wait for a live descriptor, `onClosed` runs once the bridge's cleanup completed after its stdio closed.
 * @param words - The refusal lines of the editor the entry serves, and its lost-window sentences when it has them (Antigravity's); the Claude Code extension's when left out.
 * @returns
 * - `undefined` once the bridge connected and serves, or ended during its first handshake because Claude Code closed it
 * - A one-line refusal for the learner, without a descriptor's contents, when no live instance of the window answered or the connection failed
 * @example await runClaudeMcpBridge('/private/agent', '/repo', 4711) // => undefined
 */
export async function runClaudeMcpBridge(
  agentDir: string,
  projectDir: string,
  hostPid: number,
  options: DevinSelectOptions = {},
  words: BridgeWords = CLAUDE_BRIDGE_WORDS,
): Promise<string | undefined> {
  const selection = await selectDevinDescriptor(agentDir, projectDir, hostPid, {
    ...options,
    timeoutMs: options.timeoutMs ?? CLAUDE_BRIDGE_SELECT_TIMEOUT_MS,
  })
  // No live descriptor of this window in time: one fixed recovery line.
  if (!selection) return words.notRunning(projectDir)
  try {
    const served = await runCursorMcpBridge(
      selection.descriptorPath,
      CLAUDE_BRIDGE_CONNECT_TIMEOUT_MS,
      {
        instanceId: selection.instanceId,
        pid: hostPid,
        workspace: selection.matchedCwd,
        // A VS Code window carries no Devin mark; the connection's own read must find the flag as the selection did.
        devinChat: selection.devinChat,
        url: selection.url,
      },
      undefined,
      options.onClosed,
      undefined,
      undefined,
      words.lostWindow?.(selection.workspace),
    )
    // Claude Code ended the bridge during the first handshake; `onClosed` already ran.
    if (served === 'stopped') return undefined
    // The Claude Code line names the full path as it always did; the Antigravity words shorten it.
    const workspaceLabel =
      words.workspaceLabel?.(selection.workspace) ?? selection.workspace
    process.stderr.write(
      `Codebook bridge: instance ${selection.instanceId}, workspace ${workspaceLabel}\n`,
    )
    return undefined
  } catch {
    return words.connectFailed
  }
}
