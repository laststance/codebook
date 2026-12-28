import { relative, resolve, sep } from 'node:path'

/** A name webpack gives an original: `webpack://`, a namespace, the path relative to the compiled app and a hash. */
const WEBPACK_NAMED_ORIGINAL =
  /^webpack:\/\/[^/]*\/(\.{1,2}\/[^?]*)(?:\?[^?]*)?$/

/**
 * Writes a file as webpack writes it in a module's address: relative to the app, with `/` separators and always starting with a dot segment.
 * Called by {@link webpackNamedLibraryOverrides}; {@link webpackNamedOriginalOf} reads the same form.
 * @param packageRoot - The app's folder, absolute.
 * @param path - The file, absolute.
 * @returns The relative path.
 * @example webpackModulePathOf('/repo/apps/web', '/repo/packages/lib/index.js') // => '../../packages/lib/index.js'
 */
export function webpackModulePathOf(packageRoot: string, path: string): string {
  const relativePath = relative(packageRoot, path).split(sep).join('/')
  return relativePath.startsWith('../') ? relativePath : `./${relativePath}`
}

/**
 * Gives the absolute path an original has when a map names it by webpack's address.
 *
 * Why it exists: Next names an original by its absolute path since version 15 and by webpack's address before, and a library stop is sealed only when the map names exactly the expected file. Called by {@link sealAppLibraryStop} for the module it seals and for every module that could name the same file.
 * @param packageRoot - The app's folder, absolute.
 * @param source - An entry of a map's `sources`.
 * @returns The absolute path; the entry unchanged when it is no such address.
 * @example webpackNamedOriginalOf('/repo/apps/web', 'webpack://web/../../packages/lib/src/index.ts?1a2b') // => '/repo/packages/lib/src/index.ts'
 */
export function webpackNamedOriginalOf(
  packageRoot: string,
  source: string,
): string {
  const path = WEBPACK_NAMED_ORIGINAL.exec(source)?.[1]
  return path === undefined ? source : resolve(packageRoot, path)
}
