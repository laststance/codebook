import { RUST_TEST_END_TEXT_LIMIT_CHARS } from './constants'
import {
  NodeRunHistorySinkBase,
  type NodeRunHistorySinkInput,
} from './nodeRunHistorySink'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import {
  rustTestToolVersionSchema,
  type RustTestEnd,
  type RustTestEndInput,
  type RustTestEndVerdict,
  type RustTestTargetFacts,
} from './rustTestHistorySchemas'
import type { RustTestHistoryWriter } from './rustTestHistoryWriter'
import type { RustTestCapture } from './rustTestRuntimeTypes'
import { cutTextToLength } from './utils/cutTextToLength'
import { recordedPath } from './utils/recordedPath'
import { recordRustTestFailure } from './utils/recordRustTestFailure'

/**
 * What a live rust-test run tells its history, in the run's own words and on the run's own clock (milliseconds since the launch; 0 before it). The run calls it synchronously at the moment each thing happens and never waits for it; a sink that fails marks its history failed and never reaches the run.
 * Implemented by {@link RustTestHistorySinkImpl}; the run holds the interface only, through `OwnedRustTestRunDependencies.history`.
 * @example
 * history?.target(0, { packageName, target, toolchain, prettyPrintersLoaded })
 * history?.stop(elapsed, identity.generation, capture, capture.replaySnapshot)
 */
export interface RustTestHistorySink {
  /** The test completed one output line, judged by the run's output tail (masked whole, terminal sequences left out, private folders hidden, a too-long or cut line as its marker line), with its line break. */
  output(elapsedMs: number, channel: 'stdout' | 'stderr', text: string): void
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

/** The snapshot a stop without one is stored with: no frame, so the stop reads as not presentable and its source as not captured. */
const MISSING_SNAPSHOT: ReplayDebugSnapshot = {
  version: 1,
  frames: [],
  variables: [],
  limitations: ['The debugger state at this stop was not recorded.'],
}

/**
 * Keeps a tool's version number only (`1.100.0`, `1.101.0-nightly`) from the version line a probe printed, and only in a form the `target` entry stores, so a version can never fail the journal's first entry.
 * @param line - The tool's version line, or `undefined` when the probe gave none.
 * @returns The first stand-alone `major.minor.patch` (with its pre-release) of the line; `undefined` for a line of another shape or a version {@link rustTestToolVersionSchema} refuses (a pre-release longer than its bound).
 * @example
 * versionNumberOf('cargo 1.100.0 (abc 2026-01-01)') // => '1.100.0'
 * versionNumberOf('lldb-2100.0.17.203') // => undefined
 * versionNumberOf(`rustc 1.101.0-${'a'.repeat(60)}`) // => undefined
 */
function versionNumberOf(line: string | undefined): string | undefined {
  const version = line?.match(
    /(?<![\w.])(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)(?![\w.])/,
  )?.[1]
  return rustTestToolVersionSchema.safeParse(version).success
    ? version
    : undefined
}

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
 * Keeps the three tool versions of a `target` report as version numbers, leaving out each one of another shape.
 * @param toolchain - The versions as the run reported them.
 * @returns The versions the `target` entry keeps.
 * @example recordedToolchain({ cargoVersion: 'cargo 1.100.0 (…)' }) // => { cargoVersion: '1.100.0' }
 */
function recordedToolchain(
  toolchain: RustTestTargetFacts['toolchain'],
): RustTestTargetFacts['toolchain'] {
  const versions = {
    cargoVersion: versionNumberOf(toolchain.cargoVersion),
    rustcVersion: versionNumberOf(toolchain.rustcVersion),
    lldbDapVersion: versionNumberOf(toolchain.lldbDapVersion),
  }
  return Object.fromEntries(
    Object.entries(versions).filter(([, version]) => version !== undefined),
  )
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
  extends NodeRunHistorySinkBase<RustTestHistoryWriter>
  implements RustTestHistorySink
{
  private ended = false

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

  stop(
    elapsedMs: number,
    generation: number,
    capture: RustTestCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void {
    this.guard(() => {
      // A capture that finishes after the end was recorded is a late hit, not a fault: it is not written and the history stays whole.
      if (this.ended) return
      return this.captureStop(
        this.structural(elapsedMs),
        { declaredStopIndex: capture.stopIndex },
        generation,
        {
          path: recordedPath(capture.source.path, this.input.sanitize),
          line: capture.source.line,
          sourceHash: capture.source.hash,
          column: capture.source.column,
          frameName: capture.frame.name,
          facts: capture.facts,
          unavailable: capture.unavailableFacts,
          snapshot: snapshot ?? MISSING_SNAPSHOT,
        },
      )
    })
  }

  end(elapsedMs: number, end: RustTestEnd): void {
    this.guard(() => {
      // A second end (a late exit after the deadline settled the end) is dropped, never a fault.
      if (this.ended) return
      this.ended = true
      return this.input.writer.appendEnd(
        this.recordedEnd(this.structural(elapsedMs), end),
      )
    })
  }

  /**
   * Shapes the run's end for the journal: the verdict's reason hidden of private roots, masked and cut; the failure reduced to known words ({@link recordRustTestFailure}).
   * @param at - The entry's time, from {@link structural}.
   * @param end - The end as the run reported it.
   * @returns The end the writer appends.
   */
  private recordedEnd(at: number, end: RustTestEnd): RustTestEndInput {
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
