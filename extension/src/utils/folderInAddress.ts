/**
 * Writes a folder as it stands in the address of a file: `%` and the signs that no address holds as they are, such as a space, are encoded.
 * Called by {@link chunkStartPatternOf} and {@link fromBuildFolder}, since Next can build into a folder of any name.
 * @param folder - The folder, relative to the application, with `/` between its parts.
 * @example folderInAddress('build out/50%') // => 'build%20out/50%25'
 */
export function folderInAddress(folder: string): string {
  const address = new URL('file:///')
  // An address keeps a `%` as it stands, since it can be the start of an encoded sign.
  address.pathname = `/${folder.replaceAll('%', '%25')}`
  return address.pathname.slice(1)
}
