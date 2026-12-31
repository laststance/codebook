import { z } from 'zod'

/** The functions of the extension that this script uses, where it runs. */
declare const chrome: {
  /** There only for an extension with that permission. */
  declarativeContent?: unknown
  tabs: {
    query(filter: {
      active: boolean
      windowId: number
    }): Promise<{ id?: number }[]>
  }
  action: {
    isEnabled(tabId: number): Promise<boolean>
    getPopup(details: { tabId: number }): Promise<string>
  }
  sidePanel?: {
    getPanelBehavior?(): Promise<{ openPanelOnActionClick?: boolean }>
  }
}

/** What {@link readToolbarStateInExtension} answers, as Chrome hands it over. */
export const toolbarStateSchema = z.object({
  isEnabled: z.boolean(),
  mayBeOnByRules: z.boolean(),
  popup: z.string(),
  opensPanel: z.boolean(),
})

/**
 * Asks the extension how its button stands over the tab in front of a window; serialized with `toString()`, so everything it uses is declared inside it.
 *
 * Why it exists: an extension can switch its button off, or have it open a popup or the side panel, for one tab alone and while it runs, and Chrome answers a press the same way in each case.
 * Sent by {@link toolbarButtonOf} into a page of the extension or its worker, right before the press.
 * @param windowId - The window of the run's page, which stands in front there.
 * @returns The button's state; `undefined` when the window has no tab in front.
 * @example await readToolbarStateInExtension(1) // => { isEnabled: true, mayBeOnByRules: false, popup: '', opensPanel: false }
 */
export async function readToolbarStateInExtension(
  windowId: number,
): Promise<z.infer<typeof toolbarStateSchema> | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, windowId })
  if (tab?.id === undefined) return undefined
  const [isEnabled, popup, panel] = await Promise.all([
    chrome.action.isEnabled(tab.id),
    chrome.action.getPopup({ tabId: tab.id }),
    // Only an extension that may show a side panel has these functions.
    chrome.sidePanel?.getPanelBehavior?.(),
  ])
  return {
    isEnabled,
    mayBeOnByRules: chrome.declarativeContent !== undefined,
    popup,
    opensPanel: panel?.openPanelOnActionClick === true,
  }
}
