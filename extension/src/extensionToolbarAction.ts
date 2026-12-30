import type {
  ExtensionToolbarState,
  FlatCdpConnection,
  ResolvedExtensionClick,
} from './chromeExtensionContracts'
import {
  EXTENSION_OPENED_PAGE_LIMIT_CHARS,
  EXTENSION_OPENED_PAGE_NOTE_LIMIT,
} from './constants'
import { StudyError } from './errors'
import { readCdpTargets } from './runtimeSupport/utils/cdpFieldReaders'
import { OWN_COMPUTER } from './utils/extensionRequestLog'

/** The action that presses the extension's button in the toolbar. */
export type ExtensionToolbarAction = Extract<
  ResolvedExtensionClick,
  { kind: 'toolbar' }
>

/** Why the button is not pressed, each with its sentence. */
const TOOLBAR_REFUSALS = {
  'tab-not-found':
    "the tab of the run's page was not found, and the button belongs to one tab.",
  'state-not-read':
    'the extension did not say how its button stands over the page, so Codebook cannot know what a press would do.',
  'button-disabled':
    'the extension has switched its button off for this page (chrome.action.disable), so a press reaches nothing.',
  'opens-popup':
    'the button opens a popup here, and a press does not tell the extension.',
  'opens-side-panel':
    'the button opens the side panel here (openPanelOnActionClick), and a press does not tell the extension.',
} as const

/** Which of {@link TOOLBAR_REFUSALS} it is, as `details.reason` names it. */
type ToolbarRefusalReason = keyof typeof TOOLBAR_REFUSALS

/** What helps after a press that was not sent, where the button's own state has to change. */
const OTHER_STATE =
  'Seed the state in which the button tells the extension of a press (seed), or put the action that leads to it first, and start one new run.'
/** The same where a tab or an answer was only missing at that moment, and can be there at the next look. */
const ANOTHER_LOOK =
  'Try the action once more with a new key. If that is refused too, stop this run and start one new run.'
/** What a chat does about each of {@link TOOLBAR_REFUSALS}. */
const UNSENT_RECOVERY: Record<ToolbarRefusalReason, string> = {
  'tab-not-found': ANOTHER_LOOK,
  'state-not-read': ANOTHER_LOOK,
  'button-disabled': OTHER_STATE,
  'opens-popup': `For a question about that popup start one new run with surface { kind: "popup" } and without the toolbar action: Codebook opens the popup by the button. For one about chrome.action.onClicked: ${OTHER_STATE}`,
  'opens-side-panel': OTHER_STATE,
}

/**
 * Tells why a press of the button would not reach the extension's `chrome.action.onClicked`.
 *
 * Why it exists: Chrome answers a press of a disabled button, or of one that opens a popup or the side panel, as it answers any other.
 * Called by the action executor right before the press.
 * @param state - What the extension said; `undefined` when it did not answer.
 * @returns The reason; `undefined` for a button that can be pressed.
 * @example toolbarRefusalReason({ isEnabled: false, mayBeOnByRules: false, popup: '', opensPanel: false }) // => 'button-disabled'
 */
export function toolbarRefusalReason(
  state: ExtensionToolbarState | undefined,
): ToolbarRefusalReason | undefined {
  if (state === undefined) return 'state-not-read'
  if (!state.isEnabled && !state.mayBeOnByRules) return 'button-disabled'
  if (state.popup !== '') return 'opens-popup'
  return state.opensPanel ? 'opens-side-panel' : undefined
}

/**
 * Words the refusal of a press that was not sent, and leaves the run ready; once the action has changed something, it is a partial one.
 * Called by the action executor.
 * @param action - The declared action.
 * @param reason - Why it is not pressed.
 * @param hasBegun - Whether the run's page was brought to the front for it, which the extension can hear.
 * @returns The error.
 * @example toolbarRefusal(action, 'button-disabled', false).code // => 'INPUT_NOT_ACCEPTED'
 */
export function toolbarRefusal(
  action: ExtensionToolbarAction,
  reason: ToolbarRefusalReason,
  hasBegun: boolean,
): StudyError {
  const message = `Operation ${action.index} (${action.title}) was not sent: ${TOOLBAR_REFUSALS[reason]}`
  return new StudyError(
    hasBegun ? 'INPUT_PARTIAL' : 'INPUT_NOT_ACCEPTED',
    message,
    message,
    hasBegun
      ? "The button was not pressed, but the run's page was brought to the front for it, which the extension can hear. The run has ended. Start one new run in which the button can be pressed. Recovery: new run, at most one. Side effects: partial. See codebook://help/chrome-extension#gestures."
      : `Nothing was pressed and the run is still ready. ${UNSENT_RECOVERY[reason]} Side effects: none. See codebook://help/chrome-extension#gestures.`,
    undefined,
    { clickIndex: action.index, sent: 'not-sent', reason },
  )
}

/**
 * Says that nobody could tell beforehand whether the press reaches the extension, where the extension switches its button on by rules.
 * Called by the action executor once the press was answered.
 * @param action - The declared action.
 * @param state - What the extension said of its button.
 * @returns The sentence; `undefined` for a button that is on by the extension's own word.
 * @example unreadStateNote(action, { isEnabled: false, mayBeOnByRules: true, popup: '', opensPanel: false }) // => 'Operation 1 (Press the button): the extension switches its button on by rules …'
 */
export function unreadStateNote(
  { index, title }: ExtensionToolbarAction,
  { isEnabled }: ExtensionToolbarState,
): string | undefined {
  return isEnabled
    ? undefined
    : `Operation ${index} (${title}): the extension switches its button on by rules (chrome.declarativeContent), which Codebook cannot read, so the press may have reached nothing.`
}

/** Names a page for the learner: by its file for one of the extension, by its address for one of this computer, and else not at all. */
function openedPageName(
  url: string,
  extensionId: string,
  shownText: (text: string) => string,
): string {
  if (!URL.canParse(url)) return 'a page of another site'
  const { protocol, host, hostname, origin, pathname } = new URL(url)
  const name =
    protocol === 'chrome-extension:' && host === extensionId
      ? `${pathname.slice(1)} of the extension`
      : protocol.startsWith('http') && OWN_COMPUTER.has(hostname)
        ? origin + pathname
        : undefined
  return name === undefined
    ? 'a page of another site'
    : shownText(name).slice(0, EXTENSION_OPENED_PAGE_LIMIT_CHARS)
}

/** What {@link tellOpenedPages} listens to, and whom it tells. */
type OpenedPagesInput = {
  cdp: Pick<FlatCdpConnection, 'on'>
  extensionId: string
  action: ExtensionToolbarAction
  /** Hides in an address what nobody may read. */
  shownText: (text: string) => string
  note: (sentence: string) => void
}

/**
 * Tells of each page that opens after a press of the toolbar button, as an extension does that shows a page of its own.
 *
 * Why it exists: the run stays with its own page, so the learner has to read that the extension showed something elsewhere.
 * Called by the action executor right before the press; it listens until the next action begins or the run ends. The browser reports its targets because the run watches them.
 * @param input - The connection, the action and the listener.
 * @returns What ends the listening.
 * @example const stop = tellOpenedPages({ cdp, extensionId, action, shownText, note })
 */
export function tellOpenedPages({
  cdp,
  extensionId,
  action,
  shownText,
  note,
}: OpenedPagesInput): () => void {
  /** The pages that came since the press and have no address yet. */
  const unnamed = new Set<string>()
  let toldCount = 0
  const look = (params: Record<string, unknown>): void => {
    const [page] = readCdpTargets({ targetInfos: [params.targetInfo] })
    if (!page || !unnamed.has(page.targetId)) return
    // A new page lists without an address, or as an empty one, until its own is there.
    if (page.url === '' || page.url === 'about:blank') return
    unnamed.delete(page.targetId)
    // The page over which Codebook itself asks the extension.
    if (page.url === `chrome-extension://${extensionId}/manifest.json`) return
    toldCount += 1
    if (toldCount > EXTENSION_OPENED_PAGE_NOTE_LIMIT) return
    note(
      `Operation ${action.index} (${action.title}): after the press another page opened: ${openedPageName(page.url, extensionId, shownText)}. This run stays with its own page and does not follow that one.`,
    )
  }
  const stops = [
    cdp.on('Target.targetCreated', (params) => {
      const [page] = readCdpTargets({ targetInfos: [params.targetInfo] })
      if (page?.type !== 'page') return
      unnamed.add(page.targetId)
      look(params)
    }),
    cdp.on('Target.targetInfoChanged', look),
  ]
  return (): void => {
    for (const stop of stops) stop()
  }
}
