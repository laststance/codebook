import type { StudyId } from '../domainTypes'

/** An entry of a run's history that no saved step cites yet, as its learning coverage lists it. */
type UnexplainedEvent = {
  type: string
  sequence: number
  /** Where a Chrome extension's stop paused; its step has to name it. */
  context?: string
}

/** Words the events a save has to cite. @example eventsOf([3, 5, 6]) // => 'events 3, 5 and 6' */
function eventsOf(sequences: readonly number[]): string {
  const last = sequences.at(-1)
  return sequences.length > 1
    ? `events ${sequences.slice(0, -1).join(', ')} and ${last}`
    : `event ${last}`
}

/**
 * Tells a chat to save its explanation before it answers: `beforeAnswering`, with what is known of the call in `explainArguments`.
 *
 * Why it exists: a chat (Devin Local, 2026-12-25) stopped its run once it had the values, answered well and saved nothing, so the learner's replay explained none of its stops. A pause has such a sentence (`beforeContinuing`); the end of a run had only the list of what is missing.
 * Called by {@link StudyService.state} for every kind of run that is saved from its history, while something of it can still be saved.
 *
 * @param input - The history's id, the revision of its saved explanation (0 for none), how much of it is explained and the entries still without a step.
 * @returns The two fields; `undefined` when nothing is missing, and for a history without a stop, whose learner has nothing to step through.
 * @example
 * explainBeforeAnswering({ studyId, materialRevision: 0, coverage: 'none', missing: [{ type: 'stop', sequence: 3 }, { type: 'end', sequence: 5 }] })
 * // => { beforeAnswering: 'The learner can replay this run, but nothing explains its stops yet. …', explainArguments: { studyId, expectedRevision: 0, content: { steps: [{ reference: { type: 'stop', sequence: 3 } }, …] } } }
 */
export function explainBeforeAnswering(input: {
  studyId: StudyId
  materialRevision: number
  coverage: 'none' | 'partial' | 'complete'
  missing: readonly UnexplainedEvent[]
}) {
  const { studyId, materialRevision, coverage, missing } = input
  // With a part explained there is something to replay, whatever is left.
  const hasStop =
    coverage === 'partial' || missing.some(({ type }) => type === 'stop')
  if (!hasStop) return undefined
  const events = eventsOf(missing.map(({ sequence }) => sequence))
  return {
    beforeAnswering:
      coverage === 'none'
        ? `The learner can replay this run, but nothing explains its stops yet. Save what you told them now with codebook_explain_node_history (a step for ${events}, as citableEvents at historyUri names them), then answer.`
        : `The learner can replay this run, but its explanation has no step for ${events} of historyUri yet. Save it again with codebook_explain_node_history, your earlier steps included, then answer.`,
    explainArguments: {
      studyId,
      expectedRevision: materialRevision,
      content: {
        steps: missing.map(({ type, sequence, context }) => ({
          reference: { type, sequence, ...(context && { context }) },
        })),
      },
    },
  }
}
