import type { z } from 'zod'

import { StudyError } from '../errors'

/**
 * Words the refusal of a learning step whose reference names an entry kind a history closed by one `end` does not hold (a node-test `result`, a server `request`), as the `INVALID_REFERENCE` a citation of another sequence gets, instead of the parse error that answered as a failed study operation.
 * Why: `codebook_explain_node_history` accepts every profile's references in its input, and the history's own material schema (stops, outputs, the end) refuses the rest only when the service parses again.
 * Called by {@link StudyService.saveEndClosedLearning} when that parse fails.
 * @param error - The failed parse of the content with the script's material schema.
 * @param historyNoun - What the history is called for the learner's chat (`Rust test`, `script`).
 * @returns The refusal naming the first such step by its position; `undefined` when no issue lies in a step's reference, so the parse error stands.
 * @example
 * foreignReferenceRefusal(error, 'Rust test')?.message
 * // => 'Step 1 cites an entry a Rust test history does not hold: cite a stop (with its sourceHash), an output (with its channel) or the end.'
 */
export function foreignReferenceRefusal(
  error: z.ZodError,
  historyNoun: string,
): StudyError | undefined {
  const issue = error.issues.find(
    ({ path }) =>
      path[0] === 'steps' &&
      typeof path[1] === 'number' &&
      path[2] === 'reference',
  )
  // Only a step's reference is a citation to correct; any other issue keeps the parse error.
  if (typeof issue?.path[1] !== 'number') return undefined
  return new StudyError(
    'INVALID_REFERENCE',
    `Step ${issue.path[1] + 1} cites an entry a ${historyNoun} history does not hold: cite a stop (with its sourceHash), an output (with its channel) or the end.`,
  )
}
