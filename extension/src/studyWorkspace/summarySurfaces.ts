import { randomUUID } from 'node:crypto'

import type * as vscode from 'vscode'

import { PRESENTATION_READY_TIMEOUT_MS, SUMMARY_PLACES } from '../constants'
import { SHORTCUT_LIST_VIEWS } from '../keyboardShortcutsCommand'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { studyHtml } from '../ui/studyHtml'
import {
  summaryElsewhereHtml,
  hasSummaryPart,
  summaryFrameHtml,
  summaryWithoutReplayHtml,
  withSummaryPart,
} from '../ui/summaryPart'
import { answerShortcutListRequest } from '../utils/answerShortcutListRequest'
import { openReplayPressSchema } from '../utils/openReplayButton'
import { sanitizeCause } from '../utils/sanitizeCause'

import { SummaryInApplicationPane } from './summaryInApplicationPane'
import { type SummaryPlace, SummaryPlaceChoice } from './summaryPlaceChoice'
import type { SummarySurfacesHost } from './summarySurfacesHost'

/** What the reader uses of the place its Learning summary is drawn in: the summary's own view, or {@link SummaryInApplicationPane}. */
export type SummarySurface = Pick<
  vscode.WebviewView,
  'visible' | 'onDidChangeVisibility' | 'onDidDispose'
> & {
  readonly webview: Pick<
    vscode.Webview,
    'html' | 'onDidReceiveMessage' | 'postMessage'
  >
}

/** Who can send the reader a message: a pane of the editor area, a place of the Learning summary or the bottom panel's view. */
export type PaneMessageOwner = vscode.WebviewPanel | SummarySurface

/**
 * Holds the places the Learning summary can stand in and names the one that shows it now, so that one place at a time gets its messages and controls the replay.
 *
 * In Cursor the summary stands in the Application pane, below the application ({@link SummaryInApplicationPane}), until the learner chooses a view of its own. In every other editor, and while no Application pane stands, it is the view `codebook.learningSummary`.
 * {@link StudyWorkspace} tells it of each view and each Application pane, and asks it for the present place, for the summary's page and to bring the summary forward.
 *
 * @example
 * private readonly summarySurfaces = new SummarySurfaces(createSummarySurfacesHost(this))
 */
export class SummarySurfaces {
  private view?: vscode.WebviewView
  private pane?: SummaryInApplicationPane
  /** The places that hold the summary's page, and not a sentence in its stead. */
  private readonly withDocument = new WeakSet<SummarySurface>()
  /** The nonce of the summary's page in the Application pane, which the pane's own pages allow. */
  private readonly frameNonce = randomUUID()
  private readonly choice: SummaryPlaceChoice

  constructor(private readonly host: SummarySurfacesHost) {
    this.choice = new SummaryPlaceChoice(host)
  }

  /** Names the place that shows the summary now. @returns `undefined` while the editor has made no view and no pane holds it. @example surfaces.current()?.visible */
  current(): SummarySurface | undefined {
    return this.paneInUse() ?? this.view
  }

  /** Says whether the summary stands in the Application pane, below the application, and so in no side bar. @example surfaces.isInApplicationPane() // => true in Cursor until the learner gives it a view of its own */
  isInApplicationPane(): boolean {
    return this.paneInUse() !== undefined
  }

  /** Says whether the present place holds the summary's page. @example surfaces.holdsDocument() // => false while it says "Open a replay from the Learning Library…" */
  holdsDocument(): boolean {
    const current = this.current()
    return current !== undefined && this.withDocument.has(current)
  }

  /** Gives the present place the summary's page, unless it holds it. @returns Whether the page was given. @example surfaces.giveDocument() */
  giveDocument(): boolean {
    const current = this.current()
    if (!current || this.withDocument.has(current)) return false
    this.withDocument.add(current)
    current.webview.html =
      current === this.pane
        ? summaryFrameHtml(this.frameNonce)
        : studyHtml('context')
    return true
  }

  /** Takes the summary's page away: the replay was left. @example surfaces.clear() */
  clear(): void {
    if (this.pane) this.withdrawFromPane(this.pane)
    this.writeViewsSentence()
  }

  /** Takes over a summary view the editor made. @example surfaces.noteView(view) */
  noteView(view: vscode.WebviewView): void {
    this.view = view
    view.webview.onDidReceiveMessage((message: unknown) => {
      if (this.view !== view) return
      if (isSummaryHere(message)) void this.moveTo(SUMMARY_PLACES.view)
      // The reader answers no message of a view that shows no summary, so its ? and its press on Open Replay are answered here.
      else this.answerSentencePage(message)
    })
    // The view the learner opens while the summary stands in the pane says where it is.
    if (this.paneInUse()) this.writeViewsSentence()
  }

  /** Answers the summary's own view while it says a sentence and shows no summary; called by {@link noteView}. @param message - What the page posted. @example this.answerSentencePage({ type: 'keyboard-shortcuts' }) */
  private answerSentencePage(message: unknown): void {
    const press = openReplayPressSchema.safeParse(message)
    if (press.success) this.host.awaitedReplay.press(press.data.studyId)
    else
      answerShortcutListRequest(
        { executeCommand: this.host.executeEditorCommand },
        message,
        SHORTCUT_LIST_VIEWS.summary,
      )
  }

  /** Asks for the press on Open Replay in the summary's own view while it shows no summary, and takes the question away again; {@link AwaitedReplay} calls it as a wait begins and as it ends. @example surfaces.followAwaitedReplay() */
  followAwaitedReplay(): void {
    if (this.view && !this.paneInUse() && !this.withDocument.has(this.view))
      this.writeViewsSentence()
  }

  /** Lets go of a view the editor closed. @example surfaces.forgetView(view) */
  forgetView(view: vscode.WebviewView): void {
    if (this.view === view) this.view = undefined
  }

  /**
   * Makes the lower part of a new Application pane a place of the summary, in Cursor only; {@link StudyWorkspace.bindApplicationPanel} calls it for each pane.
   * @param panel - The pane.
   * @example surfaces.notePane(panel)
   */
  notePane(panel: vscode.WebviewPanel): void {
    if (!this.host.isCursorHost()) return
    const pane = new SummaryInApplicationPane(panel, {
      read: () => this.choice.share(),
      keep: (share): void => {
        void this.choice
          .keepShare(share)
          .catch((error: unknown) => this.host.report('layout', error))
      },
    })
    this.pane = pane
    this.host.bindSummarySurface(pane)
    pane.onDidDispose(() => {
      if (this.pane !== pane) return
      this.pane = undefined
      this.host.summaryPlaceChanged()
      // No replay is shown any more, or the reader closes: the view named a pane that is gone.
      if (!this.holdsDocument()) this.writeViewsSentence()
    })
    // While no pane stood, the summary's own view showed it; two of them would tell two moments.
    if (this.paneInUse()) this.writeViewsSentence()
    this.host.summaryPlaceChanged()
  }

  /**
   * Adds the summary's part to a page of the Application pane, for a replay in Cursor.
   * The part is there also while the learner has the summary in its view: they can move it back without the pane's page being written again.
   * @param page - The page of the recorded application or output.
   * @returns The page with the part; the same page in every other editor and outside a replay.
   * @example surfaces.completePage(capturedAppHtml(message))
   */
  completePage(page: string): string {
    if (!this.pane || !this.host.summaryComposition) return page
    this.pane.expectPage()
    return withSummaryPart(page, this.frameNonce)
  }

  /**
   * Says whether the Application pane has to get a page before a replay can show its summary there: it has none yet, or the page of a run, an article or a closed replay, which has no room for the summary.
   * @param page - The pane's present page.
   * @returns `true` for a pane without a page, and in Cursor for a page without the summary's part.
   * @example surfaces.needsPage(panel.webview.html)
   */
  needsPage(page: string): boolean {
    return !page || (this.paneInUse() !== undefined && !hasSummaryPart(page))
  }

  /**
   * Brings the summary to the front of its place and waits until the learner can see it; {@link StudyWorkspace.showLearningSummary} calls it.
   * @param preserveFocus - Leaves the keyboard where it is; the summary takes it otherwise.
   * @param assertCurrent - Throws when the request is no longer the current one.
   * @param signal - The request's cancellation.
   * @throws What `assertCurrent` throws, and a timeout when the summary's own view does not show.
   * @example await surfaces.bringForward(true, assertCurrent, signal)
   */
  async bringForward(
    preserveFocus: boolean,
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const pane = this.paneInUse()
    if (pane) return this.showInPane(pane, preserveFocus, assertCurrent, signal)
    await this.host.executeEditorCommand(
      'codebook.learningSummary.focus',
      preserveFocus ? { preserveFocus } : undefined,
    )
    await this.waitUntilShown(assertCurrent, signal)
  }

  /**
   * Gives the keyboard back to the summary, where it stands now, after a command of the editor had to borrow it.
   * Called by {@link ReplayOpenIntents} once it opened the first scope of Variables. In the Application pane the view's own focus command would open the side bar and cover the values just shown.
   * The pane stays the active editor while a side bar has the keyboard. Once it is not, the learner went to the chat or to a file meanwhile, and keeps the keyboard there.
   * @example await surfaces.returnKeyboard()
   */
  async returnKeyboard(): Promise<void> {
    const pane = this.paneInUse()
    if (!pane) {
      await this.host.executeEditorCommand('codebook.learningSummary.focus')
      return
    }
    if (!this.host.app?.active) return
    this.host.revealPane(this.host.app, undefined, false)
    pane.takeKeyboard()
  }

  /** Puts the keyboard into the application's part of the pane, which else passes it to the summary when that had it last; **Codebook: Focus Application** means the application. @example surfaces.giveKeyboardToApplication() */
  giveKeyboardToApplication(): void {
    this.paneInUse()?.giveKeyboardToApplication()
  }

  /** Asks the learner for the summary's place and moves it there; the command **Codebook: Move Learning Summary…** in Cursor. @example await surfaces.askPlace() */
  async askPlace(): Promise<void> {
    const place = await this.choice.ask()
    if (!place) return
    await this.moveTo(place)
    if (place !== SUMMARY_PLACES.view) return
    // The view shows the replay first: the editor does not tell when its list closes, and a learner who closes it without a choice would have no summary.
    // It comes without the keyboard: the editor hands a view's keyboard on to its page once that has loaded, which closed the list again (Cursor 3.36.4).
    if (this.host.summaryComposition)
      await this.host.executeEditorCommand('codebook.learningSummary.focus', {
        preserveFocus: true,
      })
    // The editor's own list names the side bars and the panel; Codebook cannot place a view there itself.
    await this.host.executeEditorCommand(
      'workbench.action.moveFocusedView',
      'codebook.learningSummary',
    )
  }

  /** Keeps the learner's place and gives the summary to it. */
  private async moveTo(place: SummaryPlace): Promise<void> {
    await this.choice.keep(place)
    if (this.pane && place === SUMMARY_PLACES.view)
      this.withdrawFromPane(this.pane)
    if (this.view) this.withDocument.delete(this.view)
    this.writeViewsSentence()
    this.host.summaryPlaceChanged()
  }

  /** Names the Application pane's part while the learner has the summary there. */
  private paneInUse(): SummaryInApplicationPane | undefined {
    return this.choice.place() === SUMMARY_PLACES.pane ? this.pane : undefined
  }

  /**
   * Shows the summary in the Application pane. A pane behind a tab of the learner stays there unless the learner asked for the summary; its summary is ready when they come back.
   * A summary that needs longer than {@link PRESENTATION_READY_TIMEOUT_MS} to load, or cannot load, does not hold up the replay: it gets the present moment as soon as its page runs.
   */
  private async showInPane(
    pane: SummaryInApplicationPane,
    preserveFocus: boolean,
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    this.giveDocument()
    pane.show()
    if (!preserveFocus) this.host.revealPane(this.host.app, undefined, false)
    if (preserveFocus && !pane.isPaneInFront) return
    await this.waitUntilShown(assertCurrent, signal).catch((error: unknown) => {
      if (!(error instanceof WaitTimeoutError)) throw error
      this.host.diagnostics?.log({
        surface: 'layout:summary-in-application-pane',
        cause: sanitizeCause(error, this.host.privateRoots()),
      })
    })
    assertCurrent()
    if (!preserveFocus) pane.takeKeyboard()
  }

  /** Waits until the learner can see the summary where it stands now. */
  private async waitUntilShown(
    assertCurrent: () => void,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    assertCurrent()
    await waitUntil(
      () => {
        assertCurrent()
        return Boolean(this.current()?.visible)
      },
      'learning summary sidebar',
      PRESENTATION_READY_TIMEOUT_MS,
      signal,
    )
    assertCurrent()
  }

  /** Takes the summary out of the Application pane, which gives the application the whole height. */
  private withdrawFromPane(pane: SummaryInApplicationPane): void {
    this.withDocument.delete(pane)
    pane.webview.html = ''
  }

  /** Writes what the summary's own view says while it does not show the summary. */
  private writeViewsSentence(): void {
    if (!this.view) return
    this.withDocument.delete(this.view)
    this.view.webview.html = this.paneInUse()
      ? summaryElsewhereHtml(randomUUID())
      : summaryWithoutReplayHtml(
          randomUUID(),
          this.host.awaitedReplay.studyId(),
        )
  }
}

/** Says whether a message is the press of **Show it here** in the summary's own view, which {@link SummarySurfaces.noteView} answers and the reader does not know. @example isSummaryHere({ type: 'summary-here' }) // => true */
export function isSummaryHere(message: unknown): boolean {
  return (
    typeof message === 'object' &&
    message !== null &&
    Reflect.get(message, 'type') === 'summary-here'
  )
}
