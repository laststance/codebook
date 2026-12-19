import { EXTENSION_ACKNOWLEDGED_API_PERMISSIONS } from '../constants'

/** The scheme and host parts of a match pattern such as `https://printer.local:8080/*`, or `undefined` when the pattern has no scheme and host. */
const MATCH_PATTERN_SCHEME_HOST = /^(\*|[a-z][a-z0-9+.-]*):\/\/([^/]*)/i
/**
 * Private-network, loopback, link-local and unspecified hosts: `localhost` and `*.localhost`, `*.local` names, IPv4 `0.*`, `10.*`, `100.64.0.0/10`, `127.*`, `169.254.*` (link-local, cloud metadata), `172.16-31.*`, `192.168.*`, and bracketed IPv6 loopback, unspecified, IPv4-mapped, unique-local (`fc00::/7`) and link-local (`fe80::/10`) addresses.
 */
const PRIVATE_HOST =
  /^(?:(?:[^.]+\.)*localhost|(?:[^.]+\.)*local|(?:0|10|127)\.[\d.]*|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.[\d.]*|169\.254\.[\d.]*|172\.(?:1[6-9]|2\d|3[01])\.[\d.]*|192\.168\.[\d.]*|\[(?:::1?|(?:0{1,4}:)+0{0,3}[01]|::ffff:[0-9a-f.:]*|f[cd][0-9a-f]{2}:[0-9a-f:]*|fe[89ab][0-9a-f]:[0-9a-f:]*)\])$/i

/** Canonicalizes a stripped host token through WHATWG URL parsing (resolving octal/hex/decimal IPv4 and non-compressed IPv6 forms) and removes trailing FQDN dots. */
function canonicalizePatternHost(rawHost: string): string {
  const stripped = rawHost
    .replace(/:(?:\d+|\*)$/, '')
    .replace(/^\*\./, '')
    .replace(/\.+$/, '')
  if (stripped === '' || stripped === '*') return stripped
  try {
    return new URL(`http://${stripped}`).hostname.replace(/\.+$/, '')
  } catch {
    return stripped
  }
}

/** True when a host permission matches every host, local files (`file:///*`), or a private-network host. */
function reachesOutsideTestProfile(hostPattern: string): boolean {
  if (hostPattern === '<all_urls>') return true
  const matched = MATCH_PATTERN_SCHEME_HOST.exec(hostPattern)
  if (!matched) return false
  if (matched[1]!.toLowerCase() === 'file') return true
  const normalizedHost = canonicalizePatternHost(matched[2]!)
  return normalizedHost === '*' || PRIVATE_HOST.test(normalizedHost)
}

/**
 * Lists the manifest entries that reach outside the run's test profile and so need `acknowledgedPermissions` (ER5): `nativeMessaging`, `debugger`, `management`, `downloads`, `proxy`, `privacy`, host permissions matching all hosts or private-network hosts, and `content_scripts[].matches` (including CSS-only entries) matching all hosts or private-network hosts.
 * Called by {@link resolveChromeExtensionRun} before launch.
 * @param permissions - The manifest's `permissions` (and `optional_permissions`).
 * @param hostPermissions - The manifest's `host_permissions` (and `optional_host_permissions`).
 * @param contentScriptMatches - Match patterns from `manifest.content_scripts[].matches`.
 * @returns The deduplicated flagged entries as written, API permissions first, each in manifest order.
 * @example
 * extensionPermissionsNeedingAcknowledgement(['storage', 'debugger'], ['https://example.com/*'], ['<all_urls>'])
 * // => ['debugger', '<all_urls>']
 */
export function extensionPermissionsNeedingAcknowledgement(
  permissions: readonly string[],
  hostPermissions: readonly string[],
  contentScriptMatches: readonly string[] = [],
): string[] {
  const flaggedApis = permissions.filter((permission) =>
    EXTENSION_ACKNOWLEDGED_API_PERMISSIONS.some(
      (flagged) => flagged === permission,
    ),
  )
  const flaggedHosts = [...hostPermissions, ...contentScriptMatches].filter(
    reachesOutsideTestProfile,
  )
  return [...new Set([...flaggedApis, ...flaggedHosts])]
}
