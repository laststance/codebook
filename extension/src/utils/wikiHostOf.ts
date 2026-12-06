import type { EditorHost } from './editorHost'
import type { WikiUpdateHost } from './wikiUpdateRun'

/**
 * Maps the editor to the host the LLM Wiki code names, so the Wiki's welcome rows, update runs and reader plumbing pick VS Code's behavior for every editor that is not Cursor.
 * Called once by {@link activate}. Devin Desktop keeps VS Code's runtime plumbing (its own URI scheme is {@link wikiEditorSchemeOf}'s concern), and Antigravity keeps the VS Code row of the Wiki welcome until its Wiki hand-over exists (Issue 412, I7).
 * @param host - The editor this window runs in ({@link editorHost}).
 * @returns `cursor` in Cursor, otherwise `vscode`.
 * @example
 * wikiHostOf('antigravity') // => 'vscode'
 * wikiHostOf('cursor')      // => 'cursor'
 */
export function wikiHostOf(host: EditorHost): WikiUpdateHost {
  return host === 'cursor' ? 'cursor' : 'vscode'
}
