import { once } from 'node:events'
import { basename } from 'node:path'

import {
  CLAUDE_BRIDGE_CONNECT_TIMEOUT_MS,
  CLAUDE_BRIDGE_SELECT_TIMEOUT_MS,
  CODEX_OTHER_FOLDER_LOOK_MS,
  IDLE_WINDOW_LOOK_INTERVAL_MS,
} from './constants'
import { runCursorMcpBridge } from './cursorMcpBridge'
import {
  lookForWindow,
  selectDevinDescriptor,
  type DevinSelectOptions,
  type MatchedSelection,
} from './devinMcpBridge'
import type { LostWindowWords } from './utils/lostWindowToolResult'
import {
  announceServer,
  idleWindowSentence,
  serveIdleWindow,
} from './utils/serveIdleWindow'

/**
 * The three refusal lines of this bridge, which the editor whose entry starts it words for its own learner and agent: what failed, that nothing ran where it says so, and the next step.
 * The Claude Code extension, Antigravity IDE and the Codex extension start the same bridge file ({@link runClaudeMcpBridge}); the entry's second argument says which of them it serves.
 */
export interface BridgeWords {
  /** The bridge could not name its window: Windows has no process listing for it, and a wrapper around the editor's agent hides the parent. */
  windowUnknown: string
  /** No live Codebook instance of the window answered in time; takes the project folder. */
  notRunning: (projectDir: string) => string
  /** The window runs Codebook for another folder than the chat's; takes the window's folder. Left out, such a chat reads {@link notRunning}. */
  otherFolder?: (openedDir: string) => string
  /** The window marked itself as one where AI chat is not set up for its folder; takes that folder. The chat reads it as the answer of every call until the setup stands ({@link serveIdleWindow}). Left out for a session no window owns, whose bridge ends with {@link notRunning}. */
  notSetUp?: (workspaceDir: string) => string
  /** What the learner or the chat does once the setup has run, as the end of the sentence that {@link notSetUp} begins ({@link idleWindowSentence}); left out, the chat calls `codebook_status` again. */
  afterSetUp?: string
  /** `false` for a chat that keeps a server's list of tools for its later chats, unless the server forbids it: the one tool of a window without a setup must not be kept. */
  areToolsCacheable?: false
  /** What a chat reads that began before the setup and keeps the tools it began with, once the setup stands; takes the window's folder. Left out, the chat is handed over to the server and told that its tools changed. */
  setUpSince?: (workspaceDir: string) => string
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
 * folderNameOf('/Users/me/shop') // => 'shop'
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
  notSetUp: (workspaceDir) =>
    `Codebook is not connected in this VS Code window: AI chat is not set up for ${folderNameOf(workspaceDir)}.`,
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
  notSetUp: (workspaceDir) =>
    `Codebook is not connected in this Antigravity window: AI chat is not set up for ${folderNameOf(workspaceDir)}.`,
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

/** The lines of a chat of the Codex extension, which the chat reads as the answer of `codebook_status` ({@link serveWithoutWindow}), so they name the window's folder by its last segment alone. A chat keeps the tools it began with, whatever a server says later (`features/src/lib.rs` of `rust-v0.180.0-alpha.5.1`: following a changed list is off by default), so each line speaks of the chat's beginning and each way out ends with a new chat. "This window" names no editor: the Codex extension runs in other editors than VS Code too. */
export const CODEX_BRIDGE_WORDS: BridgeWords = {
  windowUnknown:
    'Codebook cannot tell which window started this Codex chat: the editor process that owns it was not found; nothing ran. Codebook supports the Codex extension of VS Code on macOS and Linux.',
  notRunning: (projectDir) =>
    `Codebook was not running for ${folderNameOf(projectDir)} in this window when this Codex chat began; nothing ran. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Codex chat.`,
  otherFolder: (openedDir) =>
    `This Codex chat works in another folder than ${folderNameOf(openedDir)}, the folder opened in this window, and Codebook answers only a chat of the opened folder; nothing ran. A folder inside it and a worktree of it are other folders too. Open the chat's folder in a VS Code window of its own and run Codebook: Set Up AI Chat there, or stay with ${folderNameOf(openedDir)}; in both cases, start a new Codex chat.`,
  notSetUp: (workspaceDir) =>
    `Codebook is not connected in this window: AI chat is not set up for ${folderNameOf(workspaceDir)}.`,
  afterSetUp: 'then to start a new Codex chat',
  areToolsCacheable: false,
  setUpSince: (workspaceDir) =>
    `Codebook is set up for ${folderNameOf(workspaceDir)} now, but this Codex chat began before that and keeps the tools it began with; nothing ran. Ask the learner to start a new Codex chat in this window.`,
  connectFailed:
    'Codebook could not connect to this window when this Codex chat began; nothing ran. Run Codebook: Set Up AI Chat there, then start a new Codex chat.',
  lostWindow: (workspaceDir) => {
    const folder = folderNameOf(workspaceDir)
    const causes =
      'its window was closed or reloaded, or its Codebook server was stopped or restarted'
    const fix = `Open ${folder} in VS Code if its window is gone, then start a new Codex chat.`
    return {
      closed: `Codebook's connection for ${folder} has closed; the request did not run. ${fix}`,
      notRun: `This Codex chat has lost Codebook for ${folder}: ${causes}. This call did not run. ${fix}`,
      outcomeUnknown: `This Codex chat lost Codebook for ${folder} while this call was running: ${causes}. Whether the call ran is unknown: check with codebook_status in the new chat before you repeat it. ${fix}`,
    }
  },
  workspaceLabel: folderNameOf,
}

/** What a session of the Codex CLI or of the ChatGPT desktop app reads: both start the entry of the shared `config.toml` too, and no VS Code window owns them. */
const CODEX_OUTSIDE_SESSION_SENTENCE =
  'Codebook works with the Codex extension of VS Code, and no VS Code window with Codebook started this Codex session; nothing ran. Open the project in VS Code and ask in a Codex chat there.'

/** The lines of a Codex session that another program than the Codex extension started. A window that such a session does have (the extension runs a program of the learner's own, `chatgpt.cliExecutable`) answers with the lines of the extension's chats. */
export const CODEX_OUTSIDE_BRIDGE_WORDS: BridgeWords = {
  ...CODEX_BRIDGE_WORDS,
  windowUnknown: CODEX_OUTSIDE_SESSION_SENTENCE,
  notRunning: () => CODEX_OUTSIDE_SESSION_SENTENCE,
  // Its look would hold the first message of every such session.
  otherFolder: undefined,
}

/** Waits until a signal is aborted, also when it is already; {@link findWindow} holds a chat with it that keeps its one tool. @example await untilAborted(AbortSignal.abort()) // at once */
async function untilAborted(signal: AbortSignal): Promise<void> {
  if (!signal.aborted) await once(signal, 'abort')
}

/**
 * Finds the instance of the session's window for {@link runClaudeMcpBridge}. While the window has no setup for the folder, the chat is answered here ({@link serveIdleWindow}): until its server is there, or, for a chat that keeps the tools it began with, until the chat ends.
 * @param agentDir - The folder holding the descriptors and the marks.
 * @param projectDir - The project folder of the session.
 * @param hostPid - The extension host process id of the window.
 * @param options - The bridge's options; `timeoutMs` bounds the wait of a window that has no mark.
 * @param words - The editor's sentences; without `notSetUp` a marked window counts as one that is not running.
 * @returns
 * - The instance, and `wasIdle` when the chat was answered here first, so it holds a tool list that is out of date
 * - `closed` when the chat ended while it was answered here
 * - `undefined` when no instance appeared in time
 * @example await findWindow('/private/agent', '/repo', 4711, {}, CLAUDE_BRIDGE_WORDS)
 */
async function findWindow(
  agentDir: string,
  projectDir: string,
  hostPid: number,
  options: DevinSelectOptions,
  words: BridgeWords,
): Promise<
  { selection: MatchedSelection; wasIdle: boolean } | 'closed' | undefined
> {
  const found = await lookForWindow(agentDir, projectDir, hostPid, {
    ...options,
    timeoutMs: options.timeoutMs ?? CLAUDE_BRIDGE_SELECT_TIMEOUT_MS,
  })
  if (found !== 'idle') return found && { selection: found, wasIdle: false }
  const { setUpSince } = words
  if (!words.notSetUp) return undefined
  let sentence = idleWindowSentence(
    words.notSetUp(projectDir),
    words.afterSetUp,
  )
  const selection = await serveIdleWindow(
    () => sentence,
    async (chatGone) => {
      const server = await selectDevinDescriptor(
        agentDir,
        projectDir,
        hostPid,
        {
          ...options,
          timeoutMs: Infinity,
          intervalMs: options.intervalMs ?? IDLE_WINDOW_LOOK_INTERVAL_MS,
          signal: chatGone,
        },
      )
      if (!server || !setUpSince) return server
      // This chat keeps its one tool: it is told of the setup and not handed over.
      sentence = setUpSince(projectDir)
      await untilAborted(chatGone)
      return undefined
    },
    undefined,
    { areToolsCacheable: words.areToolsCacheable },
  )
  return selection ? { selection, wasIdle: true } : 'closed'
}

/**
 * Words why {@link findWindow} found no instance: the window serves another folder than the chat's, or it does not run Codebook at all.
 * @param agentDir - The folder holding the descriptors.
 * @param projectDir - The project folder of the session.
 * @param hostPid - The extension host process id of the window.
 * @param options - The bridge's options.
 * @param words - The editor's sentences.
 * @returns The refusal line.
 * @example await notFoundLine('/private/agent', '/repo/api', 4711, {}, CODEX_BRIDGE_WORDS) // => 'This Codex chat works in another folder than repo, …'
 */
async function notFoundLine(
  agentDir: string,
  projectDir: string,
  hostPid: number,
  options: DevinSelectOptions,
  words: BridgeWords,
): Promise<string> {
  // Every folder resolves to the chat's here, so this one look finds the window's instance whatever folder it serves.
  const opened =
    words.otherFolder &&
    (await selectDevinDescriptor(agentDir, projectDir, hostPid, {
      ...options,
      timeoutMs: CODEX_OTHER_FOLDER_LOOK_MS,
      resolveWorkspace: async () => projectDir,
    }))
  return opened && words.otherFolder
    ? words.otherFolder(opened.workspace)
    : words.notRunning(projectDir)
}

/** Words the line {@link runClaudeMcpBridge} writes to the editor's log once it serves: the Claude Code line names the full path as it always did, the Antigravity words shorten it. @example servedLine(CLAUDE_BRIDGE_WORDS, selection) // => 'Codebook bridge: instance 1111…, workspace /repo\n' */
function servedLine(
  { workspaceLabel }: BridgeWords,
  { instanceId, workspace }: MatchedSelection,
): string {
  return `Codebook bridge: instance ${instanceId}, workspace ${workspaceLabel?.(workspace) ?? workspace}\n`
}

/**
 * Connects one Claude Code session's stdio MCP server to the Codebook instance of the VS Code window that started it.
 * The entry `claude mcp add --scope user codebook` runs for every Claude Code session of the user, so each bridge names its own window by two facts: the project folder Claude Code exports (`CLAUDE_PROJECT_DIR`) and the extension host process that owns the session, which is the `pid` of exactly one window's connection descriptor.
 * Called by the bridge entry; reuses the descriptor selection and the stdio-to-HTTP bridge that the Devin Desktop and Cursor routes already run.
 * @param agentDir - The `agent` folder of Codebook's private storage, where each window's descriptor stands.
 * @param projectDir - The project folder of the Claude Code session.
 * @param hostPid - The extension host process id of the window that owns the session.
 * @param options - The selection options; `timeoutMs` bounds the wait for a live descriptor, `onClosed` runs once the bridge's cleanup completed after its stdio closed.
 * @param words - The refusal lines of the editor the entry serves, and its lost-window sentences when it has them (Antigravity's and Codex's); the Claude Code extension's when left out.
 * @returns
 * - `undefined` once the bridge connected and serves, or ended because Claude Code closed it during its first handshake or while the window had no setup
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
  const found = await findWindow(agentDir, projectDir, hostPid, options, words)
  if (found === 'closed') {
    options.onClosed?.()
    return undefined
  }
  // No live descriptor of this window for the folder in time: one fixed recovery line.
  if (!found) return notFoundLine(agentDir, projectDir, hostPid, options, words)
  const { selection, wasIdle } = found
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
    if (wasIdle) announceServer()
    process.stderr.write(servedLine(words, selection))
    return undefined
  } catch {
    return words.connectFailed
  }
}
