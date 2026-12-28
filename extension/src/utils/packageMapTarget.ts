/**
 * Picks the entry of a package's `imports` or `exports` map for a key: an exact key, else the single-star key Node's PATTERN_KEY_COMPARE ranks first (longest prefix, then longest whole key).
 *
 * Called by {@link packageMapTarget}.
 *
 * @param map - The package's `imports` or `exports` map.
 * @param specifier - A `#` specifier or a `./` subpath.
 * @returns The target and the part of the specifier a `*` matched; `undefined` when no key matches.
 * @example
 * matchMapKey({ '#lib/*': 'lib/*' }, '#lib/a') // => { target: 'lib/*', matched: 'a' }
 */
function matchMapKey(
  map: Readonly<Record<string, unknown>>,
  specifier: string,
): { target: unknown; matched: string } | undefined {
  if (Object.hasOwn(map, specifier) && !specifier.includes('*'))
    return { target: map[specifier], matched: '' }
  // Node's PATTERN_KEY_COMPARE: the longer prefix wins, and on a tie the longer whole key (so `#a/*.js` beats `#a/*` whatever the JSON order).
  const [best] = Object.keys(map)
    .flatMap((key) => matchKeyPattern(key, specifier) ?? [])
    .sort(
      (left, right) =>
        right.prefixLength - left.prefixLength ||
        right.key.length - left.key.length,
    )
  return best && { target: map[best.key], matched: best.matched }
}

/** What one single-star key matched in a specifier. */
type KeyPatternMatch = {
  key: string
  prefixLength: number
  matched: string
}

/**
 * Matches one map key with exactly one `*` against a specifier, as Node's pattern rule does.
 *
 * Why it exists: {@link matchMapKey} ranks every key that matches. Called by {@link matchMapKey} once per key.
 *
 * @param key - One key of the map.
 * @param specifier - A `#` specifier or a `./` subpath.
 * @returns The key, its prefix length and the part the `*` matched; `undefined` for a key without exactly one `*` or one that does not match.
 * @example
 * matchKeyPattern('#lib/*.js', '#lib/a.js') // => { key: '#lib/*.js', prefixLength: 5, matched: 'a' }
 * matchKeyPattern('#lib/*', '#other/a') // => undefined
 */
function matchKeyPattern(
  key: string,
  specifier: string,
): KeyPatternMatch | undefined {
  const star = key.indexOf('*')
  // Only keys with exactly one star are patterns.
  if (star === -1 || star !== key.lastIndexOf('*')) return undefined
  const prefix = key.slice(0, star)
  const suffix = key.slice(star + 1)
  const fits =
    specifier.length >= key.length &&
    specifier.startsWith(prefix) &&
    specifier.endsWith(suffix)
  return fits
    ? {
        key,
        prefixLength: prefix.length,
        matched: specifier.slice(
          prefix.length,
          specifier.length - suffix.length,
        ),
      }
    : undefined
}

/**
 * Applies Node's target forms of a map entry: a string, a conditions object (first key that is `default` or an active condition, recursively) or an array (first entry that yields a string).
 *
 * Called by {@link packageMapTarget}.
 *
 * @param target - One target value of the map.
 * @param conditions - The active conditions.
 * @returns The target string; `''` when nothing applies.
 * @example
 * pickTarget({ import: 'react', default: './x.js' }, ['import']) // => 'react'
 */
function pickTarget(target: unknown, conditions: readonly string[]): string {
  if (typeof target === 'string') return target
  if (Array.isArray(target)) return pickFirstTarget(target, conditions)
  if (target !== null && typeof target === 'object')
    return pickFirstTarget(
      // Only `default` and the active conditions apply, in the map's key order.
      Object.entries(target)
        .filter(([key]) => key === 'default' || conditions.includes(key))
        .map(([, value]: [string, unknown]) => value),
      conditions,
    )
  return ''
}

/** The first target of a list that yields a string, `''` when none does. */
function pickFirstTarget(
  targets: readonly unknown[],
  conditions: readonly string[],
): string {
  for (const entry of targets) {
    const picked = pickTarget(entry, conditions)
    if (picked !== '') return picked
  }
  return ''
}

/**
 * Finds what a package's `imports` or `exports` map gives for a key, as Node matches it.
 *
 * Why it exists: a `#` import of a packed library may point at another package, and a CDN address such as `/lib@1/utils` names an entry of the library's `exports`; both maps have the same keys, patterns and conditions. Called by the library redirect of a Vite run and by {@link packedFileOfCdnAddress}.
 * @param map - The map.
 * @param key - A `#` specifier, `.` or a `./` subpath.
 * @param conditions - The active conditions; `default` always counts.
 * @returns The target as the map writes it, a matched `*` filled in; `''` when the map gives none.
 * @example
 * packageMapTarget({ './*': './dist/*.mjs' }, './a', ['import']) // => './dist/a.mjs'
 */
export function packageMapTarget(
  map: Readonly<Record<string, unknown>>,
  key: string,
  conditions: readonly string[],
): string {
  const match = matchMapKey(map, key)
  if (match === undefined) return ''
  return pickTarget(match.target, conditions).split('*').join(match.matched)
}
