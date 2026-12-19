import type { ExtensionContentScriptEntry } from './readExtensionManifest'

/** Parsed Chrome MV3 match pattern: either `<all_urls>` or `scheme://host[:port]/path`. */
type ParsedMatchPattern =
  | { kind: 'all' }
  | {
      kind: 'pattern'
      scheme: string
      host: string
      /** Optional explicit port from the pattern (`*` or digits); absent means any port. */
      port?: string
      path: string
    }

const ALLOWED_SCHEMES = new Set(['*', 'http', 'https', 'file', 'ftp'])
const EXPLICIT_PATTERN = /^([a-z*]+):\/\/([^/]*)(\/.*)$/i
const REGEX_META = /[.+^${}()|[\]\\]/g

/**
 * Compiles a Chrome MV3 glob (`*` = any characters, `?` = single character when enabled) into a full-string RegExp.
 * @param glob - The glob pattern from a match pattern path or `include_globs` / `exclude_globs`.
 * @param allowQuestionMark - `true` for Chrome glob fields (`?` matches one char); `false` for match-pattern paths (`?` is literal).
 * @returns Anchored regular expression matching the entire input.
 * @example compileGlob('/docs/*', false).test('/docs/a.html') // => true
 */
function compileGlob(glob: string, allowQuestionMark: boolean): RegExp {
  const escaped = glob.replace(REGEX_META, '\\$&')
  const withWildcards = allowQuestionMark
    ? escaped.replace(/\*/g, '.*').replace(/\?/g, '.')
    : escaped.replace(/\*/g, '.*').replace(/\?/g, '\\?')
  return new RegExp(`^${withWildcards}$`)
}

/**
 * Splits a pattern's authority (`host` or `host:port`) while respecting bracketed IPv6 literals.
 * @param authority - The host (and optional `:port`) segment of a match pattern.
 * @returns `{ host, port }` or `undefined` when the port token is malformed.
 */
function splitAuthority(
  authority: string,
): { host: string; port?: string } | undefined {
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']')
    if (close < 0) return undefined
    const host = authority.slice(0, close + 1).toLowerCase()
    const rest = authority.slice(close + 1)
    if (rest === '') return { host }
    if (!/^:(?:\d+|\*)$/.test(rest)) return undefined
    return { host, port: rest.slice(1) }
  }
  const colon = authority.lastIndexOf(':')
  if (colon < 0) return { host: authority.toLowerCase() }
  const port = authority.slice(colon + 1)
  if (!/^(?:\d+|\*)$/.test(port)) return undefined
  return { host: authority.slice(0, colon).toLowerCase(), port }
}

/** Checks that a Chrome MV3 host pattern is `*`, an exact hostname, or a single leading `*.` subdomain wildcard. */
function isValidHostPattern(host: string): boolean {
  if (host === '') return false
  if (host === '*' || !host.includes('*')) return true
  return host.startsWith('*.') && !host.slice(2).includes('*')
}

/**
 * Parses a Chrome MV3 match pattern per https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns.
 * @param pattern - Raw match pattern from `manifest.content_scripts[].matches` or `exclude_matches`.
 * @returns Parsed pattern or `undefined` when the pattern is invalid.
 * @example parseMatchPattern('http://127.0.0.1/*')?.kind // => 'pattern'
 */
function parseMatchPattern(pattern: string): ParsedMatchPattern | undefined {
  if (pattern === '<all_urls>') return { kind: 'all' }
  const matched = EXPLICIT_PATTERN.exec(pattern)
  if (!matched) return undefined
  const scheme = matched[1]!.toLowerCase()
  const authority = matched[2]!
  const path = matched[3]!
  if (!ALLOWED_SCHEMES.has(scheme)) return undefined
  if (scheme === 'file')
    return authority === ''
      ? { kind: 'pattern', scheme, host: '', path }
      : undefined
  const split = splitAuthority(authority)
  if (!split || !isValidHostPattern(split.host)) return undefined
  return { kind: 'pattern', scheme, host: split.host, port: split.port, path }
}

/** Checks whether a parsed URL scheme matches the pattern's scheme (`*` matches `http` and `https`). */
function matchesScheme(patternScheme: string, urlProtocol: string): boolean {
  const scheme = urlProtocol.replace(/:$/, '').toLowerCase()
  if (patternScheme === '*') return scheme === 'http' || scheme === 'https'
  return patternScheme === scheme
}

/** Checks whether a URL hostname matches a Chrome MV3 host pattern (`*`, `*.example.com`, or exact host). */
function matchesHost(patternHost: string, urlHostname: string): boolean {
  const hostname = urlHostname.toLowerCase()
  if (patternHost === '*') return true
  if (patternHost.startsWith('*.')) {
    const bare = patternHost.slice(2)
    return hostname === bare || hostname.endsWith(`.${bare}`)
  }
  return hostname === patternHost
}

/**
 * Checks whether a pattern's port constraint matches a target URL or an ephemeral-port loopback server.
 * When `portMode` is `'ephemeral'`, an explicit numeric port in the pattern (e.g. `:4000`) returns `false` because Codebook's OS-assigned port is not fixed to it; omitted port or `:*` matches.
 */
function matchesPort(
  patternPort: string | undefined,
  urlPort: string,
  portMode: 'exact' | 'ephemeral',
): boolean {
  if (patternPort === undefined || patternPort === '*') return true
  if (portMode === 'ephemeral') return false
  return patternPort === urlPort
}

/**
 * Evaluates a single Chrome MV3 match pattern against a URL.
 * Why it exists: pre-launch content-script selection must only approve scripts Chrome will actually inject on Codebook's loopback host page.
 * Called by {@link matchesContentScriptEntry} and {@link matchingContentScriptEntries}.
 * @param pattern - Chrome MV3 match pattern (`<all_urls>` or `scheme://host[:port]/path`).
 * @param url - Candidate target URL (`http://127.0.0.1:41234/index.html`).
 * @param portMode - `'exact'` compares explicit pattern ports against `url.port`; `'ephemeral'` refuses explicit numeric pattern ports before binding.
 * @returns `true` when Chrome MV3 would match `url`.
 * @example matchesChromePattern('http://localhost/*', new URL('http://localhost:5123/index.html'), 'ephemeral') // => true
 */
export function matchesChromePattern(
  pattern: string,
  url: URL,
  portMode: 'exact' | 'ephemeral' = 'exact',
): boolean {
  const parsed = parseMatchPattern(pattern)
  if (!parsed) return false
  if (parsed.kind === 'all')
    return (
      url.protocol === 'http:' ||
      url.protocol === 'https:' ||
      url.protocol === 'file:' ||
      url.protocol === 'ftp:'
    )
  if (!matchesScheme(parsed.scheme, url.protocol)) return false
  if (parsed.scheme !== 'file' && !matchesHost(parsed.host, url.hostname))
    return false
  if (!matchesPort(parsed.port, url.port, portMode)) return false
  const pathAndQuery = `${url.pathname}${url.search}`
  return compileGlob(parsed.path, false).test(pathAndQuery)
}

/**
 * Evaluates a Chrome MV3 glob (`include_globs` / `exclude_globs`) against a full URL without fragment.
 * @param glob - Chrome glob pattern (`*` = 0+ chars, `?` = 1 char).
 * @param url - Target URL.
 * @returns `true` when the URL matches the glob.
 */
export function matchesChromeGlob(glob: string, url: URL): boolean {
  const withoutHash = `${url.protocol}//${url.host}${url.pathname}${url.search}`
  return compileGlob(glob, true).test(withoutHash)
}

/**
 * Tells whether one `manifest.content_scripts` entry injects into `url` per Chrome MV3 rules (`matches`, `exclude_matches`, `include_globs`, `exclude_globs`).
 * @param entry - Parsed manifest content script entry.
 * @param url - Candidate host page URL.
 * @param portMode - `'exact'` for a bound URL, `'ephemeral'` before binding an OS-chosen port.
 * @returns `true` when the entry injects into `url`.
 */
export function matchesContentScriptEntry(
  entry: ExtensionContentScriptEntry,
  url: URL,
  portMode: 'exact' | 'ephemeral' = 'exact',
): boolean {
  if (
    !entry.matches.some((pattern) =>
      matchesChromePattern(pattern, url, portMode),
    )
  )
    return false
  // For exclusions during ephemeral selection, an explicit-port exclusion cannot be guaranteed not to match, so evaluate exclusions strictly on exact port; wildcard/portless exclusions always exclude.
  if (
    entry.excludeMatches.some((pattern) =>
      matchesChromePattern(pattern, url, portMode),
    )
  )
    return false
  if (
    entry.includeGlobs.length > 0 &&
    !entry.includeGlobs.some((glob) => matchesChromeGlob(glob, url))
  )
    return false
  if (entry.excludeGlobs.some((glob) => matchesChromeGlob(glob, url)))
    return false
  return true
}

/**
 * Returns every `manifest.content_scripts` entry that has JavaScript files and injects into `url`.
 * CSS-only entries (empty `js`) stay valid in the manifest while being excluded here as JS entry points.
 * @param entries - All parsed `manifest.content_scripts` entries.
 * @param url - Candidate loopback host page URL.
 * @param portMode - `'exact'` or `'ephemeral'`.
 * @returns Matching entries with non-empty `js`, in manifest order.
 */
export function matchingContentScriptEntries(
  entries: readonly ExtensionContentScriptEntry[],
  url: URL,
  portMode: 'exact' | 'ephemeral' = 'exact',
): ExtensionContentScriptEntry[] {
  return entries.filter(
    (entry) =>
      entry.js.length > 0 && matchesContentScriptEntry(entry, url, portMode),
  )
}
