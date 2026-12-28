import { posix } from 'node:path'

import { declaredEntryFiles } from './declaredEntryFiles'
import { listRelativePackedImports } from './listRelativePackedImports'
import {
  matchCdnPackageUrl,
  type CdnPackageRequest,
} from './matchCdnPackageUrl'
import { packageMapTarget } from './packageMapTarget'
import type {
  PackedLibraryFiles,
  ServedPackedFile,
} from './servePackedLibraryFile'

/** The conditions of `exports` that an ES module in a browser is resolved with. */
const MODULE_CONDITIONS = ['browser', 'import', 'module', 'production']

/** The conditions of `exports` that a plain script in a browser is resolved with. */
const SCRIPT_CONDITIONS = ['browser', 'script', 'production']

/** The fields of a manifest that name the file a browser loads, beside `exports`. */
type BrowserManifest = Partial<
  Record<
    | 'exports'
    | 'unpkg'
    | 'jsdelivr'
    | 'browser'
    | 'umd:main'
    | 'module'
    | 'main',
    unknown
  >
>

/** Reads the packed library's `package.json`. @returns An empty manifest when it cannot be read. */
async function manifestOf(files: PackedLibraryFiles): Promise<BrowserManifest> {
  const file = await files.read('package.json')
  try {
    const manifest: unknown = JSON.parse(file?.body.toString('utf8') ?? '{}')
    return typeof manifest === 'object' && manifest !== null ? manifest : {}
  } catch {
    return {}
  }
}

/** What `exports` gives for a subpath; one entry without subpaths stands for the package alone. @example exportedFile('./a.mjs', '.', []) // => './a.mjs' */
function exportedFile(
  exports: unknown,
  subpath: string,
  conditions: readonly string[],
): string {
  if (exports === undefined || exports === null) return ''
  const hasSubpaths =
    typeof exports === 'object' &&
    Object.keys(exports).some((key) => key.startsWith('.'))
  const map = hasSubpaths ? { ...exports } : { '.': exports }
  return packageMapTarget(map, subpath, conditions)
}

/** Lists the files a request may mean, the likeliest first. Called by {@link pathOf}. */
function candidatesOf(
  request: CdnPackageRequest,
  manifest: BrowserManifest,
): unknown[] {
  const { path, isModule } = request
  const { exports, module, main } = manifest
  const exported = (conditions: readonly string[]): string =>
    exportedFile(exports, path === '' ? '.' : `./${path}`, conditions)
  // The CDN took the files out of the folder the package builds into.
  if (request.leavesOutFolder)
    return [...declaredEntryFiles({ exports, module, main }), manifest.unpkg]
      .filter((file) => typeof file === 'string')
      .map((file) => posix.join(posix.dirname(file), path))
      .concat(`dist/${path}`, `umd/${path}`, `build/${path}`)
  if (path !== '') return [exported(MODULE_CONDITIONS), `${path}.js`]
  if (isModule) return [exported(MODULE_CONDITIONS), module, main, 'index.js']
  return [
    manifest.unpkg,
    manifest.jsdelivr,
    manifest.browser,
    manifest['umd:main'],
    exported(SCRIPT_CONDITIONS),
    exported(MODULE_CONDITIONS),
    main,
    'index.js',
  ]
}

/** Finds the path of the packed file a request stands for: the file it names, else the first candidate that exists. Called by {@link packedFileOfCdnAddress}. */
async function pathOf(
  files: PackedLibraryFiles,
  request: CdnPackageRequest,
): Promise<string | undefined> {
  if (request.path !== '' && (await files.read(request.path)))
    return request.path
  for (const candidate of candidatesOf(request, await manifestOf(files))) {
    // A field may hold an object, or nothing.
    if (typeof candidate !== 'string' || candidate === '') continue
    const file = posix.normalize(candidate)
    for (const name of [file, `${file}.js`])
      if (await files.read(name)) return name
  }
  return undefined
}

/**
 * Finds the file of the packed library that an address on a CDN stands for, and the address the browser has to load it from.
 *
 * Why it exists: many pages name the package alone (`https://unpkg.com/lib`), an entry of its `exports` (`https://esm.sh/lib/utils`) or a file without its folder (cdnjs), and the CDN answers with a file it chooses. The packed build has to answer with the same choice. A chosen module that imports its neighbours by relative specifier, or reads its own address, works only at its own address in the package; any other file is answered where it was asked for, because a classic script keeps the address the page wrote. Called by {@link CdnImportRedirect} and by {@link followPackedRelativeImports}, so the run and the library seal mean the same file at the same address.
 * @param files - The packed library's files.
 * @param packageName - The library's package name.
 * @param address - The address the page or a packed file asks for.
 * @returns The served file and its address; `undefined` when the address names another package or the packed build holds no such file.
 * @example
 * await packedFileOfCdnAddress(files, 'lib', 'https://esm.sh/lib') // => { url: 'https://esm.sh/lib/dist/lib.mjs', served: { path: 'dist/lib.mjs', … } }
 */
export async function packedFileOfCdnAddress(
  files: PackedLibraryFiles,
  packageName: string,
  address: string,
): Promise<{ url: string; served: ServedPackedFile } | undefined> {
  const request = matchCdnPackageUrl(address, packageName)
  const path = request && (await pathOf(files, request))
  const served = path === undefined ? undefined : await files.read(path)
  if (request === undefined || served === undefined) return undefined
  const ownAddress = encodeURI(`${request.folder}/${served.path}`)
  const text = served.text ?? ''
  const needsOwnAddress =
    served.path !== request.path &&
    (text.includes('import.meta') ||
      listRelativePackedImports(text, ownAddress, packageName).length > 0)
  return { url: needsOwnAddress ? ownAddress : address, served }
}
