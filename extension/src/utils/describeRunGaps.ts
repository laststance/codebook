import type { ConfiguredStudy } from '../configuredStudySchemas'

import { configuredStops } from './configuredStops'
import { isMissedImageReason } from './unavailableImageReasonOf'
import { unreadRequiredInspections } from './unreadRequiredInspections'

/** Counts a thing in words. @example counted(2, 'declared stop') // => '2 declared stops' */
function counted(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? '' : 's'}`
}

/**
 * Words in one line what a saved browser run went on without, for the hover text of its row in the Learning Library.
 * Why it exists: such a replay opens like any other, and `partial` alone does not say what is missing (API 1.68); the sentences with the reasons stand at the moments of the opened replay ({@link unmetNoteOf}). Called by {@link SavedReplays.details}.
 * @param study - The saved study.
 * @returns The line; `undefined` for a run that got its pictures and everything it declared before its last operation. The declared result is not counted: the outcome words say that it was not seen.
 * @example describeRunGaps(study) // => 'Went on without 1 declared stop and 2 required values'
 */
export function describeRunGaps(
  study: Pick<
    ConfiguredStudy,
    | 'configuration'
    | 'observations'
    | 'operations'
    | 'stopsNotReached'
    | 'captures'
  >,
): string | undefined {
  const stops = configuredStops(study.configuration)
  const unread = study.observations.flatMap((observation, position) =>
    unreadRequiredInspections(
      observation,
      stops[observation.declaredIndex ?? position]?.inspections ?? [],
    ),
  ).length
  const missed = study.stopsNotReached?.length ?? 0
  const unseen =
    study.operations
      ?.slice(0, -1)
      .filter(({ afterNotMet }) => afterNotMet !== undefined).length ?? 0
  const pictures = study.captures.filter(
    (capture) =>
      capture.status === 'failed' && isMissedImageReason(capture.reason),
  ).length
  const gaps = [
    ...(missed ? [counted(missed, 'declared stop')] : []),
    ...(unread ? [counted(unread, 'required value')] : []),
    ...(unseen
      ? [`the declared effect of ${counted(unseen, 'operation')}`]
      : []),
    ...(pictures ? [counted(pictures, 'picture')] : []),
  ]
  const last = gaps.pop()
  if (last === undefined) return undefined
  return `Went on without ${gaps.length ? `${gaps.join(', ')} and ${last}` : last}`
}
