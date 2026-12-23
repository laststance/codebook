import {
  WIKI_ROUTE_TERM_LIMIT,
  WIKI_ROUTE_TERM_MAX_CHARS,
  WIKI_ROUTE_TERM_MIN_CHARS,
} from '../constants'

/**
 * Lists the code identifiers a Wiki question names itself: words in backticks, words with an underscore or `$`, and words with a capital inside (`cmdEnd`, `BorderGlow`).
 *
 * Why: a question that names its file skips the model's routing step, which otherwise names the identifiers, so "What is cmd_end in scripts/dw?" ranked `cmd_end`'s declaration no higher than the hundreds of lines that hold its words.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for the sources a question names.
 *
 * @param question - The reader's question.
 * @returns The identifiers in lower case and in question order, each once, at most {@link WIKI_ROUTE_TERM_LIMIT}.
 * @example
 * ```ts
 * questionIdentifiersOf('What is cmd_end in scripts/dw?')     // => ['cmd_end']
 * questionIdentifiersOf('How does `tick` move BorderGlow?')   // => ['tick', 'borderglow']
 * ```
 */
export function questionIdentifiersOf(question: string): string[] {
  const words = question.match(/`[A-Za-z_$][\w$]*(?=[`(])|[A-Za-z_$][\w$]*/g)
  const identifiers = (words ?? [])
    .filter(
      (word) =>
        word.startsWith('`') || /[_$]/.test(word) || /[a-z0-9][A-Z]/.test(word),
    )
    .map((word) => word.replace('`', '').toLowerCase())
    .filter(
      (word) =>
        word.length >= WIKI_ROUTE_TERM_MIN_CHARS &&
        word.length <= WIKI_ROUTE_TERM_MAX_CHARS,
    )
  return [...new Set(identifiers)].slice(0, WIKI_ROUTE_TERM_LIMIT)
}
