/** A specifier that a browser follows as written: relative, absolute or with a scheme (`https:`, `data:`). */
const ADDRESS_PATTERN = /^(?:\.{0,2}\/|[a-z][a-z\d+.-]*:)/i

/**
 * Tells whether a browser alone cannot follow an import: the specifier is a bare name and the page's import map gives no address for it.
 *
 * Why it exists: a page served as written has no bundler that resolves such a name. Called by {@link firstBareImport} for the page's own scripts and by {@link CdnImportRedirect} for the packed library's.
 * @param specifier - The specifier as the script writes it.
 * @param importMapKeys - The specifier keys of the page's import maps; one that ends in a slash covers what starts with it.
 * @returns `true` when nothing on the page resolves the specifier.
 * @example isUnresolvedSpecifier('lib/utils', ['lib/']) // => false
 * @example isUnresolvedSpecifier('lib', []) // => true
 */
export function isUnresolvedSpecifier(
  specifier: string,
  importMapKeys: readonly string[],
): boolean {
  if (ADDRESS_PATTERN.test(specifier)) return false
  return !importMapKeys.some(
    (key) =>
      specifier === key || (key.endsWith('/') && specifier.startsWith(key)),
  )
}
