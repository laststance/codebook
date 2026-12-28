import { PACKAGE_CDNS, type PackageCdn } from '../constants'

import { packagePathOfCdnBuild } from './packagePathOfCdnBuild'

/** What an address on a CDN asks of one package. */
export type CdnPackageRequest = Readonly<{
  /** The address of the package on the CDN, its version included when the address names one; a file of the package lies below it. */
  folder: string
  /** The version or tag the address names, as written; absent when it names none. */
  version?: string
  /** What the address names below the package, decoded: a file, an entry of the package's `exports`, or `''` for the package alone; a CDN's own name for a module it built is turned into that ({@link packagePathOfCdnBuild}). */
  path: string
  /** Whether the CDN answers this address as an ES module, whatever the package's own main file is. */
  isModule: boolean
  /** Whether the CDN leaves out the folder of the package that the file lies in. */
  leavesOutFolder: boolean
}>

/** The ending of a jsDelivr address that asks for an ES module. */
const MODULE_SUFFIX = /(?:^|\/)\+esm$/

/** What may stand behind the package's name: `@` with a version, `/` with a path, both or nothing. */
const VERSION_AND_PATH = /^(?:@([^/]+))?(?:\/(.+))?$/s

/** The parts of an address below a CDN's prefix. */
type CdnAddressParts = Pick<CdnPackageRequest, 'folder' | 'version' | 'path'>

/**
 * Cuts an address of a CDN that keeps each version in a folder of its own: `lib/1.2.0/a.js`.
 * Called by {@link partsBelow}.
 * @param below - The decoded address below the prefix.
 * @param packageName - The library's package name.
 * @returns The parts; `undefined` when the address names another package or no file of a version.
 * @example versionFolderParts('lib/1.2.0/a.js', 'lib') // => { folder: 'lib/1.2.0', version: '1.2.0', path: 'a.js' }
 */
function versionFolderParts(
  below: string,
  packageName: string,
): CdnAddressParts | undefined {
  const [name, version, ...file] = below.split('/')
  const path = file.join('/')
  // This CDN also lists a library under its name with `.js` behind it.
  const isLibrary = name === packageName || name === `${packageName}.js`
  return isLibrary && version && path
    ? { folder: `${name}/${version}`, version, path }
    : undefined
}

/**
 * Cuts an address below a CDN's prefix into the package's version and what follows it.
 * @param below - The decoded address below the prefix.
 * @param packageName - The library's package name.
 * @param cdn - The CDN.
 * @returns The folder below the prefix, the version and the path; `undefined` when the address names another package, or a folder listing.
 * @example partsBelow('lib@1/dist/a.js', 'lib', { host: 'unpkg.com', prefix: '/' }) // => { folder: 'lib@1', version: '1', path: 'dist/a.js' }
 */
function partsBelow(
  below: string,
  packageName: string,
  cdn: PackageCdn,
): CdnAddressParts | undefined {
  if (cdn.versionFolder) return versionFolderParts(below, packageName)
  // A star asks this CDN to leave the library's own dependencies to the page.
  const name = below.startsWith('*') ? `*${packageName}` : packageName
  if (!below.startsWith(name)) return undefined
  const behindName = VERSION_AND_PATH.exec(below.slice(name.length))
  // Another package whose name begins alike, such as `lib-extra`, or a folder listing.
  if (behindName === null) return undefined
  const [, version, path = ''] = behindName
  return version === undefined
    ? { folder: name, path }
    : { folder: `${name}@${version}`, version, path }
}

/**
 * Tells whether an address asks a CDN for the declared library, and for what of it.
 *
 * Why it exists: the redirect serves the packed checked-out build in place of what the page takes of its library from a CDN, and only of that library. The package's name is matched literally, with or without a version and a path, on every CDN of {@link PACKAGE_CDNS}. Called by {@link CdnImportRedirect} for each paused request, by the library seal for each address the page names, and for each script the page parsed.
 * @param url - The address; its query says only whether unpkg is asked for a module.
 * @param packageName - The declared library's package name.
 * @returns What the address asks for; `undefined` for another host or package.
 * @example
 * matchCdnPackageUrl('https://unpkg.com/lib@latest/dist/lib.mjs?x=1', 'lib') // => { folder: 'https://unpkg.com/lib@latest', version: 'latest', path: 'dist/lib.mjs', … }
 * matchCdnPackageUrl('https://esm.sh/@s/lib', '@s/lib') // => { folder: 'https://esm.sh/@s/lib', path: '', isModule: true, … }
 * matchCdnPackageUrl('https://unpkg.com/library', 'lib') // => undefined
 */
export function matchCdnPackageUrl(
  url: string,
  packageName: string,
): CdnPackageRequest | undefined {
  let address: string
  let parsed: URL
  try {
    parsed = new URL(url)
    address = decodeURIComponent(parsed.pathname)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'https:') return undefined
  const cdn = PACKAGE_CDNS.find(
    ({ host, prefix }) =>
      host === parsed.hostname && address.startsWith(prefix),
  )
  if (cdn === undefined) return undefined
  const parts = partsBelow(address.slice(cdn.prefix.length), packageName, cdn)
  if (parts === undefined) return undefined
  const file = parts.path.replace(MODULE_SUFFIX, '')
  const path = packagePathOfCdnBuild(cdn.host, file, packageName)
  return {
    ...parts,
    // A path that climbs out of the package is still a match: the redirect then refuses it as absent.
    path,
    folder: `https://${cdn.host}${cdn.prefix}${parts.folder}`,
    isModule:
      cdn.modules === true ||
      file !== parts.path ||
      parsed.searchParams.has('module'),
    leavesOutFolder: cdn.versionFolder === true,
  }
}
