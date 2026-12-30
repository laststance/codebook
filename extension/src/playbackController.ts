import {
  AWAITED_REPLAY_NOTE,
  OPEN_REPLAY_ACTION,
  PLAYBACK_FRAME_READ_BOUND_MS,
  PLAYBACK_TICK_INTERVAL_MS,
} from './constants'
import type { StudyId } from './domainTypes'
import type { PlaybackCommand } from './playbackSchemas'
import type { RecordingContext, RecordingIndex } from './recordingSchemas'
import type { SavedFigure } from './replayFigures/resolveExplainer'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { leavesStopForNoStop } from './utils/leavesStopForNoStop'
import { projectHistoricalTimeline } from './utils/projectHistoricalTimeline'
import { hasServerRenderPause } from './utils/projectPauseNames'
import { projectRecording } from './utils/projectRecording'
import { projectReplayOperations } from './utils/projectReplayOperations'
import { snapSeekToRecordedStop } from './utils/snapSeekToRecordedStop'
import { untilAborted } from './utils/untilAborted'

/** Refusal of a seek or play while the replay reader's panes do not exist; it names the only remedy, an explicit open. */
const REPLAY_READER_CLOSED =
  'The replay reader is closed; open the recording before another control.'

export interface PlaybackData {
  index: RecordingIndex
  context?: RecordingContext
  contextHash?: string
  contextReason?: string
  /** The figures of the context's learning summary with their recorded values. */
  figures?: readonly SavedFigure[]
  preferredPositionMs?: number
  /** Set when Codebook chose that position, and not the learner: the next open chooses again, because a question asked since then can stand there. */
  isOwnOpening?: boolean
}
export interface PlaybackBundle {
  studyId: StudyId
  contextHash?: string
  context?: RecordingContext
  figures?: PlaybackData['figures']
  projection: ReturnType<typeof projectRecording>
  image?: Buffer
}
/** The wait of a chat's open for its learner, who may be asked first ({@link ReplayOpening.admission}). */
export interface PlaybackAdmission {
  /**
   * Says whether the open that is sent now waits: a chat's does, the learner's own never.
   * @param studyId - The study it names.
   */
  isNeeded(studyId: StudyId): boolean
  /**
   * Waits until the open may begin.
   * @param studyId - The study it names.
   * @param signal - Aborts once something newer took over.
   * @throws Why the open is refused, which {@link PlaybackController.state} tells its sender.
   */
  wait(studyId: StudyId, signal: AbortSignal): Promise<void>
}
export interface PlaybackDependencies {
  /**
   * Reads the recording the controller was asked to open.
   * @param studyId - The study whose recording loads.
   * @param signal - Cancels the load when a newer control supersedes it.
   * @param restartsHiddenLoad - `true` when this read starts a load again that a visibility change (a hidden Application pane) cancelled before any moment committed, so the reader keeps the origin of the open that started it (agent, Wiki or learner) instead of treating the restart as a new open; omitted for every open.
   */
  load(
    studyId: StudyId,
    signal: AbortSignal,
    restartsHiddenLoad?: boolean,
  ): Promise<PlaybackData>
  /** What an open waits for before it takes the place of the replay that stands; without it every open begins at once. */
  admission?: PlaybackAdmission
  /** Names the study whose replay waits for the learner's press on Open Replay, before its load or in the middle of it ({@link AwaitedReplay}); nothing waits by default. */
  awaitedReplay?(): StudyId | undefined
  frame(studyId: StudyId, hash: string, signal: AbortSignal): Promise<Buffer>
  present(bundle: PlaybackBundle, signal: AbortSignal): Promise<void>
  /** Retires the displayed moment's native state. `keepPixels` is true only when the same recording is reloaded, when Play leaves a stop for no stop with a recorded frame on both sides (the end of the stop's pause), or when Pause finds no frame in flight: the frame on screen stays until the next moment paints, instead of a blank pane. */
  invalidate(
    keepPixels?: boolean,
    next?: PlaybackFramePreview,
    /** Whether the moment that replaces the shown one has recorded debugger history, so the native session can say it is loading rather than unrecorded (Cycle 0137, C1-L); false when no moment follows. */
    loadsHistory?: boolean,
  ): void
  changed(): void
  /** Stores the shown moment; `isOwnOpening` when Codebook opened the recording there and the learner has not moved it since. */
  save(bundle: PlaybackBundle, isOwnOpening?: boolean): Promise<void>
  /** Whether the committed moment can be shown again as it is: the reader is open and its historical debugger is usable. Defaults to true. */
  presentable?(): boolean
  /** Whether the replay reader's panes exist (open and not closing); without them only `open` and `pause` are accepted. Defaults to true. */
  readerOpen?(): boolean
  /** Whether the recorded source's native input is still shown for the committed moment; `false` once the learner closed its tab. A Play tick whose frame and stop are unchanged is presented anyway then, so the source's refusal reaches the replay instead of the playhead advancing past a closed source, and so is the moment that an open of the recording on screen shows again, so the open is refused for the closed tab (an agent's or the Wiki's) or places it again (the learner's) instead of answering ready beside a hidden source (Cycle 0161). Defaults to true. */
  sourceShown?(): boolean
  /** Whether the debugger shows the values of the committed moment; `false` while they wait for the learner's guess ({@link HeldExplanation.isHoldingValues}). A Play tick whose frame and stop are unchanged is presented anyway then: only the moment the replay opened at is held, and the learner has moved on. Defaults to true. */
  valuesShown?(): boolean
  now?(): number
  manualTicks?: boolean
  /** How long a read of the next frame may keep the shown pixels before the pane blanks; defaults to {@link PLAYBACK_FRAME_READ_BOUND_MS}. */
  frameReadBoundMs?: number
  /** Receives the timing of every committed presentation, for the playback timing journal (Cycle 0137, C1-E); nothing receives it by default. */
  presented?(timing: PlaybackPresentationTiming): void
}

/** What the controller reports about one committed presentation ({@link PlaybackDependencies.presented}): why it was asked for, where, whether the shown stop changed, and how its time was spent. */
export interface PlaybackPresentationTiming {
  /** `tick` when playback reached the position by itself; `command` for a seek, a step, an open or a restore. */
  trigger: 'tick' | 'command'
  positionMs: number
  stopChanged: boolean
  /** From the request being queued to the playhead's commit, on the controller's clock. */
  totalMs: number
  /** Reading the frame's bytes; 0 when its pixels were already shown or the moment has no frame. */
  frameMs: number
  /** The {@link PlaybackDependencies.present} call; 0 when the moment was already presented as it is. */
  presentMs: number
}
/** The next moment's frame, handed to {@link PlaybackDependencies.invalidate} when it is already read, so the pane shows it at once and never blanks. */
interface PlaybackFramePreview {
  image: Buffer
  positionMs: number
}
interface PresentationRequest {
  revision: number
  studyId: StudyId
  positionMs?: number
  restore?: PlaybackBundle
  save: boolean
  /** `true` for the read that {@link PlaybackController.reveal} queues again for a hidden first load ({@link PlaybackDependencies.load}'s `restartsHiddenLoad`). */
  restartsHiddenLoad?: boolean
  /** Why the request was queued ({@link PlaybackPresentationTiming.trigger}). */
  trigger: PlaybackPresentationTiming['trigger']
  /** The controller's clock when the request was queued, where its presentation time starts. */
  queuedAtMs: number
}

/** One request's turn in {@link PlaybackController.presentRequests}: what was asked for, and whether a newer control took over meanwhile. */
interface PresentationTurn {
  request: PresentationRequest
  /** Cancels the turn's reads and its presentation. */
  signal: AbortSignal
  isCurrent(): boolean
  /** Ends the turn after a wait during which a newer control took over. @throws An error nobody reads: the turn's failure is dropped with it. */
  assertCurrent(): void
}
/** The recorded moment a request asks for, as far as it was read. */
interface PlaybackMoment {
  positionMs: number
  projection: PlaybackBundle['projection']
  /** The frame's bytes, once read or when the pane already shows them. */
  image: Buffer | undefined
}

/** What the panes have to do to show the next moment. */
interface PlaybackChange {
  bundle: PlaybackBundle
  /** Whether the panes show the moment already as it is, so nothing is presented. */
  isShown: boolean
  /** Whether it stands at another stop than the shown moment. */
  stopChanged: boolean
}

/** Gives the part of a recording that can be shown: up to its sealed end, or for an interrupted one up to the last verified entry; called by {@link PlaybackController}. @example rangeOf({ index }).endKnown // => false for an interrupted recording */
function rangeOf({ index }: PlaybackData) {
  return {
    startMs: index.header.startedMs,
    endMs: index.endMs ?? index.lastVerifiedMs,
    endKnown: index.endMs !== undefined,
  }
}

/** Lists the times Play stops at on its way: every stop, the end of every held pause and every explanation saved while the recording ran; called by {@link PlaybackController} when a recording was read. @example boundariesOf({ index }) // => [] for a recording without a saved study */
function boundariesOf({ context }: PlaybackData): number[] {
  if (!context) return []
  return [
    ...context.study.observations.map((value) => value.elapsedMs),
    ...(context.pausedIntervals ?? []).map((value) => value.endMs),
    ...context.interpretationAvailability.flatMap((value) =>
      value.elapsedMs === null ? [] : [value.elapsedMs],
    ),
  ].sort((left, right) => left - right)
}

/** Serializes requested→loaded→painted bundles without runtime authority; newer controls synchronously retire older asynchronous work. @example controller.command({studyId,action:'seek',expectedRevision:2,positionMs:500}) */
export class PlaybackController {
  private controlRevision = 0
  private presentationRevision = 0
  private studyId?: StudyId
  private data?: PlaybackData
  private presented?: PlaybackBundle
  private requestedMs?: number
  private cleared = false
  /** `true` while an explicit move waits for its frame: the work of the shown moment is retired but its pixels and native state stay until the frame is read ({@link leaveShownMoment}). */
  private leaveOwed = false
  private leaveTimer?: ReturnType<typeof setTimeout>
  /** The clock reading at which the current {@link leaveOwed} began; a burst of superseding moves keeps it, so the bound counts from the first of them. */
  private leaveOwedSinceMs = 0
  private boundaries: number[] = []
  private mode: 'paused' | 'playing' = 'paused'
  private readiness: 'idle' | 'loading' | 'ready' | 'failed' = 'idle'
  private reason?: string
  private request?: PresentationRequest
  private running?: Promise<void>
  private abort?: AbortController
  private anchorMs = 0
  private anchorWallMs = 0
  private timer?: ReturnType<typeof setInterval>
  private readonly clock: () => number
  private disposed = false
  private saves: Promise<void> = Promise.resolve()
  /** The position of the bundle {@link remember} last queued for saving, per study; an open of that study prefers it to a stored preference that the queued save may not have written yet, also after another recording was opened in between. It deliberately survives {@link leave}. */
  private readonly rememberedPositionMsByStudy = new Map<StudyId, number>()
  /** Whether the shown moment is where Codebook opened the recording itself ({@link noteWhoChose}). */
  private standsAtOwnOpening = false
  /** The open that waits for its {@link PlaybackDependencies.admission}: until then the player holds, shows and moves the replay that stands, as if nobody had asked for another one. */
  private waitingOpen?: { studyId: StudyId; abort: AbortController }
  /** Settles with that wait, and with the begin of the open that follows it. */
  private admitting?: Promise<void>
  /** The open that {@link withdrawOpen} ended last, for whoever sent it; `reason` when it was refused, none when something newer took over. */
  private withdrawnOpen?: { studyId: StudyId; reason?: string }

  constructor(private readonly dependencies: PlaybackDependencies) {
    this.clock = dependencies.now ?? (() => performance.now())
  }

  /** Validates revision before all effects; lost-response retries read state instead of restarting execution or playback. @example controller.command({ studyId, action:'pause', expectedRevision:3 }) */
  command(input: PlaybackCommand) {
    if (this.disposed) throw new Error('Playback controller is closed.')
    if (input.expectedRevision !== this.controlRevision)
      throw new Error(
        `Stale playback revision; current revision is ${this.controlRevision}.`,
      )
    if (input.action === 'open') this.open(input.studyId)
    else if (input.studyId !== this.studyId)
      throw new Error(
        'Playback command belongs to another study; open its returned identity first.',
      )
    else if (input.action === 'pause') this.pause(input.studyId)
    else if (input.action === 'seek') this.seek(input.studyId, input.positionMs)
    else this.play()
    return this.state()
  }

  /**
   * Opens a recording, or shows the open one again where it was left; the `open` command.
   * @param studyId - The study whose recording opens.
   * @example this.open(studyId) // loads the recording, paused at the position the learner left it
   */
  private open(studyId: StudyId): void {
    const { admission } = this.dependencies,
      isWaited = admission?.isNeeded(studyId) ?? false
    // The same open of a chat, sent twice, waits once.
    if (isWaited && this.waitingOpen?.studyId === studyId) return
    this.endWaitingOpen()
    this.withdrawnOpen = undefined
    if (this.keepsOpen(studyId)) {
      // A hidden or timed-out frame left the confirmed moment unpainted, and a closed source tab left it without its source; opening the same recording shows it again. The presentation then reaches the source's own check: a learner's open (sent through ReplayOpening.sendForLearner) places the tab again, an agent's or the Wiki's open is refused for the closed tab as a seek is (Cycle 0161).
      if (this.readiness === 'ready' && (this.cleared || !this.sourceShown()))
        this.reveal()
      return
    }
    this.controlRevision++
    if (admission && isWaited) this.admit(studyId, admission)
    else this.begin(studyId)
  }

  /**
   * Lets an open wait for its admission, and begins it then; called by {@link open} for a chat's.
   * @param studyId - The study to open.
   * @param admission - What it waits for.
   * @example this.admit(studyId, admission)
   */
  private admit(studyId: StudyId, admission: PlaybackAdmission): void {
    const waiting = { studyId, abort: new AbortController() }
    this.waitingOpen = waiting
    const admitting = admission
      .wait(studyId, waiting.abort.signal)
      .then(
        () => {
          if (this.waitingOpen !== waiting) return
          this.waitingOpen = undefined
          this.begin(studyId)
        },
        (error: unknown) => {
          if (this.waitingOpen === waiting) this.withdrawOpen(String(error))
        },
      )
      .finally(() => {
        if (this.admitting === admitting) this.admitting = undefined
      })
    this.admitting = admitting
    this.dependencies.changed()
  }

  /** Ends the open that waits, if one does, because something newer took over. @example this.endWaitingOpen() */
  private endWaitingOpen(): void {
    const waiting = this.waitingOpen
    this.waitingOpen = undefined
    waiting?.abort.abort(new Error('A newer replay control took over.'))
  }

  /**
   * Leaves the recording that stands and loads another one; the part of {@link open} that comes after the wait for its admission.
   * @param studyId - The study whose recording opens.
   * @example this.begin(studyId)
   */
  private begin(studyId: StudyId): void {
    this.remember()
    // A reload of the recording that is on screen keeps its frame until the reloaded moment is presented.
    const reloadsDisplayedRecording =
      this.studyId === studyId && Boolean(this.presented)
    this.mode = 'paused'
    this.stopTimer()
    this.studyId = studyId
    this.data = undefined
    this.presented = undefined
    this.requestedMs = undefined
    this.boundaries = []
    this.queue({ studyId, save: true }, true, reloadsDisplayedRecording)
  }

  /**
   * Takes back an open that still waits for its admission; the replay that stands was never touched.
   * Called by {@link ReplayOpening.admission} when something newer took over, and by {@link admit} once the wait refused it. An open that has begun is left as every replay is, by {@link leave} or a newer open.
   * @param reason - Why the open was refused, which {@link state} tells its sender; left out when something newer took over.
   * @returns `false` when no open waits; nothing changes then.
   * @example controller.withdrawOpen('The learner closed the notice.') // => true; state().withdrawnOpen names the open
   */
  withdrawOpen(reason?: string): boolean {
    const { waitingOpen } = this
    if (!waitingOpen) return false
    this.endWaitingOpen()
    this.withdrawnOpen = { studyId: waitingOpen.studyId, reason }
    this.dependencies.changed()
    return true
  }

  /**
   * Says whether an open of a study needs no new load; asked by {@link open}.
   * @param studyId - The study to open.
   * @returns `true` while its recording is still loading, and once it is ready with its reader open and its historical debugger usable; a committed moment without them needs the full reload.
   * @example this.keepsOpen(otherStudyId) // => false
   */
  private keepsOpen(studyId: StudyId): boolean {
    if (this.studyId !== studyId) return false
    if (this.readiness === 'ready')
      return this.dependencies.presentable?.() ?? true
    return this.readiness === 'loading'
  }

  /** Whether the native input of the committed moment's source is still shown ({@link PlaybackDependencies.sourceShown}). @example this.sourceShown() // => false once the learner closed its tab */
  private sourceShown(): boolean {
    return this.dependencies.sourceShown?.() ?? true
  }

  /** Whether the editor shows both the source and the values of the committed moment, so that a tick inside its stop has nothing to present; asked by {@link leaveFor}. @example this.areStopViewsShown() // => false while the values wait for the learner's guess */
  private areStopViewsShown(): boolean {
    return this.sourceShown() && (this.dependencies.valuesShown?.() ?? true)
  }

  /** Whether the reader's panes exist ({@link PlaybackDependencies.readerOpen}). @example this.readerOpen() // => false after the reader closed */
  private readerOpen(): boolean {
    return this.dependencies.readerOpen?.() ?? true
  }

  /**
   * Stops playing and shows the confirmed moment again; the `pause` command, which does nothing while nothing plays or loads.
   * @param studyId - The open study.
   * @example this.pause(studyId) // the mode reads 'paused' and the last painted moment stays
   */
  private pause(studyId: StudyId): void {
    // With no frame in flight the pane shows exactly the confirmed moment, so its pixels stay while it is restored.
    const showsCommittedOnly = !this.running && !this.request
    if (this.mode === 'paused' && showsCommittedOnly) return
    this.controlRevision++
    this.mode = 'paused'
    this.stopTimer()
    // Pending B may already be decoded: retire its ACK and restore fully presented A under fresh ownership.
    const committed = this.presented
    this.invalidate(showsCommittedOnly)
    this.request = undefined
    this.requestedMs = committed?.projection.positionMs
    if (committed)
      this.queue(
        {
          studyId,
          positionMs: committed.projection.positionMs,
          restore: committed,
          save: true,
        },
        true,
        showsCommittedOnly,
      )
    else {
      this.readiness = 'idle'
      this.dependencies.changed()
    }
  }

  /**
   * Gives the recording a seek or a play moves in; called by {@link seek} and {@link play} first.
   * @returns The recording and its range.
   * @throws While it is not loaded, and while the reader is closed: a closed reader has no panes to present in, so a seek or play would recreate the Application panel alone; only an explicit open brings the reader back.
   * @example const { range } = this.movableRecording()
   */
  private movableRecording() {
    const { data } = this,
      range = this.range(),
      readerOpen = this.readerOpen()
    if (data && range && readerOpen) return { data, range }
    // The reader is marked open only late in a load, and a control sent meanwhile must hear that the recording is not ready, not that the reader is closed. A load the reader's close cancelled will never deliver the recording, so waiting for readiness cannot help; only open does.
    const isLoading = !data && this.readiness === 'loading'
    throw new Error(
      readerOpen || isLoading
        ? 'Recording is not ready; read playback state before another control.'
        : REPLAY_READER_CLOSED,
    )
  }

  /**
   * Shows another recorded moment, paused; the `seek` command.
   * @param studyId - The open study.
   * @param positionMs - The time to show, moved to a recorded stop just after it.
   * @throws When {@link movableRecording} throws, or the time lies outside the recording.
   * @example this.seek(studyId, 500)
   */
  private seek(studyId: StudyId, positionMs: number): void {
    const { data, range } = this.movableRecording()
    if (positionMs < range.startMs || positionMs > range.endMs)
      throw new Error('Seek lies outside the returned recording range.')
    this.controlRevision++
    this.mode = 'paused'
    this.stopTimer()
    this.queue({
      studyId,
      // Recorded stops sit at fractional receipt times; a seek rounded down to whole milliseconds still presents the stop.
      positionMs: snapSeekToRecordedStop(
        positionMs,
        (data.context?.study.observations ?? [])
          .map((observation) => observation.elapsedMs)
          .filter((stopMs) => stopMs <= range.endMs),
      ),
      save: true,
    })
  }

  /**
   * Plays on from the moment on screen; the `play` command, which does nothing while the replay plays or stands at its end.
   * @throws When {@link movableRecording} throws, or the moment is not on screen yet.
   * @example this.play()
   */
  private play(): void {
    const { range } = this.movableRecording()
    if (this.mode === 'playing') return
    if (this.readiness !== 'ready' || !this.presented)
      throw new Error('Wait for matching presentation before playing.')
    if (this.presented.projection.positionMs >= range.endMs) return
    this.controlRevision++
    this.mode = 'playing'
    this.anchorMs = this.presented.projection.positionMs
    this.anchorWallMs = this.clock()
    if (!this.dependencies.manualTicks) {
      this.timer = setInterval(() => this.tick(), PLAYBACK_TICK_INTERVAL_MS)
      this.timer.unref()
    }
    this.dependencies.changed()
  }

  /** Exposes requested and confirmed position separately; read calls cannot advance timers or mutate learner history. @example controller.state().presentedMs */
  state() {
    const awaitedStudyId = this.dependencies.awaitedReplay?.()
    return {
      ...this.subject(),
      revision: this.controlRevision,
      presentationRevision: this.presentationRevision,
      mode: this.mode,
      requestedMs: this.requestedMs,
      presentedMs: this.presented?.projection.positionMs,
      range: this.range(),
      historyTimeline: projectHistoricalTimeline(
        this.data?.context,
        this.range(),
      ),
      // The operation row of a version 3 replay: its marks come from the same saved context as the history-coverage strip.
      operations: projectReplayOperations(this.data?.context, this.range()),
      // The run-level note of a replay with server-render pauses: Codebook loaded the page once before recording (task 3a).
      firstExecutionNote: hasServerRenderPause(
        this.data?.context?.study.observations ?? [],
      ),
      recordingStatus: this.data?.index.status,
      recordingReason: this.data?.index.reason,
      cleared: this.cleared,
      contextHash: this.data?.contextHash,
      contextReason: this.data?.contextReason,
      // Agents read this before a control: false means only open (or pause) is accepted until the reader is reopened.
      readerOpen: this.readerOpen(),
      frame: this.presented?.projection.frame && {
        sequence: this.presented.projection.frame.sequence,
        hash: this.presented.projection.frame.hash,
        receivedMs: this.presented.projection.frame.elapsedMs,
      },
      observationId: this.presented?.projection.observation?.id,
      missing: this.presented?.projection.missing,
      waitingOpen: this.waitingOpen && { studyId: this.waitingOpen.studyId },
      // A chat reads it beside the readiness: `loading` alone said that the replay comes by itself.
      waitsForPress: awaitedStudyId && {
        studyId: awaitedStudyId,
        button: OPEN_REPLAY_ACTION,
        note: AWAITED_REPLAY_NOTE,
      },
      withdrawnOpen: this.withdrawnOpen,
    }
  }

  /**
   * Names the recording the player is about and how far it is, for {@link state}.
   * @returns
   * - The one it holds
   * - While it holds none, the one of an open that has not begun: loading while the open waits, failed with the reason once it was refused
   * @example this.subject().readiness // => 'loading' while the learner is asked, and no other recording stands
   */
  private subject(): {
    studyId: StudyId | undefined
    readiness: 'idle' | 'loading' | 'ready' | 'failed'
    reason: string | undefined
  } {
    const { studyId, readiness, reason, waitingOpen, withdrawnOpen } = this
    if (studyId === undefined && waitingOpen)
      return { studyId: waitingOpen.studyId, readiness: 'loading', reason }
    if (studyId === undefined && withdrawnOpen?.reason !== undefined)
      return {
        studyId: withdrawnOpen.studyId,
        readiness: 'failed',
        reason: withdrawnOpen.reason,
      }
    return { studyId, readiness, reason }
  }

  /** Returns only the fully presented bundle for workspace source/value projection, never a pending seek's data. @example controller.bundle()?.projection.observation */
  bundle(): PlaybackBundle | undefined {
    return this.presented
  }

  /** Advances only explicit Play, with one pending load and no timer-based progress writes. @example controller.tick() */
  tick(): void {
    if (
      this.disposed ||
      this.mode !== 'playing' ||
      this.running ||
      this.request ||
      !this.studyId ||
      !this.presented
    )
      return
    const range = this.range()
    if (!range) return
    const nextBoundary =
      this.boundaries.find(
        (value) => value > this.presented!.projection.positionMs,
      ) ?? range.endMs
    const positionMs = Math.min(
      range.endMs,
      nextBoundary,
      this.anchorMs + Math.max(0, this.clock() - this.anchorWallMs),
    )
    this.queue({ studyId: this.studyId, positionMs, save: false }, false)
  }

  /**
   * Pauses historical replay when {@link StudyWorkspace} reports native surface visibility, or the reader leaves or disposes it.
   * A failed load or presentation remains failed until an explicit replay control retries it.
   * @example controller.hide()
   */
  hide(): void {
    if (!this.studyId || this.disposed) return
    this.controlRevision++
    this.mode = 'paused'
    this.stopTimer()
    this.invalidate()
    this.request = undefined
    this.requestedMs = this.presented?.projection.positionMs
    this.remember()
    this.readiness = this.hiddenReadiness()
    this.dependencies.changed()
  }

  /**
   * Preserves failure ownership while {@link hide} derives the paused presentation state.
   * @returns The existing failure, or readiness of the last committed moment after pending work is cancelled.
   * @example this.hiddenReadiness() // => 'failed' after an unreadable recording
   */
  private hiddenReadiness() {
    // A native cover changes visibility, not whether the last read succeeded.
    if (this.readiness === 'failed') return 'failed'
    return this.presented ? 'ready' : 'idle'
  }

  /**
   * Names the selected history eligible for a native visibility presentation; {@link reveal} calls it before queuing work.
   * @param retriesFailure - `true` for a learner's own entry ({@link reveal}), which is an explicit replay control and so may present a failed recording's committed moment again, or load the recording again when no committed moment survives.
   * @returns The selected study ID, or `undefined` when disposal, a pending request or a failure owns the presentation.
   * @example this.visibilityStudyId(false) // => undefined while the recording is failed
   * @example this.visibilityStudyId(true) // => the study ID while the recording is failed, with or without a committed moment
   */
  private visibilityStudyId(retriesFailure: boolean): StudyId | undefined {
    if (this.disposed || this.readiness === 'loading') return undefined
    // A failed request waits for an explicit replay control; only a learner's entry is one.
    if (this.readiness === 'failed' && !retriesFailure) return undefined
    return this.studyId
  }

  /**
   * Re-presents committed history when {@link StudyWorkspace} reports Application visibility, opens a replay or restores a moved renderer.
   *
   * A request that is still loading keeps ownership of its requested moment instead; a hidden first load restarts its read. A failed recording is presented again only for a learner's own entry (`retriesFailure`), which then shows the committed moment, not the move that failed; with no committed moment left (an agent's open or reload failed and cleared it) the learner's entry loads the recording again as an open of its own, so the replay is not left failed once its source can be read again (Cycle 0161).
   * @param retriesFailure - `true` when a learner's own entry asks (Open Study Workspace, or the retry that follows a request that failed while the learner's open waited); omitted for a visibility change, which never retries a failure.
   * @example controller.reveal()
   * @example controller.reveal(true) // the learner's Open Study Workspace after a refused move: ready again, so the next Play advances
   * @example controller.reveal(true) // the learner's Open Study Workspace after an agent's open failed with no moment: the recording loads again at the current revision
   */
  reveal(retriesFailure = false): void {
    const studyId = this.visibilityStudyId(retriesFailure)
    // Only an admitted selected history may recover from an ordinary visibility change.
    if (!studyId) return
    // A hidden first load has no committed bundle; revealing explicitly restarts that cancelled read. A visibility change or a background entry restarts the open that was running, whose origin the load keeps; a learner's own entry (`retriesFailure`) is an open of its own.
    if (!this.presented) {
      if (this.readiness === 'idle')
        this.queue({ studyId, save: true, restartsHiddenLoad: !retriesFailure })
      // Only a learner's entry reaches a failure here (visibilityStudyId): the open command bumps the revision and starts a fresh load, as a Reload does, so no earlier open's mark can serve it.
      else if (this.readiness === 'failed')
        this.command({
          studyId,
          action: 'open',
          expectedRevision: this.controlRevision,
        })
      return
    }
    this.queue({
      studyId,
      positionMs: this.presented.projection.positionMs,
      restore: this.presented,
      save: false,
    })
  }

  /** Clears historical selection on explicit exit, enabling a subsequent same-study open to reload repaired files; that open still starts at the last confirmed position, clamped to the reloaded range. @example controller.leave() */
  leave(): void {
    this.endWaitingOpen()
    this.withdrawnOpen = undefined
    this.hide()
    this.studyId = undefined
    this.data = undefined
    this.presented = undefined
    this.requestedMs = undefined
    this.readiness = 'idle'
    this.reason = undefined
    this.dependencies.changed()
  }

  /**
   * Awaits owned asynchronous presentation during tests, workspace retirement and presentation changes.
   *
   * Unbounded (no arguments, as tests and {@link dispose} call it), it also waits for queued preference saves, and for an open that waits for its admission. A replay
   * frame that {@link StudyWorkspace} reveals while its panel is hidden can wait indefinitely, so presentation changes,
   * repository navigation and reader close pass their cancellation and a bound; a bounded wait covers only the
   * presentation loop, never saves held behind the storage lock. Giving up never cancels the frame itself.
   *
   * @param signal - Optional caller cancellation.
   * @param timeoutMs - Optional bound on the wait; defaults to unbounded when neither argument is given.
   * @throws When `signal` aborts or `timeoutMs` elapses first.
   * @example
   * ```ts
   * await controller.settle(transition.signal, PRESENTATION_SETTLE_CEILING_MS)
   * ```
   */
  async settle(signal?: AbortSignal, timeoutMs?: number): Promise<void> {
    if (!signal && timeoutMs === undefined) {
      while (this.running ?? this.admitting)
        await (this.running ?? this.admitting)
      return this.saved()
    }
    await awaitResponse(
      this.presentationsEnded(),
      'the replay frame',
      signal,
      timeoutMs,
    )
  }

  /** Awaits what is being presented, however long that takes, and no open that waits for the learner. @example await controller.presentationsEnded() */
  async presentationsEnded(): Promise<void> {
    while (this.running) await this.running
  }

  /**
   * Waits for queued preference saves, which {@link StudyWorkspace.close} keeps awaiting after it bounds the presentation wait.
   * @returns Once every queued save finished; a failed save is reported through state, never thrown.
   * @example await controller.saved()
   */
  saved(): Promise<void> {
    return this.saves
  }

  /** Retires playback timers and pending receipts without closing any application/debug session. @example await controller.dispose() */
  async dispose(): Promise<void> {
    this.endWaitingOpen()
    this.hide()
    this.disposed = true
    await this.settle()
  }

  /** Selects known endpoints without inventing a duration for an interrupted tail. @example this.range()?.endKnown */
  private range() {
    return this.data && rangeOf(this.data)
  }

  /** Reserves new presentation ownership before reading; changed bundles remain hidden until matching ACK. @example this.queue({studyId,positionMs:500,save:true}) */
  private queue(
    input: Omit<PresentationRequest, 'revision' | 'trigger' | 'queuedAtMs'>,
    clear = true,
    keepPixels = false,
  ): void {
    // An explicit move within a loaded recording retires the shown moment's work now and its pixels once the next frame is read (F3).
    if (clear && !keepPixels && this.data && this.presented) {
      this.presentationRevision++
      this.abort?.abort(new Error('Playback presentation superseded'))
      this.cleared = true
      // The bound counts from when the leave became owed; a superseding move while it is owed does not restart it (F377).
      if (!this.leaveOwed) this.leaveOwedSinceMs = this.clock()
      this.leaveOwed = true
    } else if (clear) this.invalidate(keepPixels)
    else {
      this.presentationRevision++
      this.abort?.abort(new Error('New playback frame'))
    }
    this.request = {
      ...input,
      revision: this.presentationRevision,
      // Only a playback tick queues without clearing the shown moment; every command clears it.
      trigger: clear ? 'command' : 'tick',
      queuedAtMs: this.clock(),
    }
    this.requestedMs = input.positionMs
    this.readiness = 'loading'
    this.reason = undefined
    this.dependencies.changed()
    this.pump()
  }

  /** Serializes loads/presentation while obsolete completions are ignored; only a committed bundle changes presented time. @example this.pump() */
  private pump(): void {
    if (this.running || !this.request || this.disposed) return
    const pending = this.presentRequests().finally(() => {
      if (this.running === pending) this.running = undefined
      if (this.request) this.pump()
    })
    this.running = pending
  }

  /**
   * Presents the queued request, and each one queued meanwhile, until none is left; {@link pump} runs it once at a time.
   * Every wait of a turn stands here: it ends with the turn's own signal, so a stalled read cannot hold later requests, and after it the turn goes on only while no newer control took over.
   * @example const pending = this.presentRequests()
   */
  private async presentRequests(): Promise<void> {
    while (this.request && !this.disposed) {
      const turn = this.beginTurn(this.request)
      const { request, signal } = turn
      try {
        let data = this.data
        if (!data) {
          const loaded = await untilAborted(
            this.dependencies.load(
              request.studyId,
              signal,
              request.restartsHiddenLoad,
            ),
            signal,
          )
          turn.assertCurrent()
          data = this.adopt(loaded)
        }
        const moment = this.momentOf(request, data)
        const { frame } = moment.projection
        let frameMs = 0,
          presentMs = 0
        if (frame && !moment.image) {
          // The shown pixels stay while the bytes are read; only a read that passes its bound blanks the pane.
          this.armLeaveBound(Boolean(moment.projection.debugger))
          const frameStartedMs = this.clock()
          try {
            moment.image = await untilAborted(
              this.dependencies.frame(request.studyId, frame.hash, signal),
              signal,
            )
          } finally {
            clearTimeout(this.leaveTimer)
          }
          frameMs = this.clock() - frameStartedMs
          turn.assertCurrent()
        }
        const change = this.leaveFor(request, data, moment)
        if (!change.isShown) {
          const presentStartedMs = this.clock()
          await untilAborted(
            this.dependencies.present(change.bundle, signal),
            signal,
          )
          presentMs = this.clock() - presentStartedMs
        }
        turn.assertCurrent()
        this.commit(request, data, change, { frameMs, presentMs })
      } catch (error) {
        if (turn.isCurrent()) this.failPresentation(error)
      }
    }
  }

  /** Takes a queued request and makes its reads the ones that a newer control cancels; called by {@link presentRequests}. @example const turn = this.beginTurn(this.request) */
  private beginTurn(request: PresentationRequest): PresentationTurn {
    this.request = undefined
    const abort = new AbortController()
    this.abort = abort
    const isCurrent = () =>
      !abort.signal.aborted &&
      request.revision === this.presentationRevision &&
      request.studyId === this.studyId &&
      !this.disposed
    return {
      request,
      signal: abort.signal,
      isCurrent,
      assertCurrent: (): void => {
        if (!isCurrent()) throw new Error('Playback presentation superseded')
      },
    }
  }

  /** Keeps the recording a load read, with the times Play stops at; called by {@link presentRequests}. @throws When the load gave nothing. @example data = this.adopt(loaded) */
  private adopt(loaded: PlaybackData | undefined): PlaybackData {
    if (!loaded) throw new Error('The recording was not read.')
    this.data = loaded
    this.boundaries = boundariesOf(loaded)
    return loaded
  }

  /**
   * Finds the moment a request asks for in the loaded recording; called by {@link presentRequests}, which reads the frame when it is not on screen.
   * @param request - The request, whose position left out means where the learner left the recording.
   * @param data - The recording.
   * @returns The moment, with its image when the pane shows it already.
   * @throws When the position lies outside the recording ({@link projectRecording}).
   * @example this.momentOf({ ...request, positionMs: 500 }, data).positionMs // => 500
   */
  private momentOf(
    request: PresentationRequest,
    data: PlaybackData,
  ): PlaybackMoment {
    const positionMs =
      request.positionMs ?? this.firstPositionMs(request.studyId, data)
    this.requestedMs = positionMs
    const projection =
      request.restore?.projection ??
      projectRecording(data.index, data.context, positionMs)
    const frameHash = projection.frame?.hash
    // A moment with no frame leaves at once: the pane shows its gap, not the old pixels.
    if (!frameHash && this.leaveOwed)
      this.leaveShownMoment(undefined, Boolean(projection.debugger))
    const shown = this.presented
    const image =
      request.restore?.image ??
      (frameHash && shown?.projection.frame?.hash === frameHash
        ? shown.image
        : undefined)
    return { positionMs, projection, image }
  }

  /**
   * Gives the position an opened recording starts at; called by {@link momentOf} for a request without one.
   * @param studyId - The study.
   * @param data - Its recording.
   * @returns The position of the moment this controller last confirmed for the study, which outranks storage: its save may still be queued, and a failed save must not move the learner back. Else the stored one, else the start; always inside the recording.
   * @example this.firstPositionMs(studyId, { index }) // => index.header.startedMs for a first open
   */
  private firstPositionMs(studyId: StudyId, data: PlaybackData): number {
    const { startMs, endMs } = rangeOf(data)
    const preferredMs =
      this.rememberedPositionMsByStudy.get(studyId) ??
      data.preferredPositionMs ??
      startMs
    return Math.min(endMs, Math.max(startMs, preferredMs))
  }

  /**
   * Retires what the shown moment has and the next one has not, once the next one's frame is read; called by {@link presentRequests}, with no wait since.
   * @param request - The request.
   * @param data - The recording.
   * @param moment - The next moment, whole.
   * @returns The change to present.
   * @example this.leaveFor(request, data, moment).isShown // => true for a Play tick on the same frame and stop
   */
  private leaveFor(
    request: PresentationRequest,
    data: PlaybackData,
    { positionMs, projection, image }: PlaybackMoment,
  ): PlaybackChange {
    const preview = image && { image, positionMs }
    const loadsHistory = Boolean(projection.debugger)
    // The frame is read: the shown moment leaves in one step, and the pane swaps to the next frame without a blank.
    if (this.leaveOwed) this.leaveShownMoment(preview, loadsHistory)
    const bundle: PlaybackBundle = request.restore ?? {
      studyId: request.studyId,
      contextHash: data.contextHash,
      context: data.context,
      figures: data.figures,
      projection,
      image,
    }
    const shown = this.presented
    // Explicit seeks clear pixels even when their frame/context matches the last committed bundle; a moment whose source the learner closed is presented again, so the source's own check runs for it.
    const isShown =
      !this.cleared &&
      !request.restore &&
      this.areStopViewsShown() &&
      shown !== undefined &&
      this.presentationKey(bundle) === this.presentationKey(shown)
    // Explanations shown for the stop on screen reach the Study pane through the publication below; only another stop (or none) retires the image and the native values.
    const stopChanged =
      !shown ||
      bundle.projection.observation?.id !== shown.projection.observation?.id
    if (stopChanged && !this.cleared) {
      this.cleared = true
      // The end of a stop's pause keeps the image while the stop's values retire, and the next frame replaces it once painted; every other stop change clears it until the next moment paints.
      this.dependencies.invalidate(
        leavesStopForNoStop(shown?.projection, projection),
        preview,
        loadsHistory,
      )
      this.dependencies.changed()
    }
    return { bundle, isShown, stopChanged }
  }

  /**
   * Makes a painted moment the one the replay stands at; called by {@link presentRequests} once the panes show it.
   * @param request - The request it answers.
   * @param data - The recording.
   * @param change - The moment and what it changed ({@link leaveFor}).
   * @param spent - How long its frame's read and its presentation took.
   * @example this.commit(request, data, change, { frameMs: 0, presentMs: 0 })
   */
  private commit(
    request: PresentationRequest,
    data: PlaybackData,
    { bundle, stopChanged }: PlaybackChange,
    spent: Pick<PlaybackPresentationTiming, 'frameMs' | 'presentMs'>,
  ): void {
    const { positionMs } = bundle.projection
    this.presented = bundle
    this.noteWhoChose(request)
    this.readiness = 'ready'
    this.reason = undefined
    this.cleared = false
    // Loading another stop's source and values is a visible wait, not elapsed film time that silently skips its explanation.
    if (this.mode === 'playing' && stopChanged) {
      this.anchorMs = positionMs
      this.anchorWallMs = this.clock()
    }
    if (this.mode === 'playing' && positionMs >= rangeOf(data).endMs) {
      this.mode = 'paused'
      this.stopTimer()
      this.remember()
    }
    if (request.save) this.remember()
    this.reportPresented({
      trigger: request.trigger,
      positionMs,
      stopChanged,
      totalMs: this.clock() - request.queuedAtMs,
      ...spent,
    })
    this.dependencies.changed()
  }

  /** Ends playing with the failure of the current request; called by {@link presentRequests}. It stays failed until an explicit control retries it. @example this.failPresentation(new Error('Frame is unreadable.')) */
  private failPresentation(error: unknown): void {
    this.mode = 'paused'
    this.stopTimer()
    this.readiness = 'failed'
    this.reason = String(error)
    this.leaveOwed = false
    this.dependencies.invalidate()
    this.dependencies.changed()
  }

  /**
   * Hands one committed presentation's timing to {@link PlaybackDependencies.presented}, for the playback timing journal (Cycle 0137, C1-E).
   * Called by {@link commit} right after the playhead commits, never for a superseded or failed request. A throwing journal is ignored: a diagnostic must never fail a presentation that already committed.
   * @param timing - Why the presentation was asked for, where, whether the stop changed, and its durations.
   * @example this.reportPresented({ trigger: 'tick', positionMs: 100, stopChanged: true, totalMs: 540, frameMs: 12, presentMs: 520 })
   */
  private reportPresented(timing: PlaybackPresentationTiming): void {
    try {
      this.dependencies.presented?.(timing)
    } catch {
      // The timing journal is diagnostic only; its failure must not mark playback failed.
    }
  }

  /**
   * Names what the Application pane and the historical debugger show for a bundle, so {@link leaveFor} has them present a Play tick only when that changes.
   *
   * The explanations shown for the stop (which ones, and whether one carries a saved-later note) are not part of it: they change while
   * the same image and the same native values stay on screen, and the Study pane receives them through the `changed` publication.
   *
   * @param bundle - A loaded or committed bundle of this controller.
   * @returns A JSON text of the study, its context hash, the frame hash, the stop id, whether a debugger snapshot exists, the missing-history reason and the two recorded confirmations; equal texts mean the panes would show the same moment.
   * @example
   * this.presentationKey(bundle) // => '["<study>","<hash>","<frame>","browser-session:1",true,null,false,false]'
   */
  private presentationKey(bundle: PlaybackBundle): string {
    const { frame, observation, missing, pauseConfirmed, rendererConfirmed } =
      bundle.projection
    return JSON.stringify([
      bundle.studyId,
      bundle.contextHash,
      frame?.hash,
      observation?.id,
      Boolean(bundle.projection.debugger),
      missing,
      pauseConfirmed,
      rendererConfirmed,
    ])
  }

  /** Invalidates renderer work synchronously so a slow read or late ACK cannot commit across controls. @example this.invalidate() */
  private invalidate(keepPixels = false): void {
    this.presentationRevision++
    this.abort?.abort(new Error('Playback presentation superseded'))
    this.cleared = true
    this.leaveOwed = false
    clearTimeout(this.leaveTimer)
    this.dependencies.invalidate(keepPixels)
  }

  /**
   * Retires the shown moment's pixels and native state after an explicit move read its frame; called by {@link leaveFor} with the frame, or without one by {@link momentOf} and {@link armLeaveBound} when the moment has none or the read passed its bound.
   * @param next - The next moment's frame, shown at once in place of a blank pane.
   * @param loadsHistory - Whether the moment that replaces the shown one has recorded debugger history, so the native session says it is loading rather than unrecorded.
   * @example this.leaveShownMoment(image && { image, positionMs }, true)
   */
  private leaveShownMoment(
    next?: PlaybackFramePreview,
    loadsHistory = false,
  ): void {
    this.leaveOwed = false
    clearTimeout(this.leaveTimer)
    this.dependencies.invalidate(false, next, loadsHistory)
    this.dependencies.changed()
  }

  /** Starts the bound after which a frame read that is still pending blanks the pane; {@link presentRequests} arms it for each read of an owed leave, for the time that remains since the leave became owed.
   * @param loadsHistory - Whether the moment being read has recorded debugger history; handed to the blanking leave.
   * @example this.armLeaveBound(true)
   */
  private armLeaveBound(loadsHistory: boolean): void {
    if (!this.leaveOwed) return
    clearTimeout(this.leaveTimer)
    const boundMs =
      this.dependencies.frameReadBoundMs ?? PLAYBACK_FRAME_READ_BOUND_MS
    const remainingMs = Math.max(
      0,
      boundMs - (this.clock() - this.leaveOwedSinceMs),
    )
    this.leaveTimer = setTimeout(() => {
      if (this.leaveOwed) this.leaveShownMoment(undefined, loadsHistory)
    }, remainingMs)
    this.leaveTimer.unref()
  }

  /** Notes whether the moment just shown is one Codebook opened the recording at itself; showing the same moment again, as after a hidden pane, changes nothing. Called by {@link commit}; read by {@link remember}. @example this.noteWhoChose({ studyId, positionMs: 5_000 }) // a seek is the learner's */
  private noteWhoChose({
    studyId,
    positionMs,
    restore,
  }: Pick<PresentationRequest, 'studyId' | 'positionMs' | 'restore'>): void {
    if (restore) return
    this.standsAtOwnOpening =
      positionMs === undefined &&
      this.data?.isOwnOpening === true &&
      // The open took the place the learner went to in this window, whatever the stored one says.
      !this.rememberedPositionMsByStudy.has(studyId)
  }

  /** Serializes explicit navigation saves and records the confirmed position that the next open of the same study prefers over the stored preference, also when its save fails; callbacks receive the confirmed bundle, never requested position B. A position the learner did not choose ({@link PlaybackData.isOwnOpening}) is saved and not preferred. @example this.remember() */
  private remember(): void {
    const bundle = this.presented
    if (!bundle) return
    const isOwnOpening = this.standsAtOwnOpening
    if (!isOwnOpening)
      this.rememberedPositionMsByStudy.set(
        bundle.studyId,
        bundle.projection.positionMs,
      )
    this.saves = this.saves
      .then(() => this.dependencies.save(bundle, isOwnOpening))
      .catch((error) => {
        this.reason = `Playback position not saved: ${String(error)}`
        this.dependencies.changed()
      })
  }

  /** Stops only this controller's timer during pause, hide, failure and end. @example this.stopTimer() */
  private stopTimer(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }
}
export type PlaybackState = ReturnType<PlaybackController['state']>
