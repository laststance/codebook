import { z } from 'zod'

/** The functions of the extension that these scripts use, where they run. */
declare const chrome: {
  tabs: {
    query(filter: {
      active?: boolean
      currentWindow?: boolean
    }): Promise<{ id?: number }[]>
  }
  action: {
    getPopup(details: { tabId?: number }): Promise<string>
    setPopup(details: { tabId?: number; popup: string }): Promise<void>
  }
}

/** What an extension's action opens: the popup of every tab without one of its own, and the tabs that have one, each address with its query and fragment. */
export const actionPopupsSchema = z.object({
  common: z.string(),
  tabs: z.array(z.object({ tabId: z.number(), address: z.string() })),
})
type ActionPopups = z.infer<typeof actionPopupsSchema>

/**
 * Has an extension's action open another page in every tab of every window, and tells what it opened before; serialized with `toString()`, so everything it uses is declared inside it.
 *
 * Why it exists: Chrome opens a popup only through the action, and nobody can say beforehand over which window's tab. Sent by {@link replaceActionPopups} into the extension's worker or a page of its own.
 * @param waiting - The address to open instead.
 * @returns The common popup and the tabs with one of their own, which {@link restoreActionPopupsInExtension} sets back.
 * @example await replaceActionPopupsInExtension('manifest.json') // => { common: 'chrome-extension://…/popup.html', tabs: [] }
 */
export async function replaceActionPopupsInExtension(
  waiting: string,
): Promise<ActionPopups> {
  const readTabs = async (): Promise<ActionPopups['tabs']> => {
    const ids = (await chrome.tabs.query({})).flatMap(({ id }) => id ?? [])
    return Promise.all(
      ids.map(async (tabId) => ({
        tabId,
        address: await chrome.action.getPopup({ tabId }),
      })),
    )
  }
  const common = await chrome.action.getPopup({})
  const before = await readTabs()
  await chrome.action.setPopup({ popup: waiting })
  // A tab that did not follow the common popup has one of its own, also one of the same address.
  const followed = new Set(
    (await readTabs())
      .filter(({ address }) => address === waiting)
      .map(({ tabId }) => tabId),
  )
  const tabs = before.filter(({ tabId }) => !followed.has(tabId))
  await Promise.all(
    tabs.map(({ tabId }) => chrome.action.setPopup({ tabId, popup: waiting })),
  )
  return { common, tabs }
}

/**
 * Sets the popups of an extension's action back as they were and tells which one belongs to the window it runs in; serialized with `toString()` as {@link replaceActionPopupsInExtension}.
 * Sent by {@link openWaitingPopup} into the popup that the action opened, whose window has the tab it stands over.
 * @param popups - What {@link replaceActionPopupsInExtension} answered.
 * @returns The address of the popup that the learner sees over that tab.
 * @example await restoreActionPopupsInExtension({ common: 'popup.html', tabs: [] }) // => 'popup.html'
 */
export async function restoreActionPopupsInExtension({
  common,
  tabs,
}: ActionPopups): Promise<string> {
  await chrome.action.setPopup({ popup: common })
  await Promise.all(
    tabs.map(({ tabId, address }) =>
      chrome.action.setPopup({ tabId, popup: address }),
    ),
  )
  const [shown] = await chrome.tabs.query({ active: true, currentWindow: true })
  return tabs.find(({ tabId }) => tabId === shown?.id)?.address ?? common
}
