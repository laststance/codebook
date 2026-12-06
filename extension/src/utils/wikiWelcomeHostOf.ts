import type { EditorHost } from './editorHost'
import { wikiHostOf } from './wikiHostOf'
import type { WikiUpdateHost } from './wikiUpdateRun'

/** The value of the `codebook.host` context key, which picks the welcome row of the LLM Wiki view: the two hosts the Wiki runs on ({@link WikiUpdateHost}) and Antigravity, whose row names no chat Codebook could hand the request to. */
export type WikiWelcomeHost = WikiUpdateHost | 'antigravity'

/**
 * Names the welcome row of the LLM Wiki view this editor shows, so Antigravity's learner reads the Agent panel's request and never VS Code's "new Copilot Chat session" sentence.
 * Called once by {@link activate} when it creates the view, which sets the `codebook.host` context key that the `viewsWelcome` rows of `package.json` are chosen by. VS Code, Cursor and Devin Desktop keep the values their rows were written for.
 * @param host - The editor this window runs in ({@link editorHost}).
 * @returns `antigravity` in Antigravity, otherwise what {@link wikiHostOf} answers.
 * @example
 * wikiWelcomeHostOf('antigravity') // => 'antigravity'
 * wikiWelcomeHostOf('devin')       // => 'vscode'
 * wikiWelcomeHostOf('cursor')      // => 'cursor'
 */
export function wikiWelcomeHostOf(host: EditorHost): WikiWelcomeHost {
  return host === 'antigravity' ? 'antigravity' : wikiHostOf(host)
}
