import type { EditorHost } from './editorHost'
import { wikiHostOf } from './wikiHostOf'
import type { WikiUpdateHost } from './wikiUpdateRun'

/** The value of the `codebook.host` context key, which picks the welcome row of the LLM Wiki view for each supported Wiki host ({@link WikiUpdateHost}). */
export type WikiWelcomeHost = WikiUpdateHost

/**
 * Names the welcome row of the LLM Wiki view this editor shows, so Antigravity's learner reads the Agent panel's welcome row instead of VS Code's Copilot Chat sentence.
 * Called once by {@link activate} when it creates the view, which sets the `codebook.host` context key that the `viewsWelcome` rows of `package.json` are chosen by. VS Code, Cursor, Devin Desktop and Antigravity resolve to the exact values their rows were written for.
 * @param host - The editor this window runs in ({@link editorHost}).
 * @returns What {@link wikiHostOf} answers (`vscode`, `cursor` or `antigravity`).
 * @example
 * wikiWelcomeHostOf('antigravity') // => 'antigravity'
 * wikiWelcomeHostOf('devin')       // => 'vscode'
 * wikiWelcomeHostOf('cursor')      // => 'cursor'
 */
export function wikiWelcomeHostOf(host: EditorHost): WikiWelcomeHost {
  return wikiHostOf(host)
}
