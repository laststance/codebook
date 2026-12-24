/**
 * Writes the request that hands a question of the Wiki's page to the editor's chat, which answers it there.
 * Called by the reader's question callback in `extension.ts` in an editor that offers the page no model.
 * @param skillCommand - The command of Codebook's skill in that chat: `/codebook`, or `/devin:codebook`.
 * @param manifestPath - The Wiki's manifest, which names its pages and sources.
 * @param question - The learner's question.
 * @param earlierQuestions - The questions before it, oldest first, so `and why?` makes sense in a new chat.
 * @returns The request.
 * @example wikiChatQuestion('/codebook', '/repo/.codebook/wiki/codebook-wiki.json', 'Why?', ['Where is it saved?'])
 */
export function wikiChatQuestion(
  skillCommand: string,
  manifestPath: string,
  question: string,
  earlierQuestions: readonly string[],
): string {
  const earlier = earlierQuestions.length
    ? `Earlier questions of this conversation, oldest first: ${JSON.stringify(earlierQuestions)}. `
    : ''
  return `${skillCommand} Answer this repository question using the opened project's source and the Wiki at ${JSON.stringify(manifestPath)}. Cite the supporting file and line for each claim. Do not edit files, start the application or use a debugger. ${earlier}Question: ${JSON.stringify(question)}`
}
