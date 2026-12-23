import { VSCODE_BRIDGE_CONNECT_TIMEOUT_MS } from './constants'
import { runCursorMcpBridge } from './cursorMcpBridge'
import type { LostWindowWords } from './utils/lostWindowToolResult'

/** What a Copilot-harness chat lists as the failure of the `Codebook` server when the bridge could not connect; fixed on purpose, because a descriptor error can carry a credential. */
const VSCODE_CONNECT_FAILED_SENTENCE =
  'Codebook VS Code bridge could not connect; nothing ran. Run Codebook: Set Up AI Chat in the VS Code window of this project, then send your message again.'

/** Why the window behind a standing connection can be gone, as both sentences below word it. */
const LOST_WINDOW_CAUSES =
  'the window was closed or reloaded, its extension host ended, or its Codebook server was stopped or restarted'

/** The step that brings the connection back: VS Code hands the chat the new server's definition when its next message starts. */
const LOST_WINDOW_FIX =
  "open the project's folder in VS Code, run Codebook: Start Agent Server if its server is stopped"

/** What the agent of a Copilot-harness chat reads once the window behind its connection is gone. */
const VSCODE_LOST_WINDOW_WORDS: LostWindowWords = {
  closed:
    'Codebook VS Code bridge has closed; the request did not run. Send your message again.',
  notRun: `Codebook cannot reach the VS Code window of this chat: ${LOST_WINDOW_CAUSES}. This call did not run. To fix it, ${LOST_WINDOW_FIX}, then send a new message in this chat.`,
  outcomeUnknown: `Codebook lost the VS Code window of this chat while this call was running: ${LOST_WINDOW_CAUSES}. Whether the call ran is unknown. To fix it, ${LOST_WINDOW_FIX}, then send a new message in this chat and check the result with codebook_status before you repeat the call.`,
}

/**
 * Connects one Copilot-harness chat to the Codebook server of the VS Code window that offered it.
 * VS Code starts this bridge outside the window, in its agent host, from the definition of {@link vscodeBridgeLaunch}. That definition names the descriptor of exactly one server instance, so the bridge reaches that window's server or none; the bearer token is only ever read from the private descriptor. A server that switched its token is followed, so the chat goes on.
 * Called by the bridge entry when its last argument is {@link VSCODE_BRIDGE_ARGUMENT}.
 * @param descriptorPath - The private connection descriptor the definition names.
 * @param onClosed - Runs once the bridge's cleanup completed after the chat closed it.
 * @returns
 * - `undefined` once the bridge serves, or ended because the chat closed it during the first handshake
 * - {@link VSCODE_CONNECT_FAILED_SENTENCE} when the descriptor is gone or its server did not answer
 * @example await runVsCodeMcpBridge('/private/agent/1111….connection.json') // => undefined
 */
export async function runVsCodeMcpBridge(
  descriptorPath: string,
  onClosed?: () => void,
): Promise<string | undefined> {
  try {
    await runCursorMcpBridge(
      descriptorPath,
      VSCODE_BRIDGE_CONNECT_TIMEOUT_MS,
      undefined,
      undefined,
      onClosed,
      undefined,
      undefined,
      VSCODE_LOST_WINDOW_WORDS,
      true,
    )
    return undefined
  } catch {
    return VSCODE_CONNECT_FAILED_SENTENCE
  }
}
