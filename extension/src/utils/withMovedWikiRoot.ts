import { isSameWrittenRoot } from './isSameProjectRoot'

/** A project that stands elsewhere than when its Wiki was published: the folder the pages name, and the opened one. */
export type MovedWikiRoot = { from: string; to: string }

/** An address up to the value of its first `root` parameter, and that value as written; a fragment is no part of the query. */
const ROOT_PARAMETER = /^([^?#]*\?(?:[^&#]*&)*?root=)([^&#]*)/

/**
 * Turns the project folder that a Codebook editor link names to the opened one, in a Wiki whose project was renamed, moved or cloned.
 *
 * Why here and not in the editor: the editor's URI handler opens a link only of the project it has open ({@link isLinkOfProject}), so that with two checkouts open each link belongs to one. The reader knows which of them serves the page.
 * Called by {@link withServedAddresses} for every Codebook address of a page.
 *
 * @param address - The address as a browser reads it.
 * @param movedRoot - The folder the Wiki's manifest names, and the opened one.
 * @returns The address with the opened folder in place of the manifest's; the address as it is when it names any other folder or none, which then opens nothing.
 * @example
 * withMovedWikiRoot('vscode://laststance.codebook/update?root=%2Fold', { from: '/old', to: '/new name' }) // => 'vscode://laststance.codebook/update?root=%2Fnew%20name'
 * withMovedWikiRoot('vscode://laststance.codebook/update?root=%2Fother', { from: '/old', to: '/new' })    // => 'vscode://laststance.codebook/update?root=%2Fother'
 */
export function withMovedWikiRoot(
  address: string,
  { from, to }: MovedWikiRoot,
): string {
  return address.replace(
    ROOT_PARAMETER,
    (parameters: string, before: string, written: string) => {
      // An early Codebook wrote a space as a plus, which this reads as one.
      const root = new URLSearchParams(`root=${written}`).get('root')
      if (!isSameWrittenRoot(root, from)) return parameters
      const turned = String(new URLSearchParams({ root: to }))
      // The editor reads the percent codes and leaves a plus as it is, so a space is written as its code.
      return before + turned.slice('root='.length).replaceAll('+', '%20')
    },
  )
}
