import { skillCommandOf } from './skillCommandOf'
import type { WikiUpdateHost } from './wikiUpdateRun'

/** One request about the LLM Wiki that a learner sends in a chat. */
type WikiRequest = {
  /** The request alone, for the clipboard; a sentence takes {@link WikiRequest.inChat}. */
  text: string
  /** The words after "ask": the chat and the quoted request, so no sentence names one chat and quotes the request of another. */
  inChat: string
}

/** The requests about the LLM Wiki for one chat, as Codebook's sentences name them. */
export type WikiRequests = {
  /** The chat that knows these requests: `Codex`, or `the editor chat`. */
  chat: string
  /** Writes the first Wiki. */
  generate: WikiRequest
  /** Brings a Wiki up to date. */
  update: WikiRequest
  /** Runs the publisher's recovery after a publish that did not finish, or for a manifest that was changed or cannot be read. */
  recover: WikiRequest
}

/** What the sentences call each chat. Only Codex has a name: its request works in no other chat, and in a VS Code window with several chats "the editor chat" is read as Copilot Chat. A chat without a line here does not compile. */
const CHAT_NAMES: Record<WikiUpdateHost, string> = {
  vscode: 'the editor chat',
  cursor: 'the editor chat',
  antigravity: 'the editor chat',
  devin: 'the editor chat',
  claude: 'the editor chat',
  codex: 'Codex',
}

/**
 * Words the requests about the LLM Wiki for one chat, each with the chat's name and the name under which that chat calls Codebook's skill, so no sentence sends a learner to a command that their chat does not have.
 * Called by every sentence of a Wiki run, a refused start or the LLM Wiki view that quotes a request.
 * @param host - The chat that the learner sends the request in; VS Code's own chat when a caller knows none.
 * @returns See {@link WikiRequests}.
 * @example wikiRequestsOf('codex').generate.inChat // => 'Codex "$codebook Generate the LLM Wiki for this project"'
 */
export function wikiRequestsOf(host: WikiUpdateHost = 'vscode'): WikiRequests {
  const chat = CHAT_NAMES[host]
  const request = (task: string): WikiRequest => {
    const text = `${skillCommandOf(host)} ${task}`
    return { text, inChat: `${chat} "${text}"` }
  }
  return {
    chat,
    generate: request('Generate the LLM Wiki for this project'),
    update: request('Update LLM Wiki for this project'),
    recover: request(
      'Recover the unfinished LLM Wiki publish for this project',
    ),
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
