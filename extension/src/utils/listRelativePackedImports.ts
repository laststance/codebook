import { matchCdnPackageUrl } from './matchCdnPackageUrl'

/** A relative specifier of a script: `from './x'`, a bare `import './x'` or `import('./x')`. */
const RELATIVE_SPECIFIER =
  /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"\n]+)\1/g

/**
 * Lists the addresses that a packed script imports by relative specifier, each resolved against the script's own address.
 * Called by {@link followPackedRelativeImports} for each file it reads, and by {@link packedFileOfCdnAddress} to tell whether a file needs its own address.
 * @param text - The packed script's text.
 * @param importerUrl - The address the browser loads the script from.
 * @param packageName - The library's package name.
 * @returns The distinct addresses, in text order; a specifier that leaves the package's folder on the CDN is dropped.
 * @example listRelativePackedImports("import './chunk.mjs'", 'https://unpkg.com/lib@1/dist/lib.mjs', 'lib') // => ['https://unpkg.com/lib@1/dist/chunk.mjs']
 */
export function listRelativePackedImports(
  text: string,
  importerUrl: string,
  packageName: string,
): string[] {
  const addresses = [...text.matchAll(RELATIVE_SPECIFIER)].flatMap(
    ([, , specifier = '']) =>
      URL.canParse(specifier, importerUrl)
        ? new URL(specifier, importerUrl).href
        : [],
  )
  return [...new Set(addresses)].filter(
    (address) => matchCdnPackageUrl(address, packageName) !== undefined,
  )
}
