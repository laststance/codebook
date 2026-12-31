import { CODEX_SKILL_COMMAND, DEVIN_SKILL_COMMAND } from '../constants'

import type { WikiUpdateHost } from './wikiUpdateRun'

/** The chats that call Codebook's skill by another name than `/codebook`. */
const OWN_SKILL_COMMANDS: Partial<Record<WikiUpdateHost, string>> = {
  devin: DEVIN_SKILL_COMMAND,
  codex: CODEX_SKILL_COMMAND,
}

/**
 * Names the command that calls Codebook's skill in a chat, with which every request that Codebook places there begins.
 * Called where the request of an LLM Wiki generation, an update or a page's question is written.
 * @param host - The chat that gets the request.
 * @returns `/devin:codebook` in Devin Desktop, `$codebook` in Codex, `/codebook` in every other chat.
 * @example skillCommandOf('codex') // => '$codebook'
 */
export const skillCommandOf = (host: WikiUpdateHost): string =>
  OWN_SKILL_COMMANDS[host] ?? '/codebook'
