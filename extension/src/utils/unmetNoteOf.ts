import type { ConfiguredStudy } from '../configuredStudySchemas'

import { configuredStops } from './configuredStops'
import { canonicalInspectionKey } from './format28Fields'
import { operationMomentOf } from './operationMomentOf'
import { fieldNoteOf } from './typedTextWords'
import { unreadRequiredInspections } from './unreadRequiredInspections'

/** Ends a reason with a period, unless it has one. @example asSentence('condition 1 not-visible') // => 'condition 1 not-visible.' */
function asSentence(reason: string): string {
  return reason.endsWith('.') ? reason : `${reason}.`
}

/**
 * Says where an operation went, or was to go, in place of its declared target, for {@link unmetNoteOf}.
 * @param record - The operation's record.
 * @param selector - The selector the chat corrected it to.
 * @param isSent - Whether its input went out; a run can be stopped, or refuse the corrected target too, before that.
 * @returns The sentence, without its period.
 * @example correctedTargetSentence({ index: 2, title: 'Amount' }, '#amount-field', true) // => 'Operation 2 (Amount) was sent to #amount-field, because …'
 */
function correctedTargetSentence(
  { index, title }: { index: number; title: string },
  selector: string,
  isSent: boolean,
): string {
  const operation = `Operation ${index} (${title})`
  return isSent
    ? `${operation} was sent to ${selector}, because Codebook had refused its declared target before anything was sent`
    : `${operation} was to go to ${selector}, because Codebook had refused its declared target; nothing of it was sent`
}

/** Lists what a run declared and did not get that belongs to no pause of it: an operation's corrected target, changed field and unmet `after`, and the stops that were not reached. Called by {@link unmetNoteOf} and {@link unmetNoteOfRun}. @example sentencesOfRun(study) // => ['Declared stop src/item-row.tsx:8 was not reached …'] */
function sentencesOfRun({
  operations = [],
  stopsNotReached = [],
}: Pick<ConfiguredStudy, 'operations' | 'stopsNotReached'>): string[] {
  return [
    ...operations.flatMap((record) => [
      ...(record.correctedSelector === undefined
        ? []
        : [
            correctedTargetSentence(
              record,
              record.correctedSelector,
              operationMomentOf(operations, record.index) !== 'next',
            ),
          ]),
      ...[fieldNoteOf(record) ?? []].flat(),
      ...(record.afterNotMet === undefined ? [] : [record.afterNotMet]),
    ]),
    ...stopsNotReached.map(({ reason }) => reason),
  ]
}

/** Joins sentences to the field that the panes draw; an empty object without one. @example noteOf(['Declared stop a.ts:1 was not reached']) // => { unmetSentence: 'Declared stop a.ts:1 was not reached.' } */
const noteOf = (sentences: readonly string[]): { unmetSentence?: string } =>
  sentences.length ? { unmetSentence: sentences.map(asSentence).join(' ') } : {}

/**
 * Says what a run declared and did not get where nothing paused, so that no moment can say it ({@link unmetNoteOf}): that a line never ran is then the whole answer.
 * Called by {@link StudyMessages} for the study it shows, live and saved.
 * @param study - The study.
 * @returns `{ unmetSentence }`; an empty object for a study with a pause, whose last moment says it, and for one that lacks nothing.
 * @example unmetNoteOfRun(study) // => { unmetSentence: 'The page finished without reaching declared stop app/orders/page.tsx:8. …' }
 */
export const unmetNoteOfRun = (
  study: Pick<
    ConfiguredStudy,
    'observations' | 'operations' | 'stopsNotReached'
  >,
): { unmetSentence?: string } =>
  study.observations.length === 0 ? noteOf(sentencesOfRun(study)) : {}

/**
 * Says at a moment of the Study pane and the replay what the run declared and did not get there, and which values a proxy reported.
 *
 * Why it exists: the run went on without them (API 1.68), so the learner must see that something was asked for and is missing, not a stop that looks complete. A required value belongs to its own stop; an operation's unmet `after`, corrected target or changed field and a stop that was not reached belong to no pause, so the last moment names them. Called by {@link StudyWorkspace} for each moment, live and saved.
 *
 * @param observation - The moment's observation.
 * @param study - Its study.
 * @returns `{ unmetSentence }` with the sentences; an empty object for a moment with nothing to say.
 * @example unmetNoteOf(study.observations.at(-1)!, study) // => { unmetSentence: 'Declared stop src/item-row.tsx:8 was not reached in the 20 s after operation 3 was accepted.' }
 */
export function unmetNoteOf(
  observation: ConfiguredStudy['observations'][number],
  study: Pick<
    ConfiguredStudy,
    'configuration' | 'observations' | 'operations' | 'stopsNotReached'
  >,
): { unmetSentence?: string } {
  const position = study.observations.indexOf(observation)
  const inspections =
    configuredStops(study.configuration)[observation.declaredIndex ?? position]
      ?.inspections ?? []
  const isLast = position === study.observations.length - 1
  return noteOf([
    ...unreadRequiredInspections(observation, inspections).map(
      ({ reason }) => reason,
    ),
    ...(observation.reportedByProxy ?? []).flatMap((index) => {
      const inspection = inspections[index]
      if (!inspection) return []
      const key = canonicalInspectionKey(inspection)
      // An observation that keeps the value under another key does so because the declared path holds a learner secret.
      const shownKey = key in observation.values ? key : `inspection:${index}`
      return [
        `${shownKey} is what its proxy reports for that property; Codebook did not run the proxy's own read`,
      ]
    }),
    ...(isLast ? sentencesOfRun(study) : []),
  ])
}
