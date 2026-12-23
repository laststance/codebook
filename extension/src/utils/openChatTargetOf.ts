import {
  ANTIGRAVITY_PANEL_FOCUS_COMMAND,
  CLAUDE_VIEW_FOCUS_COMMAND,
  DEVIN_PANEL_FOCUS_COMMAND,
  LLM_WIKI_CLAUDE_OPEN_CHAT_FALLBACK_NOTICE,
  LLM_WIKI_DEVIN_OPEN_CHAT_FALLBACK_NOTICE,
  OPEN_CHAT_COMMAND,
} from '../constants'

import type { WikiUpdateHost } from './wikiUpdateRun'

/** The editor command that shows a chat, and the notice for a command that is absent or throws (for example, a Devin Desktop build missing `windsurf.cascadePanel.focus`); without a notice the failure is thrown. */
type OpenChatTarget = { command: string; fallbackNotice?: string }

/**
 * Names the command that shows a chat, for the Open Chat action of the LLM Wiki view.
 * Called when the action is pressed, with the chat the pressed row names, so the action never opens another chat than the row promised.
 * @param host - The chat of the run or the stopped watch that the row shows.
 * @returns
 * - Antigravity's Agent panel, Devin Local or Claude Code: the command that focuses it
 * - VS Code's own chat: the command that opens the chat view
 * @example
 * openChatTargetOf('vscode') // => { command: 'workbench.action.chat.open' }
 */
export function openChatTargetOf(host: WikiUpdateHost): OpenChatTarget {
  if (host === 'antigravity')
    return { command: ANTIGRAVITY_PANEL_FOCUS_COMMAND }
  if (host === 'devin')
    return {
      command: DEVIN_PANEL_FOCUS_COMMAND,
      fallbackNotice: LLM_WIKI_DEVIN_OPEN_CHAT_FALLBACK_NOTICE,
    }
  if (host === 'claude')
    return {
      command: CLAUDE_VIEW_FOCUS_COMMAND,
      fallbackNotice: LLM_WIKI_CLAUDE_OPEN_CHAT_FALLBACK_NOTICE,
    }
  return { command: OPEN_CHAT_COMMAND }
}
