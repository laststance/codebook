import type * as vscode from 'vscode'

import {
  RunOutputTerminal,
  type NodeTestOutputTerminal,
  type OutputTerminalEditor,
  type OutputTerminalPlacement,
} from '../nodeTestOutputTerminal'

import type { RunClock } from './runningTimeLimit'
import { sanitizeCause, type CauseRoots } from './sanitizeCause'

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
  readonly isDisposed?: () => boolean
}

/** Input to {@link openBestEffortOutputTerminal} for script and server runs. */
interface OpenBestEffortOutputTerminalInput {
  readonly name: string
  readonly editor: OutputTerminalEditor
  readonly preparePlace: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  readonly signal?: AbortSignal
  readonly releaseBound?: OutputTerminalCloseBound
  readonly onReleaseStarted?: (release: Promise<void>) => void
  readonly onReleaseBoundExhausted?: () => void
  readonly onUnexpectedClose: () => void
  readonly onUnavailable: (error: unknown) => void
}

/** Input to {@link openNodeTestOutputTerminal} for strict test runs. */
interface OpenNodeTestOutputTerminalInput {
  readonly signal: AbortSignal
  readonly createTerminal: (
    location?: vscode.TerminalEditorLocationOptions,
    onPlacementTerminalClosed?: () => void,
  ) => NodeTestOutputTerminal
  readonly preparePlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  readonly fallbackViewColumn?: vscode.ViewColumn
  readonly releaseBound?: OutputTerminalCloseBoundSource
  readonly onPlacementFallback: (error: unknown) => void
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
  return {
    writeText: (text: string): void => activeTerminal.writeText(text),
    isDisposed: (): boolean => terminalDisposed,
    close: (bound?: OutputTerminalCloseBound): Promise<void> => {
      if (!ensureDisposed()) return Promise.resolve()
      closePromise ??= safeReleasePlacement(activePlacement)
      return awaitOptionalBound(closePromise, bound)
    },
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
 * @param input - Run kind label (`Script` or `Server`), run id, optional presentation/editor hooks, abort signal, optional private roots for cause sanitization, and run event recorder.
 * @returns The opened {@link OpenedRunOutputTerminal}, or `undefined` when unavailable or not injected.
 * @example
 * const surface = await openNodeProcessOutputTerminal({ kind: 'Server', runId: this.id, editor, preparePlace, signal, privateRoots, record })
 */
export function openNodeProcessOutputTerminal(input: {
  readonly kind: 'Binary' | 'Script' | 'Server' | 'Test'
  readonly runId: string
  readonly editor?: OutputTerminalEditor
  readonly preparePlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  readonly signal?: AbortSignal
  readonly releaseBound?: OutputTerminalCloseBound
  readonly onReleaseStarted?: (release: Promise<void>) => void
  readonly onReleaseBoundExhausted?: () => void
  readonly privateRoots?: CauseRoots
  readonly record: (type: string, detail?: unknown) => unknown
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
    onUnexpectedClose: () => {
      input.record('node-server.output-surface-closed')
    },
    onUnavailable: (error) => {
      input.record('node-server.output-surface-unavailable', {
        cause: sanitizeCause(error, input.privateRoots ?? { storage: [] }),
      })
    },
  })
}

/**
 * Holds a single best-effort {@link OpenedRunOutputTerminal} for {@link OwnedNodeScriptRun} or {@link OwnedNodeServerRun} so concurrent `onStopped`, `stop()`, and failed `prepare()` paths share one close/release promise.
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

  /** Reports whether this slot is still idle and eligible to start opening a terminal. */
  private canStartOpen(): boolean {
    return !this.closed && !this.opening && !this.surface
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
    const run = Promise.resolve().then(() => this.openAndAttach(input))
    this.opening = run
    try {
      await run
    } finally {
      if (this.opening === run) this.opening = undefined
    }
  }

  /** Performs the underlying terminal open and binds or hands off immediate close of the resulting surface depending on {@link closed}. */
  private async openAndAttach(
    input: Parameters<typeof openNodeProcessOutputTerminal>[0],
  ): Promise<void> {
    if (this.closed) return
    const opened = await openNodeProcessOutputTerminal({
      ...input,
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
    if (!opened) return
    if (this.closed) {
      // Hand off to `pendingRelease` without blocking `open()` unboundedly so `close(bound)` bounds the wait; retain `surface` if native disposal threw so a later `close()` retries it.
      const release = opened.close()
      if (opened.isDisposed?.() === false) this.surface = opened
      else this.pendingRelease = release
      return
    }
    this.surface = opened
  }

  /** Writes output text to the terminal if open and not dismissed. */
  writeText(text: string): void {
    this.surface?.writeText(text)
  }

  /** Waits for any in-flight open and handed-off abort release, then disposes the terminal and releases any owned empty editor group (retaining `surface` for retry if native disposal threw). */
  private async closeWhenReady(): Promise<void> {
    const inFlight = this.opening
    if (inFlight) await inFlight.catch(() => undefined)
    const pendingRelease = this.pendingRelease
    if (pendingRelease) {
      this.pendingRelease = undefined
      await pendingRelease.catch(() => undefined)
      this.pendingReleaseBudgetSpent = false
    }
    const surface = this.surface
    if (!surface) return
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

  /** Disposes the terminal and awaits release of any owned empty editor group across all callers (bounded by `bound` when supplied while letting background retirement continue safely). */
  close(bound?: OutputTerminalCloseBound): Promise<void> {
    this.closed = true
    this.closing ??= this.closeWhenReady()
    if (bound && this.hasSpentPendingReleaseBudget()) return Promise.resolve()
    return awaitOptionalBound(this.closing, bound)
  }
}

/** Creates a {@link NodeTestOutputTerminal} and disposes it immediately if `ready` fails or aborts. */
async function createReadyNodeTestTerminal(
  input: OpenNodeTestOutputTerminalInput,
  location: vscode.TerminalEditorLocationOptions | undefined,
  onPlacementTerminalClosed?: () => void,
): Promise<NodeTestOutputTerminal> {
  const terminal = input.createTerminal(location, onPlacementTerminalClosed)
  try {
    await terminal.ready(input.signal)
    return terminal
  } catch (error) {
    safeDisposeTerminal(terminal)
    throw error
  }
}

/**
 * Opens the strict output terminal for {@link OwnedNodeTestRun} in a reserved left editor column when presentation is injected.
 * Falls back to `location: { viewColumn: fallbackViewColumn, preserveFocus: true }` (never opening the bottom panel) if reservation itself throws while presentation is injected, and omits `location` only when no presentation hook is provided (plain-Node tests).
 * @param input - Run id, editor API, abort signal, close callback, optional presentation reservation hook, and fallback column.
 * @returns The opened {@link NodeTestOutputTerminal} and an idempotent release function for any owned empty terminal group.
 * @throws When terminal creation, readiness, or post-open finalization fails after reservation (releasing the reserved empty group first).
 * @example
 * const { terminal, release } = await openNodeTestOutputTerminal({ runId, editor: vscode, signal, onUnexpectedClose, preparePlace, fallbackViewColumn: vscode.ViewColumn.One, onPlacementFallback })
 */
export async function openNodeTestOutputTerminal(
  input: OpenNodeTestOutputTerminalInput,
): Promise<{
  readonly terminal: NodeTestOutputTerminal
  readonly release: (bound?: OutputTerminalCloseBound) => Promise<void>
}> {
  input.signal.throwIfAborted()
  if (!input.preparePlace) {
    const terminal = await createReadyNodeTestTerminal(input, undefined)
    return { terminal, release: async () => undefined }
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
    const fallbackLocation =
      input.fallbackViewColumn === undefined
        ? undefined
        : { viewColumn: input.fallbackViewColumn, preserveFocus: true }
    const terminal = await createReadyNodeTestTerminal(input, fallbackLocation)
    return { terminal, release: async () => undefined }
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
      () => activePlacement.noteTerminalClosed?.(),
    )
    await activePlacement.finalizeAfterOpen(
      input.signal,
      terminal.terminal.name,
    )
    input.signal.throwIfAborted()
  } catch (error) {
    safeDisposeTerminal(terminal)
    await awaitOptionalBound(
      safeReleasePlacement(activePlacement),
      resolveCloseBound(input.releaseBound),
    )
    throw error
  }
  let releasePromise: Promise<void> | undefined
  return {
    terminal,
    release: (bound?: OutputTerminalCloseBound): Promise<void> => {
      releasePromise ??= safeReleasePlacement(activePlacement)
      return awaitOptionalBound(releasePromise, bound)
    },
  }
}
