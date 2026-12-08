/**
 * Adds to the values a mask hides the URL parser's own spelling of each value that is an absolute `http` or `https` URL: its `href`, and for a URL that is only an origin, its `href` without the closing slash too.
 *
 * Why it exists: the URL of a request the page sends comes from the URL parser, which writes the scheme and the host in lower case and drops a default port, so `HTTP://Example.TEST:80/hooks/plain-words` in an env file never matches the request text a mask is shown, and a path the value holds would be kept ({@link keptRequestPathOf}). The parser itself spells each value, so no host or port rule is written by hand. Called where the values each mask hides are collected: the Vite, react-scripts and Expo launches ({@link launchViteDevelopmentServer}, {@link launchReactScriptsDevelopmentServer}, {@link launchExpoWebDevelopmentServer}), the Vite launcher's own error line, and the API's env-file values of an `apiServer` run ({@link ConfiguredBrowserRun}). The added spellings are hidden in every text those masks serve.
 * @param values - The values a mask hides, as written.
 * @returns The values as written, then each added spelling, each once.
 * @example
 * withParsedUrlSpellings(['HTTP://APP.TEST:80/hooks/plain-words']) // => ['HTTP://APP.TEST:80/hooks/plain-words', 'http://app.test/hooks/plain-words']
 * withParsedUrlSpellings(['HTTP://Example.TEST:80']) // => ['HTTP://Example.TEST:80', 'http://example.test/', 'http://example.test']
 * withParsedUrlSpellings(['plain-words']) // => ['plain-words']
 */
export function withParsedUrlSpellings(values: readonly string[]): string[] {
  const spellings = new Set(values)
  for (const value of values) {
    const url = URL.parse(value)
    // Only an absolute http or https URL is spelled as a request URL; another scheme or no URL adds nothing.
    if (url === null || (url.protocol !== 'http:' && url.protocol !== 'https:'))
      continue
    spellings.add(url.href)
    // An origin alone is written with or without its closing slash; the parser always writes it.
    if (url.href === `${url.origin}/`) spellings.add(url.origin)
  }
  return [...spellings]
}
