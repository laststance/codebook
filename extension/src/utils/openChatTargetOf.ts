import {
  ANTIGRAVITY_PANEL_FOCUS_COMMAND,
  CLAUDE_VIEW_FOCUS_COMMAND,
  CODEX_VIEW_FOCUS_COMMAND,
  DEVIN_PANEL_FOCUS_COMMAND,
  LLM_WIKI_CLAUDE_OPEN_CHAT_FALLBACK_NOTICE,
  LLM_WIKI_CODEX_OPEN_CHAT_FALLBACK_NOTICE,
  LLM_WIKI_DEVIN_OPEN_CHAT_FALLBACK_NOTICE,
  OPEN_CHAT_COMMAND,
} from '../constants'

import type { WikiUpdateHost } from './wikiUpdateRun'

/** The editor command that shows a chat, and the notice for a command that is absent or throws (for example, a Devin Desktop build missing `windsurf.cascadePanel.focus`); without a notice the failure is thrown. */
type OpenChatTarget = { command: string; fallbackNotice?: string }

/** The target of each chat; a chat without a line here does not compile. */
const OPEN_CHAT_TARGETS: Record<WikiUpdateHost, OpenChatTarget> = {
  vscode: { command: OPEN_CHAT_COMMAND },
  cursor: { command: OPEN_CHAT_COMMAND },
  antigravity: { command: ANTIGRAVITY_PANEL_FOCUS_COMMAND },
  devin: {
    command: DEVIN_PANEL_FOCUS_COMMAND,
    fallbackNotice: LLM_WIKI_DEVIN_OPEN_CHAT_FALLBACK_NOTICE,
  },
  claude: {
    command: CLAUDE_VIEW_FOCUS_COMMAND,
    fallbackNotice: LLM_WIKI_CLAUDE_OPEN_CHAT_FALLBACK_NOTICE,
  },
  codex: {
    command: CODEX_VIEW_FOCUS_COMMAND,
    fallbackNotice: LLM_WIKI_CODEX_OPEN_CHAT_FALLBACK_NOTICE,
  },
}

/**
 * Names the command that shows a chat, for the Open Chat action of the LLM Wiki view.
 * Called when the action is pressed, with the chat the pressed row names, so the action never opens another chat than the row promised.
 * @param host - The chat of the run or the stopped watch that the row shows.
 * @returns
 * - Antigravity's Agent panel, Devin Local, Claude Code or Codex: the command that focuses it
 * - VS Code's own chat: the command that opens the chat view
 * @example
 * openChatTargetOf('vscode') // => { command: 'workbench.action.chat.open' }
 */
export const openChatTargetOf = (host: WikiUpdateHost): OpenChatTarget =>
  OPEN_CHAT_TARGETS[host]
