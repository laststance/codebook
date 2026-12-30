import { CHROME_EXTENSION_HISTORY_HEADER_FORMATS } from '../constants'

/** What a later format of a Chrome extension history added: `operations` is what the extension sent and why a stop was missed, `server` what is said of the extension's own server. */
type ExtensionHistoryAddition = Extract<
  keyof typeof CHROME_EXTENSION_HISTORY_HEADER_FORMATS,
  'operations' | 'server'
>

/**
 * Tells whether a Chrome extension history holds what a later format added.
 *
 * Why it exists: each format goes on holding what these two added, so a reader that asks for one number loses the formats after it.
 * Called by {@link ChromeExtensionHistoryRecorder} before it writes such a field, by {@link acceptExtensionHistoryEntry} to refuse it in an earlier format, and by {@link projectExtensionReplayViews} to know whether a replay can show it.
 * @param addition - What is asked for.
 * @param formatVersion - The `formatVersion` of the history's header.
 * @returns `true` from the format on that added it.
 * @example
 * extensionHistoryHolds('operations', 6) // => true
 * extensionHistoryHolds('server', 5) // => false
 */
export function extensionHistoryHolds(
  addition: ExtensionHistoryAddition,
  formatVersion: number,
): boolean {
  return formatVersion >= CHROME_EXTENSION_HISTORY_HEADER_FORMATS[addition]
}
