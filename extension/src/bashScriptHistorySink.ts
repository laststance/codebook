import {
  type BashScriptEndInput,
  bashVersionSchema,
} from './bashScriptHistorySchemas'
import type { BashScriptHistoryWriter } from './bashScriptHistoryWriter'
import type {
  BashScriptEnd,
  BashScriptHistorySink,
  BashScriptTargetFacts,
} from './bashScriptRuntimeTypes'
import { BASH_FIRST_LINE_MAX_CHARS } from './constants'
import type { NodeRunHistorySinkInput } from './nodeRunHistorySink'
import { RustRunHistorySinkBase } from './rustRunHistorySinkBase'
import { cutTextToLength } from './utils/cutTextToLength'
import { recordBashScriptFailure } from './utils/recordBashScriptFailure'

/** What {@link BashScriptHistorySinkImpl} needs; {@link startBashScriptHistory} fills it. */
export type BashScriptHistorySinkInput =
  NodeRunHistorySinkInput<BashScriptHistoryWriter>

/**
 * Turns what a `bash-script` run reports into the entries of its history, on one clock and in the order the journal accepts.
 * Created by {@link BashScriptHistoryRecorder.begin} once the learner confirmed the run.
 */
export class BashScriptHistorySinkImpl
  extends RustRunHistorySinkBase<
    BashScriptHistoryWriter,
    BashScriptEnd,
    BashScriptEndInput
  >
  implements BashScriptHistorySink
{
  target(elapsedMs: number, facts: BashScriptTargetFacts): void {
    this.guard(() => {
      if (this.ended) return
      const { data: bashVersion } = bashVersionSchema.safeParse(
        facts.bashVersion,
      )
      return this.input.writer.appendTarget({
        ...(bashVersion ? { bashVersion } : {}),
        firstLine: cutTextToLength(
          this.hide(facts.firstLine),
          BASH_FIRST_LINE_MAX_CHARS,
        ),
        elapsedMs: this.structural(elapsedMs),
      })
    })
  }

  protected override recordedEnd(
    at: number,
    end: BashScriptEnd,
  ): BashScriptEndInput {
    const { stopsReached, stopsNotReached, stopsDeclined } = end
    const stops = {
      elapsedMs: at,
      stopsReached,
      stopsNotReached,
      ...(stopsDeclined ? { stopsDeclined } : {}),
    }
    if (end.kind === 'failed')
      return {
        ...stops,
        kind: 'failed',
        failure: recordBashScriptFailure(end.failure),
      }
    if (end.kind === 'stopped')
      return { ...stops, kind: 'stopped', stoppedBy: end.stoppedBy }
    return { ...stops, kind: 'exited', result: end.result }
  }
}
