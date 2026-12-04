import {
  CLAUDE_BRIDGE_CONNECT_TIMEOUT_MS,
  CLAUDE_BRIDGE_SELECT_TIMEOUT_MS,
} from './constants'
import { runCursorMcpBridge } from './cursorMcpBridge'
import {
  selectDevinDescriptor,
  type DevinSelectOptions,
} from './devinMcpBridge'

/** What the learner reads when the bridge could not name its window: Windows has no process listing for it, and a wrapper around `claude` hides the parent. */
export const CLAUDE_WINDOW_UNKNOWN_SENTENCE =
  'Codebook cannot tell which VS Code window started this Claude Code session: the editor process that owns it was not found. Codebook supports Claude Code from the VS Code extension on macOS and Linux; a claudeProcessWrapper setting hides that process.'

/** What the learner reads when no live Codebook instance of the window answered in time. */
const notRunningLine = (projectDir: string): string =>
  `Codebook is not running for ${projectDir} in this VS Code window. Open this folder in VS Code with Codebook enabled, run Codebook: Set Up AI Chat, then start a new Claude Code session.`

/** What the learner reads when the instance was found but the connection failed; fixed on purpose, because a descriptor error can carry a credential. */
export const CLAUDE_CONNECT_FAILED_SENTENCE =
  'Codebook Claude Code bridge could not connect. Run Codebook: Set Up AI Chat in this VS Code window, then start a new Claude Code session.'

/**
 * Connects one Claude Code session's stdio MCP server to the Codebook instance of the VS Code window that started it.
 * The entry `claude mcp add --scope user codebook` runs for every Claude Code session of the user, so each bridge names its own window by two facts: the project folder Claude Code exports (`CLAUDE_PROJECT_DIR`) and the extension host process that owns the session, which is the `pid` of exactly one window's connection descriptor.
 * Called by the bridge entry; reuses the descriptor selection and the stdio-to-HTTP bridge that the Devin Desktop and Cursor routes already run.
 * @param agentDir - The `agent` folder of Codebook's private storage, where each window's descriptor stands.
 * @param projectDir - The project folder of the Claude Code session.
 * @param hostPid - The extension host process id of the window that owns the session.
 * @param options - The selection options; `timeoutMs` bounds the wait for a live descriptor, `onClosed` runs once the bridge's cleanup completed after its stdio closed.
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
): Promise<string | undefined> {
  const selection = await selectDevinDescriptor(agentDir, projectDir, hostPid, {
    ...options,
    timeoutMs: options.timeoutMs ?? CLAUDE_BRIDGE_SELECT_TIMEOUT_MS,
  })
  // No live descriptor of this window in time: one fixed recovery line.
  if (!selection) return notRunningLine(projectDir)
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
    )
    // Claude Code ended the bridge during the first handshake; `onClosed` already ran.
    if (served === 'stopped') return undefined
    process.stderr.write(
      `Codebook bridge: instance ${selection.instanceId}, workspace ${selection.workspace}\n`,
    )
    return undefined
  } catch {
    return CLAUDE_CONNECT_FAILED_SENTENCE
  }
}
