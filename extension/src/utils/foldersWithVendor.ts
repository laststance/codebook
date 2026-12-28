/**
 * Lists the folders whose `vendor` folder holds a path. Composer installs its packages there when the folder has a `composer.json`; any other `vendor` folder that Git tracks is the project's own.
 * Called by {@link RepositorySourceService} for tracked names and by {@link isAddedWikiSource} for a file on the disk, which each look for the `composer.json` in their own way; the bundled renderer does the same (`isComposerPackage`).
 * @param path - Project-relative path with `/` separators.
 * @returns The folders, the outermost first; an empty text is the root.
 * @example foldersWithVendor('apps/api/vendor/acme/Door.php') // => ['apps/api']
 */
export function foldersWithVendor(path: string): string[] {
  const parts = path.split('/')
  return parts
    .slice(0, -1)
    .flatMap((part, index) =>
      part === 'vendor' ? [parts.slice(0, index).join('/')] : [],
    )
}
