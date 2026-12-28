/** An npm package name, optionally with a path below it that has no `.` or `..` segment: `tsx`, `my-loader/register`, `@scope/loader/register`. */
const PACKAGE_SPECIFIER =
  /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*(?:\/[A-Za-z0-9@_~-][A-Za-z0-9@._~-]*)*$/

/** A file named from the folder the process runs in: `./test/setup.ts`, `../../scripts/loader.mjs`; the characters a URL reads as a query, a fragment or an escape are out. */
const RELATIVE_SPECIFIER = /^\.\.?\/[^\\?#%\x00-\x1f\x7f]+$/

/**
 * Says why a declared `--import` module is refused by its text alone: only a package's own name or a relative file can be resolved inside the checkout.
 * Called by {@link nodeOptionsSchema}; where the module really lies is checked at the start by {@link resolveNodeOptions}.
 * @param specifier - The declared specifier.
 * @returns The refusal sentence, or `undefined` for a specifier that can be resolved.
 * @example
 * nodeImportSpecifierProblem('my-loader/register') // => undefined
 * nodeImportSpecifierProblem('data:text/javascript,1') // => 'expected a package such as "my-loader/register" or …'
 */
export function nodeImportSpecifierProblem(
  specifier: string,
): string | undefined {
  return PACKAGE_SPECIFIER.test(specifier) || RELATIVE_SPECIFIER.test(specifier)
    ? undefined
    : 'expected a package such as "my-loader/register" or a file of the repository such as "./test/setup.ts", from the folder the process runs in: no URL, absolute path, query or option.'
}
