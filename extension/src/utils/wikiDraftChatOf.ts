import type { WikiUpdateHost } from './wikiUpdateRun'

/** The chats in which the learner sends a Wiki request: Codebook places it in the prompt box, or copies it for Codex. */
export type WikiDraftChat = 'Devin Local' | 'Claude Code' | 'Codex'

/** The name of each such chat; `undefined` for a chat that gets the request sent. A chat without a line here does not compile. */
const DRAFT_CHATS: Record<WikiUpdateHost, WikiDraftChat | undefined> = {
  vscode: undefined,
  cursor: undefined,
  antigravity: undefined,
  devin: 'Devin Local',
  claude: 'Claude Code',
  codex: 'Codex',
}

/**
 * Names the chat in which a Wiki request stays a draft until the learner presses Enter, so every sentence about such a run says "press Enter" and never that Codebook sent something.
 * Called wherever a Wiki run, its end or its leftover is worded by its host.
 * @param host - The host of the run, the marker or the record; absent in a record of an earlier version.
 * @returns
 * - `Devin Local` for Devin Desktop, `Claude Code` and `Codex` for those extensions in VS Code
 * - `undefined` for a chat that gets the request sent (VS Code's chat, Antigravity, Cursor) and for no host
 * @example
 * wikiDraftChatOf('claude') // => 'Claude Code'
 * wikiDraftChatOf('codex') // => 'Codex'
 * wikiDraftChatOf('vscode') // => undefined
 */
export function wikiDraftChatOf(
  host: WikiUpdateHost | undefined,
): WikiDraftChat | undefined {
  return host && DRAFT_CHATS[host]
}
