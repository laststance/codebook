import type { ExtensionContentScriptEntry } from './readExtensionManifest'

/** Parsed Chrome MV3 match pattern: either `<all_urls>` or `scheme://host[:port]/path`. */
type ParsedMatchPattern =
  | { kind: 'all' }
  | {
      kind: 'pattern'
      scheme: string
      host: string
      /** Optional explicit port from the pattern (`*` or `0`..`65535`); absent means any port. */
      port?: string
      path: string
    }

const ALLOWED_SCHEMES = new Set(['*', 'http', 'https', 'file', 'ftp'])
const DEFAULT_PORT_BY_PROTOCOL: Record<string, string> = {
  'http:': '80',
  'https:': '443',
  'ftp:': '21',
}
const EXPLICIT_PATTERN = /^([a-z*]+):\/\/([^/]*)(\/.*)$/i
const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/
/** Ephemeral TCP port range across Linux (`32768..60999`) and macOS/Windows (`49152..65535`). */
const EPHEMERAL_PORT_MIN = 32_768
const EPHEMERAL_PORT_MAX = 65_535

/** Matches one non-`*` glob character (`?` matches any single character when allowed). */
function matchesGlobChar(
  patternChar: string | undefined,
  textChar: string | undefined,
  allowQuestionMark: boolean,
): boolean {
  return (
    patternChar !== undefined &&
    (patternChar === textChar || (allowQuestionMark && patternChar === '?'))
  )
}

/**
 * Deterministic wildcard matcher (`*` = 0+ chars, optional `?` = 1 char) with zero regex compilation and bounded two-pointer backtracking.
 * Prevents ReDoS on untrusted `manifest.json` patterns such as `/*a*a*a*a*b`.
 */
function matchGlob(
  pattern: string,
  text: string,
  allowQuestionMark: boolean,
): boolean {
  let p = 0
  let t = 0
  let starIdx = -1
  let matchIdx = 0
  while (t < text.length) {
    const ch = pattern[p]
    // Handle wildcard `*` before ordinary-character matching so a literal `*` in the URL path never disables wildcard backtracking.
    if (ch === '*') {
      starIdx = p
      matchIdx = t
      p += 1
    } else if (matchesGlobChar(ch, text[t], allowQuestionMark)) {
      p += 1
      t += 1
    } else if (starIdx !== -1) {
      p = starIdx + 1
      matchIdx += 1
      t = matchIdx
    } else {
      return false
    }
  }
  while (pattern[p] === '*') p += 1
  return p === pattern.length
}

/** Validates a match-pattern port token: `*` or an integer in `0..65535`. */
function isValidPatternPort(port: string): boolean {
  if (port === '*') return true
  if (!/^\d{1,5}$/.test(port)) return false
  const numeric = Number(port)
  return numeric >= 0 && numeric <= 65_535
}

/**
 * Splits a pattern's authority (`host` or `host:port`) while respecting bracketed IPv6 literals and rejecting malformed colons or out-of-range ports.
 */
function splitAuthority(
  authority: string,
): { host: string; port?: string } | undefined {
  if (authority.startsWith('[')) {
    const close = authority.indexOf(']')
    if (close <= 1) return undefined
    const host = authority.slice(0, close + 1).toLowerCase()
    const rest = authority.slice(close + 1)
    if (rest === '') return { host }
    if (!rest.startsWith(':')) return undefined
    const port = rest.slice(1)
    return isValidPatternPort(port) ? { host, port } : undefined
  }
  const colon = authority.indexOf(':')
  if (colon < 0) return { host: authority.toLowerCase() }
  const port = authority.slice(colon + 1)
  if (!isValidPatternPort(port)) return undefined
  return { host: authority.slice(0, colon).toLowerCase(), port }
}

/** Checks that a Chrome MV3 host pattern is `*`, an exact hostname, or a non-empty leading `*.` subdomain wildcard. */
function isValidHostPattern(host: string): boolean {
  if (host === '') return false
  if (host === '*' || !host.includes('*')) return true
  return (
    host.startsWith('*.') && host.length > 2 && !host.slice(2).includes('*')
  )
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

/** True when a hostname is an IPv4 or bracketed IPv6 literal (Chromium forbids subdomain matching on IP hosts). */
function isIpLiteral(hostname: string): boolean {
  return hostname.startsWith('[') || IPV4_LITERAL.test(hostname)
}

/** Checks whether a URL hostname matches a Chrome MV3 host pattern (`*`, `*.example.com`, or exact host). */
function matchesHost(patternHost: string, urlHostname: string): boolean {
  const hostname = urlHostname.toLowerCase()
  if (patternHost === '*') return true
  if (patternHost.startsWith('*.')) {
    const bare = patternHost.slice(2)
    // Chrome matches `*.127.0.0.1` against exact `127.0.0.1`, while forbidding subdomain suffixes like `*.0.0.1` on IP literals.
    if (hostname === bare) return true
    if (isIpLiteral(hostname)) return false
    return hostname.endsWith(`.${bare}`)
  }
  return hostname === patternHost
}

/**
 * Checks whether a pattern's port constraint matches a target URL or an ephemeral-port loopback server.
 * When `portMode` is `'ephemeral'`, an explicit numeric port in the pattern (e.g. `:4000`) returns `false`; omitted port or `:*` matches.
 * In `'exact'` mode, an omitted `url.port` resolves to its scheme's default port (`80` / `443` / `21`).
 */
function matchesPort(
  patternPort: string | undefined,
  url: URL,
  portMode: 'exact' | 'ephemeral',
): boolean {
  if (patternPort === undefined || patternPort === '*') return true
  if (portMode === 'ephemeral') return false
  const effectivePort =
    url.port !== '' ? url.port : (DEFAULT_PORT_BY_PROTOCOL[url.protocol] ?? '')
  return patternPort === effectivePort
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
  if (!matchesPort(parsed.port, url, portMode)) return false
  const pathAndQuery = `${url.pathname}${url.search}`
  return matchGlob(parsed.path, pathAndQuery, false)
}

/**
 * Evaluates a Chrome MV3 glob (`include_globs` / `exclude_globs`) against a full URL without fragment.
 * @param glob - Chrome glob pattern (`*` = 0+ chars, `?` = 1 char).
 * @param url - Target URL.
 * @returns `true` when the URL matches the glob.
 */
export function matchesChromeGlob(glob: string, url: URL): boolean {
  const withoutHash = `${url.protocol}//${url.host}${url.pathname}${url.search}`
  return matchGlob(glob, withoutHash, true)
}

/** Evaluates `include_globs` and `exclude_globs` against one full URL string (without fragment). */
function matchesEntryGlobsText(
  entry: ExtensionContentScriptEntry,
  urlWithoutHash: string,
): boolean {
  if (
    entry.includeGlobs.length > 0 &&
    !entry.includeGlobs.some((glob) => matchGlob(glob, urlWithoutHash, true))
  )
    return false
  return !entry.excludeGlobs.some((glob) =>
    matchGlob(glob, urlWithoutHash, true),
  )
}

/** Evaluates an entry's `matches` and `exclude_matches` patterns against `url`. */
function matchesEntryBasePatterns(
  entry: ExtensionContentScriptEntry,
  url: URL,
  portMode: 'exact' | 'ephemeral',
): boolean {
  return (
    entry.matches.some((pattern) =>
      matchesChromePattern(pattern, url, portMode),
    ) &&
    !entry.excludeMatches.some((pattern) =>
      matchesChromePattern(pattern, url, portMode),
    )
  )
}

/** Evaluates `entry`'s globs across the OS ephemeral port range (`32768..65535`), returning as soon as `'some'` finds a match or `'every'` finds a mismatch. */
function matchesEphemeralPortGlobs(
  entry: ExtensionContentScriptEntry,
  url: URL,
  quantifier: 'some' | 'every',
): boolean {
  if (entry.includeGlobs.length === 0 && entry.excludeGlobs.length === 0)
    return true
  const prefix = `${url.protocol}//${url.hostname}:`
  const suffix = `${url.pathname}${url.search}`
  const wantMatch = quantifier === 'some'
  for (let port = EPHEMERAL_PORT_MIN; port <= EPHEMERAL_PORT_MAX; port += 1) {
    if (matchesEntryGlobsText(entry, `${prefix}${port}${suffix}`) === wantMatch)
      return wantMatch
  }
  return !wantMatch
}

/**
 * Tells whether one `manifest.content_scripts` entry injects on every port in the OS ephemeral range (`32768..65535`) for `url`'s host and path.
 * Used during preflight to distinguish always-active unsupported entries (`world: "MAIN"`, `all_frames: true`) from port-scoped ones that `matchesBoundUrl` can avoid.
 * @param entry - Parsed manifest content script entry.
 * @param url - Candidate loopback host page URL.
 * @returns `true` when every ephemeral port satisfies `matches`, `!exclude_matches`, `include_globs`, and `!exclude_globs`.
 * @example matchesEveryEphemeralPort(entry, new URL('http://127.0.0.1:1/index.html'))
 */
export function matchesEveryEphemeralPort(
  entry: ExtensionContentScriptEntry,
  url: URL,
): boolean {
  return (
    matchesEntryBasePatterns(entry, url, 'ephemeral') &&
    matchesEphemeralPortGlobs(entry, url, 'every')
  )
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
  if (!matchesEntryBasePatterns(entry, url, portMode)) return false
  if (portMode === 'exact') {
    const withoutHash = `${url.protocol}//${url.host}${url.pathname}${url.search}`
    return matchesEntryGlobsText(entry, withoutHash)
  }
  return matchesEphemeralPortGlobs(entry, url, 'some')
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
