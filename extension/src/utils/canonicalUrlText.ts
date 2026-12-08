import { percentDecodedText } from './percentDecodedText'

/** The characters the URL parser drops anywhere in a URL: a tab, a line feed and a carriage return. */
const URL_DROPPED_CHARACTERS = /[\t\n\r]/g

/**
 * Spells URL text in the one form a learner secret is searched in, so the spelling a page or the URL parser gave it no longer matters.
 *
 * Why it exists: a page puts a secret raw into a request path, and the URL parser then changes its spelling (it escapes a space, a non-ASCII character or a `"` in the path and drops a tab or a line break, and a page may spell an escape's hex digits in either case); comparing both the sent URL and the secret in this one form finds the secret without listing each spelling. Called by {@link maskPathFromLearnerSecret} on the sent URL and on each secret.
 * @param text - A URL's path, query and fragment as sent, or a learner secret.
 * @returns The text with each valid percent-encoded UTF-8 character decoded ({@link percentDecodedText}: an escape that is no valid UTF-8, and a text without escapes, stay as they are), then every tab, line feed and carriage return dropped, then every `\` read as `/`.
 * @example
 * canonicalUrlText('/x/caf%c3%A9%2f') // => '/x/café/'
 * canonicalUrlText('a\\b\tc')           // => 'a/bc'
 */
export function canonicalUrlText(text: string): string {
  return percentDecodedText(text)
    .replace(URL_DROPPED_CHARACTERS, '')
    .replaceAll('\\', '/')
}
