import { ANTIGRAVITY_MCP_CONFIG_LABEL } from '../constants'

import type { EntryToCopy } from './readAntigravityEntryToCopy'
import { thrownMessage } from './thrownMessage'

/** The button that copies the entry to the clipboard. */
const COPY_ENTRY_ACTION = 'Copy Entry'
/** The button that opens the learner's MCP config in the editor. */
const OPEN_MCP_CONFIG_ACTION = 'Open MCP Config'
/** The button that looks at the file again, as a new Set Up AI Chat does. */
const CHECK_AGAIN_ACTION = 'Check Again'

/** The three buttons of the paste route, in the order they are shown. */
type EntryAction =
  | typeof COPY_ENTRY_ACTION
  | typeof OPEN_MCP_CONFIG_ACTION
  | typeof CHECK_AGAIN_ACTION

/** What {@link offerAntigravityEntry} needs from the window, each as a function so a test passes its own. */
interface EntryOffer {
  /** What the notification says before any button was pressed. */
  message: string
  /** Decides what **Copy Entry** copies when it is pressed, from the file as it is then ({@link readAntigravityEntryToCopy}). */
  entryToCopy: () => Promise<EntryToCopy>
  /** The learner's MCP config that **Open MCP Config** opens. */
  configPath: string
  /** Shows one notification with the buttons and answers the one pressed, or `undefined` when it was dismissed; with no button it shows a plain information message. */
  show: (
    message: string,
    ...actions: EntryAction[]
  ) => Thenable<EntryAction | undefined>
  /** Shows a warning that says why a button did nothing; the paste notice stays. */
  warn: (message: string) => Thenable<unknown>
  /** Writes the text to the clipboard. */
  copy: (text: string) => Thenable<void>
  /** Opens the file in the editor. */
  open: (path: string) => Thenable<unknown>
  /** Looks at the file again (a new Set Up AI Chat). */
  checkAgain: () => Promise<void>
}

/**
 * Offers the paste route's three buttons until the learner presses **Check Again** or dismisses the notification: **Copy Entry** and **Open MCP Config** show the notification again, because pressing a button closes it and the learner still has to paste and check.
 * Called by the Antigravity setup of **Codebook: Set Up AI Chat** while Antigravity's MCP config lacks Codebook's entry. Codebook never writes that file, so the pasting is the learner's; this only hands over the entry and the way to the file. A copy that is refused, or an open that fails, is told in a warning and the notification comes back with its buttons, so **Check Again** is never lost.
 * @param offer - See {@link EntryOffer}.
 * @returns Once the learner pressed **Check Again** and the new setup ended, or dismissed the notification.
 * @throws What `show`, `copy` or `checkAgain` throws, so the caller can show it as a failed setup step.
 * @example await offerAntigravityEntry({ message, entryToCopy, configPath, show, warn, copy, open, checkAgain })
 */
export async function offerAntigravityEntry(offer: EntryOffer): Promise<void> {
  let lead = ''
  // The words for the text the last Copy Entry copied, so the notice never describes another paste than the clipboard holds.
  let message = offer.message
  for (;;) {
    const choice = await offer.show(
      `${lead}${message}`,
      COPY_ENTRY_ACTION,
      OPEN_MCP_CONFIG_ACTION,
      CHECK_AGAIN_ACTION,
    )
    // A dismissed notification ends the offer; the learner runs Set Up AI Chat again when ready.
    if (choice === undefined) return
    if (choice === CHECK_AGAIN_ACTION) return offer.checkAgain()
    if (choice === COPY_ENTRY_ACTION) {
      const copied = await pressCopyEntry(offer)
      lead = copied.lead
      message = copied.message ?? message
    } else await pressOpenMcpConfig(offer)
  }
}

/**
 * Carries out one press of **Copy Entry**: copies what {@link EntryOffer.entryToCopy} decides for the file as it is now, and tells the learner when nothing was copied or when the file changed since the notice; called by {@link offerAntigravityEntry}.
 * @param offer - See {@link EntryOffer}.
 * @returns `lead` is what the notification leads with when it comes back: that the entry was copied, or nothing when it was not; `message` is the words for the text this press copied (the setup's own {@link EntryOffer.message} for the text it prepared), or `undefined` when nothing was copied, so the words of the last copy stay.
 * @throws What `copy` throws.
 * @example const { lead } = await pressCopyEntry(offer) // => { lead: 'Entry copied. ', message: 'To connect the Agent panel, …' }
 */
async function pressCopyEntry(
  offer: EntryOffer,
): Promise<{ lead: string; message: string | undefined }> {
  const entry = await offer.entryToCopy()
  if (entry.text === undefined) {
    void offer.warn(entry.notice)
    return { lead: '', message: undefined }
  }
  await offer.copy(entry.text)
  // Not waited for: a message without a button closes only when the learner closes it.
  if (entry.notice !== undefined) void offer.show(entry.notice)
  // A copy of the prepared text brings the setup's words back, which an earlier copy of another layout replaced.
  return { lead: 'Entry copied. ', message: entry.message ?? offer.message }
}

/**
 * Carries out one press of **Open MCP Config**; a failed open is told in one warning and the notification comes back, so the learner can still choose **Check Again**; called by {@link offerAntigravityEntry}.
 * @param offer - See {@link EntryOffer}.
 * @example await pressOpenMcpConfig(offer)
 */
async function pressOpenMcpConfig(offer: EntryOffer): Promise<void> {
  await offer.open(offer.configPath).then(undefined, (error: unknown) => {
    void offer.warn(
      `Codebook could not open ${ANTIGRAVITY_MCP_CONFIG_LABEL}: ${thrownMessage(error)}`,
    )
  })
}
