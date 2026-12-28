import { WIKI_ANSWER_LIMIT_CHARS } from '../constants'

/**
 * Ends an answer that was cut for its length with a sentence that says so.
 *
 * Why: a long answer used to be thrown away as an error after the learner had watched it being written.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for a reply of more than {@link WIKI_ANSWER_LIMIT_CHARS} characters, with the part that is shown.
 *
 * @param text - The Markdown that is kept.
 * @returns The same with the sentence behind it, outside of a code block the cut left open.
 * @example cutWikiAnswer('Five rows') // => 'Five rows\n\nCodebook cut the answer here, because it is longer than 12,000 characters. Ask for the part you miss.'
 */
export function cutWikiAnswer(text: string): string {
  const fences = text.match(/^ *```/gm) ?? []
  const closing = fences.length % 2 ? '\n```' : ''
  return `${text}${closing}\n\nCodebook cut the answer here, because it is longer than ${WIKI_ANSWER_LIMIT_CHARS.toLocaleString('en-US')} characters. Ask for the part you miss.`
}
