import type * as vscode from 'vscode'

import {
  RunOutputTerminal,
  type NodeTestOutputTerminal,
  type OutputTerminalEditor,
  type OutputTerminalPlacement,
} from '../nodeTestOutputTerminal'

import { sanitizeCause, type CauseRoots } from './sanitizeCause'

/** Live read-only output terminal handle held by a non-page script or server run. */
export interface OpenedRunOutputTerminal {
  writeText(text: string): void
  close(): Promise<void>
}

/** Input to {@link openBestEffortOutputTerminal} for script and server runs. */
interface OpenBestEffortOutputTerminalInput {
  readonly name: string
  readonly editor: OutputTerminalEditor
  readonly preparePlace: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  readonly signal?: AbortSignal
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
  let placement: OutputTerminalPlacement | undefined
  let terminal: RunOutputTerminal | undefined
  try {
    placement = await input.preparePlace(input.signal)
    terminal = new RunOutputTerminal({
      name: input.name,
      editor: input.editor,
      location: { viewColumn: placement.viewColumn, preserveFocus: true },
      strictSequence: false,
      onUnexpectedClose: input.onUnexpectedClose,
    })
    const readySignal = input.signal ?? new AbortController().signal
    await terminal.ready(readySignal)
    await placement.finalizeAfterOpen(input.signal)
  } catch (error) {
    terminal?.dispose()
    if (placement) await placement.release().catch(() => undefined)
    input.onUnavailable(error)
    return undefined
  }
  const activeTerminal = terminal
  const activePlacement = placement
  let closePromise: Promise<void> | undefined
  return {
    writeText: (text: string): void => activeTerminal.writeText(text),
    close: (): Promise<void> => {
      closePromise ??= (async () => {
        activeTerminal.dispose()
        await activePlacement.release().catch(() => undefined)
      })()
      return closePromise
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
  readonly privateRoots?: CauseRoots
  readonly record: (type: string, detail?: unknown) => unknown
}): Promise<OpenedRunOutputTerminal | undefined> {
  if (!input.preparePlace || !input.editor) return Promise.resolve(undefined)
  return openBestEffortOutputTerminal({
    name: `Codebook · ${input.kind} output ${input.runId.slice(0, 8)}`,
    editor: input.editor,
    preparePlace: input.preparePlace,
    signal: input.signal,
    onUnexpectedClose: () => {
      input.record('node-server.output-surface-closed')
    },
    onUnavailable: (error) => {
      input.record('node-server.output-surface-unavailable', {
        cause: input.privateRoots
          ? sanitizeCause(String(error), input.privateRoots)
          : String(error),
      })
    },
  })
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
  readonly release: () => Promise<void>
}> {
  if (!input.preparePlace) {
    const terminal = input.createTerminal(undefined)
    await terminal.ready(input.signal)
    return { terminal, release: async () => undefined }
  }
  let placement: OutputTerminalPlacement | undefined
  try {
    placement = await input.preparePlace(input.signal)
  } catch (error) {
    if (input.signal.aborted) throw error
    input.onPlacementFallback(error)
    const terminal = input.createTerminal(
      input.fallbackViewColumn === undefined
        ? undefined
        : { viewColumn: input.fallbackViewColumn, preserveFocus: true },
    )
    await terminal.ready(input.signal)
    return { terminal, release: async () => undefined }
  }
  let terminal: NodeTestOutputTerminal | undefined
  try {
    terminal = input.createTerminal({
      viewColumn: placement.viewColumn,
      preserveFocus: true,
    })
    await terminal.ready(input.signal)
    await placement.finalizeAfterOpen(input.signal)
  } catch (error) {
    terminal?.dispose()
    await placement.release().catch(() => undefined)
    throw error
  }
  const activePlacement = placement
  let released = false
  return {
    terminal,
    release: async (): Promise<void> => {
      if (released) return
      released = true
      await activePlacement.release().catch(() => undefined)
    },
  }
}
