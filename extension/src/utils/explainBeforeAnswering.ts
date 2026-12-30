import type { StudyId } from '../domainTypes'

/**
 * Tells a chat to save its explanation before it answers: `beforeAnswering`, with what is known of the call in `explainArguments`.
 *
 * Why it exists: a chat stopped its run once it had the values, answered well and saved nothing, so the learner's replay explained nothing. A pause has such a sentence (`beforeContinuing`); the end of a run had none. It names no entry that needs a step: that is for the chat to judge.
 * Called by {@link StudyService.state} for every kind of run that is saved from its history, while no explanation of it is saved.
 *
 * @param input - The history's id, the revision of its explanation (0 for none), and whether it recorded something to step through: a stop, or an operation of an extension's run, which is kept without a stop too.
 * @returns The two fields; `undefined` for a history whose learner has nothing to step through.
 * @example
 * explainBeforeAnswering({ studyId, materialRevision: 0, hasMoment: true })
 * // => { beforeAnswering: 'The learner can replay this run, but nothing explains it yet. …', explainArguments: { studyId, expectedRevision: 0 } }
 */
export function explainBeforeAnswering({
  studyId,
  materialRevision,
  hasMoment,
}: {
  studyId: StudyId
  materialRevision: number
  hasMoment: boolean
}) {
  if (!hasMoment) return undefined
  return {
    beforeAnswering:
      'The learner can replay this run, but nothing explains it yet. Save what you told them now with codebook_explain_node_history, then answer. A step names the recorded entry it rests on, as citableEvents at historyUri lists it; an entry that your explanation does not need gets no step.',
    explainArguments: { studyId, expectedRevision: materialRevision },
  }
}
