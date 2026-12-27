import * as vscode from 'vscode'

import {
  NODE_HISTORY_LEAVE_SETTLE_MS,
  NODE_HISTORY_SLOT_DEADLINE_MS,
  REPLAY_VALUES_HELD_LABEL,
  STUDY_PRESENTATIONS,
  STUDY_SOURCE_SCHEME,
} from '../constants'
import type { LearningStepId, StudyId } from '../domainTypes'
import { ReplayDebuggerStartError } from '../errors'
import type { NodeHistoryProfile } from '../nodeHistoryRepository'
import type {
  NodeTestHistoryEntry,
  NodeTestHistoryIndex,
} from '../nodeTestHistorySchemas'
import type { NodeHistoryMomentInput } from '../replayDebuggerSlot'
import {
  type ExtensionReplayPresentation,
  extensionNativeKey,
} from '../utils/adaptExtensionReplay'
import { awaitDocumentSettled } from '../utils/awaitDocumentSettled'
import { describeExtensionThread } from '../utils/describeExtensionReplay'
import { describeNodeRecordedSource } from '../utils/describeNodeRecordedSource'
import { isNodeSourceSlotPath } from '../utils/isNodeSourceSlotPath'
import { nextNodeHistoryStepId } from '../utils/nextNodeHistoryStepId'
import { nodeSourceSlotPath } from '../utils/nodeSourceSlotPath'
import { nodeStopSourceMatches } from '../utils/nodeStopSourceMatches'
import { normalizeNativeSourceText } from '../utils/normalizeNativeSourceText'
import type { ExtensionShownFrame } from '../utils/projectExtensionReplayViews'
import { sanitizeCause } from '../utils/sanitizeCause'
import { sanitizedStack } from '../utils/sanitizedStack'
import type { SlotDeadline } from '../utils/slotDeadline'

import type { NodeReplayMomentsHost } from './nodeReplayMomentsHost'
import { plainMarkdownText } from './support'

/** A saved test stop, the only journal entry with captured source and a debugger snapshot. */
export type NodeTestHistoryStop = Extract<
  NodeTestHistoryEntry,
  { type: 'stop' }
>

/** How {@link StudyWorkspace}'s return to a test replay's committed moment ended: the slot shows that moment again, a newer selection took over, or the slot could not show it (its row says why). */
export type NodeMomentReturn = 'returned' | 'superseded' | 'not-shown'

/** A test replay's moment a selection may go to, with what the native surfaces keep ({@link NodeReplayMoments.admitNodeMoment}). */
export type AdmittedNodeMoment = Pick<
  ReturnType<NodeReplayMoments['stopOfNodeMoment']>,
  'extension' | 'verifiedStop'
> & {
  /** The event and its place in the history. */
  readonly position: number
  readonly entry: NodeTestHistoryEntry
  /** The native surfaces already show what this moment shows. */
  readonly keepsNative: boolean
  /** The learner stopped the debugger, and the selection leaves it so (Retry). */
  readonly keepsDebuggerStopped: boolean
}

/** What the native surfaces present for an Extension replay's moment; see {@link NodeReplayMoments.extensionMomentOf}. */
export type ExtensionMomentPresentation = {
  moment: ExtensionReplayPresentation['model']['moments'][number]
  stop: ExtensionReplayPresentation['model']['moments'][number]['stop']
  verifiedStop: NodeTestHistoryStop | undefined
  thread: string | undefined
  /** The thread label and the partial-stop shape the debugger presents the moment with. */
  momentInput: Pick<NodeHistoryMomentInput, 'extensionThread' | 'partialStop'>
  /** Equal for two moments whose native presentation is the same. */
  nativeKey: string
}

/** What the debugger is given of a stop whose values wait for the learner's guess: a thread that says so, with no stack and no values. */
const VALUES_HELD_FOR_GUESS: {
  verifiedStop: undefined
  extension: Pick<ExtensionMomentPresentation, 'momentInput'>
} = {
  verifiedStop: undefined,
  extension: {
    momentInput: {
      partialStop: {
        snapshot: undefined,
        thread: REPLAY_VALUES_HELD_LABEL,
        isHeld: true,
      },
    },
  },
}

/** How one selection of a test replay's moment behaves; see {@link StudyWorkspace.selectNodeHistoryEvent}. */
export type NodeHistorySelectionOptions = {
  requireDebugger?: boolean
  publish?: boolean
  alignPlayback?: boolean
  stepChoice?: { stepId: LearningStepId | undefined }
  /** Says whether the caller still wants this selection (Play's and a seek's step ask the playback controller, whose newer seek abandons the step); a presentation that ends when it says no commits nothing. */
  isCurrent?: () => boolean
  /** The open's landing selection: a debugger that cannot start goes to the replay-debugger row and the moment still commits. */
  keepOpenWithoutDebugger?: boolean
  /** Retry: a debugger the learner stopped is neither refused nor restarted; the moment commits beside it with no stop in the debugger. */
  keepStoppedDebugger?: boolean
  /** The open's landing selection and a Retry, which shows a moment again: the learner went nowhere, so their stored place stays as it is. */
  keepSavedPlace?: boolean
}

/** One replay's reader position writes: the latest position still to write and the write loop in flight ({@link NodeReplayMoments.nodeHistoryPositionWrites}). */
type NodeHistoryPositionWriter = {
  latest?: {
    history: NodeTestHistoryIndex
    sequence: number
    profile?: NodeHistoryProfile
  }
  running?: Promise<void>
}

/**
 * Finds what a moment of a test, server, program or extension replay shows, opens its recorded source in the replay's source slot, and saves the learner's place in the replay.
 *
 * {@link StudyWorkspace.selectNodeHistoryEvent} asks it while it moves a replay. Which moment is selected stays the workspace's.
 *
 * @example
 * private readonly nodeReplayMoments = new NodeReplayMoments(createNodeReplayMomentsHost(this))
 */
export class NodeReplayMoments {
  constructor(private readonly host: NodeReplayMomentsHost) {}

  /** The wait after a selection left a stop (D29, F385, F387): the slot keeps the earlier stop's bytes until it ends, so the Call Stack that still draws that stop never sits beside another moment's bytes. Started by {@link StudyWorkspace.leaveNodeHistoryMoment}, awaited by {@link StudyWorkspace.selectNodeHistoryEvent} and {@link StudyWorkspace.returnToCommittedNodeMoment}. */
  nodeLeaveSettle?: { done: Promise<void>; cancel: () => void }
  /** The reader position writes of the test replays being committed: the latest position still to write and the write in flight, per profile and study ({@link queueNodeHistoryPositionWrite}). */
  readonly nodeHistoryPositionWrites = new Map<
    string,
    NodeHistoryPositionWriter
  >()
  /** The recorded-source slot documents that already have their language ({@link openNodeSourceSlotDocument}): each gets it once, so what the learner picks for the tab afterwards stays. The editor keeps one object per open document, also when its language changes. */
  private readonly nodeSourceSlotDocumentsWithLanguage =
    new WeakSet<vscode.TextDocument>()

  /**
   * Finds the moment a selection names and refuses it before any effect; the first step of {@link StudyWorkspace.selectNodeHistoryEvent}.
   * @param history - The selected test replay.
   * @param sequence - The event to select.
   * @param options - The selection's options ({@link StudyWorkspace.selectNodeHistoryEvent}).
   * @returns The event with its position, its stop and what the native surfaces keep.
   * @throws When the event is gone, a stop cannot be inspected, or the learner stopped the debugger and did not ask for this stop.
   * @example const moment = this.admitNodeMoment(history, 24, { requireDebugger: true })
   */
  admitNodeMoment(
    history: NodeTestHistoryIndex,
    sequence: number,
    {
      keepStoppedDebugger = false,
      publish = true,
      requireDebugger = false,
    }: NodeHistorySelectionOptions,
  ): AdmittedNodeMoment {
    const position = this.host.nodeHistoryEventPosition(history, sequence)
    const entry = position === undefined ? undefined : history.entries[position]
    if (!entry || position === undefined)
      throw new Error('The requested event of this test replay is unavailable.')
    const { extension, verifiedStop, isStopMoment, hasDebuggerStop } =
      this.stopOfNodeMoment(history, entry)
    if (isStopMoment && !verifiedStop && requireDebugger)
      throw new Error(
        'The selected stop of this test replay has no matching verified captured source for native debugging.',
      )
    // Only an explicit learner selection restarts a debugger the learner stopped; seek and Play report why they stopped.
    const needsStoppedDebugger =
      hasDebuggerStop && this.host.replayDebuggers.current?.available === false
    const keepsNative = this.keepsNativeMoment(extension, requireDebugger)
    if (
      !keepsNative &&
      needsStoppedDebugger &&
      !publish &&
      !keepStoppedDebugger
    )
      throw new Error(
        'The replay debugger was stopped. Select this stop or use Inspect in native debugger to restart it.',
      )
    return {
      position,
      entry,
      extension,
      verifiedStop,
      keepsNative,
      keepsDebuggerStopped: needsStoppedDebugger && keepStoppedDebugger,
    }
  }

  /**
   * Presents an admitted moment in the native debugger at the slot; the debugger step of {@link StudyWorkspace.selectNodeHistoryEvent}.
   * @param history - The selected test replay.
   * @param moment - The admitted moment.
   * @param slot - The slot that shows its source.
   * @param request - The selection's request token.
   * @param options - The selection's options.
   * @returns `false` when the caller withdrew or a newer selection owns the surfaces, so nothing commits.
   * @throws The debugger's failure, in the replay's words, once the surfaces went back to the committed moment.
   * @example if (!(await this.presentAdmittedMoment(history, moment, slot, request, options))) return
   */
  async presentAdmittedMoment(
    history: NodeTestHistoryIndex,
    moment: AdmittedNodeMoment,
    slot: vscode.Uri,
    request: number,
    {
      isCurrent,
      keepOpenWithoutDebugger = false,
      requireDebugger = false,
    }: NodeHistorySelectionOptions,
  ): Promise<boolean> {
    const { extension, verifiedStop } = this.isHeldForGuess(
      history,
      moment,
      requireDebugger,
    )
      ? VALUES_HELD_FOR_GUESS
      : moment
    try {
      const isPresented = await this.host.presentNodeHistoryDebuggerOrKeepOpen(
        verifiedStop,
        slot,
        request,
        keepOpenWithoutDebugger,
        isCurrent,
        extension,
      )
      if (!isPresented) this.restoreWithdrawnNodeHistoryMoment(history, request)
      return isPresented
    } catch (error) {
      // A newer selection owns the surfaces and the status line: a superseded move reports no refusal (DS-F).
      if (request !== this.host.selectedNodeHistoryRequest) return false
      // The Study position stays on the moment committed before, so the slot and the debugger go back to it: no surface shows the moment whose presentation failed (F199).
      // A failed return is told on the slot's row, and the presentation's own failure still reaches the caller (F368), with the open path's recovery clause (DS-G).
      const returned = await this.host
        .returnToCommittedNodeMoment(history, request)
        .catch((returnError: unknown): NodeMomentReturn => {
          this.host.report('history-source', returnError)
          return 'not-shown'
        })
      // A newer selection took over during the return and owns the status line (DS-F).
      if (returned === 'superseded') return false
      throw new Error(
        this.describeNodeHistoryMoveFailure(error, returned === 'returned'),
      )
    }
  }

  /**
   * Says whether the debugger is left without the values of a moment because its replay asks for a guess first ({@link HeldExplanation.holdsValuesAt}); asked for every presented moment by {@link presentAdmittedMoment}.
   * @param history - The selected replay.
   * @param moment - The moment to present.
   * @param requireDebugger - Whether the learner asked for this stop in the debugger (Inspect), which shows its values whatever the replay asks.
   * @returns `false` for a moment without a stop, which has no value to hold.
   * @example this.isHeldForGuess(history, moment, false) // => true for a place the learner left behind the answer, until they guessed
   */
  private isHeldForGuess(
    history: NodeTestHistoryIndex,
    { entry, extension, verifiedStop }: AdmittedNodeMoment,
    requireDebugger: boolean,
  ): boolean {
    const { heldExplanation, selectedNodeHistoryFigures } = this.host
    if (requireDebugger) heldExplanation.endHold()
    const isHeld = heldExplanation.holdsValuesAt(
      history.header.studyId,
      entry.sequence,
      selectedNodeHistoryFigures,
    )
    return isHeld && Boolean(verifiedStop ?? extension?.stop)
  }

  /**
   * Finds the stop a selected event presents natively: an Extension replay's moment keeps the stop it lies in (a frame or a close event inside it shows that stop), any other replay's stop is the event itself when its source verifies.
   * @param history - The selected replay's test-shaped history.
   * @param entry - The selected event.
   * @returns The Extension moment when the replay is one, the stop whose source verifies, and whether the moment lies in a stop at all.
   * @example this.stopOfNodeMoment(history, entry).isStopMoment // => true for a stop of a test replay
   */
  stopOfNodeMoment(
    history: NodeTestHistoryIndex,
    entry: NodeTestHistoryIndex['entries'][number],
  ): {
    extension: ExtensionMomentPresentation | undefined
    verifiedStop: NodeTestHistoryStop | undefined
    isStopMoment: boolean
    /** Whether presenting this moment would restart a debugger the learner stopped: a verified stop, or an Extension replay's partial stop (source or capture missing). */
    hasDebuggerStop: boolean
  } {
    const extension = this.extensionMomentOf(history, entry.sequence)
    if (extension)
      return {
        extension,
        verifiedStop: extension.verifiedStop,
        isStopMoment: extension.stop !== undefined,
        hasDebuggerStop: extension.stop !== undefined,
      }
    const verifiedStop =
      entry.type === 'stop' && nodeStopSourceMatches(entry) ? entry : undefined
    return {
      extension,
      verifiedStop,
      isStopMoment: entry.type === 'stop',
      hasDebuggerStop: verifiedStop !== undefined,
    }
  }

  /**
   * Says whether a moment leaves the native surfaces as they are: an Extension moment whose stop and its availability are the committed moment's repaints nothing, and only its Application frame changes.
   * @param extension - The moment's Extension presentation, absent for the other replays.
   * @param requireDebugger - Whether the selection is an explicit Inspect, which always presents.
   * @returns `true` when the debugger and the source slot already show this moment.
   * @example this.keepsNativeMoment(extension, false) // => true for a frame event inside the shown stop
   */
  private keepsNativeMoment(
    extension: ExtensionMomentPresentation | undefined,
    requireDebugger: boolean,
  ): boolean {
    return Boolean(
      extension &&
      !requireDebugger &&
      extension.nativeKey === this.host.extensionNativeShown &&
      this.host.nodeSurfacesSequence !== undefined &&
      this.host.nodeSourceSlot,
    )
  }

  /**
   * Chooses the step shown with a selected event. A chosen step stays only with its own moment; inside one Extension stop interval the moment is the stop's, so the step also stays while the playhead moves over frames and inner closes without a step of its own.
   * @param history - The selected replay's test-shaped history.
   * @param sequence - The event being selected.
   * @param stepChoice - The step the selection names; `{ stepId: undefined }` for an event's own control.
   * @returns The step id to commit, or `undefined` for the event's first step.
   * @example this.nextStepIdAtMoment(history, 3, { stepId: undefined }) // => 'second' for a frame inside the stop whose 'second' step is chosen
   */
  nextStepIdAtMoment(
    history: NodeTestHistoryIndex,
    sequence: number,
    stepChoice: { stepId: LearningStepId | undefined } | undefined,
  ): string | undefined {
    const stopOf = (at: number): number | undefined =>
      this.host.extensionStopEntryAt(history, at)?.sequence
    const current = this.host.selectedNodeHistorySequence
    const currentMoment =
      current === undefined ? undefined : (stopOf(current) ?? current)
    const isInsideShownStop =
      stopOf(sequence) !== undefined && stopOf(sequence) === currentMoment
    return nextNodeHistoryStepId(
      stepChoice?.stepId === undefined && isInsideShownStop
        ? undefined
        : stepChoice,
      { sequence: currentMoment, stepId: this.host.selectedNodeHistoryStepId },
      stopOf(sequence) ?? sequence,
    )
  }

  /**
   * Gives an Extension replay's moment at an event with what the native surfaces present for it: the selected stop's test-shaped entry, whether its source verifies, the debugger thread label and the key that says when the native presentation changes. Called by {@link StudyWorkspace.selectNodeHistoryEvent} and {@link StudyWorkspace.returnToCommittedNodeMoment}.
   * @param history - The selected replay's test-shaped history.
   * @param sequence - The event.
   * @returns The moment's presentation; `undefined` when the selected replay is not an Extension replay or the history lacks the event.
   * @example this.extensionMomentOf(history, 5)?.thread // => 'Recorded page stop 1 · popup.js:2'
   */
  private extensionMomentOf(
    history: NodeTestHistoryIndex,
    sequence: number,
  ): ExtensionMomentPresentation | undefined {
    const replay = this.host.selectedExtensionReplay
    if (replay?.history !== history) return undefined
    const position = this.host.nodeHistoryEventPosition(history, sequence)
    const moment =
      position === undefined ? undefined : replay.model.moments[position]
    if (!moment) return undefined
    const stopEntry = moment.stop && replay.stopEntries.get(moment.stop.pauseId)
    const verifiedStop =
      stopEntry && nodeStopSourceMatches(stopEntry) ? stopEntry : undefined
    const thread = moment.stop
      ? describeExtensionThread(moment.stop)
      : undefined
    return {
      moment,
      stop: moment.stop,
      verifiedStop,
      thread,
      momentInput:
        moment.stop && thread
          ? {
              extensionThread: thread,
              ...(verifiedStop
                ? {}
                : {
                    partialStop: {
                      snapshot: moment.stop.hasSnapshot
                        ? moment.stop.capture?.debuggerSnapshot
                        : undefined,
                      thread,
                    },
                  }),
            }
          : {},
      nativeKey: extensionNativeKey(moment),
    }
  }

  /**
   * Loads the frame an Extension replay's moment shows, lazily by hash through the replay's bounded cache. A blob that is missing or damaged shows no frame for this moment only; it never rejects.
   * @param sequence - The event the frame is for.
   * @param moment - The moment, which says which frame to load.
   * @returns The frame's address, or none for a moment with no frame or a frame that cannot be shown.
   * @example await this.loadExtensionMomentFrame(5, moment) // => { sequence: 5, src: 'data:image/png;base64,…' }
   */
  async loadExtensionMomentFrame(
    sequence: number,
    moment: ExtensionReplayPresentation['model']['moments'][number],
  ): Promise<ExtensionShownFrame> {
    const frame = moment.frame
    if (frame.state === 'none' || !this.host.extensionFrames)
      return { sequence }
    const loaded = await this.host.extensionFrames.load(frame.frame)
    return loaded.ok
      ? { sequence, src: `data:image/png;base64,${loaded.base64}` }
      : { sequence, damaged: loaded.code }
  }

  /**
   * Writes a test replay's reader position in the background, keeping only the latest position of each replay while a write runs, so Play and seeks never wait for the disk and a burst of moves costs one write at a time (F174, F197); called by {@link StudyWorkspace.commitNodeMoment} after it commits.
   * A failed write goes to the `history-position` row; the next position is written again.
   * @param history - The selected test replay.
   * @param sequence - The committed moment.
   * @param keepSavedPlace - `true` for a moment nobody asked for ({@link NodeHistorySelectionOptions}): what is stored is the place the learner went to, so nothing is written.
   * @example this.queueNodeHistoryPositionWrite(history, 4)
   */
  queueNodeHistoryPositionWrite(
    history: NodeTestHistoryIndex,
    sequence: number,
    keepSavedPlace = false,
  ): void {
    if (keepSavedPlace) return
    const studyId = history.header.studyId
    const profile = this.host.selectedNodeHistoryProfile()
    const key = this.host.studyFilesKey(studyId, profile)
    const writer: NodeHistoryPositionWriter =
      this.nodeHistoryPositionWrites.get(key) ?? {}
    this.nodeHistoryPositionWrites.set(key, writer)
    writer.latest = { history, sequence, profile }
    if (writer.running) return
    this.runNodeHistoryPositionWrites(key, studyId, writer)
  }

  /** Reports a reader-position write error only when the workspace is still open on the same selected profile and replay. */
  reportNodeHistoryPositionError(
    studyId: StudyId,
    profile: NodeHistoryProfile | undefined,
    error: unknown,
  ): void {
    const matches = profile
      ? this.host.isSelectedNodeHistory(profile, studyId)
      : this.host.selectedNodeHistory?.header.studyId === studyId
    if (!this.host.closing && matches)
      this.host.report('history-position', error)
  }

  /** Flushes queued reader-position writes for one replay until none remain. */
  async flushNodeHistoryPositionWrites(
    studyId: StudyId,
    writer: NodeHistoryPositionWriter,
  ): Promise<void> {
    while (writer.latest) {
      const next = writer.latest
      writer.latest = undefined
      // A reader that closed meanwhile has no store to write to and nobody to tell.
      const store =
        this.host.nodeHistoryStore &&
        this.host.nodeHistoryStoreOf(studyId, next.profile)
      if (!store) {
        // A history whose folder vanished while the reader is open has no store to write to; a closed or already-retired replay has nobody to tell.
        if (this.host.nodeHistoryStore)
          this.host.reportNodeHistoryPositionError(
            studyId,
            next.profile,
            new Error('No Node history has this study id.'),
          )
        break
      }
      try {
        await store.saveReaderPosition(studyId, next.sequence, next.history)
      } catch (error) {
        this.host.reportNodeHistoryPositionError(studyId, next.profile, error)
      }
    }
  }

  /**
   * Starts the write loop of one replay's reader positions: it writes the latest queued position until none is left; called by {@link queueNodeHistoryPositionWrite} and, once, by its own end.
   * A position queued in the instant between the loop's last check and the end of its run (the run is cleared one microtask later) sees a running writer and returns, so the end of the run starts the loop again when a position is waiting (F366).
   * @param key - Profile-scoped queue key in {@link nodeHistoryPositionWrites}.
   * @param studyId - The replay's study id.
   * @param writer - The replay's entry of {@link nodeHistoryPositionWrites}.
   * @example this.runNodeHistoryPositionWrites(key, studyId, writer)
   */
  private runNodeHistoryPositionWrites(
    key: string,
    studyId: StudyId,
    writer: NodeHistoryPositionWriter,
  ): void {
    writer.running = this.host
      .flushNodeHistoryPositionWrites(studyId, writer)
      .finally(() => {
        writer.running = undefined
        if (writer.latest)
          this.runNodeHistoryPositionWrites(key, studyId, writer)
        else this.nodeHistoryPositionWrites.delete(key)
      })
  }

  /**
   * Shows the committed moment again on the recorded-source slot and the replay debugger after its caller withdrew a selection that had already shown another moment there, so no surface keeps the withdrawn moment beside the Study position (F351); called by {@link StudyWorkspace.selectNodeHistoryEvent} when it commits nothing.
   * It waits one turn of the event loop and acts only if no newer selection took the request token meanwhile: a seek that withdrew a Play step selects its own moment at once and then owns the surfaces, and a close or a browser recording retires the replay.
   * @param history - The selected test replay.
   * @param request - The withdrawn selection's request token.
   * @example this.restoreWithdrawnNodeHistoryMoment(history, request)
   */
  restoreWithdrawnNodeHistoryMoment(
    history: NodeTestHistoryIndex,
    request: number,
  ): void {
    setTimeout(() => {
      // A newer selection, a close or another replay owns the surfaces now.
      if (
        request !== this.host.selectedNodeHistoryRequest ||
        this.host.closing ||
        this.host.selectedNodeHistory !== history
      )
        return
      void this.host
        .returnToCommittedNodeMoment(history, request, true)
        .catch((error: unknown) => this.host.report('history-source', error))
    }, 0)
  }

  /**
   * Words the failure of a test replay move by its cause, adding that the last moment is still shown when the slot shows it again (DS-G), so the transport's status line names the way back with the summary hidden too; called by {@link presentAdmittedMoment} when the presentation of a move fails.
   * A replay debugger that did not start ({@link ReplayDebuggerStartError}) is worded as the open path words its own failure, with the restart clause; any other failure of the moment's presentation asks for the stop again (Cycle 0052 task 17). When the return to the last moment failed too, the line claims no shown moment, and the recorded-source row tells why (Cycle 0052 pt2, local CodeRabbit round 5).
   * @param error - The presentation's failure; its cause is sanitized as on the Study pane's lines.
   * @param lastMomentShown - Whether the slot shows the committed moment again ({@link StudyWorkspace.returnToCommittedNodeMoment} returned).
   * @returns The sentence the node-history control line shows.
   * @example
   * this.describeNodeHistoryMoveFailure(new ReplayDebuggerStartError(new Error('Workspace trust was declined.')), true) // => 'The replay debugger could not start: Workspace trust was declined. The last moment is still shown. Select this stop or use Inspect in native debugger to restart it.'
   * this.describeNodeHistoryMoveFailure(new Error('The presentation failed.'), false) // => 'The recorded moment could not be shown: The presentation failed. Select this stop again to retry.'
   */
  private describeNodeHistoryMoveFailure(
    error: unknown,
    lastMomentShown: boolean,
  ): string {
    const cause = sanitizeCause(error, this.host.privateRoots()).replace(
      /\.$/,
      '',
    )
    const shown = lastMomentShown ? ' The last moment is still shown.' : ''
    // Only the debugger's start keeps the restart clause; a running debugger, a closed one or another surface failing asks for the stop again.
    return error instanceof ReplayDebuggerStartError
      ? `The replay debugger could not start: ${cause}.${shown} Select this stop or use Inspect in native debugger to restart it.`
      : `The recorded moment could not be shown: ${cause}.${shown} Select this stop again to retry.`
  }

  /**
   * Starts the wait that keeps the slot's earlier bytes in place while the native views redraw the stop that was left, unless one runs; called by {@link StudyWorkspace.leaveNodeHistoryMoment} when the slot showed a stop.
   * The wait is {@link NODE_HISTORY_LEAVE_SETTLE_MS}; {@link StudyWorkspace.retireNodeSourceSlot} ends it early.
   * @example this.startNodeLeaveSettle()
   */
  startNodeLeaveSettle(): void {
    if (this.nodeLeaveSettle) return
    let cancelTimer = (): void => {}
    let finish = (): void => {}
    const done = new Promise<void>((resolve) => {
      finish = (): void => {
        this.nodeLeaveSettle = undefined
        resolve()
      }
      cancelTimer = this.host.slotTimers.set(
        finish,
        NODE_HISTORY_LEAVE_SETTLE_MS,
      )
    })
    this.nodeLeaveSettle = {
      done,
      cancel: (): void => {
        cancelTimer()
        finish()
      },
    }
  }

  /**
   * Shows a replay that stands before its first event: the recorded-source slot opens with the line that nothing is recorded there, so the source keeps its column beside the application, no stop is selected, and Run and Debug says the same as at every moment without a stop.
   * Called by {@link ReplayOpening.openNodeHistory} for a replay whose first event already holds the answer to a question of its explanation.
   * @param history - The history that opens.
   * @example await this.showNodeHistoryStart(history)
   */
  async showNodeHistoryStart(history: NodeTestHistoryIndex): Promise<void> {
    const request = this.host.selectedNodeHistoryRequest
    const slot = await this.host.showNodeSourceSlot(history, undefined, request)
    this.decorateNodeSourceSlot(true)
    // A slot that failed to open has said so itself, and one that a newer selection took over is that selection's.
    if (!slot || slot === 'failed') return
    await this.host.presentNodeHistoryDebuggerOrKeepOpen(
      undefined,
      slot,
      request,
      true,
    )
  }

  /**
   * Brings the recorded-source slot's tab to the front of its group with the keyboard in it, the stop's line as the slot already shows it; called by the Study pane's Focus source action ({@link StudyWorkspace.receive}) while a test replay is selected.
   * Nothing is shown when the replay has no slot yet (it is still opening or was retired); the slot's own selection draws its line and label, and this only fronts the tab that already holds them.
   * It waits as a selection's show does (F392): for the leave settle of a stop that was left ({@link NODE_HISTORY_LEAVE_SETTLE_MS}), so the tab fronted is not the left stop's bytes beside the native views; and for the close of its own address ({@link StudyWorkspace.nodeSourceSlotCloses}, F196), so that close never closes the tab it shows. The slot is read again after each wait: a slot retired meanwhile (the reader closed, the replay left) shows nothing, and a tab shown after the slot was retired or renamed is closed when no newer slot owns its address ({@link settleLateSlotShow} does the same for a selection's show).
   * @param takesKeyboard - `true` (Focus source) gives the keyboard to the slot's tab; `false` (a Restore) fronts the tab and leaves the keyboard where it is (F418).
   * @returns Once the editor showed the slot tab, or at once when no slot exists or it ended meanwhile.
   * @example await this.focusNodeSourceSlot() // the Captured-data.ts tab in front of the Welcome tab, with the keyboard
   */
  async focusNodeSourceSlot(takesKeyboard = true): Promise<void> {
    if (!this.host.nodeSourceSlot) return
    const retirementsAtStart = this.host.nodeSourceSlotRetirements
    // The slot of a stop that was left keeps its earlier bytes for the leave settle; the selection that left it shows the next moment's slot right after, which is the one to front.
    await this.nodeLeaveSettle?.done
    const slot = this.host.nodeSourceSlot
    if (!slot || this.host.nodeSourceSlotRetirements !== retirementsAtStart)
      return
    const address = slot.uri.toString()
    // The slot named by this call is still the reader's slot, and no retirement happened since the call began.
    const isCurrent = (): boolean =>
      this.host.nodeSourceSlotRetirements === retirementsAtStart &&
      this.host.nodeSourceSlot?.uri.toString() === address
    // A close of this address that an earlier selection issued must end first, or it would close the tab shown below (F196).
    await this.host.nodeSourceSlotCloses.get(address)?.catch(() => undefined)
    if (!isCurrent()) return
    // The group that holds the slot's tab now; a slot closed by hand opens again where its column rule puts it.
    const holder = vscode.window.tabGroups.all.find((group) =>
      group.tabs.some(
        (tab) =>
          tab.input instanceof vscode.TabInputText &&
          tab.input.uri.toString() === address,
      ),
    )
    const document = await this.openNodeSourceSlotDocument(
      slot.uri,
      this.host.recordedSourceLanguage(),
    )
    if (!isCurrent()) return
    await this.host.showTextDocumentNoted(document, {
      viewColumn:
        holder?.viewColumn ?? this.nodeSourceSlotColumn(slot.uri, undefined),
      preserveFocus: !takesKeyboard,
      preview: false,
    })
    if (isCurrent()) {
      this.decorateNodeSourceSlot()
      return
    }
    // The slot ended or was renamed while the editor showed its tab: the tab belongs to no moment, so it is closed unless a newer slot shows the same address.
    if (this.host.nodeSourceSlot?.uri.toString() !== address)
      void this.closeNodeSourceSlotTabs(undefined, slot.uri).catch(
        () => undefined,
      )
  }

  /**
   * Tells the editor that the recorded-source slot serves new bytes; called by {@link StudyWorkspace.openNodeSourceSlotWithinDeadline} once the slot holds a moment's text.
   * The placeholder goes in at the slot's first line: an editor that kept a stop's scroll draws that source's sticky-scroll header over the placeholder until it recomputes it, which N52 saw in Cursor for 11 frames (Cycle 0052 task 1). A stop's own line is revealed at its commit.
   * @param uri - The slot's address.
   * @param verifiedStop - The stop whose bytes the slot serves, or `undefined` for the placeholder.
   * @example this.announceNodeSourceSlotText(uri, undefined) // the slot's editors at line 1, then the provider event
   */
  announceNodeSourceSlotText(
    uri: vscode.Uri,
    verifiedStop: NodeTestHistoryStop | undefined,
  ): void {
    const address = uri.toString()
    if (!verifiedStop)
      for (const editor of vscode.window.visibleTextEditors)
        if (editor.document.uri.toString() === address)
          editor.revealRange(
            new vscode.Range(0, 0, 0, 0),
            vscode.TextEditorRevealType.AtTop,
          )
    this.host.sourceChanges.fire(uri)
  }

  /**
   * Says whether the recorded-source slot already holds a moment's bytes in an open tab, so showing the moment needs no provider event, open or show (F174); called by {@link StudyWorkspace.openNodeSourceSlotWithinDeadline}.
   * @param uri - The address the moment's slot has.
   * @param text - The bytes the moment's slot must show.
   * @returns `true` when the slot's open tab last showed these bytes at this address in full ({@link StudyWorkspace.nodeSourceSlotHeld}) and no close of it is running.
   * @example this.nodeSourceSlotShows(uri, NODE_RECORDED_SOURCE_TEXT.placeholder) // => true at the second of two outputs in a row
   */
  nodeSourceSlotShows(uri: vscode.Uri, text: string): boolean {
    const address = uri.toString()
    return (
      this.host.nodeSourceSlotHeld?.address === address &&
      this.host.nodeSourceSlotHeld.text === text &&
      !this.host.nodeSourceSlotCloses.has(address) &&
      vscode.window.tabGroups.all.some((group) =>
        group.tabs.some(
          (tab) =>
            tab.input instanceof vscode.TabInputText &&
            tab.input.uri.toString() === address,
        ),
      )
    )
  }

  /**
   * Closes the slot tabs the shown slot replaces, under the show's deadline; called by {@link StudyWorkspace.showNodeSourceSlot} once the slot shows its bytes.
   * @param uri - The slot that stays.
   * @param deadline - The show's deadline; a close that passes it is a failure to close, not to show.
   * @returns The failure when an earlier tab stays open, else `undefined`.
   * @example const failure = await this.closeEarlierNodeSourceSlots(uri, deadline)
   */
  async closeEarlierNodeSourceSlots(
    uri: vscode.Uri,
    deadline: SlotDeadline,
  ): Promise<{ cause: unknown } | undefined> {
    try {
      // Every other slot tab gives way: the earlier file's at a rename, and one a rename left when a newer selection overtook it or its slot could not open.
      await deadline.within(
        this.closeNodeSourceSlotTabs(uri),
        'the earlier recorded-source tab to close',
      )
      // The browser replay this test replay took over leaves its own captured-source tabs once, now that the slot's tab is there (F466).
      await deadline.within(
        this.host.closeRetiredBrowserReplaySourceTabs(),
        'the retired browser replay’s source tab to close',
      )
      return undefined
    } catch (error) {
      return { cause: error }
    }
  }

  /**
   * Opens and shows the slot's document and waits until it holds the moment's bytes; run by {@link StudyWorkspace.showNodeSourceSlot} under its deadline, so a stalled call is abandoned there but still ends here, where {@link settleLateSlotShow} cleans up after it.
   * @param uri - The slot's address.
   * @param earlierUri - The address of the slot it replaces at a rename, if any.
   * @param text - The bytes the slot must show.
   * @param request - The selection's request token.
   * @param deadline - The show's deadline; its signal ends the wait for the bytes.
   * @returns `'shown'` once the document holds the bytes; `'overtaken'` when a newer selection took over before the document was shown or held its bytes.
   * @throws When the document cannot be opened or shown, or the deadline passed before it held the bytes.
   * @example await this.openNodeSourceSlot(uri, earlierUri, text, request, deadline) // => 'shown'
   */
  async openNodeSourceSlot(
    uri: vscode.Uri,
    earlierUri: vscode.Uri | undefined,
    text: string,
    request: number,
    deadline: SlotDeadline,
  ): Promise<'shown' | 'overtaken'> {
    // Read before the first wait, after which another replay may be the one shown.
    const language = this.host.recordedSourceLanguage()
    // A close of this address that an older selection issued must end first, or it would close the tab shown below (F196).
    await this.host.nodeSourceSlotCloses
      .get(uri.toString())
      ?.catch(() => undefined)
    const document = await this.openNodeSourceSlotDocument(uri, language)
    if (request !== this.host.selectedNodeHistoryRequest) return 'overtaken'
    // A renamed slot opens where the earlier one is, before that tab closes: a group the slot alone filled is never emptied, which `workbench.editor.closeEmptyGroups` would remove.
    await this.host.showTextDocumentNoted(document, {
      viewColumn: this.nodeSourceSlotColumn(uri, earlierUri),
      preserveFocus: true,
      preview: false,
    })
    if (request !== this.host.selectedNodeHistoryRequest) return 'overtaken'
    await this.awaitNodeSourceSlotText(document, text, request, deadline.signal)
    return request === this.host.selectedNodeHistoryRequest
      ? 'shown'
      : 'overtaken'
  }

  /**
   * Opens a recorded-source slot's document and gives it the replay's language where the editor found none, so an executed Bash file without an extension has its colors in the replay as it had live; called by {@link openNodeSourceSlot} and {@link focusNodeSourceSlot} before they show the tab.
   * The editor chooses a language once, from the name and the first line the document has when it is created: a file with neither an extension nor a `#!` line, or any script whose slot first held the placeholder, stays Plain Text without this.
   * @param uri - The slot's address.
   * @param language - The language of the replay's recorded source ({@link StudyWorkspace.recordedSourceLanguage}), or `undefined` to leave the editor's choice.
   * @returns The document, also when the editor does not know the language (its Shell Script extension is disabled): the source then shows without colors.
   * @throws When the editor cannot open the document.
   * @example await this.openNodeSourceSlotDocument(uri, 'shellscript') // the Captured-sections tab as Shell Script
   */
  private async openNodeSourceSlotDocument(
    uri: vscode.Uri,
    language: 'shellscript' | undefined,
  ): Promise<vscode.TextDocument> {
    const document = await vscode.workspace.openTextDocument(uri)
    if (!language || this.nodeSourceSlotDocumentsWithLanguage.has(document))
      return document
    this.nodeSourceSlotDocumentsWithLanguage.add(document)
    // A language the editor chose itself stays.
    if (document.languageId === 'plaintext')
      await vscode.languages
        .setTextDocumentLanguage(document, language)
        .then(undefined, () => undefined)
    return document
  }

  /**
   * Cleans up after a slot show that ended after the selection stopped waiting for it: its deadline passed, or a newer selection took over while it was in the editor. The tab it opened is closed when no one will show it: always for the selection that is still current (its moment is failed), and for an overtaken one only once a newer selection has finished its own show, so the newer selection's column choice and sweep come first (F189, F198). A slot retired since the show began (the reader closed, the replay left) has no moment to keep it, so the tab is closed unless a newer replay's slot shows it (F364).
   * @param shown - The show that may still be running.
   * @param uri - The slot address the show opens.
   * @param request - The show's selection request token.
   * @param retirementsAtStart - {@link StudyWorkspace.nodeSourceSlotRetirements} when the show began; a slot retired since has no moment left to show the tab.
   * @example this.settleLateSlotShow(shown, uri, request, retirementsAtStart)
   */
  settleLateSlotShow(
    shown: Promise<unknown>,
    uri: vscode.Uri,
    request: number,
    retirementsAtStart: number,
  ): void {
    const closeTab = (): void => {
      const isCurrentRequest = request === this.host.selectedNodeHistoryRequest
      const newerShowDone = this.host.nodeSourceSlotShownRequest > request
      const isShownByNewer =
        this.host.nodeSourceSlot?.uri.toString() === uri.toString()
      const isRetired = this.host.nodeSourceSlotRetirements > retirementsAtStart
      if (isCurrentRequest || ((newerShowDone || isRetired) && !isShownByNewer))
        void this.closeNodeSourceSlotTabs(undefined, uri).catch(() => undefined)
    }
    void shown.then(closeTab, closeTab)
  }

  /**
   * Tells the learner that a test replay's recorded-source slot could not open (S2-1): the Study pane's `history-source` row names the stop and the sanitized cause and offers Retry, and Output › Codebook keeps one entry with the stack; called by {@link StudyWorkspace.showNodeSourceSlot}.
   * @param studyId - The test replay's study id.
   * @param verifiedStop - The stop the slot was to show, or `undefined` for the placeholder.
   * @param error - The failure.
   * @example this.reportNodeSourceSlotFailure(studyId, stop, error)
   */
  reportNodeSourceSlotFailure(
    studyId: StudyId,
    verifiedStop: NodeTestHistoryStop | undefined,
    error: unknown,
  ): void {
    const cause = this.logNodeSourceSlotFailure(
      'open:recorded-source',
      studyId,
      error,
    )
    this.host.report(
      'history-source',
      describeNodeRecordedSource({
        kind: 'open-failed',
        stop: verifiedStop ? verifiedStop.index + 1 : undefined,
        cause,
      }),
    )
  }

  /**
   * Writes one Output › Codebook entry for a failure of the recorded-source slot and gives back its sanitized cause for the Study row; called by {@link reportNodeSourceSlotFailure} and {@link reportNodeSourceSlotCloseFailure}.
   * @param surface - The entry's surface, `open:recorded-source` or `close:recorded-source`.
   * @param studyId - The test replay's study id.
   * @param error - The failure.
   * @returns The sanitized cause.
   * @example const cause = this.logNodeSourceSlotFailure('close:recorded-source', studyId, error)
   */
  private logNodeSourceSlotFailure(
    surface: 'open:recorded-source' | 'close:recorded-source',
    studyId: StudyId,
    error: unknown,
  ): string {
    const roots = this.host.privateRoots()
    const cause = sanitizeCause(error, roots)
    const stack = sanitizedStack(error, roots)
    this.host.diagnostics?.log({
      surface,
      studyId,
      // A script replay shows its source in the same slot, so the entry names the replay's own profile.
      profile: this.host.replayOpenDiagnosticIdentity(
        studyId,
        this.host.selectedNodeHistoryProfile(),
      ).profile,
      cause,
      ...(stack ? { stack } : {}),
    })
    return cause
  }

  /**
   * Tells the learner that the slot shows its moment but the editor kept the tab of the slot it replaced (F185): a `history-source` warning row and one Output › Codebook entry. The moment commits and Play goes on; the next selection's sweep tries the close again.
   * @param studyId - The test replay's study id.
   * @param error - The failure or the deadline's timeout.
   * @example this.reportNodeSourceSlotCloseFailure(studyId, new Error('The editor kept an earlier recorded source tab.'))
   */
  reportNodeSourceSlotCloseFailure(studyId: StudyId, error: unknown): void {
    const cause = this.logNodeSourceSlotFailure(
      'close:recorded-source',
      studyId,
      error,
    )
    this.host.report(
      'history-source',
      describeNodeRecordedSource({ kind: 'close-failed', cause }),
    )
  }

  /**
   * Waits until a test replay's recorded-source slot shows the bytes {@link StudyWorkspace.showNodeSourceSlot} gave it, so the debugger never points at a line of earlier text; ended by the show's deadline.
   * @param document - The slot's document.
   * @param text - The bytes the slot must show.
   * @param request - The selection's request token; a newer selection ends the wait.
   * @param signal - The show's deadline: aborting it ends the wait with the deadline's timeout.
   * @throws The deadline's timeout when the document does not show the bytes in time.
   * @example await this.awaitNodeSourceSlotText(document, stop.debuggerSnapshot.frames[0].source.text, request, deadline.signal)
   */
  private async awaitNodeSourceSlotText(
    document: vscode.TextDocument,
    text: string,
    request: number,
    signal: AbortSignal,
  ): Promise<void> {
    await awaitDocumentSettled(
      vscode.workspace.onDidChangeTextDocument,
      document.uri.toString(),
      () => {
        signal.throwIfAborted()
        return (
          request !== this.host.selectedNodeHistoryRequest ||
          normalizeNativeSourceText(document.getText()) ===
            normalizeNativeSourceText(text)
        )
      },
      'the recorded source of this moment',
      NODE_HISTORY_SLOT_DEADLINE_MS,
      { signal },
    )
  }

  /**
   * Says whether a selection is outdated: a newer selection took its request token, or its caller no longer wants it (a newer seek abandoned a Play step or a seek that was presenting); called by {@link StudyWorkspace.presentNodeHistoryDebuggerOrKeepOpen}.
   * @param request - The selection's request token.
   * @param isCurrent - The caller's answer, absent when the caller never abandons.
   * @returns `true` when the selection must commit nothing.
   * @example this.isNodeHistoryRequestOutdated(request, () => generation === this.generation)
   */
  isNodeHistoryRequestOutdated(
    request: number,
    isCurrent?: () => boolean,
  ): boolean {
    return (
      request !== this.host.selectedNodeHistoryRequest ||
      isCurrent?.() === false
    )
  }

  /**
   * Draws the recorded-source slot's stopped line and its label `Recorded: <path>:<line> · <t> s` at a verified stop, and clears both for the placeholder and the loading text (EN8 step 4); called by {@link StudyWorkspace.commitNodeMoment}, {@link StudyWorkspace.leaveNodeHistoryMoment} and when the slot's tab comes back into view.
   * The slot has no CodeLens: the editor redraws a provider's lens only after its own refresh delay (at least 250 ms in VS Code), so a lens would name the stop a move left beside the next moment; the decorations leave in the same host turn (Cycle 0052 task 1). The label's hover carries it whole where the editor group's right edge cuts it.
   * @param reveal - `true` only at a selection's commit: the stopped line scrolls into view, and a slot without a stop shows from its first line, so the placeholder is never out of view. A redraw because the tab came back keeps the learner's scroll.
   * @example this.decorateNodeSourceSlot(true)
   */
  decorateNodeSourceSlot(reveal = false): void {
    const slot = this.host.nodeSourceSlot
    if (!slot || !this.host.highlight || !this.host.sourceIdentity) return
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() !== slot.uri.toString()) continue
      const stop = slot.stop
      if (!stop) {
        editor.setDecorations(this.host.highlight, [])
        editor.setDecorations(this.host.sourceIdentity, [])
        // The placeholder and the loading text are short: an earlier stop's scroll must not leave them out of view (F204).
        if (reveal)
          editor.revealRange(
            new vscode.Range(0, 0, 0, 0),
            vscode.TextEditorRevealType.AtTop,
          )
        continue
      }
      const line = stop.frame.line - 1
      // The label stands after the line's text, not after its line ending: a CRLF source's carriage return is no column (F201).
      const lineEnd = new vscode.Position(
        line,
        slot.text.split(/\r?\n/)[line]?.length ?? 0,
      )
      const label = describeNodeRecordedSource({
        kind: 'label',
        path: stop.source.path,
        line: stop.frame.line,
        elapsedMs: stop.elapsedMs,
      })
      editor.setDecorations(this.host.highlight, [
        new vscode.Range(line, 0, line, 0),
      ])
      editor.setDecorations(this.host.sourceIdentity, [
        {
          range: new vscode.Range(lineEnd, lineEnd),
          hoverMessage: plainMarkdownText(
            `${label} · captured SHA-256 ${stop.source.hash}`,
          ),
          renderOptions: { after: { contentText: `  ${label}` } },
        },
      ])
      if (reveal)
        editor.revealRange(
          new vscode.Range(line, 0, line, 0),
          vscode.TextEditorRevealType.InCenterIfOutsideViewport,
        )
    }
  }

  /**
   * Names the recorded-source slot's document for a test replay: Codebook's source scheme, this workspace's key and {@link nodeSourceSlotPath}; called by {@link StudyWorkspace.showNodeSourceSlot}.
   * @param studyId - The test replay's study id.
   * @param sourcePath - The file the slot is named after.
   * @returns The slot's URI.
   * @example this.nodeSourceSlotUri(studyId, 'src/jobs/scheduler.ts') // => Uri codebook-source://<workspaceKey>/node-history-slot/<studyId>/<12 hex>/Captured-scheduler.ts
   */
  nodeSourceSlotUri(studyId: StudyId, sourcePath: string): vscode.Uri {
    return vscode.Uri.from({
      scheme: STUDY_SOURCE_SCHEME,
      authority: this.host.library!.workspaceKey,
      path: nodeSourceSlotPath(studyId, sourcePath),
    })
  }

  /**
   * Chooses the editor column the recorded-source slot shows in: the group that already shows it, else the group that shows the slot it replaces, else a group that shows another slot tab Codebook is about to close (a rename that failed or was overtaken left it), so closing that tab never empties a group the slot alone filled; else the source group, else the Study arrangement's source column; called by {@link StudyWorkspace.showNodeSourceSlot}.
   * @param uri - The slot's URI.
   * @param earlierUri - The URI of the slot it replaces at a rename, if any.
   * @returns The view column.
   * @example this.nodeSourceSlotColumn(slotUri, earlierSlotUri) // => 2
   */
  private nodeSourceSlotColumn(
    uri: vscode.Uri,
    earlierUri?: vscode.Uri,
  ): vscode.ViewColumn {
    const groupShowing = (shows: (shown: vscode.Uri) => boolean) =>
      vscode.window.tabGroups.all.find((group) =>
        group.tabs.some(
          (tab) =>
            tab.input instanceof vscode.TabInputText && shows(tab.input.uri),
        ),
      )
    return (
      (
        groupShowing((shown) => shown.toString() === uri.toString()) ??
        groupShowing((shown) => shown.toString() === earlierUri?.toString()) ??
        groupShowing(
          (shown) =>
            shown.scheme === STUDY_SOURCE_SCHEME &&
            shown.authority === this.host.library!.workspaceKey &&
            isNodeSourceSlotPath(shown.path),
        )
      )?.viewColumn ??
      this.host.sourceGroup?.viewColumn ??
      STUDY_PRESENTATIONS[this.host.presentationMode].sourceColumn
    )
  }

  /**
   * Closes every unpinned, unchanged recorded-source slot tab of this workspace but the one a moment shows: the earlier file's at a rename, one that a rename left when a newer selection overtook it or its slot could not open, and, when its test replay is retired, all of them; called by {@link StudyWorkspace.showNodeSourceSlot}, {@link settleLateSlotShow} and {@link StudyWorkspace.retireNodeHistorySelection}.
   * The close is registered by the address of each tab it closes until the editor answers, so a show of that address waits for it ({@link openNodeSourceSlot}).
   * @param kept - The slot the current moment shows, which stays; `undefined` closes every slot tab.
   * @param only - Closes just the tabs of this address, whatever `kept` is.
   * @throws When the editor keeps a tab it was asked to close.
   * @example await this.closeNodeSourceSlotTabs(this.host.nodeSourceSlot?.uri)
   */
  async closeNodeSourceSlotTabs(
    kept?: vscode.Uri,
    only?: vscode.Uri,
  ): Promise<void> {
    await this.host.closeCapturedSourceTabs(
      (uri) =>
        isNodeSourceSlotPath(uri.path) &&
        (only
          ? uri.toString() === only.toString()
          : uri.toString() !== kept?.toString()),
    )
  }
}
