import { StudyError } from '../../errors'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import type { PauseIdentity } from '../../runtimeSupport/pauseGate'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type {
  RustBinHistorySink,
  RustBinRuntime,
  RustBinView,
} from '../../rustBinRuntimeTypes'
import type { RustTestCapture } from '../../rustTestRuntimeTypes'

import { defer } from './defer'

export const FAKE_RUST_BIN_SESSION_ID = 'rust-bin-session'
export const FAKE_RUST_BIN_THREAD_ID = 9

type FakeRustBinStopOptions = {
  unavailable?: string[]
  localsListed?: boolean
}

/**
 * Controllable fake `RustBinRuntime` for service, history, protocol, and Save tests without spawning Cargo or `lldb-dap`.
 * Mirrors `OwnedRustBinRun`'s confirmation gate (`confirming` → `onConfirmed` → `running` → `paused` → `ended`) and lazy history sink creation.
 */
export class FakeRustBinRuntime implements RustBinRuntime {
  readonly id = 'fake-rust-bin-run'
  history?: RustBinHistorySink
  onConfirmed?: () => Promise<RustBinHistorySink | undefined>
  sourceText?: string
  private clockMs = 0
  readonly calls: string[] = []
  prepareFailure?: StudyError
  readonly confirmGate = defer<boolean>()
  holdsConfirm = false
  confirmResult = true
  readonly stopGate = defer<void>()
  holdsStop = false
  stopFailure?: Error
  private continuedGeneration?: number
  private current: RustBinView
  private readonly listeners = new Set<() => void>()

  constructor(options: { cwd?: string; argCount?: number } = {}) {
    this.current = {
      state: 'preparing',
      cwd: options.cwd ?? '.',
      argCount: options.argCount ?? 2,
      prettyPrintersLoaded: true,
      stops: [
        { index: 0, path: 'src/main.rs', line: 3 },
        { index: 1, path: 'src/main.rs', line: 8 },
      ],
      stopsReached: [],
      pauseGeneration: 0,
      captures: [],
      outputTail: [],
      outputTruncated: false,
    }
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  async prepare(): Promise<void> {
    this.calls.push('prepare')
    this.change({
      state: 'confirming',
      packageName: 'fixture-cli',
      binName: 'fixture-bin',
    })
    const confirmed = this.holdsConfirm
      ? await this.confirmGate.promise
      : this.confirmResult
    if (this.current.state === 'stopped') return
    if (!confirmed) {
      const error = new StudyError(
        'RUST_BIN_NOT_CONFIRMED',
        'Learner declined running Rust binary fixture-bin.',
        undefined,
        undefined,
        undefined,
        { reason: 'declined', sideEffects: 'none' },
      )
      this.change({ state: 'failed', runFailure: error })
      throw error
    }
    this.history = await this.onConfirmed?.()
    if (this.view().state === 'stopped') return
    if (this.prepareFailure) {
      this.reportFailure(this.prepareFailure)
      this.change({ state: 'failed', runFailure: this.prepareFailure })
      throw this.prepareFailure
    }
    this.history?.target(0, {
      packageName: 'fixture-cli',
      binName: 'fixture-bin',
      cwd: this.current.cwd,
      toolchain: {
        cargoVersion: 'cargo 1.100.0 (abc 2026-11-05)',
        rustcVersion: 'rustc 1.100.0 (def 2026-11-09)',
        lldbDapVersion: 'LLVM version 21.0.0',
      },
      prettyPrintersLoaded: true,
    })
    this.change({
      state: 'running',
      packageName: 'fixture-cli',
      binName: 'fixture-bin',
    })
  }

  view(): RustBinView {
    return { ...this.current }
  }

  onDidChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener)
    return {
      dispose: (): void => {
        this.listeners.delete(listener)
      },
    }
  }

  async continue(pause: PauseIdentity): Promise<void> {
    if (this.continuedGeneration === pause.generation)
      throw new StudyError(
        'STALE_PAUSE',
        'That is not the current pause of the Rust binary.',
      )
    this.continuedGeneration = pause.generation
    this.calls.push(
      `continue:${pause.sessionId}:${pause.threadId}:${pause.generation}`,
    )
    await Promise.resolve()
    this.change({ state: 'running', pause: undefined })
  }

  async stop(): Promise<void> {
    this.calls.push('stop')
    this.confirmGate.resolve(false)
    if (this.holdsStop) await this.stopGate.promise
    if (this.stopFailure) throw this.stopFailure
    this.change({
      state: this.current.outcome ? 'ended' : 'stopped',
      pause: undefined,
      heldPause: undefined,
      cleanupConfirmed: true,
    })
  }

  change(patch: Partial<RustBinView>): void {
    this.current = { ...this.current, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  pauseAt(
    stopIndex: number,
    display = '42',
    options: FakeRustBinStopOptions = {},
  ): void {
    const generation = this.current.pauseGeneration + 1
    const line = this.current.stops[stopIndex]?.line ?? 1
    const capture: RustTestCapture = {
      stopIndex,
      source: {
        path: 'src/main.rs',
        hash:
          this.sourceText === undefined
            ? 'b'.repeat(64)
            : sha256(this.sourceText),
        line,
        column: 5,
      },
      frame: { name: 'fixture_bin::run_cli', line, column: 5 },
      facts: [{ path: 'count', mode: 'value', display, type: 'usize' }],
      unavailableFacts: options.unavailable ?? [],
      capturedAtMs: 10,
    }
    this.history?.stop(
      this.tick(),
      generation,
      capture,
      this.snapshotOf(capture, options.localsListed ?? true),
    )
    this.change({
      state: 'paused',
      pauseGeneration: generation,
      stopsReached: [...this.current.stopsReached, stopIndex],
      captures: [...this.current.captures, capture],
      pause: {
        sessionId: FAKE_RUST_BIN_SESSION_ID,
        threadId: FAKE_RUST_BIN_THREAD_ID,
        generation,
        stopIndex,
        captureIndex: this.current.captures.length,
      },
    })
  }

  holdForLearner(reason = 'The learner stepped over a line.'): void {
    this.change({
      state: 'learner-paused',
      pauseGeneration: this.current.pauseGeneration + 1,
      pause: undefined,
      heldPause: { reason },
    })
  }

  exit(exitCode: number | null = 0, outputTail = ['done']): void {
    this.history?.end(this.tick(), {
      kind: 'exited',
      exitCode,
      ...this.stopLists(),
    })
    this.change({
      state: 'ended',
      pause: undefined,
      outcome: { exitCode },
      outputTail,
    })
  }

  fail(error: StudyError): void {
    this.reportFailure(error)
    this.change({ state: 'failed', pause: undefined, runFailure: error })
  }

  print(text: string, channel: 'stdout' | 'stderr' = 'stdout'): void {
    this.history?.output(this.tick(), channel, text)
  }

  private reportFailure(error: StudyError): void {
    const reason = error.details?.reason
    this.history?.end(this.tick(), {
      kind: 'failed',
      failure: {
        code: error.code,
        ...(typeof reason === 'string' ? { reason } : {}),
      },
      ...this.stopLists(),
    })
  }

  private stopLists(): { stopsReached: number[]; stopsNotReached: number[] } {
    const declared = this.current.stops.map((stop) => stop.index)
    return {
      stopsReached: declared.filter((index) =>
        this.current.stopsReached.includes(index),
      ),
      stopsNotReached: declared.filter(
        (index) => !this.current.stopsReached.includes(index),
      ),
    }
  }

  private tick(): number {
    this.clockMs += 5
    return this.clockMs
  }

  private snapshotOf(
    capture: RustTestCapture,
    localsListed: boolean,
  ): ReplayDebugSnapshot | undefined {
    if (this.sourceText === undefined) return undefined
    const { line, column } = capture.source
    return {
      version: 1,
      frames: [
        {
          name: capture.frame.name,
          line,
          column,
          source: {
            name: capture.source.path,
            text: this.sourceText,
            hash: capture.source.hash,
            line,
          },
          scopes: [
            localsListed
              ? { name: 'Locals', variables: [0] }
              : {
                  name: 'Locals',
                  variables: [],
                  unavailable:
                    'The debugger did not list the values of this stop in time.',
                },
          ],
        },
      ],
      variables: localsListed
        ? [
            {
              name: 'count',
              value: capture.facts[0]?.display ?? '',
              type: 'usize',
              children: [],
            },
          ]
        : [],
      limitations: [],
    }
  }
}
