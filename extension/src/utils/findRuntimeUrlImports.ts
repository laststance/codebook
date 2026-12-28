import { blankCommentsAndTemplates } from './blankCommentsAndTemplates'
import { blankStringContents } from './blankStringContents'

/** `import(chrome.runtime.getURL("…"))` with one plain literal, in code whose comments and string contents were blanked. */
const RUNTIME_URL_IMPORT =
  /\bimport\s*\(\s*(?:chrome|browser)\.runtime\.getURL\s*\(\s*(['"])(_*)\1\s*\)\s*,?\s*\)/dg

/**
 * Finds the modules a content script loads through `import(chrome.runtime.getURL('<file>'))`.
 * Why: a content script cannot use a static `import`, so a bundler that writes modules (CRXJS, for one) declares a small loader in the manifest, and that loader's one literal names the script that holds the project's code.
 * Called by {@link discoverStaticLoads} for every declared content script.
 * @param source - The content script's text.
 * @returns The literal file names in source order, relative to the extension's root; empty when it loads none this way.
 * @example
 * findRuntimeUrlImports('import(chrome.runtime.getURL("assets/content.js"))') // => ['assets/content.js']
 */
export function findRuntimeUrlImports(source: string): string[] {
  const code = blankStringContents(blankCommentsAndTemplates(source))
  return [...code.matchAll(RUNTIME_URL_IMPORT)]
    .map((match) => match.indices?.[2])
    .filter((span) => span !== undefined)
    .map(([from, to]) => source.slice(from, to))
}
