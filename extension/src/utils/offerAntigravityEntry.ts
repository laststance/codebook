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
  /** What **Copy Entry** copies. */
  copyText: string
  /** The learner's MCP config that **Open MCP Config** opens. */
  configPath: string
  /** Shows one notification with the buttons and answers the one pressed, or `undefined` when it was dismissed. */
  show: (
    message: string,
    ...actions: EntryAction[]
  ) => Thenable<EntryAction | undefined>
  /** Writes the text to the clipboard. */
  copy: (text: string) => Thenable<void>
  /** Opens the file in the editor. */
  open: (path: string) => Thenable<unknown>
  /** Looks at the file again (a new Set Up AI Chat). */
  checkAgain: () => Promise<void>
}

/**
 * Offers the paste route's three buttons until the learner presses **Check Again** or dismisses the notification: **Copy Entry** and **Open MCP Config** show the notification again, because pressing a button closes it and the learner still has to paste and check.
 * Called by the Antigravity setup of **Codebook: Set Up AI Chat** while Antigravity's MCP config lacks Codebook's entry. Codebook never writes that file, so the pasting is the learner's; this only hands over the entry and the way to the file.
 * @param offer - See {@link EntryOffer}.
 * @returns Once the learner pressed **Check Again** and the new setup ended, or dismissed the notification.
 * @throws What `copy`, `open` or `checkAgain` throws, so the caller can show it as a failed setup step.
 * @example await offerAntigravityEntry({ message, copyText, configPath, show, copy, open, checkAgain })
 */
export async function offerAntigravityEntry(offer: EntryOffer): Promise<void> {
  let lead = ''
  for (;;) {
    const choice = await offer.show(
      `${lead}${offer.message}`,
      COPY_ENTRY_ACTION,
      OPEN_MCP_CONFIG_ACTION,
      CHECK_AGAIN_ACTION,
    )
    // A dismissed notification ends the offer; the learner runs Set Up AI Chat again when ready.
    if (choice === undefined) return
    if (choice === CHECK_AGAIN_ACTION) return offer.checkAgain()
    if (choice === COPY_ENTRY_ACTION) {
      await offer.copy(offer.copyText)
      lead = 'Entry copied. '
    } else {
      await offer.open(offer.configPath)
    }
  }
}
