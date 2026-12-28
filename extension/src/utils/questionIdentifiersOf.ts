import {
  WIKI_ROUTE_TERM_LIMIT,
  WIKI_ROUTE_TERM_MAX_CHARS,
  WIKI_ROUTE_TERM_MIN_CHARS,
} from '../constants'

import { namedPathPlaces } from './namedPathPlaces'
import { routeTermLeafName } from './routeIdentifierMember'

/** Joins one name or several to a member name such as `CodePreviews.pin` or `ModuleGraph::build`. */
const memberNameOf = (name: string): string => `${name}(?:(?:\\.|::)${name})*`
/** A name, or a member name; one in backticks keeps the first of them, so a plain word there counts, in any script. Without backticks a name ends where its script does: Japanese writes no blank behind it (`useCartは`). */
const NAME_IN_QUESTION = new RegExp(
  '`(?=[\\p{ID_Continue}$.:]+(?:\\(\\))?`)' +
    memberNameOf('[\\p{ID_Start}_$][\\p{ID_Continue}$]*') +
    '|' +
    memberNameOf('[\\p{Script=Latin}_$][\\p{Script=Latin}\\p{M}\\p{N}_$]*'),
  'gu',
)

/**
 * Tells whether a word of a question looks like code: in backticks, a member name, with an underscore or `$`, with a capital inside (`cmdEnd`) or an acronym before a word (`RGBAColor`).
 * Called by {@link questionIdentifiersOf}.
 * @example looksLikeCode('RowList') // => true
 * @example looksLikeCode('Saving') // => false
 */
function looksLikeCode(word: string): boolean {
  return /^`|[_$]|\.|::|[\p{Ll}\d]\p{Lu}|\p{Lu}{2}\p{Ll}/u.test(word)
}

/**
 * Lists the code identifiers a Wiki question names itself, a member name followed by its last part, which is how code declares it.
 *
 * Why: a question that names its file skips the model's routing step, which otherwise names the identifiers, so "What is print_usage in scripts/deploy?" ranked `print_usage`'s declaration no higher than the hundreds of lines that hold its words.
 * Called by {@link chosenSources} for the sources a question is answered from.
 *
 * @param question - The reader's question.
 * @param namedPaths - The paths of the sources the question names; their own words (`src/useCart.ts`) are no identifiers.
 * @returns The identifiers in lower case and in question order, each once, at most {@link WIKI_ROUTE_TERM_LIMIT} names with their last parts.
 * @example
 * ```ts
 * questionIdentifiersOf('What is print_usage in scripts/deploy?', ['scripts/deploy']) // => ['print_usage']
 * questionIdentifiersOf('How does `tick` move RowList?', [])           // => ['tick', 'rowlist']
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
