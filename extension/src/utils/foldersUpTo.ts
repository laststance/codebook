import { join, relative, sep } from 'node:path'

/**
 * Lists a folder and the folders above it, up to a root.
 *
 * Why it exists: a repository with several packages often keeps their dependencies and settings in a folder above them, so what a package has by itself is looked for upward, and never outside the opened repository.
 * Called by {@link findPhpProject}, {@link readPhpSettingsFiles}, {@link PhpRunSecrets} and the launcher of Vite.
 *
 * @param folder - An absolute folder at or below the root.
 * @param root - The absolute folder that ends the list.
 * @returns The folders, the given one first.
 * @example foldersUpTo('/repo/packages/cart', '/repo') // => ['/repo/packages/cart', '/repo/packages', '/repo']
 */
export function foldersUpTo(folder: string, root: string): string[] {
  const steps = relative(root, folder).split(sep).filter(Boolean)
  return [
    ...steps.map((_step, above) =>
      join(root, ...steps.slice(0, steps.length - above)),
    ),
    root,
  ]
}
