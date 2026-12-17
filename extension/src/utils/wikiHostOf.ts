import type { EditorHost } from './editorHost'
import type { WikiUpdateHost } from './wikiUpdateRun'

/**
 * Maps the editor to the host the LLM Wiki code names, so the Wiki's update runs, notifications, view rows and reader plumbing use each editor's own hand-over and wording.
 * Called once by {@link activate}. Cursor runs through its CLI, Antigravity hands off to its Agent panel, and VS Code and Devin Desktop keep VS Code's runtime plumbing (Devin Desktop's own URI scheme is {@link wikiEditorSchemeOf}'s concern).
 * @param host - The editor this window runs in ({@link editorHost}).
 * @returns `cursor` in Cursor, `antigravity` in Antigravity, otherwise `vscode`.
 * @example
 * wikiHostOf('antigravity') // => 'antigravity'
 * wikiHostOf('devin')       // => 'vscode'
 * wikiHostOf('cursor')      // => 'cursor'
 */
export function wikiHostOf(host: EditorHost): WikiUpdateHost {
  if (host === 'cursor') return 'cursor'
  if (host === 'antigravity') return 'antigravity'
  return 'vscode'
}
