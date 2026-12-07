import { REDACTION_MASK, URL_PARSER_TRIMMED_MAX_CODE_UNIT } from '../constants'

import { canonicalUrlText } from './canonicalUrlText'
import { pathQueryAndFragmentOf } from './pathQueryAndFragmentOf'

/** Where the path part of a secret put raw into a path ends: a `?` or a `#` of its own, which starts the query or the fragment. */
const PATH_PART_END = /[?#]/

/** Says whether a path part is a `.` or `..` segment, which the URL parser removes from a path. @example isDotSegment('..') // => true; isDotSegment('.x') // => false */
function isDotSegment(part: string): boolean {
  return part === '.' || part === '..'
}

/**
 * Says whether a part of a secret's path part stands as a whole segment of the path the secret is put into: an inner part always does, the first and the last only when no text of the path runs on into them.
 * @example standsWhole(0, 2, { firstIsWhole: false, lastIsWhole: true }) // => false
 */
function standsWhole(
  index: number,
  lastIndex: number,
  edges: { firstIsWhole: boolean; lastIsWhole: boolean },
): boolean {
  return (
    (index > 0 || edges.firstIsWhole) &&
    (index < lastIndex || edges.lastIsWhole)
  )
}

/**
 * Gives what the URL parser leaves of a secret's path part once it removed its `.` and `..` segments: a `.` drops itself, a `..` drops itself and the part before it (or a segment of the path before the secret, which leaves nothing of the secret), and either leaves its slash when it ends the path part.
 * @param parts - The secret's path part, split at `/`.
 * @param edges - Whether the first and the last part stand as whole segments ({@link standsWhole}); a part the text around it runs on into is no dot segment, and the parser keeps it.
 * @returns The parts the parser leaves, joined with `/`.
 * @example
 * withoutDotSegments(['demo', '.', 'token'], { firstIsWhole: true, lastIsWhole: true }) // => 'demo/token'
 * withoutDotSegments(['q', '.', '..'], { firstIsWhole: true, lastIsWhole: false })     // => 'q/..'
 */
function withoutDotSegments(
  parts: readonly string[],
  edges: { firstIsWhole: boolean; lastIsWhole: boolean },
): string {
  const kept: string[] = []
  const lastIndex = parts.length - 1
  for (const [index, part] of parts.entries()) {
    if (!isDotSegment(part) || !standsWhole(index, lastIndex, edges)) {
      kept.push(part)
      continue
    }
    if (part === '..') kept.pop()
    // A dot segment that ends the path part leaves the slash before it.
    if (index === lastIndex) kept.push('')
  }
  return kept.join('/')
}

/**
 * Lists what the URL parser can leave of a learner secret's spelling put raw into a path when its path part holds a `.` or `..` segment: the spelling with those segments removed, for each way its first and last part can meet the text around it.
 *
 * Why it exists: the parser removes such segments from a parsed path, so the secret as typed is never found there, and a run that hid every path while it held one lost every request of every later run once the service's secrets were read. Called by {@link learnerSecretSpellings}.
 * @param spelling - A learner secret's canonical spelling ({@link canonicalUrlText}).
 * @returns The spellings, possibly repeated; none for a spelling without a dot segment in its path part, and none of only slashes, since then nothing of the secret is left in the path.
 * @example
 * dotSegmentFreeSpellings('demo/./token') // => ['demo/token', 'demo/token', 'demo/token', 'demo/token']
 * dotSegmentFreeSpellings('abcd/.?x')     // => ['abcd/?x', 'abcd/.?x', 'abcd/?x', 'abcd/.?x']
 * dotSegmentFreeSpellings('x/..')         // => ['x/..', 'x/..']
 */
function dotSegmentFreeSpellings(spelling: string): string[] {
  const pathPartEnd = spelling.search(PATH_PART_END)
  const pathPart =
    pathPartEnd === -1 ? spelling : spelling.slice(0, pathPartEnd)
  const parts = pathPart.split('/')
  if (!parts.some(isDotSegment)) return []
  const rest = spelling.slice(pathPart.length)
  return [true, false]
    .flatMap((firstIsWhole) =>
      [true, false].map(
        (lastIsWhole) =>
          withoutDotSegments(parts, { firstIsWhole, lastIsWhole }) + rest,
      ),
    )
    .filter((left) => /[^/]/.test(left))
}

/**
 * Cuts the code units up to a space from both ends of a text, as the URL parser does with the text it is given.
 * @example trimmedUrlInputText(' ab?cd ') // => 'ab?cd'
 */
function trimmedUrlInputText(text: string): string {
  let start = 0
  let end = text.length
  while (
    start < end &&
    text.charCodeAt(start) <= URL_PARSER_TRIMMED_MAX_CODE_UNIT
  )
    start++
  while (
    end > start &&
    text.charCodeAt(end - 1) <= URL_PARSER_TRIMMED_MAX_CODE_UNIT
  )
    end--
  return text.slice(start, end)
}

/**
 * Lists the spellings a learner secret can have in a sent URL, in the canonical form ({@link canonicalUrlText}): the secret as the URL parser spells it when a page puts it raw into a URL, the secret as a page's own encoding of it reads once decoded, each of them without the leading and trailing characters the URL parser trims, and what the parser leaves of each once it removed its `.` and `..` segments ({@link dotSegmentFreeSpellings}).
 * @param learnerSecrets - The secrets the learner typed so far.
 * @returns The distinct, non-empty spellings.
 * @example
 * learnerSecretSpellings(['two words?more ']) // => Set { 'two words?more ', 'two words?more' }
 * learnerSecretSpellings(['a%2Fb'])           // => Set { 'a/b', 'a%2Fb' }
 * learnerSecretSpellings(['demo/./token'])    // => Set { 'demo/./token', 'demo/token' }
 */
function learnerSecretSpellings(learnerSecrets: Iterable<string>): Set<string> {
  const spellings = new Set<string>()
  for (const secret of learnerSecrets) {
    for (const spelling of [
      // Put raw into a URL, the secret's own escape (`%2F`) is decoded with the URL's.
      canonicalUrlText(secret),
      // A page that encodes the secret writes its `%` as `%25`, so the secret's own escape comes back as the text the learner typed.
      canonicalUrlText(secret.replaceAll('%', '%25')),
    ]) {
      spellings.add(spelling)
      spellings.add(trimmedUrlInputText(spelling))
    }
  }
  // A secret with a `.` or `..` segment is also looked for as the parser leaves it.
  for (const spelling of [...spellings])
    for (const left of dotSegmentFreeSpellings(spelling)) spellings.add(left)
  // An empty spelling would be found everywhere.
  spellings.delete('')
  return spellings
}

/**
 * Finds where the earliest learner secret starts in a sent URL.
 * @param canonicalSent - The canonical form of the URL's path, query and fragment as sent.
 * @param spellings - The learner secrets' spellings ({@link learnerSecretSpellings}).
 * @returns The earliest start offset in `canonicalSent`; `undefined` when no secret is found.
 * @example earliestSecretStart('/a/hunter2?x', new Set(['hunter2'])) // => 3
 */
function earliestSecretStart(
  canonicalSent: string,
  spellings: ReadonlySet<string>,
): number | undefined {
  let earliest: number | undefined
  for (const spelling of spellings) {
    const start = canonicalSent.indexOf(spelling)
    if (start !== -1 && (earliest === undefined || start < earliest))
      earliest = start
  }
  return earliest
}

/**
 * Keeps the whole path segments that end before a learner secret and ends the path with one masked segment.
 * @param pathname - The URL's parsed path.
 * @param secretStart - The secret's start offset in the canonical path.
 * @returns The segments before the secret, then `[masked]`.
 * @example pathBeforeOffset('/users/alpha/edit', 7) // => '/users/[masked]'
 */
function pathBeforeOffset(pathname: string, secretStart: number): string {
  const kept: string[] = []
  // Where the current segment starts in the canonical path.
  let segmentStart = 0
  for (const segment of pathname.split('/')) {
    const segmentEnd = segmentStart + canonicalUrlText(segment).length
    // A segment that ends after the secret starts holds a part of it, so it is not kept.
    if (segmentEnd > secretStart) break
    kept.push(segment)
    // The slash that joins the segments.
    segmentStart = segmentEnd + 1
  }
  return `${kept.join('/')}/${REDACTION_MASK}`
}

/**
 * Gives the path of a request as the page request log keeps it, cut at the first learner secret: the whole segments before the segment that holds a secret, then one `[masked]` segment, and nothing of the query or the fragment.
 *
 * Why it exists: a page that puts a learner secret raw into a request path may spell it differently once the URL parser has run (escapes in either case, a `?` that starts the query, a trailing space cut off), and masking each spelling in the text missed one in every review round. The sent URL and each secret are compared in one canonical form ({@link canonicalUrlText}), once, and a secret found in the path fails closed by path segment. Called by {@link keptRequestPathOf} for each request a fact keeps (the page request log's and the API request attribution's), with the secrets the learner typed so far.
 *
 * The sent URL is read without its user name and password, so no credential reaches the path. A secret that holds a `.` or `..` segment (also right before a `?` or `#` of its own, which ends its path part) is also looked for as the parser leaves it once it removed such segments, for each way the secret's first and last part can meet the path around it (`demo/./token` as `demo/token`); a secret of which the parser leaves nothing (`x/..` between two slashes) is found nowhere, since nothing of it is in the path.
 * @param url - The parsed request URL (its user name and password are ignored).
 * @param learnerSecrets - The secrets the learner typed so far; may be empty.
 * @returns
 * - the URL's path, when no secret is found in it, or a secret lies wholly in the query or the fragment
 * - the path cut at the segment that holds the earliest secret's start, ending with `[masked]`, otherwise
 * @example
 * maskPathFromLearnerSecret(new URL('http://app.test/users/alpha/edit?x=1'), ['alpha']) // => '/users/[masked]'
 * maskPathFromLearnerSecret(new URL('http://app.test/search?q=alpha'), ['alpha'])         // => '/search'
 */
export function maskPathFromLearnerSecret(
  url: URL,
  learnerSecrets: Iterable<string>,
): string {
  const spellings = learnerSecretSpellings(learnerSecrets)
  if (spellings.size === 0) return url.pathname
  const secretStart = earliestSecretStart(
    canonicalUrlText(pathQueryAndFragmentOf(url)),
    spellings,
  )
  // A secret wholly in the query or the fragment leaves the path as it is.
  if (
    secretStart === undefined ||
    secretStart >= canonicalUrlText(url.pathname).length
  )
    return url.pathname
  return pathBeforeOffset(url.pathname, secretStart)
}
