import type {
  NodeLearningExplanationPart,
  NodeLearningNeeds,
} from './listMissingNodeExplanations'

/**
 * Names the entries of a test run's history that no saved step cites yet by their sequence, as the histories of the other kinds list them; a test run counts its stops instead.
 * Called by {@link StudyService.state} for {@link explainBeforeAnswering}.
 * @param learning - What the history asks to explain, and the parts still missing.
 * @returns One entry for each missing stop and for the missing result, in the history's order.
 * @example unexplainedTestEvents({ needs: { stopSequences: [2, 5], resultSequence: 7 }, missing: [{ kind: 'stop', stop: 2 }, { kind: 'result' }] }) // => [{ type: 'stop', sequence: 5 }, { type: 'result', sequence: 7 }]
 */
export function unexplainedTestEvents({
  needs,
  missing,
}: {
  needs: NodeLearningNeeds
  missing: readonly NodeLearningExplanationPart[]
}): { type: 'stop' | 'result'; sequence: number }[] {
  return missing.flatMap((part) => {
    // The summary is a part of the explanation, not of the run.
    if (part.kind === 'summary') return []
    const sequence =
      part.kind === 'stop'
        ? needs.stopSequences[part.stop - 1]
        : needs.resultSequence
    return sequence === undefined ? [] : [{ type: part.kind, sequence }]
  })
}
