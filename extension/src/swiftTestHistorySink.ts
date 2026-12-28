import { SWIFT_TEST_RESULT_LINE_CHARS } from './constants'
import type { StopIndex } from './domainTypes'
import type { NodeRunHistorySinkInput } from './nodeRunHistorySink'
import { RustRunHistorySinkBase } from './rustRunHistorySinkBase'
import {
  type SwiftTestEndInput,
  swiftVersionSchema,
} from './swiftTestHistorySchemas'
import type { SwiftTestHistoryWriter } from './swiftTestHistoryWriter'
import type {
  SwiftTestEnd,
  SwiftTestHistorySink,
  SwiftTestTargetFacts,
} from './swiftTestRuntimeTypes'
import { cutTextToLength } from './utils/cutTextToLength'
import { recordSwiftTestFailure } from './utils/recordSwiftTestFailure'
import { recordedRustToolchain } from './utils/rustHistoryShared'

/** What {@link SwiftTestHistorySinkImpl} needs; {@link startSwiftTestHistory} fills it. */
export type SwiftTestHistorySinkInput =
  NodeRunHistorySinkInput<SwiftTestHistoryWriter>

/** The number out of `Apple Swift version 6.4.4 (…)`; `undefined` for another shape. */
function swiftVersionNumberOf(line: string | undefined): string | undefined {
  const number = /version (\d+(?:\.\d+)+)/.exec(line ?? '')?.[1]
  return swiftVersionSchema.safeParse(number).data
}

/**
 * Turns what a `swift-test` run reports into the entries of its history, on one clock and in the order the journal accepts.
 * Created by {@link SwiftTestHistoryRecorder.begin} once the learner confirmed the run.
 */
export class SwiftTestHistorySinkImpl
  extends RustRunHistorySinkBase<
    SwiftTestHistoryWriter,
    SwiftTestEnd,
    SwiftTestEndInput
  >
  implements SwiftTestHistorySink
{
  target(elapsedMs: number, facts: SwiftTestTargetFacts): void {
    this.guard(() => {
      if (this.ended) return
      const swiftVersion = swiftVersionNumberOf(facts.toolchain.swiftVersion)
      const { lldbDapVersion } = recordedRustToolchain({
        lldbDapVersion: facts.toolchain.lldbDapVersion,
      })
      return this.input.writer.appendTarget({
        toolchain: {
          ...(swiftVersion ? { swiftVersion } : {}),
          ...(lldbDapVersion ? { lldbDapVersion } : {}),
        },
        ...(facts.sourceFileCount === undefined
          ? {}
          : { sourceFileCount: facts.sourceFileCount }),
        elapsedMs: this.structural(elapsedMs),
      })
    })
  }

  unattributedHit(stopIndex: StopIndex): void {
    this.guard(() => {
      if (!this.ended) this.input.writer.countUnattributedHit(stopIndex)
    })
  }

  protected override recordedEnd(
    at: number,
    end: SwiftTestEnd,
  ): SwiftTestEndInput {
    const { stopsReached, stopsNotReached } = end
    const stops = { elapsedMs: at, stopsReached, stopsNotReached }
    if (end.kind === 'failed')
      return {
        ...stops,
        kind: 'failed',
        failure: recordSwiftTestFailure(end.failure),
      }
    if (end.kind === 'stopped') return { ...stops, kind: 'stopped' }
    const kept = (text: string): string =>
      cutTextToLength(this.hide(text), SWIFT_TEST_RESULT_LINE_CHARS)
    const { testReached, testFunction, exitCode, testLines } = end.result
    return {
      ...stops,
      kind: 'exited',
      result: {
        testReached,
        ...(testFunction ? { testFunction: kept(testFunction) } : {}),
        exitCode,
        testLines: testLines.map(kept),
      },
    }
  }
}
