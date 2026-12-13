import { StudyError } from '../../errors'
import type { ReplayDebugSnapshot } from '../../replayDebugSchemas'
import type { PauseIdentity } from '../../runtimeSupport/pauseGate'
import { sha256 } from '../../runtimeSupport/utils/sha256'
import type { RustTestHistorySink } from '../../rustTestHistorySink'
import type {
  RustTestCapture,
  RustTestRuntime,
  RustTestView,
} from '../../rustTestRuntimeTypes'
import type { RustLibtestVerdict } from '../../utils/parseRustTestOutput'

import { defer } from './defer'

/** The session and thread every fake Rust test pause uses. */
export const FAKE_RUST_SESSION_ID = 'rust-session'
export const FAKE_RUST_THREAD_ID = 7

/** How a test shapes one fake stop beyond its displayed value. */
type FakeRustStopOptions = {
  /** The required inspections the stop could not read, as `<mode>:<path>`. */
  unavailable?: string[]
  /** `false` reports a stop whose Locals the debugger did not list in time, so its snapshot holds no value. */
  localsListed?: boolean
}

/**
 * A stand-in for the rust-test run that a test drives by hand: it prepares, pauses at declared stops, holds a learner's pause, exits with a verdict, fails and stops, and fires {@link RustTestRuntime.onDidChange} after every change, so the service, the resources and the protocol are tested without Cargo, `lldb-dap` or an editor.
 * When the service handed it a history sink ({@link FakeRustTestRuntime.history}), it reports to that sink first, as the real run does: the target before the test runs, each stop with its snapshot, each printed line, and the test's exit or the run's failure (a stop reports no end).
 * @example
 * const run = new FakeRustTestRuntime()
 * await run.prepare()
 * run.pauseAt(0) // run.view().state === 'paused'
 */
export class FakeRustTestRuntime implements RustTestRuntime {
  readonly id = 'fake-rust-run'
  /** The sink the service gave `createRustTestRun`; absent when no history started. */
  history?: RustTestHistorySink
  /** The text of `src/lib.rs` the run executed: when set, each capture names its SHA-256 and each stop's snapshot carries it; when absent, captures name a hash of no text and stops report no snapshot. */
  sourceText?: string
  /** The run's clock in milliseconds since the launch, moved forward by every report to the history. */
  private clockMs = 0
  /** Each call the service made, in order; a continuation names the identity it was given, and only an accepted one is listed. */
  readonly calls: string[] = []
  /** Makes `prepare()` report this as the run's own failure and reject with it. */
  prepareFailure?: StudyError
  /** Holds `prepare()` until the test settles it or a `stop()` ends the preparation, as a Cargo build that takes time. */
  readonly prepareGate = defer<void>()
  holdsPrepare = false
  /** Holds `stop()` until the test settles it, as a debugger teardown that takes time. */
  readonly stopGate = defer<void>()
  holdsStop = false
  /** Makes `stop()` reject once its gate (if held) settled, as a process that may still be alive. */
  stopFailure?: Error
  /** The pause generation a continuation reserved, as the real run reserves it before its first await. */
  private continuedGeneration?: number
  private current: RustTestView = {
    state: 'preparing',
    testFile: 'src/lib.rs',
    testName: 'tests::closest_match_finds_typo',
    prettyPrintersLoaded: true,
    stops: [
      { index: 0, path: 'src/lib.rs', line: 3 },
      { index: 1, path: 'src/lib.rs', line: 10 },
    ],
    stopsReached: [],
    pauseGeneration: 0,
    captures: [],
    outputTail: [],
    outputTruncated: false,
  }
  private readonly listeners = new Set<() => void>()

  /** How many listeners the service still has on the run; a released run has none. */
  get listenerCount(): number {
    return this.listeners.size
  }

  async prepare(): Promise<void> {
    this.calls.push('prepare')
    if (this.holdsPrepare) await this.prepareGate.promise
    // A stop that arrived during the preparation is the run's end, as the real run's.
    if (this.current.state === 'stopped') return
    if (this.prepareFailure) {
      this.reportFailure(this.prepareFailure)
      this.change({ state: 'failed', runFailure: this.prepareFailure })
      throw this.prepareFailure
    }
    this.history?.target(0, {
      packageName: 'fixture-crate',
      target: { kind: 'lib', name: 'fixture_crate' },
      toolchain: { cargoVersion: 'cargo 1.100.0 (abc1234 2026-11-01)' },
      prettyPrintersLoaded: true,
    })
    this.change({
      state: 'running',
      packageName: 'fixture-crate',
      target: { kind: 'lib', name: 'fixture_crate' },
    })
  }

  view(): RustTestView {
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
    // A second continuation of the pause being continued is refused, as the real run reserves the pause before it resumes the debugger.
    if (this.continuedGeneration === pause.generation)
      throw new StudyError(
        'STALE_PAUSE',
        'That is not the current pause of the Rust test; read the run resource for the current state.',
      )
    this.continuedGeneration = pause.generation
    this.calls.push(
      `continue:${pause.sessionId}:${pause.threadId}:${pause.generation}`,
    )
    // The pause stays in the view until the debugger answered the resume, as the real run's does.
    await Promise.resolve()
    this.change({ state: 'running', pause: undefined })
  }

  async stop(): Promise<void> {
    this.calls.push('stop')
    // A stop ends a preparation under way.
    this.prepareGate.resolve()
    if (this.holdsStop) await this.stopGate.promise
    if (this.stopFailure) throw this.stopFailure
    // A test that exited keeps its end; any other run reads stopped.
    this.change({
      state: this.current.verdict ? 'ended' : 'stopped',
      pause: undefined,
      heldPause: undefined,
      cleanupConfirmed: true,
    })
  }

  /** Merges a change into the view and tells the listeners. */
  change(patch: Partial<RustTestView>): void {
    this.current = { ...this.current, ...patch }
    for (const listener of [...this.listeners]) listener()
  }

  /** The test paused at declared stop `stopIndex`, with a new pause generation and one captured value; the history is told first. */
  pauseAt(
    stopIndex: number,
    display = '3',
    options: FakeRustStopOptions = {},
  ): void {
    const generation = this.current.pauseGeneration + 1
    const line = this.current.stops[stopIndex]?.line ?? 1
    const capture: RustTestCapture = {
      stopIndex,
      source: {
        path: 'src/lib.rs',
        hash:
          this.sourceText === undefined
            ? 'a'.repeat(64)
            : sha256(this.sourceText),
        line,
        column: 5,
      },
      frame: { name: 'fixture_crate::closest_match', line, column: 5 },
      facts: [{ path: 'distance', mode: 'value', display, type: 'usize' }],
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
        sessionId: FAKE_RUST_SESSION_ID,
        threadId: FAKE_RUST_THREAD_ID,
        generation,
        stopIndex,
        captureIndex: this.current.captures.length,
      },
    })
  }

  /** The learner paused the test themselves (a step or their own breakpoint); Codebook never resumes it. */
  holdForLearner(reason = 'The learner stepped over a line.'): void {
    this.change({
      state: 'learner-paused',
      pauseGeneration: this.current.pauseGeneration + 1,
      pause: undefined,
      heldPause: { reason },
    })
  }

  /** The test process exited by itself with the libtest verdict, as a passing or failing test does; the history is told the end first. */
  exit(verdict: Partial<RustLibtestVerdict> = {}): void {
    const reported: RustLibtestVerdict = {
      outcome: 'passed',
      exitCode: 0,
      passed: 1,
      failed: 0,
      ignored: 0,
      ranCount: 1,
      ...verdict,
    }
    this.history?.end(this.tick(), {
      kind: 'exited',
      verdict: reported,
      ...this.stopLists(),
    })
    this.change({
      state: 'ended',
      pause: undefined,
      verdict: reported,
      outputTail: ['running 1 test', 'test result: ok. 1 passed'],
    })
  }

  /** The run's own failure (a build, a launch, an unbound stop, the debugger); never the test's own failing result. The history is told its code and reason first. */
  fail(error: StudyError): void {
    this.reportFailure(error)
    this.change({ state: 'failed', pause: undefined, runFailure: error })
  }

  /** The test printed `text` (a whole line with its break) on `channel`, as the run's output tail releases it to the history. */
  print(text: string, channel: 'stdout' | 'stderr' = 'stdout'): void {
    this.history?.output(this.tick(), channel, text)
  }

  /** Tells the history the run's own failure: its code and `details.reason`, never its message, as the real run does. */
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

  /** The declared stops reached so far and the ones not reached, in declared order. */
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

  /** Moves the run's clock forward and gives the time of the next report. */
  private tick(): number {
    this.clockMs += 5
    return this.clockMs
  }

  /**
   * The snapshot a stop hands the history: the stopped frame with the executed source and its Locals, as the real capture builds it from what the stop read.
   * @param capture - The stop's capture.
   * @param localsListed - `false` for a Locals scope the debugger did not list in time.
   * @returns The snapshot; `undefined` without {@link FakeRustTestRuntime.sourceText}, as for a stop whose source text could not be verified.
   */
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
              name: 'distance',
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
