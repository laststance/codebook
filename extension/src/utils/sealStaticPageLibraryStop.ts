import { sha256 } from '../runtimeSupport/utils/sha256'
import { staticPageLibrarySealRefusal } from '../staticPageRefusals'
import { STATIC_PAGE_SINGLE_BUNDLE_PROFILE } from '../staticPageSingleBundleProfile'

import { followPackedRelativeImports } from './followPackedRelativeImports'
import type { SingleServedBundle } from './readSingleServedBundle'
import {
  sealSingleBundleStop,
  type ServedBundlesReader,
  type SingleBundleSealRequest,
} from './sealSingleBundleStop'
import type { PackedLibraryFiles } from './servePackedLibraryFile'

/** What the library seal needs besides the request: which library, which page, where the packed copy lies and what the page imports from the CDN. */
type StaticPageLibraryStopInput = Readonly<{
  /** The library's package name, named in each refusal as `details.library`. */
  packageName: string
  /** The page's canonical repository-relative folder, named in each refusal as `details.packageRoot`. */
  examplePackageRoot: string
  /** The real path of the packed copy (`<private>/node_modules/<name>`). */
  packedRoot: string
  /** The packed files the redirect serves; the seal reads the very bytes the browser receives. */
  files: PackedLibraryFiles
  /** The CDN addresses of the library that the page and its own scripts name. */
  addresses: readonly string[]
  /** The page's own scripts that were not read, so an address in them is not among the addresses. */
  unreadScripts: readonly string[]
}>

/**
 * Gives the seal a reader of the packed files the page loads in place of its CDN imports.
 * @param library - The library, its packed files and the addresses the page names.
 * @param onRead - Told whether every packed file the page loads was read, before the seal looks for the stop in them.
 * @returns A reader whose served scripts are the packed files with their inline maps, addressed by the URL the browser loads each from.
 * @example sealSingleBundleStop(request, profile, route, packedBundlesReader(library, onRead))
 */
function packedBundlesReader(
  library: StaticPageLibraryStopInput,
  onRead: (isWhole: boolean) => void,
): ServedBundlesReader {
  return async () => {
    const bundles: SingleServedBundle[] = []
    // The entry files and the chunks they import by relative specifier inside the packed folder.
    const { files, isWhole } = await followPackedRelativeImports(
      library.files,
      library.packageName,
      library.addresses,
    )
    onRead(isWhole)
    for (const { url, served } of files) {
      if (served.text === undefined || served.map === undefined) continue
      bundles.push({
        javascript: served.text,
        bundleHash: sha256(served.text),
        bundleUrl: url,
        map: served.map,
      })
    }
    return bundles
  }
}

/**
 * Seals one declared browser stop in the checked-out library against the packed build the redirect serves, before the browser opens.
 *
 * Why it exists: a static-page run serves the packed build, with its map inlined and its sources named by the checked-out files, in place of the page's CDN import; the stop is sealed from that very text, so the executed bytes can be compared with the sealed ones. The checks run in order, the first failure is the refusal: `library-build-stale` (the checked-out file differs from its packed copy), `library-not-in-build` (no served map names the file), `library-build-unmapped` (the map has no `sourcesContent` for it, or text that differs from the file), then the mapped-line checks. Called by the `static-page` adapter's `readBundle` for a stop in the declared library.
 * @param request - The stop as for a page stop, with `appRoot` the real library folder and `packageRelativePath` the file below it.
 * @param library - The library, its packed files and the CDN addresses the page names.
 * @returns The sealed bundle with the discovery measurements; its `sourcePath` names the checked-out file.
 * @throws `STATIC_PAGE_SEAL_FAILED` with `details.reason` `library-build-stale`, `library-not-in-build` or `library-build-unmapped`, or the profile's other seal refusals.
 * @example
 * const { bundle } = await sealStaticPageLibraryStop({ appRoot: libraryRoot, packageRootRelative: '.', packageRelativePath: 'src/list.ts', source, citationEndLine: 40, ownedOrigin, signal, cache: new SingleBundleCache() }, library)
 */
export function sealStaticPageLibraryStop(
  request: SingleBundleSealRequest,
  library: StaticPageLibraryStopInput,
) {
  const identity = {
    packageRoot: library.examplePackageRoot,
    library: library.packageName,
    file: request.source.path,
  }
  // What the search left out, which a refusal has to say instead of "not in the build".
  let isWhole = true
  return sealSingleBundleStop(
    request,
    STATIC_PAGE_SINGLE_BUNDLE_PROFILE,
    {
      packedRoot: library.packedRoot,
      buildStale: () =>
        staticPageLibrarySealRefusal({
          ...identity,
          reason: 'library-build-stale',
        }),
      notInBuild: () =>
        staticPageLibrarySealRefusal({
          ...identity,
          reason: 'library-not-in-build',
          ...(isWhole ? {} : { isLibraryCut: true }),
          unreadScripts: library.unreadScripts,
        }),
      buildUnmapped: (cause) =>
        staticPageLibrarySealRefusal({
          ...identity,
          reason: 'library-build-unmapped',
          cause,
        }),
    },
    packedBundlesReader(library, (isRead) => {
      isWhole = isRead
    }),
  )
}
