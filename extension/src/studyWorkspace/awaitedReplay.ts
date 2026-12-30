import * as vscode from 'vscode'

import { CHAT_OPEN_REPLACED_REASON } from '../constants'
import type { StudyId } from '../domainTypes'
import { StudyError } from '../errors'
import { showAwaitedReplayStatus } from '../utils/showAwaitedReplayStatus'
import { untilAborted } from '../utils/untilAborted'

import type { AwaitedReplayHost } from './awaitedReplayHost'

/** One wait for the learner's press ({@link AwaitedReplay.isPressed}). */
interface Wait {
  readonly studyId: StudyId
  /** The open's cancellation: something newer took over, and the panes do not ask any more. */
  readonly signal: AbortSignal
  press(): void
  /** Ends the wait for a newer one, which has the surfaces from now on. */
  replace(): void
}

/**
 * Holds the replay of a chat that waits for the learner's press on **Open Replay**, says so on every surface of Codebook, and takes the press from each of them.
 *
 * Why: only a notice asked, and the editor hides a notice after some seconds. The panes then said for minutes that the replay loads, and nothing told the learner what it waits for.
 * {@link askToPlaceReplay} begins a wait. The panes read it from {@link StudyMessages.message}, the chat from {@link PlaybackController.state}; the Application pane of a loading replay, the Learning summary's view without a replay and the status bar are drawn here.
 *
 * The workspace builds one in a field initialiser with a host from {@link createAwaitedReplayHost}.
 *
 * @example
 * private readonly awaitedReplay = new AwaitedReplay(createAwaitedReplayHost(this))
 */
export class AwaitedReplay {
  private wait?: Wait
  private status?: ReturnType<typeof showAwaitedReplayStatus>
  /** The page with the question that this wrote into the Application pane; a page somebody else wrote since is left alone. */
  private applicationPage?: string

  constructor(private readonly host: AwaitedReplayHost) {}

  /**
   * Names the study whose replay waits for the press.
   * @returns `undefined` while none waits, also in the moment between a cancelled open and the end of its wait.
   * @example awaitedReplay.studyId() // => undefined once the learner pressed
   */
  studyId(): StudyId | undefined {
    return this.wait && !this.wait.signal.aborted
      ? this.wait.studyId
      : undefined
  }

  /**
   * Says whether the replay that waits is the one the panes show as loading, so that they put the question in place of their loading lines; the wait before a load leaves them what they show.
   * @returns `false` while another replay, a run or nothing stands.
   * @example awaitedReplay.isLoading() // => true once the learner went to another editor group while it was read
   */
  isLoading(): boolean {
    const studyId = this.studyId(),
      state = this.host.playback?.state()
    return (
      studyId !== undefined &&
      this.host.browserReplayShown() &&
      state?.studyId === studyId &&
      state.waitingOpen === undefined
    )
  }

  /**
   * Takes the learner's press on **Open Replay** in a pane or in the status bar; it counts once, as the one on the notice does.
   * @param studyId - The study the pressed button named; left out by the status bar, whose entry stands only while one waits.
   * @returns `false` for a press that came too late, or that names a replay which does not wait any more.
   * @example awaitedReplay.press(studyId) // => true, and the replay opens
   */
  press(studyId = this.studyId()): boolean {
    if (studyId === undefined || studyId !== this.studyId()) return false
    this.wait?.press()
    return true
  }

  /**
   * Waits for the press, on the notice or on one of Codebook's own buttons, and shows those buttons meanwhile; called by {@link askToPlaceReplay}. One replay asks at a time: an older wait ends here.
   * @param studyId - The study whose replay waits.
   * @param notice - Settles with the learner's answer to the notice: `true` for its button, `false` when they closed it.
   * @param signal - The open's cancellation.
   * @returns Whether the learner pressed; `false` when they closed the notice.
   * @throws The cancellation's reason; {@link CHAT_OPEN_REPLACED_REASON} once a newer wait began.
   * @example await awaitedReplay.isPressed(studyId, notice, signal) // => true
   */
  async isPressed(
    studyId: StudyId,
    notice: Promise<boolean>,
    signal: AbortSignal,
  ): Promise<boolean> {
    let settle = (): void => {},
      refuse = (_error: Error): void => {}
    const pressed = new Promise<boolean>((resolve, reject) => {
      settle = (): void => resolve(true)
      refuse = reject
    })
    const wait: Wait = {
      studyId,
      signal,
      press: (): void => {
        settle()
        this.end(wait)
      },
      replace: (): void =>
        refuse(
          new StudyError('PRESENTATION_UNAVAILABLE', CHAT_OPEN_REPLACED_REASON),
        ),
    }
    this.wait?.replace()
    this.wait = wait
    this.draw()
    try {
      return Boolean(
        await untilAborted(Promise.race([notice, pressed]), signal),
      )
    } finally {
      this.end(wait)
    }
  }

  /** Ends a wait, unless it ended or a newer one began. @example this.end(wait) */
  private end(wait: Wait): void {
    if (this.wait !== wait) return
    this.wait = undefined
    this.draw()
  }

  /** Brings every surface to the state of the wait; called as one begins and as it ends. @example this.draw() */
  private draw(): void {
    try {
      this.drawStatus()
      this.drawApplication()
      this.host.summarySurfaces.followAwaitedReplay()
      this.host.publish()
    } catch {
      // A surface that cannot be drawn takes no answer away: the others, and the notice, still ask, and a press counts.
    }
  }

  /** Shows the status bar's entry while a replay waits. @example this.drawStatus() */
  private drawStatus(): void {
    this.status?.dispose()
    this.status =
      this.studyId() === undefined
        ? undefined
        : showAwaitedReplayStatus(
            vscode.window,
            vscode.StatusBarAlignment.Right,
          )
  }

  /**
   * Writes the question into the Application pane of a replay that loads, and the loading page again once the wait is over: the pane stands before the replay's first frame does, and read "Loading selected observation…".
   * The recording's renderer lets go of the pane first; the load that goes on after the press makes a new one, as after a failed load.
   * @example this.drawApplication()
   */
  private drawApplication(): void {
    const { app } = this.host,
      isOwnPage =
        this.applicationPage !== undefined &&
        app?.webview.html === this.applicationPage
    this.applicationPage = undefined
    if (!app || !(this.isLoading() || isOwnPage)) return
    this.host.dropReplayViewport()
    try {
      this.host.showLoadingApplication()
    } catch {
      // A lease whose panel the editor already closed has no document to write.
      return
    }
    if (this.isLoading()) this.applicationPage = app.webview.html
  }
}
