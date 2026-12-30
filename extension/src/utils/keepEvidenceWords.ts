import type { ExplainNodeHistoryInput } from '../schemas'

/** An explanation as `codebook_explain_node_history` takes it. */
type OfferedContent = ExplainNodeHistoryInput['content']

/**
 * Gives the steps of an explanation back the word for what they stand on, after what the learner typed in secret was hidden in it.
 *
 * Why it exists: `observed`, `source-derived` and `unknown` are Codebook's own words, and a typed value may spell one of them or a part of it. Hidden, the word is none that the save takes, and an explanation without a fault was refused.
 * Called by {@link StudyService.explainNodeHistory} for the histories of a server and of an extension.
 * @param masked - The explanation with the typed values hidden.
 * @param written - The same explanation as the chat wrote it.
 * @returns The hidden one with each step's own `evidence`.
 * @example keepEvidenceWords({ ...content, steps: [{ ...step, evidence: '[masked]' }] }, content).steps[0]?.evidence // => 'observed'
 */
export function keepEvidenceWords(
  masked: OfferedContent,
  written: OfferedContent,
): OfferedContent {
  return {
    ...masked,
    steps: masked.steps.map((step, index) => ({
      ...step,
      evidence: written.steps[index]?.evidence ?? step.evidence,
    })),
  }
}
