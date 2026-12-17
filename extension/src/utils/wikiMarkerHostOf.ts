import type { WikiUpdateMarker } from './readLiveWikiUpdateMarker'
import type { WikiUpdateHost } from './wikiUpdateRun'

/**
 * Resolves the effective editor host named by an on-disk Wiki update marker or reservation.
 *
 * Why: Antigravity and Devin Desktop write `host: 'vscode'` beside `editorHost: 'antigravity' | 'devin'` so earlier VS Code and Cursor releases still recognize and honor the live marker and stopped-watch reservation instead of discarding it after write grace, while current windows recover `'antigravity'` or `'devin'` for notices, view rows and leftover wording.
 * Trigger: called wherever a live marker or reservation is displayed or checked for its editor name ({@link describeOtherWikiWindow}, {@link findUnacknowledgedWikiLeftover}, {@link readLlmWikiViewFacts}).
 *
 * @param marker - On-disk marker holding `host` and optional additive `editorHost`.
 * @returns `marker.editorHost` when present, otherwise `marker.host`.
 *
 * @example
 * ```ts
 * wikiMarkerHostOf({ host: 'vscode', editorHost: 'antigravity' }) // => 'antigravity'
 * wikiMarkerHostOf({ host: 'vscode', editorHost: 'devin' })       // => 'devin'
 * wikiMarkerHostOf({ host: 'vscode' })                             // => 'vscode'
 * wikiMarkerHostOf({ host: 'cursor' })                             // => 'cursor'
 * ```
 */
export function wikiMarkerHostOf(
  marker: Pick<WikiUpdateMarker, 'host' | 'editorHost'>,
): WikiUpdateHost {
  return marker.editorHost ?? marker.host
}
