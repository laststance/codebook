import type { ExtensionHistoryHeader } from '../chromeExtensionHistorySchemas'
import { CHROME_EXTENSION_HISTORY_HEADER_FORMATS } from '../constants'

/** What a later format of a Chrome extension history added: `operations` is what the extension sent and why a stop was missed, `server` what is said of the extension's own server, `operationEntries` the run's operations on its timeline and what the controls made of them. */
type ExtensionHistoryAddition = Extract<
  keyof typeof CHROME_EXTENSION_HISTORY_HEADER_FORMATS,
  'operations' | 'server' | 'operationEntries'
>

/**
 * Tells whether a Chrome extension history holds what a later format added.
 *
 * Why it exists: each format goes on holding what these added, so a reader that asks for one number loses the formats after it; and a history can say something of a server only when its run had one.
 * Called by {@link ChromeExtensionHistoryRecorder} before it writes such a field, by {@link acceptExtensionHistoryEntry} to refuse it in an earlier format, and by {@link projectExtensionReplayViews} to know whether a replay can show it.
 * @param addition - What is asked for.
 * @param header - The history's header, which names the format and the server.
 * @returns `true` from the format on that added it; for `server` only when the header names one.
 * @example
 * extensionHistoryHolds('operations', { formatVersion: 6, apiServer }) // => true
 * extensionHistoryHolds('server', { formatVersion: 7 }) // => false
 */
export function extensionHistoryHolds(
  addition: ExtensionHistoryAddition,
  header: Pick<ExtensionHistoryHeader, 'formatVersion' | 'apiServer'>,
): boolean {
  return (
    header.formatVersion >= CHROME_EXTENSION_HISTORY_HEADER_FORMATS[addition] &&
    (addition !== 'server' || header.apiServer !== undefined)
  )
}
