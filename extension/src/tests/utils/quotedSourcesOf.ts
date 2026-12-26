/**
 * Takes the source excerpts out of a Wiki question's request, without the list of files the model may ask to read.
 * Called by tests that look which sources a question quotes.
 * @param prompt - A request for an answer.
 * @returns The excerpts as the model gets them, as JSON text; empty for the request that chooses files.
 * @example quotedSourcesOf('… Source excerpts: [{"id":"S1"}]') // => '[{"id":"S1"}]'
 */
export function quotedSourcesOf(prompt: string): string {
  return prompt.split('Source excerpts: ')[1] ?? ''
}
