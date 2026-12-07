import { REDACTION_MASK, URL_PARSER_TRIMMED_MAX_CODE_UNIT } from '../constants'

import { canonicalUrlText } from './canonicalUrlText'

/** Where a part of a URL's text ends: a `/` between path segments, the `?` that starts the query or the `#` that starts the fragment. */
const URL_PART_BOUNDARY = /[/?#]/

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
 * Lists the spellings a learner secret can have in a sent URL, in the canonical form ({@link canonicalUrlText}): the secret as the URL parser spells it when a page puts it raw into a URL, the secret as a page's own encoding of it reads once decoded, and each of them without the leading and trailing characters the URL parser trims.
 * @param learnerSecrets - The secrets the learner typed so far.
 * @returns The distinct, non-empty spellings.
 * @example
 * learnerSecretSpellings(['two words?more ']) // => Set { 'two words?more ', 'two words?more' }
 * learnerSecretSpellings(['a%2Fb'])           // => Set { 'a/b', 'a%2Fb' }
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
 * The sent URL is read without its user name and password, so no credential reaches the path. A secret that holds a `.` or `..` segment (also right before a `?` or `#` of its own, which ends its path part) cannot be found in a parsed path, because the parser removes such segments: while the run holds one, every path reads `/[masked]`.
 * @param url - The parsed request URL (its user name and password are ignored).
 * @param learnerSecrets - The secrets the learner typed so far; may be empty.
 * @returns
 * - the URL's path, when no secret is found in it, or a secret lies wholly in the query or the fragment
 * - the path cut at the segment that holds the earliest secret's start, ending with `[masked]`, otherwise
 * - `/[masked]` while a secret holds a `.` or `..` segment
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
  // The parser removes `.` and `..` segments, so a secret made of them is never found in a parsed path; a `?` or `#` in the secret ends its path part, so `abcd/.?x` holds one too.
  for (const spelling of spellings)
    if (
      spelling
        .split(URL_PART_BOUNDARY)
        .some((part) => part === '.' || part === '..')
    )
      return `/${REDACTION_MASK}`
  // The URL as it was sent after its origin, without user name and password: the path, the query and the fragment, an empty query's `?` and an empty fragment's `#` included.
  const withoutCredentials = new URL(url.href)
  withoutCredentials.username = ''
  withoutCredentials.password = ''
  const sent = withoutCredentials.href.slice(withoutCredentials.origin.length)
  const secretStart = earliestSecretStart(canonicalUrlText(sent), spellings)
  // A secret wholly in the query or the fragment leaves the path as it is.
  if (
    secretStart === undefined ||
    secretStart >= canonicalUrlText(url.pathname).length
  )
    return url.pathname
  return pathBeforeOffset(url.pathname, secretStart)
}
