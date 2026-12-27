import {
  installShortcutHelp,
  type ShortcutHelpEntry,
} from '../utils/installShortcutHelp'
import { installShortcutKey } from '../utils/installShortcutKey'
import { installShortcutRequest } from '../utils/installShortcutRequest'
import { installShortcutTooltip } from '../utils/installShortcutTooltip'
import { keepIdFree } from '../utils/keepIdFree'

/**
 * Writes the script of a page that shows the Keyboard shortcuts list itself: the dialog, the ? key and the tooltip.
 * Used by {@link studyHtml} for the Study pane and the Learning summary, and by {@link startDeepWikiReader} for the served Wiki.
 * @param entries - The page's shortcuts.
 * @param rootSelector - The part of the page that must be shown for the list to open.
 * @returns One statement of JavaScript.
 * @example shortcutHelpScript(DEEP_WIKI_SHORTCUTS, 'body')
 */
export function shortcutHelpScript(
  entries: ShortcutHelpEntry[],
  rootSelector: string,
): string {
  return `(${installShortcutHelp.toString()})(${JSON.stringify(entries)}, ${JSON.stringify(rootSelector)}, { installShortcutKey: ${installShortcutKey.toString()}, installShortcutTooltip: ${installShortcutTooltip.toString()}, keepIdFree: ${keepIdFree.toString()} });`
}

/**
 * Writes the script that gives a page the tooltip alone, for a page whose list is the editor's own: the strip ({@link studyHtml}) and the Repository Wiki pane ({@link repositoryHtml}).
 * @param entries - The page's shortcuts.
 * @returns One statement of JavaScript.
 * @example shortcutTooltipScript([KEYBOARD_SHORTCUTS_SHORTCUT])
 */
export function shortcutTooltipScript(entries: ShortcutHelpEntry[]): string {
  return `(${installShortcutTooltip.toString()})(${JSON.stringify(entries)}, ${keepIdFree.toString()});`
}

/**
 * Writes the script by which a document without a control for the list asks for the editor's own list with ?.
 * Used by the Application pane's {@link viewportHtml}, {@link capturedAppHtml} and {@link testOutputHtml} and by the Learning summary's {@link summaryElsewhereHtml} and {@link summaryWithoutReplayHtml}, whose scripts name the webview's channel `api` before it.
 * @returns One statement of JavaScript.
 * @example `const api = acquireVsCodeApi();${shortcutRequestScript()}`
 */
export function shortcutRequestScript(): string {
  return `(${installShortcutRequest.toString()})(api, ${installShortcutKey.toString()});`
}
