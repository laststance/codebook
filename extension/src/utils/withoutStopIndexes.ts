import type { ExplainNodeHistoryInput } from '../schemas'

/** An explanation as `codebook_explain_node_history` takes it. */
type OfferedContent = ExplainNodeHistoryInput['content']

/**
 * Leaves `declaredStopIndex` out of every stop a saved explanation cites.
 *
 * Why it exists: `citableEvents` gives each stop with that index, and a chat copies the whole entry into its step. A server's or a script's history keeps the index; the saved form of a test's and of a Chrome extension's history has no field for it, so their save refused the chat's first try (seen in VS Code on 2026-12-26). The stop is named by its sequence and its source hash, which stay.
 * Called by {@link StudyService.explainNodeHistory} before it reads the content with the schema of one of these two histories.
 *
 * @param content - The explanation as the chat sent it.
 * @returns The same explanation, its cited stops without the index.
 * @example withoutStopIndexes({ ...content, steps: [{ ...step, reference: { type: 'stop', sequence: 3, sourceHash, declaredStopIndex: 0 } }] }).steps[0]?.reference // => { type: 'stop', sequence: 3, sourceHash }
 */
export function withoutStopIndexes(content: OfferedContent): OfferedContent {
  return {
    ...content,
    steps: content.steps.map((step) => {
      // Only a stop has the index; a step of what stays unknown cites nothing.
      if (step.reference?.type !== 'stop') return step
      const reference = { ...step.reference }
      if ('declaredStopIndex' in reference) delete reference.declaredStopIndex
      return { ...step, reference }
    }),
  }
}
