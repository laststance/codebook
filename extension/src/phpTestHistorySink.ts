import { PHP_NAME_MAX_CHARS } from './constants'
import type { NodeRunHistorySinkInput } from './nodeRunHistorySink'
import { phpVersionSchema } from './phpTestHistorySchemas'
import type { PhpTestEndInput } from './phpTestHistoryTypes'
import type { PhpTestHistoryWriter } from './phpTestHistoryWriter'
import type {
  PhpTestEnd,
  PhpTestHistorySink,
  PhpTestTargetFacts,
} from './phpTestRuntimeTypes'
import { RustRunHistorySinkBase } from './rustRunHistorySinkBase'
import { cutTextToLength } from './utils/cutTextToLength'
import { phpValueRule } from './utils/phpValueRule'
import { recordPhpTestFailure } from './utils/recordPhpTestFailure'

/** What {@link PhpTestHistorySinkImpl} needs; {@link startPhpTestHistory} fills it. */
export type PhpTestHistorySinkInput =
  NodeRunHistorySinkInput<PhpTestHistoryWriter>

/** Keeps the versions that read as versions; a text of another shape leaves its field out. */
function recordedVersions({
  phpVersion,
  xdebugVersion,
  phpunitVersion,
  pestVersion,
}: PhpTestTargetFacts): Partial<
  Pick<
    PhpTestTargetFacts,
    'phpVersion' | 'xdebugVersion' | 'phpunitVersion' | 'pestVersion'
  >
> {
  const versions = { phpVersion, xdebugVersion, phpunitVersion, pestVersion }
  return Object.fromEntries(
    Object.entries(versions).filter(
      ([, version]) => phpVersionSchema.safeParse(version).success,
    ),
  )
}

/**
 * Turns what a `php-test` run reports into the entries of its history, on one clock and in the order the journal accepts.
 * Created by {@link PhpTestHistoryRecorder.begin} once the learner confirmed the run.
 */
export class PhpTestHistorySinkImpl
  extends RustRunHistorySinkBase<
    PhpTestHistoryWriter,
    PhpTestEnd,
    PhpTestEndInput
  >
  implements PhpTestHistorySink
{
  target(elapsedMs: number, facts: PhpTestTargetFacts): void {
    this.guard(() => {
      if (this.ended) return
      return this.input.writer.appendTarget({
        ...recordedVersions(facts),
        runner: facts.runner,
        ...(facts.testClass === undefined
          ? {}
          : {
              testClass: cutTextToLength(
                this.hide(facts.testClass),
                PHP_NAME_MAX_CHARS,
              ),
            }),
        elapsedMs: this.structural(elapsedMs),
      })
    })
  }

  protected override hideValue(text: string): string {
    return phpValueRule((value) => this.hide(value))(text)
  }

  protected override recordedEnd(at: number, end: PhpTestEnd): PhpTestEndInput {
    const { stopsReached, stopsNotReached, stopsPassed = [] } = end
    const common = {
      elapsedMs: at,
      stopsReached,
      stopsNotReached,
      ...(stopsPassed.length > 0 ? { stopsPassed } : {}),
      ...(end.isEndUnseen ? { isEndUnseen: end.isEndUnseen } : {}),
    }
    switch (end.kind) {
      case 'failed':
        return {
          ...common,
          kind: end.kind,
          failure: recordPhpTestFailure(end.failure),
        }
      case 'stopped':
        return { ...common, kind: end.kind, stoppedBy: end.stoppedBy }
      case 'exited':
        return { ...common, kind: end.kind, result: end.result }
    }
  }
}
