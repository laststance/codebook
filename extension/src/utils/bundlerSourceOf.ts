/** A source name of webpack and Rspack: `webpack://<namespace>/<path below the compiler's folder>`, with `?<hash>` when several modules share the path. */
const BUNDLER_SOURCE = /^webpack:\/\/[^/]*\/([^?]+)(\?.*)?$/

/** A name that begins with a url scheme or a slash, so it is no path below a folder. */
const NOT_BELOW_A_FOLDER = /^(?:[a-z][a-z\d+.-]*:|\/)/i

/**
 * Reads the project path out of a source name that a bundler wrote relative to the folder it ran in, not to the map.
 * Why: webpack names its sources by a `webpack://` url and Parcel by a plain path (`src/popup.ts`), both below the folder of the build, so such a name leads nowhere from the map's own folder.
 * Called by {@link listMappedSources} for a source that {@link resolveMapSource} does not lead to a file.
 * @param source - One entry of a map's `sources`.
 * @returns
 * - The path below the bundler's folder, and whether the name carries a hash (one of several modules made from that file)
 * - `undefined` for another url or an absolute path
 * @example
 * bundlerSourceOf('webpack://app/./src/popup.ts') // => { path: './src/popup.ts', isVariant: false }
 * bundlerSourceOf('src/popup.ts')                 // => { path: 'src/popup.ts', isVariant: false }
 * bundlerSourceOf('ng://app/popup.ts')            // => undefined
 */
export function bundlerSourceOf(
  source: string,
): { path: string; isVariant: boolean } | undefined {
  const match = BUNDLER_SOURCE.exec(source)
  if (match?.[1] !== undefined)
    return { path: match[1], isVariant: match[2] !== undefined }
  return NOT_BELOW_A_FOLDER.test(source)
    ? undefined
    : { path: source, isVariant: false }
}
