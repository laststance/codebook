import {
  WIKI_ROUTE_TERM_LIMIT,
  WIKI_ROUTE_TERM_MAX_CHARS,
  WIKI_ROUTE_TERM_MIN_CHARS,
} from '../constants'

import { namedPathPlaces } from './namedPathPlaces'
import { routeTermLeafName } from './routeIdentifierMember'

/** A name, or a member name such as `CodePreviews.pin` or `ModuleGraph::build`; a name in backticks keeps the first one, so a plain word there counts. */
const NAME_IN_QUESTION =
  /`(?=[\w$.:]+(?:\(\))?`)[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*|[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*/g

/**
 * Tells whether a word of a question looks like code: in backticks, a member name, with an underscore or `$`, with a capital inside (`cmdEnd`) or an acronym before a word (`RGBAColor`).
 * Called by {@link questionIdentifiersOf}.
 * @example looksLikeCode('BorderGlow') // => true
 * @example looksLikeCode('Saving') // => false
 */
function looksLikeCode(word: string): boolean {
  return /^`|[_$]|\.|::|[a-z0-9][A-Z]|[A-Z]{2}[a-z]/.test(word)
}

/**
 * Lists the code identifiers a Wiki question names itself, a member name followed by its last part, which is how code declares it.
 *
 * Why: a question that names its file skips the model's routing step, which otherwise names the identifiers, so "What is cmd_end in scripts/dw?" ranked `cmd_end`'s declaration no higher than the hundreds of lines that hold its words.
 * Called by {@link answerDeepWikiQuestionWithPrompt} for the sources a question names.
 *
 * @param question - The reader's question.
 * @param namedPaths - The paths of the sources the question names; their own words (`src/useCart.ts`) are no identifiers.
 * @returns The identifiers in lower case and in question order, each once, at most {@link WIKI_ROUTE_TERM_LIMIT} names with their last parts.
 * @example
 * ```ts
 * questionIdentifiersOf('What is cmd_end in scripts/dw?', ['scripts/dw']) // => ['cmd_end']
 * questionIdentifiersOf('How does `tick` move BorderGlow?', [])           // => ['tick', 'borderglow']
 * questionIdentifiersOf('What does CodePreviews.pin do?', [])             // => ['codepreviews.pin', 'pin']
 * ```
 */
export function questionIdentifiersOf(
  question: string,
  namedPaths: readonly string[],
): string[] {
  let text = question
  // The longest path goes first, so `src/a.ts` never cuts `lib/src/a.ts` in two.
  for (const path of [...namedPaths].sort((a, b) => b.length - a.length))
    text = withoutNamedPath(text, path)
  const names = (text.match(NAME_IN_QUESTION) ?? [])
    .filter(looksLikeCode)
    .map((word) => word.replace('`', '').toLowerCase())
    .filter(
      (word) =>
        word.length >= WIKI_ROUTE_TERM_MIN_CHARS &&
        word.length <= WIKI_ROUTE_TERM_MAX_CHARS,
    )
    .slice(0, WIKI_ROUTE_TERM_LIMIT)
  return [
    ...new Set(
      names.flatMap((name) => {
        const member = routeTermLeafName(name)
        return member.length >= WIKI_ROUTE_TERM_MIN_CHARS
          ? [name, member]
          : [name]
      }),
    ),
  ]
}

/** Replaces every place where a text names a path on its own by a space, without regard to case ({@link namedPathPlaces}). Called by {@link questionIdentifiersOf}. @example withoutNamedPath('What is build_all in ./build?', 'build') // => 'What is build_all in ./ ?' */
function withoutNamedPath(text: string, path: string): string {
  let kept = ''
  let from = 0
  for (const place of namedPathPlaces(text.toLowerCase(), path.toLowerCase())) {
    // Places of a path that repeats itself can overlap.
    if (place < from) continue
    kept += `${text.slice(from, place)} `
    from = place + path.length
  }
  return kept + text.slice(from)
}
