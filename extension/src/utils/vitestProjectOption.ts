import { StudyError } from '../errors'

/**
 * Reports whether a literal Vitest `--project` name requires outer quotes so Vitest's `cac`/`mri` parser does not coerce numeric literals or strip literal surrounding quotes.
 * Called by {@link formatVitestProjectOption} and {@link assertVitestProjectSupportedForVersion}.
 *
 * @param project - Validated literal Vitest project name.
 * @returns `true` for numeric-looking literals (`01`, `1e2`, `0x10`, `1.5`) or names already wrapped in matching `"` or `'`.
 * @example
 * ```ts
 * vitestProjectNeedsQuoting('unit')  // => false
 * vitestProjectNeedsQuoting('01')    // => true
 * vitestProjectNeedsQuoting('"a"')   // => true
 * ```
 */
function vitestProjectNeedsQuoting(project: string): boolean {
  if (project.length > 0 && Number(project) * 0 === 0) return true
  if (project.startsWith('"') && project.endsWith('"')) return true
  if (project.startsWith("'") && project.endsWith("'")) return true
  return false
}

/**
 * Reports whether a Vitest version precedes `3.0.8`, when Vitest added `removeQuotes()` in `cli/cac.ts` to unquote numeric and quote-delimited `--project` values.
 * Called by {@link assertVitestProjectSupportedForVersion}.
 *
 * @param version - Semantic Vitest version string (for example `3.0.7`, `3.0.8`, `3.1.4`).
 * @returns `true` for Vitest versions before `3.0.8` (including `2.x`, `3.0.0–3.0.7`, and `3.0.8` prereleases).
 * @example
 * ```ts
 * isBeforeVitestRemoveQuotes('3.0.7') // => true
 * isBeforeVitestRemoveQuotes('3.0.8') // => false
 * isBeforeVitestRemoveQuotes('3.1.4') // => false
 * ```
 */
export function isBeforeVitestRemoveQuotes(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(version)
  if (!match) return false
  const major = Number.parseInt(match[1]!, 10)
  const minor = Number.parseInt(match[2]!, 10)
  const patch = Number.parseInt(match[3]!, 10)
  if (major < 3) return true
  if (major > 3 || minor > 0) return false
  return patch < 8 || (patch === 8 && match[4] !== undefined)
}

/**
 * Refuses numeric-looking or quote-wrapped explicit Vitest `--project` names on Vitest `< 3.0.8`, where Vitest's `cac` parser neither preserves numeric strings unquoted nor strips outer quotes via `removeQuotes()`.
 * Ordinary literal project names (such as `unit`, `pg`, `@pkg/core`) work identically across all Vitest `3.0.0+`.
 * Called by {@link planExplicitVitestExecution} and {@link prepareNodeTestLaunch}.
 *
 * @param project - Validated literal Vitest project name.
 * @param version - Resolved owned Vitest version string.
 * @throws An `INVALID_CONFIGURATION` {@link StudyError} naming the Vitest `3.0.8` CLI boundary when `project` needs quoting on Vitest `3.0.0–3.0.7`.
 * @example
 * ```ts
 * assertVitestProjectSupportedForVersion('unit', '3.0.0') // => returns
 * assertVitestProjectSupportedForVersion('01', '3.0.7')   // => throws INVALID_CONFIGURATION
 * ```
 */
export function assertVitestProjectSupportedForVersion(
  project: string,
  version: string,
): void {
  if (!vitestProjectNeedsQuoting(project)) return
  if (!isBeforeVitestRemoveQuotes(version)) return
  throw new StudyError(
    'INVALID_CONFIGURATION',
    `node-test preparation refused: project "${project}" requires Vitest 3.0.8 or later (installed Vitest ${version} cannot pass numeric or quote-wrapped --project names literally without removeQuotes()). Upgrade Vitest to 3.0.8+ or use a non-numeric, unquoted project name.`,
  )
}

/**
 * Formats one Vitest `--project=...` CLI option so Vitest's `cac`/`mri` parser receives the exact literal string.
 *
 * Why it exists: `cac`'s underlying `mri` parser coerces finite numeric-looking option values (`01`, `1e2`, `0x10`, `0b10`, `1.5`) into JavaScript numbers before Vitest's `removeQuotes` transform runs, turning `--project=01` into `[1]` instead of `["01"]`. Wrapping such values in matching quotes keeps them strings in `mri` while Vitest's `removeQuotes` strips the outer quotes to recover the exact literal name; literal names already wrapped in matching `"` or `'` are wrapped in the opposite quote for the same reason.
 * Called by {@link listVitestTestFiles} and {@link prepareNodeTestLaunch} so listing and execution pass identical `--project=` tokens.
 *
 * @param project - Validated literal Vitest project name.
 * @returns Single `--project=...` argv token for Vitest.
 * @example
 * ```ts
 * formatVitestProjectOption('unit') // => '--project=unit'
 * formatVitestProjectOption('01')   // => '--project="01"'
 * formatVitestProjectOption('1e2')  // => '--project="1e2"'
 * ```
 */
export function formatVitestProjectOption(project: string): string {
  // Finite numeric literals (including leading zeros, hex, binary, octal, scientific notation) are coerced by mri unless quoted.
  if (project.length > 0 && Number(project) * 0 === 0)
    return `--project="${project}"`
  // Vitest's removeQuotes strips one outer pair of matching quotes, so protect literal names that already start and end with quotes.
  if (project.startsWith('"') && project.endsWith('"'))
    return `--project='${project}'`
  if (project.startsWith("'") && project.endsWith("'"))
    return `--project="${project}"`
  return `--project=${project}`
}
