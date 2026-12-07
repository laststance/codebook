/** One percent-encoded UTF-8 character: its escapes are consecutive, and each hex digit may be of either case (`%c3%A9`). */
const UTF8_PERCENT_ESCAPES =
  /%[0-7][0-9a-f]|%[cd][0-9a-f]%[89ab][0-9a-f]|%e[0-9a-f](?:%[89ab][0-9a-f]){2}|%f[0-7](?:%[89ab][0-9a-f]){3}/gi

/** The characters the URL parser drops anywhere in a URL: a tab, a line feed and a carriage return. */
const URL_DROPPED_CHARACTERS = /[\t\n\r]/g

/**
 * Decodes one percent-encoded character; an escape that is no valid UTF-8 (an overlong or a surrogate encoding) stays as it is.
 * @example decodeEscapes('%c3%A9') // => 'é'; decodeEscapes('%c0%80') // => '%c0%80'
 */
function decodeEscapes(escapes: string): string {
  try {
    return decodeURIComponent(escapes)
  } catch {
    // A sequence the decoder refuses is kept as it was sent.
    return escapes
  }
}

/**
 * Spells URL text in the one form a learner secret is searched in, so the spelling a page or the URL parser gave it no longer matters.
 *
 * Why it exists: a page puts a secret raw into a request path, and the URL parser then changes its spelling (it escapes a space, a non-ASCII character or a `"` in the path and drops a tab or a line break, and a page may spell an escape's hex digits in either case); comparing both the sent URL and the secret in this one form finds the secret without listing each spelling. Called by {@link maskPathFromLearnerSecret} on the sent URL and on each secret.
 * @param text - A URL's path, query and fragment as sent, or a learner secret.
 * @returns The text with each valid percent-encoded UTF-8 character decoded (an escape that is no valid UTF-8, and a text without escapes, stay as they are), then every tab, line feed and carriage return dropped, then every `\` read as `/`.
 * @example
 * canonicalUrlText('/x/caf%c3%A9%2f') // => '/x/café/'
 * canonicalUrlText('a\\b\tc')           // => 'a/bc'
 */
export function canonicalUrlText(text: string): string {
  return text
    .replace(UTF8_PERCENT_ESCAPES, decodeEscapes)
    .replace(URL_DROPPED_CHARACTERS, '')
    .replaceAll('\\', '/')
}
