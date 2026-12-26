import {
  NODE_HISTORY_PLAY_MAX_DWELL_MS,
  PLAYBACK_TICK_INTERVAL_MS,
} from '../constants'

import { replayRefusal, type ReplayKind } from './replayRefusals'

interface NodeHistoryPlaybackEvent {
  sequence: number
  elapsedMs: number
}

interface NodeHistoryPlaybackDependencies {
  /** `isCurrent` says whether the request is still the controller's newest, so a presentation that ends after a newer seek can commit nothing. */
  present(sequence: number, isCurrent: () => boolean): Promise<void>
  changed(): void
  /** Receives an autoplay presentation failure; manual seeks reject to their own caller instead. */
  failed?(error: unknown): void
  now?: () => number
  /** Which replay is shown, so a refusal names it in its own words; a test replay unless given. */
  replayKind?(): ReplayKind
  manualTicks?: boolean
}

/** Orders verified Node journal moments for time-based replay; {@link StudyWorkspace} supplies the native presentation. @example controller.open(events, 2) */
export class NodeHistoryPlaybackController {
  private events: NodeHistoryPlaybackEvent[] = []
  private selectedIndex = -1
  private mode: 'paused' | 'playing' = 'paused'
  private anchorWallMs = 0
  private timer?: ReturnType<typeof setInterval>
  private pending?: Promise<void>
  private generation = 0
  /** The generation {@link dispose} last ended, so a presentation started before it settles without publishing to a closed reader. */
  private disposedGeneration = -1
  private readonly clock: () => number

  constructor(private readonly dependencies: NodeHistoryPlaybackDependencies) {
    this.clock = dependencies.now ?? (() => performance.now())
  }

  /** The time the recording ended when it ended after its last event (a server replay's `end` entry); the slider's range reaches it. */
  private recordingEndMs?: number
  /** Whether the playhead rests at {@link recordingEndMs}, past the last event: Play and a seek beyond the last event arrive here instead of snapping back to the last event. The selected event stays the last one. */
  private atRecordingEnd = false

  /** Opens one verified event list at its restored sequence and stops any prior history. @param events - Ordered events from the sealed journal. @param sequence - Previously selected event, if still present. @param endedAtMs - When the recording ended, when after the last event. @example controller.open([{sequence:1,elapsedMs:10}], 1) */
  open(
    events: NodeHistoryPlaybackEvent[],
    sequence?: number,
    endedAtMs?: number,
  ): void {
    this.recordingEndMs = endedAtMs
    this.atRecordingEnd = false
    this.generation++
    this.stopTimer()
    this.mode = 'paused'
    this.events = [...events]
    this.selectedIndex =
      sequence === undefined
        ? -1
        : this.events.findIndex((event) => event.sequence === sequence)
    if (!this.events.length) this.selectedIndex = -1
    this.dependencies.changed()
  }

  /** Reports the confirmed event and playback range without advancing timers. @returns The selected journal time and control state. @example controller.state().positionMs */
  state(): {
    mode: 'paused' | 'playing'
    sequence?: number
    positionMs?: number
    startMs?: number
    endMs?: number
    loading: boolean
  } {
    const selected = this.events[this.selectedIndex]
    return {
      mode: this.mode,
      ...(selected && {
        sequence: selected.sequence,
        positionMs:
          this.atRecordingEnd && this.recordingEndMs !== undefined
            ? this.recordingEndMs
            : selected.elapsedMs,
      }),
      ...(this.events.length && {
        startMs: this.events[0]!.elapsedMs,
        endMs: Math.max(
          this.events.at(-1)!.elapsedMs,
          this.recordingEndMs ?? 0,
        ),
      }),
      loading: Boolean(this.pending),
    }
  }

  /** Pauses event advancement while allowing an already requested native presentation to settle. @example controller.pause() */
  pause(): void {
    if (this.mode === 'paused') return
    this.mode = 'paused'
    this.stopTimer()
    this.dependencies.changed()
  }

  /**
   * Gives up the in-flight native presentation when another owner takes the shared historical debugger.
   *
   * {@link StudyWorkspace} calls it when a browser recording opens and when the reader closes. Unlike {@link pause}, a
   * presentation that resolves later can no longer commit its event; it only publishes that loading ended. The confirmed
   * event and the list stay.
   *
   * @example
   * ```ts
   * controller.abandon() // a pending Node stop no longer becomes the selected event
   * ```
   */
  abandon(): void {
    this.generation++
    this.mode = 'paused'
    this.stopTimer()
    // The abandoned presentation can no longer commit, so the reader learns here that playback paused; its settlement later publishes that loading ended.
    this.dependencies.changed()
  }

  /** Starts at the confirmed event, or in front of the first one when the replay opened with none, and advances only after each native event has been presented. @example controller.play() */
  play(): void {
    if (
      this.mode === 'playing' ||
      this.pending ||
      !this.events.length ||
      !this.hasTimeAhead()
    )
      return
    this.mode = 'playing'
    this.anchorWallMs = this.clock()
    if (!this.dependencies.manualTicks) {
      this.timer = setInterval(() => {
        const generation = this.generation
        // tick() has already paused on a failed presentation; the learner needs the reason unless a newer selection superseded this step.
        void this.tick().catch((error) => {
          if (generation === this.generation) this.dependencies.failed?.(error)
        })
      }, PLAYBACK_TICK_INTERVAL_MS)
      this.timer.unref()
    }
    this.dependencies.changed()
  }

  /** Seeks to the last verified event at or before the requested recorded time. @param positionMs - Time inside the recorded event range. @returns Resolves after its exact event presentation settles. @throws If the time is outside the selected history. @example await controller.seek(1_500) */
  async seek(positionMs: number): Promise<void> {
    const first = this.events[0],
      last = this.events.at(-1)
    if (
      !first ||
      !last ||
      !Number.isFinite(positionMs) ||
      positionMs < first.elapsedMs ||
      positionMs > Math.max(last.elapsedMs, this.recordingEndMs ?? 0)
    ) {
      throw new Error(
        replayRefusal(
          'seekOutsideRange',
          this.dependencies.replayKind?.() ?? 'test',
        ),
      )
    }
    this.mode = 'paused'
    this.generation++
    const generation = this.generation
    this.stopTimer()
    // An earlier presentation's failure belongs to its own caller; this seek only waits for the shared debugger to be free.
    await this.pending?.catch(() => {})
    if (generation !== this.generation) return
    let targetIndex = 0
    for (let index = 1; index < this.events.length; index++) {
      if (this.events[index]!.elapsedMs > positionMs) break
      targetIndex = index
    }
    await this.present(targetIndex, generation)
    // A seek past the last event rests at the recording's end: the last event stays selected, and the playhead is at the end.
    if (generation === this.generation && positionMs > last.elapsedMs)
      this.atRecordingEnd = true
  }

  /**
   * Says how long Play waits before an event: its recorded spacing, never more than the dwell bound, because the test ran unrecorded between stops and Play does not idle through that time; nothing before the first event of a replay that opened in front of it. Called by {@link tick}.
   * @param nextIndex - Position of the event in the opened list.
   * @returns Milliseconds after the event before it was shown.
   * @example this.dwellBefore(1) // => 120 for events at 80 and 200 ms
   */
  private dwellBefore(nextIndex: number): number {
    const nextMs = this.events[nextIndex]!.elapsedMs
    const shownMs = this.events[nextIndex - 1]?.elapsedMs ?? nextMs
    return Math.min(nextMs - shownMs, NODE_HISTORY_PLAY_MAX_DWELL_MS)
  }

  /** Presents one next event per tick, never skipping a source/debugger boundary during slow host updates. @returns Resolves when the next eligible event is committed. @example await controller.tick() */
  async tick(): Promise<void> {
    if (this.mode !== 'playing' || this.pending) return
    const nextIndex = this.selectedIndex + 1
    if (nextIndex >= this.events.length) {
      this.advanceToRecordingEnd()
      return
    }
    if (
      Math.max(0, this.clock() - this.anchorWallMs) <
      this.dwellBefore(nextIndex)
    )
      return
    const generation = this.generation
    try {
      await this.present(nextIndex, generation)
    } catch (error) {
      this.pause()
      throw error
    }
    // Waiting for native Run and Debug is a visible pause, not recorded test time: the next dwell starts when this event is on screen.
    this.anchorWallMs = this.clock()
    if (
      this.mode === 'playing' &&
      this.selectedIndex === this.events.length - 1 &&
      !this.hasTimeAhead()
    )
      this.pause()
  }

  /**
   * Tells whether the playhead can still move forward: another event follows, or the recording ended after its last event and the playhead is not at that end yet; called by {@link play} and {@link tick}.
   * @returns `false` at the last event of a recording with no time after it, and at the recording's end.
   * @example this.hasTimeAhead() // => true on the last event of a server replay whose `end` came 800 ms later
   */
  private hasTimeAhead(): boolean {
    if (this.selectedIndex < this.events.length - 1) return true
    return (
      !this.atRecordingEnd &&
      this.recordingEndMs !== undefined &&
      this.recordingEndMs > (this.events.at(-1)?.elapsedMs ?? 0)
    )
  }

  /**
   * Moves a playing playhead from the last event to the recording's end once the recorded spacing (never more than the dwell bound) has passed, then pauses; the end of {@link tick} when no event follows.
   * @example this.advanceToRecordingEnd() // pauses at once for a recording with nothing after its last event
   */
  private advanceToRecordingEnd(): void {
    const last = this.events.at(-1)
    if (!this.hasTimeAhead() || !last || this.recordingEndMs === undefined) {
      this.pause()
      return
    }
    const dwellMs = Math.min(
      this.recordingEndMs - last.elapsedMs,
      NODE_HISTORY_PLAY_MAX_DWELL_MS,
    )
    if (Math.max(0, this.clock() - this.anchorWallMs) < dwellMs) return
    this.atRecordingEnd = true
    this.pause()
  }

  /** Aligns the controller with a learner-selected event and stops any active playback. @param sequence - Exact verified event sequence. @example controller.select(4) */
  select(sequence: number): void {
    const index = this.events.findIndex((event) => event.sequence === sequence)
    if (index < 0) return
    this.generation++
    this.mode = 'paused'
    this.stopTimer()
    this.selectedIndex = index
    this.atRecordingEnd = false
    this.dependencies.changed()
  }

  /** Clears playback ownership when the reader closes or selects another history. @example controller.dispose() */
  dispose(): void {
    this.generation++
    this.disposedGeneration = this.generation
    this.mode = 'paused'
    this.stopTimer()
    this.events = []
    this.selectedIndex = -1
  }

  /**
   * Asks the native presentation for one event and commits it as the selected one; called by {@link seek} and {@link tick}, which hold the shared debugger free before they ask.
   * @param index - Position of the event in the opened list; a position the list does not have presents nothing.
   * @param generation - The controller's generation when the caller decided to present; a newer one means the request was abandoned or superseded, and the event is not committed.
   * @returns Resolves once the native presentation settled and loading was reported as ended.
   * @throws What the native presentation rejected with; loading is reported as ended before.
   * @example
   * await this.present(2, this.generation)
   */
  private async present(index: number, generation: number): Promise<void> {
    const event = this.events[index]
    if (!event) return
    const operation = this.dependencies.present(
      event.sequence,
      () => generation === this.generation,
    )
    this.pending = operation
    try {
      await operation
      if (generation === this.generation) {
        this.selectedIndex = index
        this.atRecordingEnd = false
      }
    } finally {
      this.endLoading(operation, generation)
    }
  }

  /**
   * Clears a settled presentation as the pending one and tells the reader that loading ended; called by {@link present} when its native presentation resolved or rejected.
   * @param operation - The presentation that settled; a later one that replaced it as pending is left alone.
   * @param generation - The generation the presentation was started in; a controller disposed since then publishes nothing.
   * @example
   * this.endLoading(operation, generation)
   */
  private endLoading(operation: Promise<void>, generation: number): void {
    if (this.pending !== operation) return
    this.pending = undefined
    // Publish settled controls only after the native event is no longer loading, even for an abandoned or superseded event: nothing else reports that loading ended. A disposed controller publishes nothing.
    if (this.disposedGeneration <= generation) this.dependencies.changed()
  }

  private stopTimer(): void {
    clearInterval(this.timer)
    this.timer = undefined
  }
}
