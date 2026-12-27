import { setTimeout as delay } from 'node:timers/promises'

import type * as vscode from 'vscode'

import {
  RUN_OUTPUT_BACKLOG_MAX_CHARS,
  RUN_OUTPUT_FOCUSED_REFUSAL_LIMIT,
  RUN_OUTPUT_RETRY_DELAY_MS,
} from '../constants'
import type { RunId, RuntimeId } from '../domainTypes'
import {
  NodeTestOutputReceipts,
  OutputTerminalFocusLostError,
  RunOutputTerminal,
  type NodeTestOutputTerminal,
  type OutputTerminalEditor,
  type OutputTerminalPlacement,
  type PrepareOutputTerminalPlace,
} from '../nodeTestOutputTerminal'

import type { NodeTestOutputEvent } from './launchNodeTest'
import { OutputBacklog } from './outputBacklog'
import type { RunClock } from './runningTimeLimit'
import { sanitizeCause, type CauseRoots } from './sanitizeCause'
import {
  tellsWindowFocus,
  untilWindowFocus,
  type FocusTellingWindow,
} from './untilWindowFocus'

/** Deadline budget bounding how long a caller waits for output-terminal close/release before returning while background retirement finishes safely. */
export interface OutputTerminalCloseBound {
  readonly clock?: RunClock
  readonly timeoutMs: number
}

/** Static close bound or lazy provider evaluated when cleanup actually starts so elapsed abort/unwind time is subtracted accurately. */
type OutputTerminalCloseBoundSource =
  OutputTerminalCloseBound | (() => OutputTerminalCloseBound)

/** Evaluates a static or lazy close bound at the moment cleanup starts. */
function resolveCloseBound(
  bound: OutputTerminalCloseBoundSource | undefined,
): OutputTerminalCloseBound | undefined {
  return typeof bound === 'function' ? bound() : bound
}

/** Schedules a native timer and returns an idempotent cancellation function so {@link awaitWithinBound} works with or without an injected {@link RunClock}. */
function scheduleNativeTimeout(
  resolve: () => void,
  delayMs: number,
): () => void {
  const timer = setTimeout(resolve, delayMs)
  return (): void => clearTimeout(timer)
}

/** Disposes `terminal` safely, returning `true` when already absent or disposed without error and `false` when native `dispose()` threw so callers can retry. */
function safeDisposeTerminal(
  terminal: { dispose(): void } | undefined,
): boolean {
  if (!terminal) return true
  try {
    terminal.dispose()
    return true
  } catch {
    return false
  }
}

/** Invokes `placement.release()` inside a non-rejecting background promise even if the hook throws synchronously. */
function safeReleasePlacement(
  placement: OutputTerminalPlacement | undefined,
): Promise<void> {
  if (!placement) return Promise.resolve()
  return Promise.resolve()
    .then(() => placement.release())
    .catch(() => undefined)
}

/** Creates a cancellable abort waiter for racing `signal` beside bounded work without leaking listeners. */
function createAbortWaiter(signal: AbortSignal | undefined): {
  readonly promise: Promise<void> | undefined
  readonly cancel: () => void
} {
  if (!signal) return { promise: undefined, cancel: () => undefined }
  let onAbort = (): void => undefined
  const promise = new Promise<void>((resolve) => {
    onAbort = resolve
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return {
    promise,
    cancel: (): void => signal.removeEventListener('abort', onAbort),
  }
}

/** Schedules a bounded deadline timer using `bound.clock` or native `setTimeout` and returns its promise and cancel callback. */
function createBoundDeadline(bound: OutputTerminalCloseBound): {
  readonly promise: Promise<void>
  readonly cancel: () => void
} {
  let cancel = (): void => undefined
  const promise = new Promise<void>((resolve) => {
    cancel = bound.clock
      ? bound.clock.set(resolve, bound.timeoutMs)
      : scheduleNativeTimeout(resolve, bound.timeoutMs)
  })
  return { promise, cancel }
}

/** Races `safeWork` against a finite deadline timer and optional `signal` abort, cleaning up both handles in `finally`. */
async function raceFiniteBound(
  safeWork: Promise<void>,
  bound: OutputTerminalCloseBound,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  let settled = false
  const tracked = safeWork.then(() => {
    settled = true
  })
  const deadline = createBoundDeadline(bound)
  const aborted = createAbortWaiter(signal)
  const racers = aborted.promise
    ? [tracked, deadline.promise, aborted.promise]
    : [tracked, deadline.promise]
  try {
    await Promise.race(racers)
    return settled
  } finally {
    deadline.cancel()
    aborted.cancel()
  }
}

/**
 * Awaits `work` up to `bound.timeoutMs` on `bound.clock` (or native `setTimeout`), resolving cleanly on deadline or `signal` abort while letting `work` finish in the background.
 * Always clears its timer and abort listener in `finally` so no handle leaks; already-aborted signals and non-positive or `NaN` budgets return immediately and `Infinity` awaits `work` (still racing `signal`).
 * @param work - Idempotent background cleanup promise.
 * @param bound - Remaining deadline budget and optional injectable clock.
 * @param signal - Optional cancellation signal waking the wait and cancelling the deadline timer immediately.
 * @returns `true` if `work` settled before the deadline and before abort; `false` otherwise.
 * @example await awaitWithinBound(this.closing, { clock, timeoutMs: 5_000 })
 */
async function awaitWithinBound(
  work: Promise<void>,
  bound: OutputTerminalCloseBound,
  signal?: AbortSignal,
): Promise<boolean> {
  const safeWork = work.catch(() => undefined)
  if (signal?.aborted || !(bound.timeoutMs > 0)) return false
  if (!Number.isFinite(bound.timeoutMs))
    return raceWithAbort(
      safeWork.then(() => true),
      signal,
    )
  return raceFiniteBound(safeWork, bound, signal)
}

/** Races a boolean completion promise against `signal` abort, cleaning up the abort listener in `finally`. */
async function raceWithAbort(
  work: Promise<boolean>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (!signal) return work
  if (signal.aborted) return false
  const aborted = createAbortWaiter(signal)
  try {
    return await Promise.race([
      work,
      (aborted.promise as Promise<void>).then(() => false),
    ])
  } finally {
    aborted.cancel()
  }
}

/** Awaits `work` directly when no deadline bound is provided, or bounded via {@link awaitWithinBound} when supplied. */
async function awaitOptionalBound(
  work: Promise<void>,
  bound: OutputTerminalCloseBound | undefined,
): Promise<void> {
  if (bound) {
    await awaitWithinBound(work, bound)
    return
  }
  await work.catch(() => undefined)
}

/** Awaits `work` within `bound` while waking immediately and cancelling the deadline timer if `signal` aborts, returning whether `work` settled. */
function awaitOptionalBoundWithAbort(
  work: Promise<void>,
  bound: OutputTerminalCloseBound | undefined,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (bound) return awaitWithinBound(work, bound, signal)
  return raceWithAbort(
    work.catch(() => undefined).then(() => true),
    signal,
  )
}

/** Live read-only output terminal handle held by a non-page script or server run. */
interface OpenedRunOutputTerminal {
  writeText(text: string): void
  close(bound?: OutputTerminalCloseBound): Promise<void>
  /** Leaves the terminal to the window at the run's end ({@link leaveOutputToWindow}). */
  readonly leaveToWindow?: () => boolean
  readonly isDisposed?: () => boolean
}

/** Input to {@link openBestEffortOutputTerminal} for script and server runs. */
interface OpenBestEffortOutputTerminalInput {
  readonly name: string
  readonly editor: OutputTerminalEditor
  readonly preparePlace: PrepareOutputTerminalPlace
  readonly signal?: AbortSignal
  readonly releaseBound?: OutputTerminalCloseBound
  readonly onReleaseStarted?: (release: Promise<void>) => void
  readonly onReleaseBoundExhausted?: () => void
  readonly onUnexpectedClose: () => void
  readonly onUnavailable: (error: unknown) => void
}

/** What a test run does with its output, whether its terminal stands or still waits for a column ({@link WaitingNodeTestOutput}). */
export type NodeTestOutputSurface = Pick<
  NodeTestOutputTerminal,
  'write' | 'reveal' | 'dispose'
>

/** Input to {@link openNodeTestOutputTerminal} for strict test runs. */
interface OpenNodeTestOutputTerminalInput {
  /** The owning run, whose first eight characters name a terminal that opens later. */
  readonly runId: RunId | RuntimeId
  /** Opens a terminal that had to wait for its column. */
  readonly editor?: OutputTerminalEditor
  readonly signal: AbortSignal
  readonly createTerminal: (
    location?: vscode.TerminalEditorLocationOptions,
    onPlacementTerminalClosed?: () => void,
  ) => NodeTestOutputTerminal
  readonly preparePlace?: PrepareOutputTerminalPlace
  readonly releaseBound?: OutputTerminalCloseBoundSource
  /** Hears that the column or its lock was refused, once for each attempt while the run goes on. */
  readonly onPlacementFallback: (error: unknown) => void
  /** Hears that the learner closed a terminal that had to wait for its column. */
  readonly onClosedByLearner: () => void
}

/**
 * Leaves a run's output terminal to the window once the run is over. Why: the chat ends a run before the learner has read its answer, and the output went with it (seen natively in every profile).
 * Called at the run's end for both kinds of terminal ({@link createOpenedRunOutputHandle}, {@link openNodeTestOutputTerminal}).
 * @param terminal - The run's terminal.
 * @param placement - Its place, which names who keeps it.
 * @param close - Closes the terminal and gives its column back; answers `false` when the editor did not give the terminal up, and is then called again.
 * @returns `true` when the window keeps it; `false` when the run is to close it: it shows nothing, the learner closed it, or nobody keeps it.
 * @example if (leaveOutputToWindow(terminal, placement, close)) return
 */
function leaveOutputToWindow(
  terminal: RunOutputTerminal,
  placement: OutputTerminalPlacement | undefined,
  close: () => Promise<boolean>,
): boolean {
  if (!terminal.showsOutput() || !placement?.keepAfterRun?.(close)) return false
  terminal.outliveRun(() => {
    placement.noteTerminalClosed?.()
    void close()
  })
  return true
}

/** Wraps an opened best-effort terminal and its placement into an idempotent close/write handle that retries a throwing native `terminal.dispose()` before releasing its column (waiting on real tab/pty close rather than prematurely asserting closure). */
function createOpenedRunOutputHandle(
  activeTerminal: RunOutputTerminal,
  activePlacement: OutputTerminalPlacement,
): OpenedRunOutputTerminal {
  let terminalDisposed = false
  let closePromise: Promise<void> | undefined
  const ensureDisposed = (): boolean => {
    if (!terminalDisposed)
      terminalDisposed = safeDisposeTerminal(activeTerminal)
    return terminalDisposed
  }
  const close = (bound?: OutputTerminalCloseBound): Promise<void> => {
    if (!ensureDisposed()) return Promise.resolve()
    closePromise ??= safeReleasePlacement(activePlacement)
    return awaitOptionalBound(closePromise, bound)
  }
  return {
    writeText: (text: string): void => activeTerminal.writeText(text),
    isDisposed: (): boolean => terminalDisposed,
    leaveToWindow: (): boolean =>
      leaveOutputToWindow(activeTerminal, activePlacement, async () => {
        await close()
        return terminalDisposed
      }),
    close,
  }
}

/** Rethrows `signal.reason` (falling back to `fallbackError`) if `signal` aborted while awaiting non-abort cleanup. */
function throwIfSignalAborted(
  signal: AbortSignal | undefined,
  fallbackError: unknown,
): void {
  if (signal?.aborted) throw signal.reason ?? fallbackError
}

/** Notifies `onReleaseBoundExhausted` when a non-abort cleanup release outlived its deadline for an allocated placement. */
function noteUnsettledRelease(
  input: OpenBestEffortOutputTerminalInput,
  placement: OutputTerminalPlacement | undefined,
  settled: boolean,
): void {
  if (!settled && placement) input.onReleaseBoundExhausted?.()
}

/** Awaits non-abort cleanup release bounded by `releaseBound` and `signal`, noting budget exhaustion before notifying `onUnavailable`. */
async function settleNonAbortBestEffortRelease(
  input: OpenBestEffortOutputTerminalInput,
  placement: OutputTerminalPlacement | undefined,
  releasing: Promise<void>,
  error: unknown,
): Promise<undefined> {
  const settled = await awaitOptionalBoundWithAbort(
    releasing,
    input.releaseBound,
    input.signal,
  )
  throwIfSignalAborted(input.signal, error)
  noteUnsettledRelease(input, placement, settled)
  input.onUnavailable(error)
  return undefined
}

/** Completes aborted cleanup by awaiting `releasing` only when no slot owner took ownership of the release promise, then rethrows `error`. */
async function settleAbortedBestEffortRelease(
  input: OpenBestEffortOutputTerminalInput,
  releasing: Promise<void>,
  error: unknown,
): Promise<never> {
  // Cancellation belongs to stop/abort: hand background release to a slot owner when present so stop() bounds it without stalling prepare() unwind.
  if (!input.onReleaseStarted)
    await awaitOptionalBound(releasing, input.releaseBound)
  throw error
}

/** Disposes and releases a partially opened best-effort output terminal, handing off cancellation release or bounding non-abort cleanup cleanly. */
async function handleBestEffortOpenFailure(
  input: OpenBestEffortOutputTerminalInput,
  placement: OutputTerminalPlacement | undefined,
  terminal: RunOutputTerminal | undefined,
  error: unknown,
): Promise<undefined> {
  safeDisposeTerminal(terminal)
  const releasing = safeReleasePlacement(placement)
  if (placement) input.onReleaseStarted?.(releasing)
  if (input.signal?.aborted)
    return settleAbortedBestEffortRelease(input, releasing, error)
  return settleNonAbortBestEffortRelease(input, placement, releasing, error)
}

/**
 * Opens a non-fatal left-column editor terminal for a script or server run in strict two-phase order (reserve unlocked group -> open terminal -> ready -> finalize lock & focus return).
 * Any failure disposes a created terminal, releases an empty reserved group, notifies {@link OpenBestEffortOutputTerminalInput.onUnavailable}, and returns `undefined` so execution continues cleanly.
 * @param input - Terminal name, editor API, placement reservation hook, signal, and lifecycle callbacks.
 * @returns An idempotent handle for writing output and closing/releasing the terminal, or `undefined` when unavailable.
 * @example
 * const surface = await openBestEffortOutputTerminal({ name: 'Codebook · Server output abcd1234', editor: vscode, preparePlace, onUnexpectedClose, onUnavailable })
 */
export async function openBestEffortOutputTerminal(
  input: OpenBestEffortOutputTerminalInput,
): Promise<OpenedRunOutputTerminal | undefined> {
  input.signal?.throwIfAborted()
  let placement: OutputTerminalPlacement | undefined
  let terminal: RunOutputTerminal | undefined
  try {
    placement = await input.preparePlace(input.signal)
    input.signal?.throwIfAborted()
    const activePlacement = placement
    activePlacement.noteTerminalName?.(input.name)
    terminal = new RunOutputTerminal({
      name: input.name,
      editor: input.editor,
      location: { viewColumn: activePlacement.viewColumn, preserveFocus: true },
      strictSequence: false,
      onClosed: () => activePlacement.noteTerminalClosed?.(),
      onUnexpectedClose: () => {
        input.onUnexpectedClose()
      },
    })
    const readySignal = input.signal ?? new AbortController().signal
    await terminal.ready(readySignal)
    await activePlacement.finalizeAfterOpen(input.signal, input.name)
    input.signal?.throwIfAborted()
  } catch (error) {
    return handleBestEffortOpenFailure(input, placement, terminal, error)
  }
  return createOpenedRunOutputHandle(terminal, placement)
}

/**
 * Opens a best-effort left-column output terminal for an {@link OwnedNodeScriptRun} or {@link OwnedNodeServerRun}, journaling benign close and unavailable causes under `node-server.output-surface-*`.
 * Returns `undefined` immediately when no editor presentation hook is injected (plain-Node tests).
 * @param input - Run kind label (`Script` or `Server`), run id, optional presentation/editor hooks, abort signal, optional private roots for cause sanitization, run event recorder, and what a run with a journal of its own hears instead of the two entries.
 * @returns The opened {@link OpenedRunOutputTerminal}, or `undefined` when unavailable or not injected.
 * @example
 * const surface = await openNodeProcessOutputTerminal({ kind: 'Server', runId: this.id, editor, preparePlace, signal, privateRoots, record })
 */
export function openNodeProcessOutputTerminal(input: {
  readonly kind: 'Binary' | 'Script' | 'Server' | 'Test'
  readonly runId: RunId | RuntimeId
  readonly editor?: OutputTerminalEditor
  readonly preparePlace?: PrepareOutputTerminalPlace
  readonly signal?: AbortSignal
  readonly releaseBound?: OutputTerminalCloseBound
  readonly onReleaseStarted?: (release: Promise<void>) => void
  readonly onReleaseBoundExhausted?: () => void
  readonly privateRoots?: CauseRoots
  readonly record: (type: string, detail?: unknown) => unknown
  readonly onClosedByLearner?: () => void
  readonly onUnavailable?: (error: unknown) => void
}): Promise<OpenedRunOutputTerminal | undefined> {
  if (!input.preparePlace || !input.editor) return Promise.resolve(undefined)
  return openBestEffortOutputTerminal({
    name: `Codebook · ${input.kind} output ${input.runId.slice(0, 8)}`,
    editor: input.editor,
    preparePlace: input.preparePlace,
    signal: input.signal,
    releaseBound: input.releaseBound,
    onReleaseStarted: input.onReleaseStarted,
    onReleaseBoundExhausted: input.onReleaseBoundExhausted,
    onUnexpectedClose:
      input.onClosedByLearner ??
      ((): void => {
        input.record('node-server.output-surface-closed')
      }),
    onUnavailable:
      input.onUnavailable ??
      ((error): void => {
        input.record('node-server.output-surface-unavailable', {
          cause: sanitizeCause(error, input.privateRoots ?? { storage: [] }),
        })
      }),
  })
}

/**
 * Holds a single best-effort {@link OpenedRunOutputTerminal} for {@link OwnedNodeScriptRun} or {@link OwnedNodeServerRun} so concurrent `onStopped`, `stop()`, and failed `prepare()` paths share one close/release promise.
 * A refused column is asked for again while the run goes on ({@link retryOpen}): the window has no focus while the editor's own confirmation, or a dialog of the system, is up, and a run that began then showed its output nowhere (Cycle 0195, VS Code 1.151.1). What such a run printed before it ended is shown after it too ({@link leaveBacklogToWindow}): a short script ends behind the dialog.
 *
 * @example
 * const slot = new ProcessOutputTerminalSlot()
 * await slot.open({ kind: 'Server', runId, editor, preparePlace, signal, privateRoots, record })
 * slot.writeText('ready\n')
 * await slot.close()
 */
export class ProcessOutputTerminalSlot {
  private surface?: OpenedRunOutputTerminal
  private opening?: Promise<void>
  private pendingRelease?: Promise<void>
  private pendingReleaseBudgetSpent = false
  private closing?: Promise<void>
  private closed = false
  /** The later attempts that run while no terminal shows the output; `undefined` before a refusal and once they ended. */
  private retrying?: Promise<void>
  /** Reserves the places of {@link retrying}. */
  private preparePlace?: PrepareOutputTerminalPlace
  /** Ends the wait of {@link retrying}; {@link close} aborts it. */
  private readonly retryEnd = new AbortController()
  /** What the run printed since the refusal. */
  private readonly backlog = new OutputBacklog(RUN_OUTPUT_BACKLOG_MAX_CHARS)
  /** Whether the run is over and the window waits for its terminal, whose output no terminal showed yet. */
  private outlivesRun = false
  /** Whether this slot itself asks for a place now, which makes room by closing what the window keeps: what waits for that place stays. */
  private isAskingForPlace = false

  /** Reports whether this slot is still idle and eligible to start opening a terminal. */
  private canStartOpen(): boolean {
    return !this.closed && !this.opening && !this.surface && !this.retrying
  }

  /** Reports whether a non-abort open failure already exhausted its full deadline bound on the same pending release. */
  private hasSpentPendingReleaseBudget(): boolean {
    return !this.opening && !this.surface && this.pendingReleaseBudgetSpent
  }

  /** Opens the terminal if the slot has not already been closed or started; immediately closes an opened surface if `close()` ran concurrently. */
  async open(
    input: Parameters<typeof openNodeProcessOutputTerminal>[0],
  ): Promise<void> {
    if (this.opening) {
      await this.opening.catch(() => undefined)
      return
    }
    if (!this.canStartOpen()) return
    // Publish `this.opening` before invoking `preparePlace` so a reentrant `close()` awaits full cleanup.
    const run = Promise.resolve()
      .then(() => this.openAndAttach(input))
      .then(() => this.startRetrying(input))
    this.opening = run
    try {
      await run
    } finally {
      if (this.opening === run) this.opening = undefined
    }
  }

  /**
   * Asks for a place that was refused already, beside a run that starts without its terminal; called by {@link WaitingNodeTestOutput}, whose run made the first attempt itself.
   * @param input - What {@link open} is given.
   * @example slot.openLater({ kind: 'Test', runId, editor, preparePlace, record }) // the terminal opens 500 ms after the window has the focus
   */
  openLater(input: Parameters<typeof openNodeProcessOutputTerminal>[0]): void {
    if (this.canStartOpen()) this.startRetrying(input)
  }

  /** Performs the underlying terminal open and gives the result its place in the slot ({@link attach}). */
  private async openAndAttach(
    input: Parameters<typeof openNodeProcessOutputTerminal>[0],
  ): Promise<void> {
    if (this.closed && !this.outlivesRun) return
    const opened = await openNodeProcessOutputTerminal({
      ...input,
      // The journal of a run that is over is sealed.
      record: (type, detail) =>
        this.closed ? undefined : input.record(type, detail),
      onUnavailable:
        input.onUnavailable &&
        ((error): void => {
          if (!this.closed) input.onUnavailable?.(error)
        }),
      onReleaseStarted: (release) => {
        this.pendingRelease = release
        this.pendingReleaseBudgetSpent = false
        void release.finally(() => {
          if (this.pendingRelease === release)
            this.pendingReleaseBudgetSpent = false
        })
        input.onReleaseStarted?.(release)
      },
      onReleaseBoundExhausted: () => {
        this.pendingReleaseBudgetSpent = true
        input.onReleaseBoundExhausted?.()
      },
    })
    if (opened) await this.attach(opened)
  }

  /**
   * Takes the terminal an attempt opened: the run that goes on prints into it, a run that is over leaves its output in it, and a slot that closed meanwhile hands off its immediate close; called by {@link openAndAttach}.
   * @param opened - The open terminal.
   * @example if (opened) await this.attach(opened)
   */
  private async attach(opened: OpenedRunOutputTerminal): Promise<void> {
    if (this.outlivesRun) {
      opened.writeText(this.backlog.take())
      if (!opened.leaveToWindow?.()) await opened.close()
      return
    }
    if (this.closed) {
      // Hand off to `pendingRelease` without blocking `open()` unboundedly so `close(bound)` bounds the wait; retain `surface` if native disposal threw so a later `close()` retries it.
      const release = opened.close()
      if (opened.isDisposed?.() === false) this.surface = opened
      else this.pendingRelease = release
      return
    }
    this.surface = opened
    // What the run printed meanwhile comes first.
    const kept = this.backlog.take()
    if (kept) opened.writeText(kept)
  }

  /**
   * Goes on asking for a refused output column beside the run, which starts without it; called by {@link open} after its first attempt, and by {@link openLater}.
   * @param input - What {@link open} was given. An editor that tells no focus (plain-Node tests) is not asked again.
   * @example this.startRetrying(input)
   */
  private startRetrying(
    input: Parameters<typeof openNodeProcessOutputTerminal>[0],
  ): void {
    const window = input.editor?.window,
      { preparePlace } = input
    if (this.closed || this.surface) return
    if (!preparePlace || !tellsWindowFocus(window)) return
    this.preparePlace = preparePlace
    // The slot's end, and a failure of the last attempt, leave the output to the history.
    this.retrying = this.retryOpen(input, window, preparePlace)
      .catch(() => undefined)
      .finally(() => {
        this.retrying = undefined
      })
  }

  /**
   * Opens the refused output terminal as soon as the window has the focus; the work of {@link startRetrying}.
   * A refusal in a window that has the focus is the editor's own; after {@link RUN_OUTPUT_FOCUSED_REFUSAL_LIMIT} of them the output is shown beside the tabs that are there, in no column of its own, as a Node test's is.
   * The attempts end with the slot, which every run closes at its end, unless output waits for them ({@link leaveBacklogToWindow}), and not with the signal of {@link open}: a script's or a server's is its preparation's, and is over long before a learner may come back to the window.
   * @param input - What {@link open} was given.
   * @param window - The editor's window, which tells its focus.
   * @param preparePlace - Reserves the place of each attempt.
   * @returns Once a terminal shows the output.
   * @throws The abort of {@link retryEnd} once the slot closed.
   * @example await this.retryOpen(input, vscode.window, preparePlace) // the terminal opens 500 ms after the learner answered the dialog
   */
  private async retryOpen(
    input: Parameters<typeof openNodeProcessOutputTerminal>[0],
    window: OutputTerminalEditor['window'] & FocusTellingWindow,
    preparePlace: PrepareOutputTerminalPlace,
  ): Promise<void> {
    const { signal } = this.retryEnd
    let focusedRefusals = window.state.focused ? 1 : 0
    while (this.needsTerminal() && (await untilWindowFocus(window, signal))) {
      await delay(RUN_OUTPUT_RETRY_DELAY_MS, undefined, { signal, ref: false })
      // Another dialog took the focus again meanwhile.
      if (!window.state.focused) continue
      const isLastResort = focusedRefusals >= RUN_OUTPUT_FOCUSED_REFUSAL_LIMIT
      await this.openAndAttach({
        ...input,
        signal,
        preparePlace: (placeSignal) => {
          this.isAskingForPlace = true
          try {
            return preparePlace(placeSignal, isLastResort)
          } finally {
            this.isAskingForPlace = false
          }
        },
      })
      if (isLastResort) return
      if (window.state.focused) focusedRefusals += 1
    }
  }

  /** Says whether {@link retryOpen} still has a terminal to open: for the run that goes on, or for the output it left. */
  private needsTerminal(): boolean {
    return this.outlivesRun ? !this.backlog.isEmpty : !this.surface
  }

  /**
   * Leaves the output no terminal showed yet to the window at the run's end: the attempts go on, and the terminal stands like every other run's that is over; called by {@link closeWhenReady}.
   * The window keeps it as one of its outputs, so the next run, a page or a replay ends the attempts as it closes such a terminal.
   * @returns `true` when the window waits for it; `false` without output, and when nobody keeps it.
   * @example if (await this.leaveBacklogToWindow()) return
   */
  private async leaveBacklogToWindow(): Promise<boolean> {
    if (!this.retrying || this.backlog.isEmpty) return false
    // Set before the first wait: an attempt that ends meanwhile shows the output instead of closing its terminal.
    this.outlivesRun = true
    // The place beside the tabs only names who keeps the output; the terminal gets its own as the attempts find one.
    const beside = await this.preparePlace?.(undefined, true).catch(
      () => undefined,
    )
    this.outlivesRun = Boolean(
      beside?.keepAfterRun?.(async () => {
        if (this.isAskingForPlace) return false
        this.retryEnd.abort()
        await this.retrying
        return true
      }),
    )
    return this.outlivesRun
  }

  /** Writes output text to the terminal if open and not dismissed; while the terminal is still asked for, the text waits for it. */
  writeText(text: string): void {
    if (this.surface) this.surface.writeText(text)
    else if (this.retrying) this.backlog.push(text)
  }

  /** Waits for any in-flight open and handed-off abort release, then leaves a terminal that shows output to the window, or disposes it and releases any owned empty editor group (retaining `surface` for retry if native disposal threw). */
  private async closeWhenReady(): Promise<void> {
    const inFlight = this.opening
    if (inFlight) await inFlight.catch(() => undefined)
    if (await this.leaveBacklogToWindow()) return
    // An attempt under way ends first, so that its terminal closes with the slot.
    this.retryEnd.abort()
    await this.retrying
    const pendingRelease = this.pendingRelease
    if (pendingRelease) {
      this.pendingRelease = undefined
      await pendingRelease.catch(() => undefined)
      this.pendingReleaseBudgetSpent = false
    }
    const surface = this.surface
    if (!surface) return
    if (surface.leaveToWindow?.()) {
      this.surface = undefined
      return
    }
    await Promise.resolve()
      .then(() => surface.close())
      .catch(() => undefined)
    if (surface.isDisposed?.() === false) {
      this.closing = undefined
      return
    }
    this.surface = undefined
  }

  /** Reports whether a retained surface still awaits a retry of native `terminal.dispose()` after an earlier throw. */
  hasPendingClose(): boolean {
    return this.surface !== undefined && this.surface.isDisposed?.() === false
  }

  /** Ends the slot with its run: nothing prints any more, output the learner can read stays with the window, and output that waits for a place is left to it ({@link leaveBacklogToWindow}). Any other terminal is disposed, and the release of its owned empty editor group awaited across all callers (bounded by `bound` when supplied while letting background retirement continue safely). */
  close(bound?: OutputTerminalCloseBound): Promise<void> {
    this.closed = true
    this.closing ??= this.closeWhenReady()
    if (bound && this.hasSpentPendingReleaseBudget()) return Promise.resolve()
    return awaitOptionalBound(this.closing, bound)
  }
}

/**
 * The output of a test that starts without its terminal, because the editor refused the terminal its column: while the learner reads the browser, the window has no focus to give one.
 * Made by {@link openNodeTestOutputTerminal}. The terminal opens like a script's ({@link ProcessOutputTerminalSlot}), with all the test printed until then: in the left column as soon as the window has the focus, also after the test's end, and never over the learner's source before that.
 * @example
 * const output = new WaitingNodeTestOutput(input, preparePlace)
 * output.write({ sequence: 1, elapsedMs: 12, channel: 'stdout', text: 'RUN\n' }) // shown once the terminal opens
 */
class WaitingNodeTestOutput implements NodeTestOutputSurface {
  private readonly slot = new ProcessOutputTerminalSlot()
  private readonly receipts = new NodeTestOutputReceipts()

  /** @param input - The run's input. @param preparePlace - Reserves the place of each later attempt. */
  constructor(
    input: OpenNodeTestOutputTerminalInput,
    preparePlace: PrepareOutputTerminalPlace,
  ) {
    this.slot.openLater({
      kind: 'Test',
      runId: input.runId,
      editor: input.editor,
      preparePlace,
      record: () => undefined,
      onClosedByLearner: input.onClosedByLearner,
      onUnavailable: input.onPlacementFallback,
    })
  }

  /** Shows the test's next output, or keeps it for the terminal. @example output.write(event) */
  write(event: NodeTestOutputEvent): void {
    this.receipts.accept(event)
    this.slot.writeText(event.text)
  }

  /** Does nothing: a column of its own needs no reveal, and beside the learner's tabs one would cover the paused source. @example output.reveal() */
  reveal(): void {}

  /** Ends the test's output: a terminal that shows some stays with the window, and one that still waits opens later. @example output.dispose() */
  dispose(): void {
    void this.release()
  }

  /** Waits for what {@link dispose} began. @param bound - How long to wait. @example await output.release({ timeoutMs: 5_000 }) */
  release(bound?: OutputTerminalCloseBound): Promise<void> {
    return this.slot.close(bound)
  }
}

/** Creates a {@link NodeTestOutputTerminal}, names it to its reserved `placement`, and disposes it immediately if `ready` fails or aborts. */
async function createReadyNodeTestTerminal(
  input: OpenNodeTestOutputTerminalInput,
  location: vscode.TerminalEditorLocationOptions | undefined,
  placement?: OutputTerminalPlacement,
): Promise<NodeTestOutputTerminal> {
  const terminal = input.createTerminal(location, () =>
    placement?.noteTerminalClosed?.(),
  )
  placement?.noteTerminalName?.(terminal.terminal.name)
  try {
    await terminal.ready(input.signal)
    return terminal
  } catch (error) {
    safeDisposeTerminal(terminal)
    throw error
  }
}

/**
 * Completes the reserved column of a test's ready terminal; the last step of {@link openNodeTestOutputTerminal} before the test starts.
 * A window that lost the focus since the terminal opened is no reason to refuse the test: its output is shown, only the column has no lock, so the editor may open a stop's file there too.
 * @param input - The caller's cancellation, and where the missing lock is told.
 * @param placement - The reserved column.
 * @param terminalName - The terminal that must stand in it.
 * @throws Every other failure of the placement, such as a terminal that closed or opened elsewhere, and the cancellation.
 * @example await finalizeNodeTestPlacement(input, placement, terminal.terminal.name)
 */
async function finalizeNodeTestPlacement(
  input: OpenNodeTestOutputTerminalInput,
  placement: OutputTerminalPlacement,
  terminalName: string,
): Promise<void> {
  try {
    await placement.finalizeAfterOpen(input.signal, terminalName)
  } catch (error) {
    if (!(error instanceof OutputTerminalFocusLostError)) throw error
    input.signal.throwIfAborted()
    input.onPlacementFallback(error)
  }
  input.signal.throwIfAborted()
}

/**
 * Opens the strict output terminal for {@link OwnedNodeTestRun} in a reserved left editor column when presentation is injected.
 * A test whose reservation is refused starts all the same, and its terminal opens later in that column ({@link WaitingNodeTestOutput}): opened at once beside the learner's tabs, it covered the source for the whole run (Devin Desktop 3.18.13, a question asked before the learner went to the browser). `location` is omitted only when no presentation hook is provided (plain-Node tests), never opening the bottom panel otherwise.
 * @param input - Abort signal, terminal factory, optional presentation reservation hook, what a later terminal is opened with, release bound, and where a missing column or lock is told.
 * @returns The test's output, its terminal's name (`undefined` while the terminal waits), an idempotent release function for any owned empty terminal group, and what leaves the terminal to the window at the run's end ({@link leaveOutputToWindow}).
 * @throws When terminal creation, readiness, or post-open finalization fails after reservation (releasing the reserved empty group first), except a finalization that only missed the window's focus ({@link finalizeNodeTestPlacement}).
 * @example
 * const { terminal, release } = await openNodeTestOutputTerminal({
 *   runId,
 *   editor: vscode,
 *   signal,
 *   createTerminal: (location, onPlacementTerminalClosed) =>
 *     new NodeTestOutputTerminal(runId, vscode, onPlacementTerminalClosed, location),
 *   preparePlace,
 *   onPlacementFallback: (error) => record('node-test.output-surface-placement-fallback', { error }),
 *   onClosedByLearner: () => abort.abort(),
 * })
 */
export async function openNodeTestOutputTerminal(
  input: OpenNodeTestOutputTerminalInput,
): Promise<{
  readonly terminal: NodeTestOutputSurface
  readonly terminalName: string | undefined
  readonly release: (bound?: OutputTerminalCloseBound) => Promise<void>
  readonly leaveToWindow: () => boolean
}> {
  input.signal.throwIfAborted()
  if (!input.preparePlace) {
    const terminal = await createReadyNodeTestTerminal(input, undefined)
    return {
      terminal,
      terminalName: terminal.terminal.name,
      release: async () => undefined,
      leaveToWindow: () => false,
    }
  }
  let placement: OutputTerminalPlacement | undefined
  try {
    placement = await input.preparePlace(input.signal)
    input.signal.throwIfAborted()
  } catch (error) {
    if (placement)
      await awaitOptionalBound(
        safeReleasePlacement(placement),
        resolveCloseBound(input.releaseBound),
      )
    if (input.signal.aborted) throw error
    input.onPlacementFallback(error)
    const waiting = new WaitingNodeTestOutput(input, input.preparePlace)
    return {
      terminal: waiting,
      terminalName: undefined,
      release: (bound): Promise<void> => waiting.release(bound),
      // Its own end leaves it, also when the terminal comes only then.
      leaveToWindow: () => false,
    }
  }
  const activePlacement = placement
  let terminal: NodeTestOutputTerminal | undefined
  try {
    terminal = await createReadyNodeTestTerminal(
      input,
      {
        viewColumn: activePlacement.viewColumn,
        preserveFocus: true,
      },
      activePlacement,
    )
    await finalizeNodeTestPlacement(
      input,
      activePlacement,
      terminal.terminal.name,
    )
  } catch (error) {
    safeDisposeTerminal(terminal)
    await awaitOptionalBound(
      safeReleasePlacement(activePlacement),
      resolveCloseBound(input.releaseBound),
    )
    throw error
  }
  const opened = terminal
  let releasePromise: Promise<void> | undefined
  const release = (bound?: OutputTerminalCloseBound): Promise<void> => {
    releasePromise ??= safeReleasePlacement(activePlacement)
    return awaitOptionalBound(releasePromise, bound)
  }
  return {
    terminal: opened,
    terminalName: opened.terminal.name,
    release,
    leaveToWindow: () =>
      leaveOutputToWindow(opened, activePlacement, async () => {
        if (!safeDisposeTerminal(opened)) return false
        await release()
        return true
      }),
  }
}
