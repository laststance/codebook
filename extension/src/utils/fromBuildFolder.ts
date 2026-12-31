import { folderInAddress } from './folderInAddress'

/**
 * Gives the part of an address or a path that begins with the folder Next builds into, so that nothing a learner keeps or a chat reads names the folders of the learner's machine.
 *
 * Why it exists: on Turbopack the server runs a script under the address of its file (`file:///Users/<name>/…`), where webpack's modules have addresses without a folder.
 * Called by {@link ConfiguredBrowserRun} for the script of a pause and for the journal entry of a sealed stop.
 * @param address - The script's address, or the path of its file.
 * @param buildFolder - The build folder, relative to the application's.
 * @returns The part from the build folder on; the whole address of a script that lies in no build folder, such as one the page loaded.
 * @example
 * fromBuildFolder('file:///work/shop/.next/dev/server/chunks/ssr/_1p._.js', '.next/dev') // => '.next/dev/server/chunks/ssr/_1p._.js'
 * fromBuildFolder('http://localhost:3000/_next/static/chunks/_1p._.js', '.next/dev')     // => 'http://localhost:3000/_next/static/chunks/_1p._.js'
 */
export function fromBuildFolder(address: string, buildFolder: string): string {
  const written = address.replaceAll('\\', '/')
  const folder = buildFolder.replaceAll('\\', '/')
  // A path holds the folder's name as it is, an address encoded.
  const start = Math.max(
    ...[folder, folderInAddress(folder)].map((name) =>
      written.lastIndexOf(`/${name}/`),
    ),
  )
  return start < 0 ? address : written.slice(start + 1)
}
