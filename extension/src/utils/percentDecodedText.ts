/** One percent-encoded UTF-8 character: its escapes are consecutive, and each hex digit may be of either case (`%c3%A9`). */
const UTF8_PERCENT_ESCAPES =
  /%[0-7][0-9a-f]|%[cd][0-9a-f]%[89ab][0-9a-f]|%e[0-9a-f](?:%[89ab][0-9a-f]){2}|%f[0-7](?:%[89ab][0-9a-f]){3}/gi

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
 * Decodes the percent escapes of URL text once, as `decodeURIComponent` does, without refusing the text for an escape it cannot decode.
 *
 * Why it exists: a request path is compared with what a learner typed and with what the run's mask hides in the spelling a reader of the path gets back by decoding it. Called by {@link canonicalUrlText}, which the learner-secret cut reads, and by {@link keptRequestPathOf}, which shows the run's mask each kept path segment decoded.
 * @param text - URL text as sent: a path, a path segment, a query or a fragment.
 * @returns The text with each valid percent-encoded UTF-8 character decoded, in either case of hex digit; an escape that is no valid UTF-8, a lone `%` and every other character stay as they are.
 * @example
 * percentDecodedText('plain%2Fwords%2bvalue%3D') // => 'plain/words+value='
 * percentDecodedText('a%252Fb')                 // => 'a%2Fb'
 * percentDecodedText('%c0%80 100%')             // => '%c0%80 100%'
 */
export function percentDecodedText(text: string): string {
  return text.replace(UTF8_PERCENT_ESCAPES, decodeEscapes)
}
