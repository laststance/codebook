import { basename } from 'node:path'

import * as vscode from 'vscode'

import {
  PAUSED_SOURCE_MOVE_ATTEMPTS,
  PRESENTATION_READY_TIMEOUT_MS,
} from '../constants'
import type { DebugSessionId } from '../domainTypes'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { canonicalFsPath } from '../utils/canonicalFsPath'
import { editorTabInputKinds } from '../utils/editorTabInputKinds'
import { focusEditorGroupCommand } from '../utils/focusEditorGroupCommand'
import { holdsEditorTab } from '../utils/holdsEditorTab'
import { isChatEditorTabInput } from '../utils/isChatEditorTabInput'

import type { ApplicationEditorGroup } from './applicationEditorGroup'
import type { RunStopFilesHost } from './runStopFilesHost'

/** Where a file a paused-file watch left behind the Application pane stands in its skip ({@link StudyWorkspace}'s `refreshLeftBehindFiles`): `until-hidden` while the pane has not yet been seen in front of it, `until-front` while it stays behind the pane. */
type LeftBehindFileState = 'until-hidden' | 'until-front'

/** What the attach's uncover step uses of a run's paused-file watch ({@link RunStopFiles.keepPausedSourceOutOfApplication}): marking a file left behind the pane, and waiting until no paused-file move is in flight, the run's own or one an earlier run's watch started before its release. */
interface PausedSourceWatchGuard {
  leave: (uri: vscode.Uri) => void
  settled: () => Promise<void>
}

/**
 * Keeps the files the editor's debugger opens at a run's stops beside the Application pane: it opens the declared files ahead of the run, makes their group the editor's destination, moves a file that came in front of the pane, and brings the pane back in front of one an ended run left.
 *
 * {@link StudyWorkspace.leaseApplicationViewport} starts the watch of a run here, {@link PresentationGuards} reports the stops, and {@link ApplicationEditorGroup} asks for the destination.
 *
 * @example
 * private readonly runStopFiles = new RunStopFiles(createRunStopFilesHost(this))
 */
export class RunStopFiles {
  constructor(private readonly host: RunStopFilesHost) {}

  /** Whether the main editor's last active group is the Application's, kept by {@link noteActiveMainGroup}: Cursor names its Agent chat's group while the chat holds the keyboard, so the main editor's last active group is only known from the group events before it (Cycle 0134 D25, review round). */
  private applicationGroupLastActive = false
  /** Every paused-file move in flight, whichever lease's watch started it, until its show and close end ({@link keepPausedSourceOutOfApplication}); a next run's uncover step waits for all of them, since a released lease's move still shows its file when the editor answers ({@link pausedSourceMovesSettled}, CodeRabbit, PR 334). */
  private readonly pausedSourceMovesInFlight = new Set<Promise<void>>()

  /**
   * Notes the run's paused file that still stands in front of the pane an ended run keeps, so the next run's attach can bring the pane back in front of exactly that tab; called by the lease's `released` of {@link StudyWorkspace.leaseApplicationViewport} when the ended run keeps its pane (ER22).
   * Cursor 3.30.8 shows a stop's paused file in front of the Application inside the Application's group while its Agent chat holds the keyboard, and the paused-file watch ({@link keepPausedSourceOutOfApplication}) cannot show that file elsewhere then ("The editor showed … in column 1"), so the file can still stand there when the run ends (Cycle 0132 task 8, E2 run 2). Only an unedited `file:` tab of one of the run's stop files in front of the pane's own group is noted; the note ends when that tab closes (a tab the learner opens again there is theirs) or when the next run's attach reads it.
   * @param panel - The ended run's kept pane.
   * @param isStopFile - Whether a file (its `fsPath`) is one of the run's stop files.
   * @example this.rememberLeftoverStopTab(panel, (fsPath) => stopFiles.has(canonicalFsPath(fsPath))) // settings.js covers the kept view
   */
  rememberLeftoverStopTab(
    panel: vscode.WebviewPanel,
    isStopFile: (fsPath: string) => boolean,
  ): void {
    const covering = this.coveringTabOfApplication(this.viewColumnOf(panel))
    if (covering && isStopFile(covering.uri.fsPath))
      this.host.leftoverStopTabUris.add(covering.uri.toString())
  }

  /**
   * Remembers whether the kept Application pane stood in front of its group when a debug session's stop was read, before the editor opens the stop's file; called by the stop tracker ({@link PresentationGuards}) for every `stopped` event.
   * Only a pane in front can be covered by the stop's file; {@link noteStopFileCoveringApplication} reads this at the stop's frame.
   * @param sessionId - The session that stopped.
   * @example this.noteApplicationFrontAtStop('library-tests') // the kept view fronts its group when Vitest stops
   */
  noteApplicationFrontAtStop(sessionId: DebugSessionId): void {
    if (this.host.app && this.host.applicationFrontsItsGroup(this.host.app))
      this.host.sessionsStoppedBehindApplication.add(sessionId)
    else this.host.sessionsStoppedBehindApplication.delete(sessionId)
  }

  /**
   * Notes the stop file that came in front of the kept Application pane at a stop of a run that leases no pane, like the ended run's own leftover ({@link rememberLeftoverStopTab}), so the next extension run's attach brings the view back in front of it ({@link uncoverApplicationFromLeftoverStopTab}) instead of refusing it; called by the stop tracker ({@link PresentationGuards}) when the editor reports the frame of a stop.
   * Cursor 3.30.14 opens a file that is open nowhere in the main editor's last active group, which is the Application's group unless the preparation left another one ({@link prepareStopFileDestination}), and a library test run (Vitest under js-debug) pauses in such files while the last extension run's view is kept (Cycle 0134 D22). Only a Codebook run's own stop is noted: the stop ledger counts it as Codebook's ({@link codebookStopLedger}: every stop of an owned Node test run's sessions, and a stop another run caused; never a stop of the learner's own debug session, whatever its launch configuration is named), the pane stood in front when the stop was read ({@link noteApplicationFrontAtStop}), and the unedited `file:` tab that covers it now ({@link coveringTabOfApplication}) is that stop's paused file ({@link StopKeyboardHandOver.showsPausedFileOf}) and a stop file one of the window's runs declared ({@link StudyWorkspace.declaredRunStopFiles}). The first frame the editor reports for that stop counts, whether or not it came with the stop ({@link StudyWorkspace.frameCameWithStop}): an editor may show the stop's file late, as long as the stop lasts. A file the learner brings in front meanwhile, or opens in that group at any other time, is never noted, and the reveal's guard still refuses over it. A run with a lease has its paused-file watch and its own release note.
   * @param stoppedSession - The session whose frame the editor reported.
   * @example this.noteStopFileCoveringApplication(stoppedSession) // settings.test.ts, a declared stop file of the library test run, covers the kept view
   */
  noteStopFileCoveringApplication(
    stoppedSession: Pick<vscode.DebugSession, 'id'>,
  ): void {
    const stoodInFront = this.host.sessionsStoppedBehindApplication.delete(
      stoppedSession.id,
    )
    if (
      !stoodInFront ||
      this.host.leaseId !== undefined ||
      !this.host.app ||
      // A stop the learner's own debugger made is never Codebook's, whatever its launch configuration is named.
      !codebookStopLedger.isCodebookCausedStop(stoppedSession.id)
    )
      return
    const covering = this.coveringTabOfApplication(
      this.viewColumnOf(this.host.app),
    )
    // Only the stop's own paused file, and only one a run declared as a stop: a file the learner brought in front meanwhile stays theirs.
    if (
      covering &&
      this.host.stopHandOver.showsPausedFileOf(
        stoppedSession.id,
        covering.uri,
      ) &&
      this.host.declaredRunStopFiles().has(canonicalFsPath(covering.uri.fsPath))
    )
      this.host.leftoverStopTabUris.add(covering.uri.toString())
  }

  /**
   * Keeps which files were open when a debug session's stop was read, before the editor opens the stop's file ({@link RunStopPreviews.noteStop}); called by the stop tracker ({@link PresentationGuards}) for every `stopped` event.
   * @param sessionId - The session that stopped.
   * @example this.noteTabsAtStop('bash-run')
   */
  noteTabsAtStop(sessionId: DebugSessionId): void {
    this.host.runStopPreviews.noteStop(sessionId, vscode.window.tabGroups.all)
  }

  /**
   * Notes the preview the editor's debugger opened for a stop ({@link RunStopPreviews.noteFrame}), so a replay opened after the run can take away its column ({@link StudyWorkspace.closeRunPreviewColumn}); called by the stop tracker ({@link PresentationGuards}) when the editor reports a frame, which it does after it opened the file.
   * @param stoppedSession - The session whose frame the editor reported.
   * @example this.noteStopPreview(stoppedSession) // scripts/dw, open nowhere before the stop
   */
  noteStopPreview(stoppedSession: Pick<vscode.DebugSession, 'id'>): void {
    this.host.runStopPreviews.noteFrame(
      stoppedSession.id,
      vscode.window.tabGroups.all,
      (uri) => this.host.stopHandOver.showsPausedFileOf(stoppedSession.id, uri),
    )
  }

  /**
   * Gives the previews and the column of a session's stop the stop ledger's verdict ({@link RunStopPreviews.settleStop}); called by the stop tracker ({@link PresentationGuards}) when the session goes on and when it ends, before the ledger forgets it.
   * @param sessionId - The session.
   * @example this.settleStopPreviews('bash-run')
   */
  settleStopPreviews(sessionId: DebugSessionId): void {
    this.host.runStopPreviews.settleStop(
      sessionId,
      codebookStopLedger.isCodebookCausedStop(sessionId),
    )
  }

  /**
   * Says whether the Application pane's group still holds a text tab of a document; read by the tab listener of {@link StudyWorkspace.installReaders}, which keeps a leftover note while a copy of its file stays in that group.
   * @param uri - The document.
   * @returns `true` when the pane is open and its group holds a text tab of `uri`.
   * @example this.applicationGroupHolds(settingsUri) // => true while settings.js still stands behind or in front of the kept pane
   */
  applicationGroupHolds(uri: vscode.Uri): boolean {
    const column = this.host.app && this.viewColumnOf(this.host.app)
    if (column === undefined) return false
    return Boolean(
      vscode.window.tabGroups.all
        .find((group) => group.viewColumn === column)
        ?.tabs.some(
          (tab) =>
            tab.input instanceof vscode.TabInputText &&
            tab.input.uri.toString() === uri.toString(),
        ),
    )
  }

  /**
   * Names the unedited `file:` text tab in front of the Application tab in the Application's own group; read by {@link rememberLeftoverStopTab} and {@link uncoverApplicationFromLeftoverStopTab}.
   * @param column - The Application pane's column; `undefined` when it has none.
   * @returns The front tab and its document, when the group holds the one Application tab behind such a tab; `undefined` otherwise (the Application in front, an edited or non-file tab in front, no single Application tab in that group).
   * @example this.coveringTabOfApplication(1)?.uri.fsPath // => '/repo/src/settings.js'
   */
  private coveringTabOfApplication(
    column: vscode.ViewColumn | undefined,
  ): { tab: vscode.Tab; uri: vscode.Uri } | undefined {
    if (column === undefined) return undefined
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    const applicationTab = this.host.uniqueApplicationTab()
    const front = group?.activeTab
    const input = front?.input
    // One read: Cursor gives every tab a new object at a tab change, so identities compare only within it.
    if (
      !group ||
      !applicationTab ||
      !front ||
      front === applicationTab ||
      !group.tabs.includes(applicationTab) ||
      front.isDirty ||
      !(input instanceof vscode.TabInputText) ||
      input.uri.scheme !== 'file'
    )
      return undefined
    return { tab: front, uri: input.uri }
  }

  /**
   * Brings the kept Application pane back in front of the paused file the ended run left in front of it ({@link rememberLeftoverStopTab}), so the next run's view is shown instead of refused; called through the lease's `keepsPaneOpen` of {@link StudyWorkspace.leaseApplicationViewport} when a run attaches, before the view's first reveal.
   * Without it the reveal's guard ({@link ApplicationEditorGroup.assertApplicationReveal}) refused the next run's view over that file, and the run went on without frames (Cycle 0132 task 8, E2 run 2). Only that noted tab is covered, and only while it is still in front, unedited; its tab stays in the group, unmoved. The pane takes the keyboard only when that file's own editor has it, by the pause reveal's rule ({@link PauseKeyboard.keepsKeyboardFromPane}), and still has it once the rule answered; an editor of another group keeps it, also one the learner chose while the rule answered. Any other front tab is left in front and the guard refuses as before, as it does when the editor does not bring the pane to the front in time. The note is read once: a later run notes its own.
   * The run's own paused-file watch ({@link keepPausedSourceOutOfApplication}) is told to leave that file behind the pane before the pane comes forward: a run that also stops in the file would otherwise move it, and Cursor 3.30.8, whose Agent chat still holds the keyboard, answers that show by bringing the file's copy in the pane's group to the front again, so the attach's reveal refused after all (Cycle 0132 E4, E2-2 run 2). Once the run's own stop shows the file in front again, the watch moves it as any paused file. The notes are read live during the keyboard question, so a tab the learner closes and opens again meanwhile is not covered.
   * @param panel - The lease's Application pane.
   * @param signal - The attach's cancellation.
   * @param watch - The run's paused-file watch: `leave` tells it not to move a file left behind the pane, and `settled` ends once a move it had in flight has ended.
   * @returns Once the pane stands in front of its group, or nothing needed or allowed the reveal.
   * @throws The signal's reason when the run was cancelled.
   * @example await this.uncoverApplicationFromLeftoverStopTab(panel, signal, { leave: (uri) => watch.leave(uri), settled: () => watch.settled() }) // settings.js of run 1 stays behind run 2's view
   */
  async uncoverApplicationFromLeftoverStopTab(
    panel: vscode.WebviewPanel,
    signal: AbortSignal,
    watch: PausedSourceWatchGuard,
  ): Promise<void> {
    try {
      await this.uncoverNotedLeftover(panel, signal, watch)
    } finally {
      // The note is read once, whatever the attach did with it: a later run notes its own.
      this.host.leftoverStopTabUris.clear()
    }
  }

  /**
   * The body of {@link uncoverApplicationFromLeftoverStopTab}: reads the notes live, so a tab the learner closes meanwhile (the tab listener drops its note) is not covered when it is opened again.
   * @param panel - The lease's Application pane.
   * @param signal - The attach's cancellation.
   * @param watch - The run's paused-file watch: `leave` tells it not to move a file left behind the pane, and `settled` ends once a move it had in flight has ended.
   * @returns Once the pane stands in front of its group, or nothing needed or allowed the reveal.
   * @throws The signal's reason when the run was cancelled.
   * @example await this.uncoverNotedLeftover(panel, signal, { leave: (uri) => watch.leave(uri), settled: () => watch.settled() })
   */
  private async uncoverNotedLeftover(
    panel: vscode.WebviewPanel,
    signal: AbortSignal,
    watch: PausedSourceWatchGuard,
  ): Promise<void> {
    const column = this.viewColumnOf(panel)
    const coveringLeftover = (): vscode.Uri | undefined => {
      const covering = this.coveringTabOfApplication(column)
      return covering &&
        this.host.leftoverStopTabUris.has(covering.uri.toString())
        ? covering.uri
        : undefined
    }
    const covered = coveringLeftover()
    if (column === undefined || !covered) return
    /** Tells that the covered file's own editor is the active text editor, the only editor that can lose the keyboard to the pane. */
    const coveredEditorIsActive = (): boolean => {
      const active = vscode.window.activeTextEditor
      return (
        active?.viewColumn === column &&
        active.document.uri.toString() === covered.toString()
      )
    }
    // A learner typing in another group keeps the keyboard; only the covered file's editor asks the pause reveal's rule.
    const comesWithoutKeyboard = coveredEditorIsActive()
      ? await this.host.keepsKeyboardFromPane()
      : true
    signal.throwIfAborted()
    /** Tells that the pane is still where the notes were read and still covered by a noted file: the pane may be gone or moved, or the learner may have changed the group meanwhile. */
    const isStillCovered = (): boolean =>
      this.host.app === panel &&
      this.viewColumnOf(panel) === column &&
      Boolean(coveringLeftover())
    // Read again after the keyboard's answer.
    if (!isStillCovered()) return
    watch.leave(covered)
    // A move of the earlier run's file that the watch started before this step may still be showing it; its show would bring the file in front of the pane again after the reveal below (Cycle 0133 D21). The file is marked left, so no move starts after the one in flight.
    const hasMoveEnded = await this.awaitMoveInFlight(watch, signal)
    // Read again after the move's end.
    if (!isStillCovered()) return
    // An editor the learner chose while the rule answered or the move ended keeps the keyboard (CodeRabbit, PR 331).
    const takesKeyboard = !comesWithoutKeyboard && coveredEditorIsActive()
    this.host.revealPane(panel, column, !takesKeyboard)
    if (takesKeyboard) this.host.tellPaneTookKeyboard()
    // A move that outlasted the bound can still put the file in front of the pane when its show answers.
    if (!hasMoveEnded)
      this.recoverPaneAfterLateMove(panel, column, watch, covered)
    try {
      await waitUntil(
        () => {
          const group = vscode.window.tabGroups.all.find(
            (candidate) => candidate.viewColumn === column,
          )
          const applicationTab = this.host.uniqueApplicationTab()
          return Boolean(applicationTab && group?.activeTab === applicationTab)
        },
        'the kept Application pane in front of the earlier run\u2019s paused file',
        PRESENTATION_READY_TIMEOUT_MS,
        signal,
      )
    } catch (error) {
      // A cancelled run keeps its reason; an editor that did not bring the pane in front leaves the refusal to the reveal's guard.
      if (signal.aborted || !(error instanceof WaitTimeoutError)) throw error
    }
  }

  /**
   * Waits, within the placement bound, until no paused-file move is in flight, the run's own or one an earlier run's watch started before its release; called by {@link uncoverNotedLeftover} after it marked the earlier run's file left behind the pane.
   * A move that outlasts the bound is gone on from; the caller then covers the pane again once that move ends ({@link recoverPaneAfterLateMove}).
   * @param watch - The run's paused-file watch guard, whose `settled` also waits for the moves of released leases ({@link pausedSourceMovesSettled}).
   * @param signal - The attach's cancellation.
   * @returns
   * - `true` once the watch is settled within the bound
   * - `false` when {@link PRESENTATION_READY_TIMEOUT_MS} passed with a move still in flight
   * @throws The signal's reason when the run was cancelled.
   * @example const hasMoveEnded = await this.awaitMoveInFlight(watch, signal) // => false when the move's show is still pending after 5 s
   */
  private async awaitMoveInFlight(
    watch: PausedSourceWatchGuard,
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      await awaitResponse(
        watch.settled(),
        'the paused-file move in flight',
        signal,
        PRESENTATION_READY_TIMEOUT_MS,
      )
      return true
    } catch (error) {
      // A cancelled run keeps its signal's reason; the bound only ends the wait.
      signal.throwIfAborted()
      if (!(error instanceof WaitTimeoutError)) throw error
      return false
    }
  }

  /**
   * Waits until no paused-file move is in flight, whichever lease's watch started it; awaited by the `settled` guard that {@link StudyWorkspace.leaseApplicationViewport} gives the uncover step ({@link awaitMoveInFlight}, {@link recoverPaneAfterLateMove}).
   * A run that ends while its watch's move is still showing the paused file releases the watch, but the editor still answers that show, which in Cursor 3.30.14 can bring the file in front of the next run's view in the same pane (CodeRabbit, PR 334). A move that a finished move starts is waited for too.
   * @returns Once {@link pausedSourceMovesInFlight} is empty; a move whose show never answers keeps it pending, so callers bound the wait.
   * @example await this.pausedSourceMovesSettled() // the released run's show of settings.js has answered
   */
  async pausedSourceMovesSettled(): Promise<void> {
    // A move's end can start the next move of the same watch before the waiters go on.
    while (this.pausedSourceMovesInFlight.size)
      await Promise.all([...this.pausedSourceMovesInFlight])
  }

  /**
   * Brings the kept pane back in front once a paused-file move that outlasted the uncover step's bound has ended, when that move's late show put the earlier run's file in front of the pane again; called by {@link uncoverNotedLeftover} after it went on without the move (Codex review, Cycle 0133).
   * Cursor 3.30.14 answers such a show by bringing the file's copy in the pane's group to the front while its Agent chat holds the keyboard, and the watch, which leaves that file behind the pane, would not move it. Only that file, still the unedited front tab of the same pane's group in the same lease, is covered again, without the keyboard; another tab in front of the pane (one the learner chose meanwhile) stays, and a failure is reported on the layout line.
   * @param panel - The lease's Application pane.
   * @param column - The pane's column when the uncover step revealed it.
   * @param watch - The run's paused-file watch guard, whose `settled` ends with the late move, also one a released lease started.
   * @param covered - The earlier run's file the uncover step left behind the pane.
   * @example this.recoverPaneAfterLateMove(panel, column, watch, settingsUri) // the view is in front again once the late show of settings.js answered
   */
  private recoverPaneAfterLateMove(
    panel: vscode.WebviewPanel,
    column: vscode.ViewColumn,
    watch: PausedSourceWatchGuard,
    covered: vscode.Uri,
  ): void {
    const leaseId = this.host.leaseId
    void watch
      .settled()
      .then(() => {
        // Only the same lease's pane, in the same column, over the same file.
        const isSamePane =
          this.host.leaseId === leaseId &&
          this.host.app === panel &&
          this.viewColumnOf(panel) === column
        if (
          isSamePane &&
          this.coveringTabOfApplication(column)?.uri.toString() ===
            covered.toString()
        )
          this.host.revealPane(panel, column, true)
      })
      .catch((error: unknown) => this.host.report('layout', error))
  }

  /**
   * Moves the paused file that opens in front of a live extension run's Application pane to the source group below it, so the stopped source and the extension view stay visible in separate groups (DR6); called by {@link StudyWorkspace.leaseApplicationViewport} for an extension run's lease.
   * Cursor 3.27.22 opens a stop's paused file in the Application group although that group is locked, as a preview tab in front of the view (Cycle 0062 task 2, dry run of 2026-10-30); VS Code opens it in another group. An extension run has no captured source of its own: the paused file is where the learner reads the stop.
   * The watch ends with the lease's release or the pane's disposal. It looks again after each move, for a stop that came meanwhile, and gives a file up after {@link PAUSED_SOURCE_MOVE_ATTEMPTS} failed moves in a row, so a show the editor keeps refusing never loops while the next stop's file still moves.
   * @param panel - The lease's Application pane.
   * @param isCurrent - Whether the lease is still the workspace's current one.
   * @param isStopFile - Whether a file (its `fsPath`) is one of this run's declared stop files; only such a file moves, so a file the learner opens there as a preview during the run stays, and nothing moves before the run's stops are known.
   * @returns The watch: `dispose` ends it (the lease's release); `leave` marks a file the watch is not to move while it stays behind the pane, until a stop shows it in front again ({@link uncoverApplicationFromLeftoverStopTab}, {@link refreshLeftBehindFiles}); `settled` ends at once when no move is in flight, else when the move in flight and the chain of moves after it ended (a failed move counts as ended; disposal ends nothing early, a move in flight ends when its show answers).
   * @example const watch = this.keepPausedSourceOutOfApplication(panel, () => this.host.leaseId === leaseId, (fsPath) => stopFiles.has(fsPath)); watch.leave(settingsUri)
   */
  keepPausedSourceOutOfApplication(
    panel: vscode.WebviewPanel,
    isCurrent: () => boolean,
    isStopFile: (fsPath: string) => boolean,
  ): {
    dispose: () => void
    leave: (uri: vscode.Uri) => void
    settled: () => Promise<void>
  } {
    let isMoving = false,
      isDisposed = false
    // Callers of `settled` waiting for the move in flight and the chain after it to end.
    let settledWaiters: Array<() => void> = []
    /** Lets the callers of `settled` go on once no move is in flight. */
    const releaseSettledWaiters = (): void => {
      if (isMoving) return
      const waiters = settledWaiters
      settledWaiters = []
      for (const resolve of waiters) resolve()
    }
    const failedMoves = new Map<string, number>()
    // Files left behind the pane on purpose, by document URI: kept until the pane is seen in front of them, then until a stop brings them in front again.
    const leftBehind = new Map<string, LeftBehindFileState>()
    const isWatching = (): boolean => !isDisposed && isCurrent()
    const isGivenUp = (uri: vscode.Uri): boolean =>
      (failedMoves.get(uri.toString()) ?? 0) >= PAUSED_SOURCE_MOVE_ATTEMPTS ||
      leftBehind.has(uri.toString())
    const moveCoveringSource = (): void => {
      if (isMoving || !isWatching()) return
      // A copy that left the Application group ends its file's failed moves, so a later stop of the same file can move again.
      this.forgetMovesOfLeftCopies(panel, failedMoves)
      this.refreshLeftBehindFiles(panel, leftBehind)
      const move = this.coveringSourceMove(panel, isGivenUp, isStopFile)
      if (!move) return
      isMoving = true
      const key = move.uri.toString()
      const moveEnded = this.movePausedSource(move, isWatching).then(
        () => {
          failedMoves.delete(key)
        },
        (error: unknown) => {
          failedMoves.set(key, (failedMoves.get(key) ?? 0) + 1)
          this.host.report('layout', error)
        },
      )
      // Known workspace-wide until it ends, so a next run's attach waits for it after this lease's release too.
      this.pausedSourceMovesInFlight.add(moveEnded)
      void moveEnded.finally(() => {
        this.pausedSourceMovesInFlight.delete(moveEnded)
        isMoving = false
        try {
          // A stop that opened its file during this move announced it while the move ran.
          moveCoveringSource()
        } finally {
          // The look above started no next move, or threw: the chain ended here.
          releaseSettledWaiters()
        }
      })
    }
    const watches = [
      vscode.window.tabGroups.onDidChangeTabs(moveCoveringSource),
      vscode.window.onDidChangeActiveTextEditor(moveCoveringSource),
      panel.onDidChangeViewState(moveCoveringSource),
    ]
    const dispose = (): void => {
      isDisposed = true
      for (const watch of watches) watch.dispose()
    }
    // A pane the learner closes while the run goes on ends the watch: a disposed pane has no group to keep clear.
    watches.push(panel.onDidDispose(dispose))
    const leave = (uri: vscode.Uri): void => {
      leftBehind.set(uri.toString(), 'until-hidden')
    }
    const settled = (): Promise<void> =>
      isMoving
        ? new Promise<void>((resolve) => settledWaiters.push(resolve))
        : Promise.resolve()
    return { dispose, leave, settled }
  }

  /**
   * Updates the files a paused-file watch leaves behind the Application pane ({@link keepPausedSourceOutOfApplication}'s `leave`), at each event of the watch before it looks for a file to move.
   * A left file is skipped while the pane has not yet been seen in front of it (the pane is still coming forward), and while it stays behind the pane; once a stop brings it in front of the pane again, it is a paused file like any other and the watch moves it as before (Cursor 3.30.8 answers that move by showing the file in the pane's group again only while its Agent chat holds the keyboard). A left file whose copy left the Application group is dropped.
   * @param panel - The lease's Application pane.
   * @param leftBehind - The watch's left files by document URI; changed in place.
   * @example this.refreshLeftBehindFiles(panel, leftBehind) // settings.js, behind the pane since the attach, moves once a stop shows it in front
   */
  private refreshLeftBehindFiles(
    panel: vscode.WebviewPanel,
    leftBehind: Map<string, LeftBehindFileState>,
  ): void {
    if (!leftBehind.size) return
    const column = this.viewColumnOf(panel)
    const group = vscode.window.tabGroups.all.find(
      (candidate) => candidate.viewColumn === column,
    )
    const frontInput = group?.activeTab?.input
    const frontUri =
      frontInput instanceof vscode.TabInputText
        ? frontInput.uri.toString()
        : undefined
    const groupUris = new Set(
      group?.tabs.flatMap((tab) =>
        tab.input instanceof vscode.TabInputText
          ? [tab.input.uri.toString()]
          : [],
      ),
    )
    for (const [uri, state] of [...leftBehind]) {
      // Gone from the Application group, or back in front after the pane was seen in front of it: no longer left.
      if (!groupUris.has(uri) || (frontUri === uri && state === 'until-front'))
        leftBehind.delete(uri)
      else if (frontUri !== uri) leftBehind.set(uri, 'until-front')
    }
  }

  /**
   * Drops the failed-move count of every file that no longer has a tab in the Application group; called by {@link keepPausedSourceOutOfApplication} at each event of its watch, before it looks for a file to move.
   * A file the watch gave up on stays given up only while its copy stays in front of the view: once the learner closed that copy, the next stop that opens the file there again moves it, instead of leaving it over the view for the rest of the run.
   * @param panel - The lease's Application pane.
   * @param failedMoves - The watch's failed moves by document URI; changed in place.
   * @example this.forgetMovesOfLeftCopies(panel, failedMoves) // failedMoves loses settings.js once its copy closed
   */
  private forgetMovesOfLeftCopies(
    panel: vscode.WebviewPanel,
    failedMoves: Map<string, number>,
  ): void {
    const column = this.viewColumnOf(panel)
    const shownUris = new Set(
      vscode.window.tabGroups.all
        .find((group) => group.viewColumn === column)
        ?.tabs.flatMap((tab) =>
          tab.input instanceof vscode.TabInputText
            ? [tab.input.uri.toString()]
            : [],
        ),
    )
    for (const uri of [...failedMoves.keys()])
      if (!shownUris.has(uri)) failedMoves.delete(uri)
  }

  /**
   * Finds the paused file in front of the Application pane and the group it moves to; read by {@link keepPausedSourceOutOfApplication} at each tab, editor or pane change of the lease.
   * Only an unedited tab of one of the run's stop files is taken, a preview or a kept one: Cursor 3.27.22 opens a stop's file in the locked group as a preview and keeps it a moment later, while an edited tab never risks its changes and a file that is no stop file stays. The destination is the group right after the Application's, the learner's group it was inserted above, unless that group is a chat part or a Codebook pane's.
   * @param panel - The lease's Application pane.
   * @param isGivenUp - Whether the watch gave up moving a document after its failed moves.
   * @param isStopFile - Whether a file is one of the run's stop files; a preview of any other file is the learner's and stays.
   * @returns The document, the Application group's column, the destination and whether the tab in front of the view is a preview; `undefined` when no such tab is in that group, the destination is unfit, or the pane was disposed meanwhile.
   * @example this.coveringSourceMove(panel, () => false, () => true) // => { uri: settings.js, from: 1, to: group 2, isPreview: false } after Cursor opened and kept the paused file in the Application group
   */
  private coveringSourceMove(
    panel: vscode.WebviewPanel,
    isGivenUp: (uri: vscode.Uri) => boolean,
    isStopFile: (fsPath: string) => boolean,
  ):
    | {
        uri: vscode.Uri
        from: vscode.ViewColumn
        to: vscode.TabGroup
        isPreview: boolean
      }
    | undefined {
    const from = this.viewColumnOf(panel),
      groups = vscode.window.tabGroups.all
    // Cursor 3.27.22 keeps the paused file it opens in the locked Application group (a preview a moment, then a kept tab; N62 attempt 2), so a kept tab moves too.
    const paused = groups
      .find((group) => group.viewColumn === from)
      ?.tabs.find(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          // A captured copy of the stop file (Codebook's own source scheme) is a Study tab, never the debugger's paused file.
          tab.input.uri.scheme === 'file' &&
          !tab.isDirty &&
          isStopFile(tab.input.uri.fsPath) &&
          !isGivenUp(tab.input.uri),
      )
    const input = paused?.input
    const to = this.sourceGroupAfterApplication(from)
    if (from === undefined || !(input instanceof vscode.TabInputText) || !to)
      return undefined
    return { uri: input.uri, from, to, isPreview: Boolean(paused?.isPreview) }
  }

  /**
   * Finds the learner's group right after the Application's, where a run's stop file is shown outside the Application's group; read by {@link coveringSourceMove} and {@link openRunStopFilesBesideApplication}.
   * @param applicationColumn - The Application pane's column; `undefined` when it has none.
   * @returns The group; `undefined` when there is none, it is an empty group beyond the main editor's measured groups (maybe another part's), or it is a chat part or holds a Codebook pane.
   * @example this.sourceGroupAfterApplication(1)?.viewColumn // => 2
   */
  sourceGroupAfterApplication(
    applicationColumn: vscode.ViewColumn | undefined,
  ): vscode.TabGroup | undefined {
    const mainCount = this.host.applicationGroup?.count
    const group = vscode.window.tabGroups.all.find(
      (candidate) =>
        applicationColumn !== undefined &&
        candidate.viewColumn === applicationColumn + 1,
    )
    // An empty group beyond the main editor's measured groups may be another part's (Cursor's Agent part, listed with no tab after Close All Editors), which is never a destination; a group holding the learner's editors stands in the main editor whatever the recorded count (Cycle 0133 D12).
    const isEmptyBeyondMainGroups =
      applicationColumn !== undefined &&
      mainCount !== undefined &&
      applicationColumn + 1 > mainCount &&
      !group?.tabs.length
    if (
      !group ||
      isEmptyBeyondMainGroups ||
      !(
        group.tabs.length === 0 ||
        holdsEditorTab(group, editorTabInputKinds(vscode))
      ) ||
      group.tabs.some((tab) => this.host.isCodebookPaneInput(tab.input))
    )
      return undefined
    return group
  }

  /**
   * Names the column of the group where a run's stop files open beside the Application; asked by the give-back of {@link StudyWorkspace.retainForeignTabFocus} to tell the keyboard {@link prepareStopFileDestination} left there from the learner's own.
   * @returns The column of {@link sourceGroupAfterApplication}'s group; `undefined` when the Application has none or no such group stands beside it.
   * @example this.stopFileDestinationColumn() // => 2 while a learner's group stands right after the Application's group at column 1
   */
  stopFileDestinationColumn(): vscode.ViewColumn | undefined {
    const applicationColumn = this.host.app && this.viewColumnOf(this.host.app)
    return this.sourceGroupAfterApplication(applicationColumn)?.viewColumn
  }

  /**
   * Opens the run's declared stop files as kept tabs in the learner's group beside the Application, without the keyboard, so the debugger reveals those editors at the first pause instead of opening a preview in the Application's group (N64p3-F2, task 97, D14); called through the lease's `keepsPaneOpen` of {@link StudyWorkspace.leaseApplicationViewport} when the run attaches its browser.
   * Verified against VS Code's source (`debugSource.ts`, `Source.openInEditor`): the debugger opens a stop's file with `revealIfOpened: true` and no group of its own (`ACTIVE_GROUP`, or `SIDE_GROUP` for the side-by-side gesture), and the editor's group finder then picks the group that already holds the file. Cursor 3.27.22 opens a stop file that is open nowhere as a preview in the Application's group (a preview Application is replaced), and pt2's native run with the file already open in the source group revealed that editor and replaced nothing. So a file open outside the Application's group is the cure, and the learner's keyboard is not needed (D10).
   * A file already open in a group other than the Application's is skipped. A file open only in the Application's own group is opened again beside it on purpose: the debugger must find the file outside the Application's group. Only a text tab in front of a destination group is restored afterwards ({@link restoreFrontTabsAfterStopFiles}); an image, webview or settings tab in front stays behind the stop file, since the API cannot show it again. No tab of the learner's is closed, moved or edited. A file that cannot be opened (missing, binary, refused) is no error: the run goes on and reports it on the layout line.
   * @param panel - The run's Application pane.
   * @param signal - The run's cancellation.
   * @param stopFiles - The run's stop files as the run resolved them (an extension run's identity, or a repository run's declared stops).
   * @returns Once every stop file is open outside the Application's group, or skipped.
   * @throws The signal's reason when the run was cancelled.
   * @example await this.openRunStopFilesBesideApplication(panel, signal, ['/repo/src/index.tsx']) // src/index.tsx is a kept tab in column 2
   */
  async openRunStopFilesBesideApplication(
    panel: vscode.WebviewPanel,
    signal: AbortSignal | undefined,
    stopFiles: readonly string[],
  ): Promise<void> {
    // The learner's front text tab of each destination group before the first stop file opened there, by column.
    const frontTabsBefore = new Map<vscode.ViewColumn, vscode.Uri>()
    // The canonical path of the stop file this call last put in front of each group, by column: only that front tab is this call's to replace.
    const lastShownStopFiles = new Map<vscode.ViewColumn, string>()
    try {
      for (const stopFile of stopFiles) {
        signal?.throwIfAborted()
        const canonicalStopFile = canonicalFsPath(stopFile)
        const applicationColumn = this.viewColumnOf(panel)
        const isOpenOutsideApplication = vscode.window.tabGroups.all.some(
          (group) =>
            group.viewColumn !== applicationColumn &&
            group.tabs.some(
              (tab) =>
                tab.input instanceof vscode.TabInputText &&
                // A git or other virtual tab of the same path is not the file.
                tab.input.uri.scheme === 'file' &&
                canonicalFsPath(tab.input.uri.fsPath) === canonicalStopFile,
            ),
        )
        if (isOpenOutsideApplication) continue
        // Read anew for each file: a show can change the groups.
        const destination = this.sourceGroupAfterApplication(applicationColumn)
        if (!destination) continue
        const frontInput = destination.activeTab?.input
        if (
          !frontTabsBefore.has(destination.viewColumn) &&
          frontInput instanceof vscode.TabInputText
        )
          frontTabsBefore.set(destination.viewColumn, frontInput.uri)
        try {
          // Bounded: a show the editor never answers must not hold the attach until the run's setup deadline fails the whole run (Codex review, Cycle 0133).
          await awaitResponse(
            this.host.showTextDocumentNoted(vscode.Uri.file(stopFile), {
              viewColumn: destination.viewColumn,
              preserveFocus: true,
              // A kept tab replaces no preview of the learner's.
              preview: false,
            }),
            'the stop file shown beside the Application',
            signal,
            PRESENTATION_READY_TIMEOUT_MS,
          )
          lastShownStopFiles.set(destination.viewColumn, canonicalStopFile)
        } catch (error) {
          // A cancelled run keeps its signal's reason; a file the editor cannot open, or does not open within the bound, leaves the run as it was.
          signal?.throwIfAborted()
          this.host.report('layout', error)
        }
      }
    } finally {
      // A cancelled run touches no tab again: the learner may already be working in that group.
      if (!signal?.aborted)
        await this.restoreFrontTabsAfterStopFiles(
          frontTabsBefore,
          lastShownStopFiles,
        )
    }
  }

  /**
   * Brings the learner's earlier front tab of a group back to the front after {@link openRunStopFilesBesideApplication} put stop files in front of it, without the keyboard; a tab is never closed or moved. Not called for a cancelled run.
   * A group is left alone when its earlier front tab is gone, or when its front tab is not the stop file that call last put there (the learner chose another tab meanwhile, a stop file included).
   * @param frontTabsBefore - The earlier front text tab's uri by group column.
   * @param lastShownStopFiles - The canonical path of the stop file the call last put in front, by group column.
   * @returns Once every group that needed it shows its earlier tab; a refused show is reported, no error.
   * @example await this.restoreFrontTabsAfterStopFiles(new Map([[2, Uri.file('/repo/auth.ts')]]), new Map([[2, '/repo/src/index.tsx']]))
   */
  private async restoreFrontTabsAfterStopFiles(
    frontTabsBefore: ReadonlyMap<vscode.ViewColumn, vscode.Uri>,
    lastShownStopFiles: ReadonlyMap<vscode.ViewColumn, string>,
  ): Promise<void> {
    for (const [column, previousUri] of frontTabsBefore) {
      // The group is found again by its column: the editor can replace group objects at a show.
      const group = vscode.window.tabGroups.all.find(
        (candidate) => candidate.viewColumn === column,
      )
      const front = group?.activeTab?.input
      const isSameUri = (input: unknown): boolean =>
        input instanceof vscode.TabInputText &&
        input.uri.toString() === previousUri.toString()
      if (
        !group ||
        isSameUri(front) ||
        !group.tabs.some((tab) => isSameUri(tab.input)) ||
        // Only the stop file this call put in front last is replaced; any other front tab, another stop file included, is the learner's choice.
        !(front instanceof vscode.TabInputText) ||
        front.uri.scheme !== 'file' ||
        canonicalFsPath(front.uri.fsPath) !== lastShownStopFiles.get(column)
      )
        continue
      try {
        // Bounded like the stop file's own show: an unanswered show leaves that tab behind and ends nothing else.
        await awaitResponse(
          this.host.showTextDocumentNoted(previousUri, {
            viewColumn: column,
            preserveFocus: true,
          }),
          'the earlier front tab shown again',
          undefined,
          PRESENTATION_READY_TIMEOUT_MS,
        )
      } catch (error) {
        this.host.report('layout', error)
      }
    }
  }

  /**
   * Reads a pane's view column, which the editor refuses for a disposed pane; used by {@link coveringSourceMove}, whose watch can hear an event of the pane's own disposal first.
   * @param panel - The pane.
   * @returns Its column; `undefined` when it has none or is disposed.
   * @example this.viewColumnOf(panel) // => 1
   */
  viewColumnOf(panel: vscode.WebviewPanel): vscode.ViewColumn | undefined {
    try {
      return panel.viewColumn
    } catch {
      return undefined
    }
  }

  /**
   * Shows the paused file in the destination group without taking the keyboard, at the selection its editor had, and then closes its tab in front of the Application pane; called by {@link keepPausedSourceOutOfApplication}.
   * The show comes first, so the document is never left without a tab and its close asks nothing; the copy is closed only after the current tab groups show the document in a group other than the Application's. A preview opens as a preview unless the destination holds a preview tab, which it would replace; a kept tab opens kept. The tab is found again by its document for the close (Cursor builds every tab object anew at a tab change), and only while it is still unedited: one the learner edited during the show stays.
   * @param move - What {@link coveringSourceMove} found.
   * @param isWatching - Whether the lease's watch still runs; a lease released during the show closes nothing.
   * @returns Once the document is shown and the copy closed.
   * @throws What the show or the close threw, an error when the show left the document without a tab outside the Application group (its copy is then kept), and an error when the editor refuses the close; the watch reports it and counts a failed move.
   * @example await this.movePausedSource(move, isWatching)
   */
  private async movePausedSource(
    move: {
      uri: vscode.Uri
      from: vscode.ViewColumn
      to: vscode.TabGroup
      isPreview: boolean
    },
    isWatching: () => boolean,
  ): Promise<void> {
    const isPausedFile = (tab: vscode.Tab): boolean =>
      tab.input instanceof vscode.TabInputText &&
      tab.input.uri.toString() === move.uri.toString()
    // The primary selection is where the editor revealed the stop; the copy keeps it as a range.
    const primary = vscode.window.visibleTextEditors.find(
      (editor) =>
        editor.viewColumn === move.from &&
        editor.document.uri.toString() === move.uri.toString(),
    )?.selections[0]
    const shownEditor = await this.host.showTextDocumentNoted(move.uri, {
      viewColumn: move.to.viewColumn,
      preserveFocus: true,
      // A kept tab stays kept in its new group; a preview stays one unless it would replace the destination's own preview.
      preview:
        move.isPreview &&
        !move.to.tabs.some((tab) => tab.isPreview && !isPausedFile(tab)),
      ...(primary && {
        selection: new vscode.Range(primary.anchor, primary.active),
      }),
    })
    if (!isWatching()) return
    // The show may have landed elsewhere (the destination group closed meanwhile, or the editor revealed the file in the Application group itself); closing the copy then would leave the file without a tab, so close nothing and count a failed move.
    const hasTabOutsideApplication = vscode.window.tabGroups.all.some(
      (group) =>
        group.viewColumn !== move.from && group.tabs.some(isPausedFile),
    )
    if (!hasTabOutsideApplication)
      throw new Error(
        `The editor showed "${basename(move.uri.fsPath)}" in column ${shownEditor.viewColumn ?? 'none'}, not outside the Application group, so its copy in front of the view stays.`,
      )
    // Checked again after the show: a tab the learner edited meanwhile is theirs and stays; the document is shown in the destination either way.
    const copy = vscode.window.tabGroups.all
      .find((group) => group.viewColumn === move.from)
      ?.tabs.find((tab) => isPausedFile(tab) && !tab.isDirty)
    // A close the editor refuses leaves the copy in front of the view: a failed move, which the watch counts so it never loops.
    if (copy && !(await vscode.window.tabGroups.close([copy], true)))
      throw new Error(
        `The editor kept "${copy.label}" in front of the Application view.`,
      )
  }

  /**
   * Says whether a preparation that places its source's destination (a live run's, or a recording's new Application group) makes that destination the main editor's last active group: only in Cursor, whose Agent chat part redirects shows into that group, with another editor part beside the main editor that is not VS Code's chat editor window; read by {@link ApplicationEditorGroup.reserveApplicationGroup} and {@link prepareRetainedStopFileDestination}.
   * @param onlyEditorPart - `true` when the main editor is the only editor part, where a chat can only be a view.
   * @returns `true` when {@link prepareStopFileDestination} should run; `false` in VS Code (with or without a floating editor window of non-chat tabs), beside a chat editor window, or without another editor part.
   * @example this.stopFileDestinationApplies(false) // => true in Cursor beside its Agent part
   */
  stopFileDestinationApplies(onlyEditorPart: boolean): boolean {
    return (
      this.host.isCursorHost() && !onlyEditorPart && !this.holdsChatEditorTab()
    )
  }

  /**
   * Says whether a run that reuses the kept Application must prepare the stop files' destination again, read before the layout queue is entered so a reuse that needs nothing never waits for it; asked by {@link ApplicationEditorGroup.prepareApplicationGroup} and {@link prepareRetainedStopFileDestination}.
   * Only in Cursor beside another editor part that is no chat editor window ({@link holdsChatEditorTab}), and only when the Application's group is the main editor's last active group, which the next show opens in while the chat has the keyboard ({@link applicationGroupLastActive}, or the editor names that group now), or when no group stands beside the view for the stop files ({@link sourceGroupAfterApplication}). While the chat holds the keyboard Cursor 3.30.14 names the chat's own group (Cycle 0134 Step 0), so the named group alone cannot tell.
   * @param retained - The kept Application pane.
   * @returns `true` when the destination must be made the last active group (or created); `false` in VS Code, beside a chat editor window, and when another main group was active last.
   * @example this.keptApplicationNeedsStopFileDestination(panel) // => true in Cursor after the learner selected the view and then typed in the chat
   */
  keptApplicationNeedsStopFileDestination(
    retained: vscode.WebviewPanel,
  ): boolean {
    if (!this.host.isCursorHost() || this.holdsChatEditorTab()) return false
    const applicationColumn = this.viewColumnOf(retained)
    return (
      this.applicationGroupLastActive ||
      vscode.window.tabGroups.activeTabGroup.viewColumn === applicationColumn ||
      this.sourceGroupAfterApplication(applicationColumn) === undefined
    )
  }

  /**
   * Keeps whether the main editor's last active group is the Application's, for {@link keptApplicationNeedsStopFileDestination}; called by the group and tab listeners of {@link StudyWorkspace.installReaders} at every group or tab event.
   * A group of another part that holds no editor tab (Cursor's Agent chat, with its input-less tab or none) is never the main editor's, so naming it leaves the last answer as it was: Cursor names the chat's group while the chat holds the keyboard, and the next show still opens in the main editor's last active group (Cycle 0134 Step 0).
   * @example this.noteActiveMainGroup() // the learner clicked the kept view: applicationGroupLastActive becomes true and stays so while the chat has the keyboard
   */
  noteActiveMainGroup(): void {
    const active = vscode.window.tabGroups.activeTabGroup
    const mainCount = this.host.applicationGroup?.count ?? 1
    // The chat part's group, listed after the main editor's, says nothing about the main editor's last active group.
    if (
      active.viewColumn > mainCount &&
      !holdsEditorTab(active, editorTabInputKinds(vscode))
    )
      return
    const owned = this.host.applicationGroup
    this.applicationGroupLastActive = Boolean(
      owned && this.host.editorGroupIdentities.get(active) === owned.identity,
    )
  }

  /**
   * Makes the stop files' destination the main editor's last active group for a run that reuses the kept Application, which {@link ApplicationEditorGroup.prepareApplicationLayout} never allocates again; called by {@link ApplicationEditorGroup.prepareApplicationGroup} and {@link ApplicationEditorGroup.completeApplicationPreparation} inside the layout queue for a live run's lease.
   * The learner may have selected the Application's group since the last run (or an entry left it active), which makes it the last active group, so this run's stop files and the debugger's reveals would open in front of the view, and with the Application's group alone the paused-file watch would have no destination. The return is captured before the destination's focus, and the keyboard goes back to where it was through the same return as a fresh preparation's.
   * @param signal - The run's cancellation.
   * @param retained - The kept Application pane.
   * @param input - The queue's current guard, the entry's own final return when it owns one, the return a leftover proof owes, and whether the preparation places the stop files' destination (a live run's lease only).
   * @returns The deferred focus return, or `undefined` when nothing applies (not a live run, not Cursor beside another editor part, a chat editor window, or the main editor is the only part).
   * @throws The signal's reason when the run was cancelled, and what `assertCurrent` throws.
   * @example const restoreFocus = await this.prepareRetainedStopFileDestination(signal, panel, { assertCurrent, placesStopFileDestination: true })
   */
  async prepareRetainedStopFileDestination(
    signal: AbortSignal | undefined,
    retained: vscode.WebviewPanel,
    input: Pick<
      Parameters<ApplicationEditorGroup['prepareApplicationLayout']>[1],
      | 'assertCurrent'
      | 'cancelEntryFocusReturn'
      | 'chatReturn'
      | 'placesStopFileDestination'
    >,
  ): Promise<
    Awaited<
      ReturnType<ApplicationEditorGroup['prepareApplicationLayout']>
    >['restoreFocus']
  > {
    const { assertCurrent } = input
    // Cheap exits first, before any native read.
    if (
      !input.placesStopFileDestination ||
      !this.keptApplicationNeedsStopFileDestination(retained)
    )
      return undefined
    // Captured before any effect: the destination's focus takes the keyboard from the chat.
    const returnFocus = this.host.captureApplicationPreparationReturn(
      retained,
      input.cancelEntryFocusReturn,
      input.chatReturn,
    )
    const grid = await this.host.readMainEditorGrid(signal, assertCurrent)
    assertCurrent()
    grid.assertUnchanged()
    const onlyEditorPart = this.host.isOnlyEditorPart(grid.groups.length)
    if (!this.stopFileDestinationApplies(onlyEditorPart)) return undefined
    const createdGroups = await this.prepareStopFileDestination(
      retained,
      signal,
      assertCurrent,
    )
    const assertPlaced = this.host.retainPresentationPlacement(
      'prepareRetainedStopFileDestination/assertPlaced',
    )
    // A group the step created changes the main grid: the retained record follows it.
    const owned = this.host.applicationGroup
    if (createdGroups > 0 && owned) {
      const layout = await this.host.executeEditorCommand<unknown>(
        'vscode.getEditorLayout',
      )
      assertCurrent()
      assertPlaced()
      this.host.rememberApplicationGroup(
        owned.identity,
        layout,
        grid.groups.length + createdGroups,
      )
    }
    assertCurrent()
    // An entry's own final handoff replaces this return.
    if (input.cancelEntryFocusReturn) return undefined
    return this.host.createPreparationFocusRestore({
      signal,
      assertCurrent,
      assertPlaced,
      returnFocus,
      onlyEditorPart,
      tookKeyboard: true,
    })
  }

  /**
   * Makes the group where a run's stop files open beside the new Application the main editor's last active group, by focusing it while the main editor still holds the keyboard; called by {@link ApplicationEditorGroup.reserveApplicationGroup} for a live run's lease before the keyboard goes back to the chat, when another editor part exists that is not VS Code's chat editor window.
   * Cursor 3.30.14 opens a `showTextDocument` into another group of the main editor, or into another part's group, in the main editor's last active group while its Agent chat holds the keyboard, and the debugger reveals a file that is open nowhere there. The preparation focuses and locks the Application's group, so without this step that group stays the last active one and every stop file opens in front of the view (Cycle 0134 D25). When the main editor holds the Application's group only (Cursor closes the emptied first group at the insertion after Close All Editors), no destination exists, and `workbench.action.newGroupBelow` run from the Application's group creates one (D24).
   * Nothing is run while the Application's tab is a preview (see the guard in the body). The group is focused by its column; a column past the eighth has no command, and nothing is run for it. A command the editor refuses, or a group that is gone, is reported on the layout line and the preparation goes on as before; a cancelled run throws its signal's reason.
   * @param panel - The new Application pane, in its own group.
   * @param signal - The run's cancellation.
   * @param assertCurrent - Rejects newer intent after the accepted native effects drained.
   * @returns How many main groups the step created: `1` for the destination below a lone Application group, else `0`.
   * @throws The signal's reason when the run was cancelled, and what `assertCurrent` throws.
   * @example const created = await this.prepareStopFileDestination(panel, signal, assertCurrent) // => 1 when only the Application's group stood in the main editor
   */
  async prepareStopFileDestination(
    panel: vscode.WebviewPanel,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<number> {
    // The editor may have named another group of the main editor active since the placement (Cursor 3.30.14 did, Cycle 0134 N2 round 2): the Application's group takes the keyboard back first, so the keep below can run.
    await this.focusApplicationGroupToKeepTab(panel, signal, assertCurrent)
    // Cursor lists the tab of a pane moved into its group as a preview (3.30.14 does so for a Study pane that was reopened and then moved, Cycle 0134 N2), and the debugger's preview of a stop file replaces a preview tab: the tab is kept first, while the Application's group still holds the keyboard from its placement.
    await this.host.keepMovedApplicationTab(panel, signal, false)
    assertCurrent()
    // A tab that stays a preview needs the Application's group to stay the active one ({@link ApplicationEditorGroup.keepMovedApplicationTab}); without it a stop file's preview replaces the pane (Cursor 3.27.22, N64p2-F2), so the destination is not focused then.
    if (this.host.uniqueApplicationTab()?.isPreview) return 0
    const groupsBefore = vscode.window.tabGroups.all.length
    try {
      await this.host.focusOrCreateStopFileDestination(
        panel,
        signal,
        assertCurrent,
      )
    } catch (error) {
      // A cancelled run keeps its signal's reason; any other refusal leaves the preparation as it was.
      signal?.throwIfAborted()
      this.host.report('layout', error)
    }
    assertCurrent()
    const column = this.viewColumnOf(panel)
    const destination = this.sourceGroupAfterApplication(column)
    const identity =
      destination && this.host.editorGroupIdentities.get(destination)
    // The editor reports the focused group after its command answered; the guards that follow must start after that report (as for the lock, N55-F4 H2-b).
    if (identity) await this.host.waitForLateGroupActivation(identity, signal)
    assertCurrent()
    return Math.max(0, vscode.window.tabGroups.all.length - groupsBefore)
  }

  /**
   * Focuses the Application's group by its column when its moved tab is a preview in front of the group and the editor names another main group active, so that {@link ApplicationEditorGroup.keepMovedApplicationTab} can keep the tab; called by {@link prepareStopFileDestination}, where the main editor holds the keyboard as the preparation's own commands left it.
   * Cursor 3.30.14 named the learner's group active between the preparation's lock and its reveal of the pane (80 ms after the lock, Cycle 0134 N2 round 2): the tab stayed a preview, and a later text preview in its group replaced the view. Nothing is run while the chat part holds the keyboard (the command would take it for a tab the learner may not want kept), for a column past the eighth (no focus command), and for a tab that is no preview in front; the keyboard then goes back through the preparation's own return.
   * @param panel - The new Application pane, in its own group.
   * @param signal - The run's cancellation.
   * @param assertCurrent - Rejects newer intent after the accepted native effects drained.
   * @throws The signal's reason when the run was cancelled, what `assertCurrent` throws, and what the editor's command throws.
   * @example await this.focusApplicationGroupToKeepTab(panel, signal, assertCurrent) // runs workbench.action.focusFirstEditorGroup while the learner's group 2 is named
   */
  private async focusApplicationGroupToKeepTab(
    panel: vscode.WebviewPanel,
    signal: AbortSignal | undefined,
    assertCurrent: () => void,
  ): Promise<void> {
    const column = this.viewColumnOf(panel)
    const applicationIdentity = this.host.applicationGroup?.identity
    if (column === undefined || !applicationIdentity) return
    const tab = this.host.uniqueApplicationTab()
    // Only a preview in front of its group needs the keep, and only another named group needs the focus.
    if (
      !tab?.isPreview ||
      vscode.window.tabGroups.activeTabGroup.viewColumn === column ||
      this.host.chatPartHasKeyboard()
    )
      return
    const command = focusEditorGroupCommand(column)
    if (!command) return
    await this.host.executeEditorCommand(command)
    signal?.throwIfAborted()
    assertCurrent()
    // The editor reports the focused group after its command answered; the keep reads the active group only after that report.
    await this.host.waitForLateGroupActivation(applicationIdentity, signal)
    signal?.throwIfAborted()
    assertCurrent()
  }

  /**
   * Says whether a group of the editor holds VS Code's chat editor tab, as the chat of a floating window does ({@link isChatEditorTabInput}); read by {@link ApplicationEditorGroup.reserveApplicationGroup}, which leaves the keyboard's return to such a chat alone.
   * @returns `true` when any group's tab is a chat editor tab; `false` otherwise, and in a host without that tab kind.
   * @example this.holdsChatEditorTab() // => true in VS Code with its chat moved into a new window
   */
  private holdsChatEditorTab(): boolean {
    const chatInput = Reflect.get(vscode, 'TabInputChat')
    return vscode.window.tabGroups.all.some((group) =>
      group.tabs.some((tab) => isChatEditorTabInput(tab.input, chatInput)),
    )
  }

  /** Records the newly created right-hand stop-file destination group as a verified main-editor column so later reused-Application terminal runs recognize it after Cursor wrapper replacement. */
  rememberCreatedStopFileDestination(): void {
    const rightGroup = this.host.mainSourceGroupRightOf(
      vscode.ViewColumn.One,
      this.host.applicationGroup?.count ?? vscode.ViewColumn.Two,
    )
    this.host.rememberOutputTerminalStopDestination(rightGroup)
  }
}
