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
