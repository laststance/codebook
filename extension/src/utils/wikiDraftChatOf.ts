import type { WikiUpdateHost } from './wikiUpdateRun'

/** The chats Codebook can only fill: it places a Wiki request in the prompt box and the learner sends it. */
export type WikiDraftChat = 'Devin Local' | 'Claude Code'

/**
 * Names the chat in which a Wiki request stays a draft until the learner presses Enter, so every sentence about such a run says "press Enter" and never that Codebook sent something.
 * Called wherever a Wiki run, its end or its leftover is worded by its host.
 * @param host - The host of the run, the marker or the record; absent in a record of an earlier version.
 * @returns
 * - `Devin Local` for Devin Desktop, `Claude Code` for the Claude Code extension in VS Code
 * - `undefined` for a chat that gets the request sent (VS Code's chat, Antigravity, Cursor) and for no host
 * @example
 * wikiDraftChatOf('claude') // => 'Claude Code'
 * wikiDraftChatOf('vscode') // => undefined
 */
export function wikiDraftChatOf(
  host: WikiUpdateHost | undefined,
): WikiDraftChat | undefined {
  if (host === 'devin') return 'Devin Local'
  return host === 'claude' ? 'Claude Code' : undefined
}
