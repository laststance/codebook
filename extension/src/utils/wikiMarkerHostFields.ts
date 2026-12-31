import type { WikiUpdateMarker } from './readLiveWikiUpdateMarker'
import type { WikiUpdateHost } from './wikiUpdateRun'

/**
 * Writes the chat of a Wiki run into the two host fields of its marker; {@link wikiMarkerHostOf} reads them back.
 *
 * Why: earlier releases know only `vscode` and `cursor` and drop a marker that names another host, so the other chats add `editorHost` beside `host: 'vscode'` and older windows still honor their run and reservation.
 * Called where a run claims its marker, where a refused start writes a taken-over reservation back ({@link claimWikiUpdateMarker}), and for the stored record of the last run.
 *
 * @param host - The chat that runs the request.
 * @returns
 * - VS Code's own chat and Cursor: `host` alone
 * - Antigravity, Devin Local, Claude Code and Codex: `host: 'vscode'` with `editorHost`
 * @example
 * wikiMarkerHostFields('claude') // => { host: 'vscode', editorHost: 'claude' }
 * wikiMarkerHostFields('cursor') // => { host: 'cursor' }
 */
export function wikiMarkerHostFields(
  host: WikiUpdateHost,
): Pick<WikiUpdateMarker, 'host' | 'editorHost'> {
  return host === 'vscode' || host === 'cursor'
    ? { host }
    : { host: 'vscode', editorHost: host }
}
