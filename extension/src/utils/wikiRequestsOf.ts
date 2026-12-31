import { skillCommandOf } from './skillCommandOf'
import type { WikiUpdateHost } from './wikiUpdateRun'

/** The requests about the LLM Wiki that a learner can paste into a chat, as Codebook's sentences name them. */
export type WikiRequests = {
  /** Writes the first Wiki. */
  generate: string
  /** Brings a Wiki up to date. */
  update: string
  /** Runs the publisher's recovery after a publish that did not finish, or for a manifest that was changed or cannot be read. */
  recover: string
}

/**
 * Words the requests about the LLM Wiki for one chat, each with the name under which that chat calls Codebook's skill, so no sentence sends a learner to a command that their chat does not have.
 * Called by every sentence of a Wiki run, a refused start or the LLM Wiki view that quotes a request.
 * @param host - The chat that the learner pastes the request into; VS Code's own chat when a caller knows none.
 * @returns See {@link WikiRequests}.
 * @example wikiRequestsOf('codex').generate // => '$codebook Generate the LLM Wiki for this project'
 */
export function wikiRequestsOf(host: WikiUpdateHost = 'vscode'): WikiRequests {
  const command = skillCommandOf(host)
  return {
    generate: `${command} Generate the LLM Wiki for this project`,
    update: `${command} Update LLM Wiki for this project`,
    recover: `${command} Recover the unfinished LLM Wiki publish for this project`,
  }
}

/** {@link wikiRequestsOf} of every chat, for the Wiki page, which reads the chat of a run from its state and can call nothing of the extension. */
export const WIKI_REQUESTS: Record<WikiUpdateHost, WikiRequests> = {
  vscode: wikiRequestsOf('vscode'),
  cursor: wikiRequestsOf('cursor'),
  antigravity: wikiRequestsOf('antigravity'),
  devin: wikiRequestsOf('devin'),
  claude: wikiRequestsOf('claude'),
  codex: wikiRequestsOf('codex'),
}
