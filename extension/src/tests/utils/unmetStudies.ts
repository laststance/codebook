import type { ConfiguredStudy } from '../../configuredStudySchemas'
import {
  FIRST_IMAGE_UNAVAILABLE_TEXT,
  IMAGE_NOT_SHOWN_TEXT,
} from '../../constants'

/** Why {@link withUnreadValue}'s first stop lacks its value. */
export const UNREAD_REASON =
  'Required inspection value:next could not be read at this stop.'
/** Why {@link withoutLastStop}'s last stop has no observation. */
export const NOT_REACHED_REASON =
  'Declared stop src/theme.ts:3 was not reached in the 20 s after operation 4 was accepted.'

/** A run that went to its result, whose first stop lacks its first required value. @example withUnreadValue(createOperationsStudy()).version // => 31 */
export function withUnreadValue(study: ConfiguredStudy): ConfiguredStudy {
  const [first, ...rest] = study.observations
  const [path, ...others] = Object.keys(first!.values)
  return {
    ...study,
    version: 31,
    finalOutcome: 'partial',
    observations: [
      {
        ...first!,
        values: Object.fromEntries(
          others.map((name) => [name, first!.values[name]!]),
        ),
        unavailableValues: [
          ...first!.unavailableValues,
          { path: path!, reason: UNREAD_REASON },
        ],
        interpretations: [],
      },
      ...rest,
    ],
  }
}

/** The same run, whose last stop was not reached. @example withoutLastStop(createOperationsStudy()).observations.length // => 2 */
export function withoutLastStop(study: ConfiguredStudy): ConfiguredStudy {
  const observations = study.observations.slice(0, -1)
  const lastId = study.observations.at(-1)!.id
  return {
    ...study,
    version: 31,
    finalOutcome: 'partial',
    observations,
    stopsNotReached: [{ declaredIndex: 2, reason: NOT_REACHED_REASON }],
    operation: {
      ...study.operation!,
      continuedPause: observations.at(-1)!.pause,
    },
    captures: study.captures.filter(
      (capture) => !('snapshotId' in capture) || capture.snapshotId !== lastId,
    ),
  }
}

/** The same run, of which no stop was reached. @example withoutAnyStop(createOperationsStudy()).observations // => [] */
export function withoutAnyStop(study: ConfiguredStudy): ConfiguredStudy {
  const { learningSummary: _learningSummary, ...withoutSummary } = study
  const { continuedPause: _continuedPause, ...operation } = study.operation!
  return {
    ...withoutSummary,
    version: 31,
    finalOutcome: 'partial',
    observations: [],
    stopsNotReached: study.observations.map((_observation, declaredIndex) => ({
      declaredIndex,
      reason: `Declared stop src/theme.ts:${declaredIndex + 1} was not reached.`,
    })),
    operation,
    captures: study.captures.filter((capture) => !('snapshotId' in capture)),
  }
}

/** What {@link withoutDeclaredResult}'s last operation keeps. */
export const RESULT_NOT_SEEN_REASON =
  'Operation 4 (Create Booking) was sent, but the declared result was not seen: condition 1 (visible) selector-missing.'

/** A run that went to its end although its declared result was never seen. @example withoutDeclaredResult(createOperationsStudy()).finalOutcome // => 'not-demonstrated' */
export function withoutDeclaredResult(study: ConfiguredStudy): ConfiguredStudy {
  const { learningSummary: _learningSummary, ...withoutSummary } = study
  const operations = study.operations!
  return {
    ...withoutSummary,
    version: 31,
    finalOutcome: 'not-demonstrated',
    operation: { ...study.operation!, afterVerified: false },
    operations: operations.map((record) =>
      record.index === operations.length
        ? {
            ...record,
            effect: 'dispatched' as const,
            afterNotMet: RESULT_NOT_SEEN_REASON,
          }
        : record,
    ),
  }
}

/** The same run, whose page answered its first picture too late and whose last picture the Application pane did not show. @example withoutPictures(createOperationsStudy()).captures[0]?.status // => 'failed' */
export function withoutPictures(study: ConfiguredStudy): ConfiguredStudy {
  const reasons = new Map([
    ['before', FIRST_IMAGE_UNAVAILABLE_TEXT],
    ['after', IMAGE_NOT_SHOWN_TEXT],
  ])
  return {
    ...study,
    finalOutcome: 'partial',
    captures: study.captures.map((capture) => {
      const reason = reasons.get(capture.phase)
      return reason
        ? { phase: capture.phase, status: 'failed' as const, reason }
        : capture
    }),
  }
}
