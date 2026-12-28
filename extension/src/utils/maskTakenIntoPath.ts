/** What stands between two places of a request's path; a value that is taken into a place is percent-encoded, so it holds none of these. */
const PLACE_BOUNDARY = /([/?&=#])/

/**
 * Masks what a request took into its path, and keeps the words its declaration wrote.
 *
 * Why it exists: a password can be an ordinary word (`admin`), and the declared path `/api/admin/users` stands in the saved declaration anyway: a mask there hides nothing, spoils the request's name and tells which word the password is. Only what an earlier answer gave can be a secret nobody knew of.
 * Called by the node-server run for the request it shows, journals and saves.
 * @param path - The path as it goes out.
 * @param declaredPath - The same path as the saved declaration has it, `{{name}}` where a value goes.
 * @param maskText - Hides the run's values in one text.
 * @returns The path; every place that reads as declared is kept.
 * @example maskTakenIntoPath('/admin/items/admin', '/admin/items/{{id}}', (text) => text.replaceAll('admin', '[masked]')) // => '/admin/items/[masked]'
 */
export function maskTakenIntoPath(
  path: string,
  declaredPath: string,
  maskText: (text: string) => string,
): string {
  const declared = declaredPath.split(PLACE_BOUNDARY)
  return path
    .split(PLACE_BOUNDARY)
    .map((place, index) =>
      place === declared[index] ? place : maskText(place),
    )
    .join('')
}
