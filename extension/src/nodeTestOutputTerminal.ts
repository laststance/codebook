import type * as vscode from 'vscode'

import type { RunId, RuntimeId } from './domainTypes'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import type { NodeTestOutputEvent } from './utils/launchNodeTest'

const TERMINAL_READY_TIMEOUT_MS = 8_000

/** Minimal native editor API needed by {@link RunOutputTerminal} and {@link NodeTestOutputTerminal}; the window's focus is absent in plain-Node tests, where a refused output column is not asked for again. */
export type OutputTerminalEditor = Pick<typeof vscode, 'EventEmitter'> & {
  window: Pick<typeof vscode.window, 'createTerminal'> &
    Partial<
      Pick<
        typeof vscode.window,
        'state' | 'onDidChangeWindowState' | 'tabGroups'
      >
    >
}

/**
 * Reserved editor-area column for a non-page run's live output terminal, created by {@link OutputTerminalColumn.prepareOutputTerminalPlace}.
 * Callers open the terminal in {@link viewColumn} while the group is still unlocked, await terminal readiness, call {@link finalizeAfterOpen} to lock and return focus, and call {@link release} after disposing the terminal on stop or failure.
 */
export interface OutputTerminalPlacement {
  readonly viewColumn: vscode.ViewColumn
  finalizeAfterOpen(
    signal?: AbortSignal,
    expectedTerminalName?: string,
  ): Promise<void>
  release(): Promise<void>
  /** Takes the terminal's name as soon as the terminal was asked for, so that a {@link release} before {@link finalizeAfterOpen} (the terminal was never ready) waits for the tab the editor still shows. */
  noteTerminalName?(name: string): void
  /** Optional notification that the user manually dismissed the run's terminal tab before `release()` ran so ownership tracking drops that label immediately. */
  noteTerminalClosed?(): void
  /**
   * Takes over the terminal of a run that is over, so the learner can compare the chat's answer with what the program printed; absent where nobody could close it later (plain-Node tests).
   * @param close - Closes the terminal and gives its column back; answers whether the terminal is gone, and is called again while it is not.
   * @returns `true` when the terminal stands from now on until the next run or a replay takes the column; `false` when the window is going away, and the run closes the terminal.
   */
  keepAfterRun?(close: () => Promise<boolean>): boolean
}

/**
 * Reserves the place of a run's output terminal, given to the runs by {@link StudyPresentation}.
 * @param signal - Cancellation of the reservation.
 * @param isBesideTabs - `true` for the place of last resort: a tab beside the ones that are there, in no column of its own.
 */
export type PrepareOutputTerminalPlace = (
  signal?: AbortSignal,
  isBesideTabs?: boolean,
) => Promise<OutputTerminalPlacement>

/**
 * The refusal of {@link OutputTerminalPlacement.finalizeAfterOpen} while another window has the focus: the terminal stands and can be used, only its column got no lock.
 * Thrown by {@link StudyWorkspace}; {@link openNodeTestOutputTerminal} lets the test start all the same.
 * @example throw new OutputTerminalFocusLostError()
 */
export class OutputTerminalFocusLostError extends Error {
  override readonly name = 'OutputTerminalFocusLostError'
  constructor() {
    super(
      'Focus this Codebook window before locking its output terminal group.',
    )
  }
}

/** Configuration for {@link RunOutputTerminal}. */
interface RunOutputTerminalOptions {
  readonly name: string
  readonly editor: OutputTerminalEditor
  readonly location?: vscode.TerminalEditorLocationOptions
  /** When `true`, enforces monotonic sequence numbers and throws on writes/reveals after close (used by {@link NodeTestOutputTerminal}); when `false`, treats user close as benign display dismissal. */
  readonly strictSequence?: boolean
  readonly onUnexpectedClose?: () => void
  /** Optional notification invoked once when the editor actually closes the pseudoterminal (both user dismissal and programmatic disposal). */
  readonly onClosed?: () => void
}

/**
 * Checks that a Node test's output arrives whole and in order, whether its terminal stands ({@link RunOutputTerminal.write}) or still waits for its column ({@link openNodeTestOutputTerminal}).
 * @example
 * const receipts = new NodeTestOutputReceipts()
 * receipts.accept({ sequence: 1, elapsedMs: 12, channel: 'stdout', text: 'RUN\n' })
 */
export class NodeTestOutputReceipts {
  private sequence = 0
  private elapsedMs = 0

  /** Takes the next receipt. @param event - What the test printed. @throws For a missing, repeated, older or oversized one. @example receipts.accept(event) */
  accept(event: NodeTestOutputEvent): void {
    if (
      event.sequence !== this.sequence + 1 ||
      !Number.isFinite(event.elapsedMs) ||
      event.elapsedMs < this.elapsedMs ||
      event.text.length > 4_096
    )
      throw new Error(
        'Node test output receipt is missing, repeated or out of order.',
      )
    this.sequence = event.sequence
    this.elapsedMs = event.elapsedMs
  }
}

/**
 * Presents a non-page run's actual live output in a native, read-only editor-area terminal (or panel when `location` is omitted in plain-Node tests).
 * Called by {@link OwnedNodeTestRun}, {@link OwnedNodeScriptRun} and {@link OwnedNodeServerRun} via {@link openNodeTestOutputTerminal} and {@link openBestEffortOutputTerminal}.
 * @example
 * const output = new RunOutputTerminal({ name: 'Codebook · Server output 12345678', editor: vscode, location: { viewColumn: vscode.ViewColumn.One, preserveFocus: true }, strictSequence: false })
 * await output.ready(signal)
 * output.writeText('Listening on 127.0.0.1:4100\n')
 */
export class RunOutputTerminal {
  readonly terminal: vscode.Terminal
  private readonly emitter: vscode.EventEmitter<string>
  private readonly opened: Promise<void>
  private readonly strictSequence: boolean
  private readonly surfaceLabel: string
  private resolveOpen?: () => void
  private rejectOpen?: (error: Error) => void
  private isOpen = false
  private closed = false
  private notifiedClosed = false
  /** Whether the run printed something the learner can still read here. */
  private hasPrinted = false
  /** Hears of a close the learner made; the run's own until {@link outliveRun}. */
  private onUnexpectedClose?: () => void
  private disposed = false
  private emitterDisposed = false
  private readonly receipts = new NodeTestOutputReceipts()

  constructor(options: RunOutputTerminalOptions) {
    this.strictSequence = options.strictSequence ?? true
    this.onUnexpectedClose = options.onUnexpectedClose
    this.surfaceLabel = this.strictSequence
      ? 'Owned Node test output terminal'
      : 'Owned run output terminal'
    this.emitter = new options.editor.EventEmitter<string>()
    this.opened = new Promise<void>((resolve, reject) => {
      this.resolveOpen = resolve
      this.rejectOpen = reject
    })
    // Prevent unhandled rejections if close/dispose runs before a caller awaits ready().
    void this.opened.catch(() => undefined)
    const pty: vscode.Pseudoterminal = {
      onDidWrite: this.emitter.event,
      open: () => {
        if (this.closed) return
        this.isOpen = true
        this.resolveOpen?.()
      },
      close: () => {
        const alreadyClosed = this.closed
        this.closed = true
        this.isOpen = false
        this.rejectOpen?.(
          new Error(`${this.surfaceLabel} closed before capture was ready.`),
        )
        if (!this.notifiedClosed) {
          this.notifiedClosed = true
          options.onClosed?.()
        }
        if (!this.disposed && !alreadyClosed) this.onUnexpectedClose?.()
      },
    }
    let created: vscode.Terminal | undefined
    try {
      created = options.editor.window.createTerminal({
        name: options.name,
        pty,
        ...(options.location
          ? { location: options.location, isTransient: true }
          : {}),
      })
      created.show(true)
    } catch (error) {
      this.disposed = true
      this.closed = true
      created?.dispose()
      this.emitter.dispose()
      throw error
    }
    this.terminal = created
  }

  /** Waits for the actual native terminal renderer before letting the process produce output. @example await output.ready(signal) */
  async ready(signal: AbortSignal): Promise<void> {
    await awaitResponse(
      this.opened,
      this.surfaceLabel.toLowerCase(),
      signal,
      TERMINAL_READY_TIMEOUT_MS,
    )
    if (!this.isOpen || this.closed)
      throw new Error(`${this.surfaceLabel} is unavailable.`)
  }

  /** Brings this run's output tab forward without stealing keyboard focus; ignores close when non-strict. @example output.reveal() */
  reveal(): void {
    if (!this.isOpen || this.closed) {
      if (this.strictSequence)
        throw new Error(`${this.surfaceLabel} was closed.`)
      return
    }
    this.terminal.show(true)
  }

  /** Writes sanitized or masked text without echoing input; ignores writes after benign close when non-strict. @example output.writeText('ready\n') */
  writeText(text: string): void {
    if (!this.isOpen || this.closed) {
      if (this.strictSequence)
        throw new Error(`${this.surfaceLabel} was closed.`)
      return
    }
    this.print(text)
  }

  /** Writes only the next observed output receipt without echoing input or synthesizing a test result. @example output.write({sequence:1,elapsedMs:12,channel:'stdout',text:'RUN\n'}) */
  write(event: NodeTestOutputEvent): void {
    if (!this.isOpen || this.closed)
      throw new Error(`${this.surfaceLabel} was closed.`)
    this.receipts.accept(event)
    this.print(event.text)
  }

  /** Hands text to the editor's terminal; the last step of both writes. @example this.print('ready\n') */
  private print(text: string): void {
    this.hasPrinted ||= text.trim() !== ''
    this.emitter.fire(text.replace(/\r?\n/g, '\r\n'))
  }

  /** Says whether the terminal still stands and shows something the run printed; asked at the run's end. @example output.showsOutput() // => false for a server that was stopped before its first line */
  showsOutput(): boolean {
    return this.isOpen && !this.closed && this.hasPrinted
  }

  /**
   * Lets the terminal stand after its run: a close by the learner is no longer the run's, whose journal is sealed.
   * @param onClosed - Hears of that close instead.
   * @example output.outliveRun(() => void close())
   */
  outliveRun(onClosed: () => void): void {
    this.onUnexpectedClose = onClosed
  }

  /** Releases only this run's terminal and event source after owned execution ends, keeping native close retryable if `terminal.dispose()` throws. @example output.dispose() */
  dispose(): void {
    if (this.disposed) return
    this.closed = true
    this.isOpen = false
    this.rejectOpen?.(
      new Error(`${this.surfaceLabel} closed before capture was ready.`),
    )
    try {
      this.terminal.dispose()
      this.disposed = true
    } finally {
      if (!this.emitterDisposed) {
        this.emitterDisposed = true
        this.emitter.dispose()
      }
    }
  }
}

/** Presents the owned Node test's actual output in a native, read-only editor terminal before process input begins. Called by {@link OwnedNodeTestRun}; closing it invalidates further live capture. @param runId - Exact owning run. @param editor - Native editor API. @example const output = new NodeTestOutputTerminal(runId, vscode); await output.ready(signal); output.write(event) */
export class NodeTestOutputTerminal extends RunOutputTerminal {
  constructor(
    runId: RunId | RuntimeId,
    editor: OutputTerminalEditor,
    onUnexpectedClose?: () => void,
    location?: vscode.TerminalEditorLocationOptions,
  ) {
    super({
      name: `Codebook · Test output ${runId.slice(0, 8)}`,
      editor,
      location,
      strictSequence: true,
      onUnexpectedClose,
    })
  }
}
