import type { ConfiguredStudy } from '../configuredStudySchemas'

import { configuredStops } from './configuredStops'
import { canonicalInspectionKey } from './format28Fields'
import { operationMomentOf } from './operationMomentOf'
import { typedFieldChangedNote } from './typedTextWords'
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

/**
 * Says at a moment of the Study pane and the replay what the run declared and did not get there, and which values a proxy reported.
 *
 * Why it exists: the run went on without them (API 1.68), so the learner must see that something was asked for and is missing, not a stop that looks complete. A required value belongs to its own stop; an operation's unmet `after`, corrected target or changed field and a stop that was not reached belong to no pause, so the last moment names them. Called by {@link StudyWorkspace} for each moment, live and saved.
 *
 * @param observation - The moment's observation.
 * @param study - Its study.
 * @returns `{ unmetSentence }` with the sentences; an empty object for a moment with nothing to say.
 * @example unmetNoteOf(study.observations.at(-1)!, study) // => { unmetSentence: 'Declared stop src/todo-item.tsx:8 was not reached in the 20 s after operation 3 was accepted.' }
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
  const runSentences = (study.operations ?? []).flatMap((record) => [
    ...(record.correctedSelector === undefined
      ? []
      : [
          correctedTargetSentence(
            record,
            record.correctedSelector,
            operationMomentOf(study.operations, record.index) !== 'next',
          ),
        ]),
    // Only a typed text goes on after its field read something else.
    ...(record.typedCharacters !== undefined && record.valueCheck === 'failed'
      ? [typedFieldChangedNote(record.index, record.title)]
      : []),
    ...(record.afterNotMet === undefined ? [] : [record.afterNotMet]),
  ])
  const sentences = [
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
    ...(isLast
      ? [
          ...runSentences,
          ...(study.stopsNotReached ?? []).map(({ reason }) => reason),
        ]
      : []),
  ]
  return sentences.length
    ? { unmetSentence: sentences.map(asSentence).join(' ') }
    : {}
}
