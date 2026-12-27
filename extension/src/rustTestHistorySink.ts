import { RUST_TEST_END_TEXT_LIMIT_CHARS } from './constants'
import type { OutputChannel } from './domainTypes'
import type { NodeRunHistorySinkInput } from './nodeRunHistorySink'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import { RustRunHistorySinkBase } from './rustRunHistorySinkBase'
import {
  type RustTestEnd,
  type RustTestEndInput,
  type RustTestEndVerdict,
  type RustTestTargetFacts,
} from './rustTestHistorySchemas'
import type { RustTestHistoryWriter } from './rustTestHistoryWriter'
import type { RustTestCapture } from './rustTestRuntimeTypes'
import { cutTextToLength } from './utils/cutTextToLength'
import { recordRustTestFailure } from './utils/recordRustTestFailure'
import { recordedRustToolchain as recordedToolchain } from './utils/rustHistoryShared'

/**
 * What a live rust-test run tells its history, in the run's own words and on the run's own clock (milliseconds since the launch; 0 before it). The run calls it synchronously at the moment each thing happens and never waits for it; a sink that fails marks its history failed and never reaches the run.
 * Implemented by {@link RustTestHistorySinkImpl}; the run holds the interface only, through `OwnedRustTestRunDependencies.history`.
 * @example
 * history?.target(0, { packageName, target, toolchain, prettyPrintersLoaded })
 * history?.stop(elapsed, identity.generation, capture, capture.replaySnapshot)
 */
export interface RustTestHistorySink {
  /** The test completed one output line, judged by the run's output tail (masked whole, terminal sequences left out, private folders hidden, a too-long or cut line as its marker line), with its line break. */
  output(elapsedMs: number, channel: OutputChannel, text: string): void
  /** Cargo resolved the package and target, and the toolchain was probed: reported once, right before the test is launched. */
  target(elapsedMs: number, facts: RustTestTargetFacts): void
  /** The run captured the pause at a declared stop; `snapshot` is the stop's stack and Locals with the verified executed source, or `undefined` when none could be built. */
  stop(
    elapsedMs: number,
    generation: number,
    capture: RustTestCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  /** The run ended: the test's exit with libtest's verdict, or the run's own failure. A stop reports no end (the writer derives it); reports after the end are dropped. */
  end(elapsedMs: number, end: RustTestEnd): void
  /** Queues the output still waiting to be coalesced; the seal calls it before it seals. */
  flush(): void
}

/** What {@link RustTestHistorySinkImpl} needs from outside; {@link startRustTestHistory} fills it. @example new RustTestHistorySinkImpl({ writer, sanitize: hideRoots, roots }) */
export type RustTestHistorySinkInput =
  NodeRunHistorySinkInput<RustTestHistoryWriter>

/**
 * Keeps a libtest count the `end` entry can store as the count libtest printed. The parser reads any run of digits, so a test that prints a libtest line of its own can report a number beyond the safe integers; that was never a real count, and it is stored as unknown instead of making the whole `end` fail.
 * @param count - A count the parser read from libtest's output, or `null` when it read none.
 * @returns The count when it is a non-negative safe integer, else `null`.
 * @example
 * recordedCount(1) // => 1
 * recordedCount(1e20) // => null
 */
function recordedCount(count: number | null): number | null {
  return count !== null && Number.isSafeInteger(count) && count >= 0
    ? count
    : null
}

/**
 * Turns what a rust-test run reports into the entries of its history: what Cargo resolved, coalesced and redacted output lines, hash-checked captures and the one `end`, all on one monotonic clock, in the order the journal's rules accept.
 * Every structural entry (`target`, `stop`, `end`) first queues the output waiting to be coalesced, so a line the test printed before it stays before it. Every text is hidden of private roots and masked before it is queued; a stop's path is its {@link recordedPath}, and its declared stop index is the capture's own. A fault of the sink, or an entry the rules would refuse, marks the writer failed and goes no further: the live run is never touched, and the seal reads partial with the cause.
 * Created by {@link RustTestHistoryRecorder.begin} for each Rust run whose history started.
 * @example
 * const sink = new RustTestHistorySinkImpl({ writer, sanitize })
 * sink.output(40, 'stdout', 'running 1 test\n')
 */
export class RustTestHistorySinkImpl
  extends RustRunHistorySinkBase<
    RustTestHistoryWriter,
    RustTestEnd,
    RustTestEndInput
  >
  implements RustTestHistorySink
{
  target(elapsedMs: number, facts: RustTestTargetFacts): void {
    this.guard(() => {
      // A report after the end is late: dropped, never a fault.
      if (this.ended) return
      return this.input.writer.appendTarget({
        packageName: facts.packageName,
        target: { kind: facts.target.kind, name: facts.target.name },
        toolchain: recordedToolchain(facts.toolchain),
        prettyPrintersLoaded: facts.prettyPrintersLoaded,
        elapsedMs: this.structural(elapsedMs),
      })
    })
  }

  /**
   * Shapes the run's end for the journal: the verdict's reason hidden of private roots, masked and cut; the failure reduced to known words ({@link recordRustTestFailure}).
   * @param at - The entry's time, from {@link structural}.
   * @param end - The end as the run reported it.
   * @returns The end the writer appends.
   */
  protected override recordedEnd(
    at: number,
    end: RustTestEnd,
  ): RustTestEndInput {
    const stops = {
      elapsedMs: at,
      stopsReached: end.stopsReached,
      stopsNotReached: end.stopsNotReached,
    }
    if (end.kind === 'failed')
      return {
        ...stops,
        kind: 'failed',
        failure: recordRustTestFailure(end.failure),
      }
    if (end.kind === 'stopped') return { ...stops, kind: 'stopped' }
    return {
      ...stops,
      kind: 'exited',
      verdict: this.recordedVerdict(end.verdict),
    }
  }

  /**
   * Shapes libtest's verdict for the journal: each field copied by name, so a verdict object with more fields still meets the strict entry schema, each count kept only when it is a real libtest count ({@link recordedCount}), and the reason hidden of private roots, masked and cut.
   * @param verdict - The verdict as the run reported it.
   * @returns The verdict the `end` entry keeps; without `reason` when the run gave none.
   */
  private recordedVerdict(verdict: RustTestEndVerdict): RustTestEndVerdict {
    const { outcome, exitCode, passed, failed, ignored, ranCount, reason } =
      verdict
    const kept = reason
      ? cutTextToLength(this.hide(reason), RUST_TEST_END_TEXT_LIMIT_CHARS)
      : ''
    return {
      outcome,
      exitCode,
      passed: recordedCount(passed),
      failed: recordedCount(failed),
      ignored: recordedCount(ignored),
      ranCount: recordedCount(ranCount),
      ...(kept ? { reason: kept } : {}),
    }
  }
}
