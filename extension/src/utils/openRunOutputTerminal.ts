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

/** Schedules a native timer and returns an idempotent cancellation function so {@link awaitWithinBound} works with or without an injected {@link RunClock}. */
function scheduleNativeTimeout(
  resolve: () => void,
  delayMs: number,
): () => void {
  const timer = setTimeout(resolve, delayMs)
  return (): void => clearTimeout(timer)
}

/** Runs a terminal disposal without letting host disposal errors skip placement release or trigger unhandled rejections. */
function safeDisposeTerminal(terminal: { dispose(): void } | undefined): void {
  try {
    terminal?.dispose()
  } catch {
    // Best-effort disposal: placement release must still run.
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

/**
 * Awaits `work` up to `bound.timeoutMs` on `bound.clock` (or native `setTimeout`), resolving cleanly on deadline while letting `work` finish in the background.
 * Always clears its timer in `finally` when `work` resolves first so no timer handle leaks; non-positive or `NaN` budgets return immediately and `Infinity` awaits `work` directly.
 * @param work - Idempotent background cleanup promise.
 * @param bound - Remaining deadline budget and optional injectable clock.
 * @returns `true` if `work` settled before the deadline; `false` if the deadline expired first.
 * @example await awaitWithinBound(this.closing, { clock, timeoutMs: 5_000 })
 */
async function awaitWithinBound(
  work: Promise<void>,
  bound: OutputTerminalCloseBound,
): Promise<boolean> {
  const safeWork = work.catch(() => undefined)
  if (!(bound.timeoutMs > 0)) return false
  if (!Number.isFinite(bound.timeoutMs)) {
    await safeWork
    return true
  }
  let cancel = (): void => undefined
  let settled = false
  const tracked = safeWork.then(() => {
    settled = true
  })
  const deadline = new Promise<void>((resolve) => {
    cancel = bound.clock
      ? bound.clock.set(resolve, bound.timeoutMs)
      : scheduleNativeTimeout(resolve, bound.timeoutMs)
  })
  try {
    await Promise.race([tracked, deadline])
    return settled
  } finally {
    cancel()
  }
}

/** Races a boolean completion promise against `signal` abort, cleaning up the abort listener in `finally`. */
async function raceWithAbort(
  work: Promise<boolean>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (!signal) return work
  if (signal.aborted) return false
  let onAbort = (): void => undefined
  const aborted = new Promise<boolean>((resolve) => {
    onAbort = (): void => resolve(false)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([work, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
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

/** Awaits `work` within `bound` while also waking immediately if `signal` aborts, returning whether `work` settled. */
function awaitOptionalBoundWithAbort(
  work: Promise<void>,
  bound: OutputTerminalCloseBound | undefined,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  const bounded = bound
    ? awaitWithinBound(work, bound)
    : work.catch(() => undefined).then(() => true)
  return raceWithAbort(bounded, signal)
}

/** Live read-only output terminal handle held by a non-page script or server run. */
interface OpenedRunOutputTerminal {
  writeText(text: string): void
  close(bound?: OutputTerminalCloseBound): Promise<void>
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
  ) => NodeTestOutputTerminal
  readonly preparePlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  readonly fallbackViewColumn?: vscode.ViewColumn
  readonly releaseBound?: OutputTerminalCloseBound
  readonly onPlacementFallback: (error: unknown) => void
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
      onUnexpectedClose: () => {
        activePlacement.noteTerminalClosed?.()
        input.onUnexpectedClose()
      },
    })
    const readySignal = input.signal ?? new AbortController().signal
    await terminal.ready(readySignal)
    await activePlacement.finalizeAfterOpen(input.signal, input.name)
    input.signal?.throwIfAborted()
  } catch (error) {
    safeDisposeTerminal(terminal)
    const releasing = safeReleasePlacement(placement)
    if (placement) input.onReleaseStarted?.(releasing)
    // Cancellation belongs to stop/abort: hand background release to a slot owner when present so stop() bounds it without stalling prepare() unwind.
    if (input.signal?.aborted) {
      if (!input.onReleaseStarted)
        await awaitOptionalBound(releasing, input.releaseBound)
      throw error
    }
    const settled = await awaitOptionalBoundWithAbort(
      releasing,
      input.releaseBound,
      input.signal,
    )
    if (input.signal?.aborted) throw input.signal.reason ?? error
    if (!settled && placement) input.onReleaseBoundExhausted?.()
    input.onUnavailable(error)
    return undefined
  }
  const activeTerminal = terminal
  const activePlacement = placement
  let closePromise: Promise<void> | undefined
  return {
    writeText: (text: string): void => activeTerminal.writeText(text),
    close: (bound?: OutputTerminalCloseBound): Promise<void> => {
      closePromise ??= (async () => {
        safeDisposeTerminal(activeTerminal)
        await safeReleasePlacement(activePlacement)
      })()
      return awaitOptionalBound(closePromise, bound)
    },
  }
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
  readonly kind: 'Script' | 'Server'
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
      // Hand off to `pendingRelease` without blocking `open()` unboundedly so `close(bound)` bounds the wait.
      this.pendingRelease = opened.close()
      return
    }
    this.surface = opened
  }

  /** Writes output text to the terminal if open and not dismissed. */
  writeText(text: string): void {
    this.surface?.writeText(text)
  }

  /** Waits for any in-flight open and handed-off abort release, then disposes the terminal and releases any owned empty editor group. */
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
    this.surface = undefined
    await Promise.resolve()
      .then(() => surface.close())
      .catch(() => undefined)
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
): Promise<NodeTestOutputTerminal> {
  const terminal = input.createTerminal(location)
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
        input.releaseBound,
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
  let terminal: NodeTestOutputTerminal | undefined
  try {
    terminal = await createReadyNodeTestTerminal(input, {
      viewColumn: placement.viewColumn,
      preserveFocus: true,
    })
    await placement.finalizeAfterOpen(input.signal, terminal.terminal.name)
    input.signal.throwIfAborted()
  } catch (error) {
    safeDisposeTerminal(terminal)
    await awaitOptionalBound(
      safeReleasePlacement(placement),
      input.releaseBound,
    )
    throw error
  }
  const activePlacement = placement
  let releasePromise: Promise<void> | undefined
  return {
    terminal,
    release: (bound?: OutputTerminalCloseBound): Promise<void> => {
      releasePromise ??= safeReleasePlacement(activePlacement)
      return awaitOptionalBound(releasePromise, bound)
    },
  }
}
