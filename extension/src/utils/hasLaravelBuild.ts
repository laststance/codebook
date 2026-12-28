import { basename, dirname, join } from 'node:path'

import { z } from 'zod'

import {
  LARAVEL_BUILD_MANIFEST_LIMIT_BYTES,
  LARAVEL_SEARCH_ENTRY_LIMIT,
} from '../constants'

import { filesBelow } from './filesBelow'
import { isFile } from './isFile'
import { readTextUpTo } from './readTextUpTo'

/** Vite's own folder for the manifest, below that of the build. */
const VITE_FOLDER = '.vite'
/** Where the manifest stands in a build of which only the folder is known: laravel-vite-plugin's own place, then that of Vite itself. */
const MANIFEST_PLACES = ['manifest.json', `${VITE_FOLDER}/manifest.json`]
/** The folder a build has below the web root unless the project names another one. */
const USUAL_BUILD = 'build'

/** What `vite build` writes: for each source its output file, and the styles and pictures that go with it. The list of a web app's icons, or any other data, does not read so. */
const buildManifestSchema = z.record(
  z.string(),
  z.object({
    file: z.string(),
    css: z.array(z.string()).default([]),
    assets: z.array(z.string()).default([]),
  }),
)

/** Lists the files that a build manifest names; none for a file that is no such manifest. */
function outputsIn(text: string): string[] {
  try {
    const manifest = buildManifestSchema.parse(JSON.parse(text))
    const files = Object.values(manifest).flatMap(({ file, css, assets }) => [
      file,
      ...css,
      ...assets,
    ])
    return [...new Set(files)]
  } catch {
    return []
  }
}

/** Tells whether a file is the manifest of a build that is there as a whole. @throws The signal's reason once it is aborted. */
async function isManifestOfBuild(
  path: string,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  signal?.throwIfAborted()
  const outputs = outputsIn(
    (await readTextUpTo(path, LARAVEL_BUILD_MANIFEST_LIMIT_BYTES)) ?? '',
  )
  const folder = dirname(path)
  const build = basename(folder) === VITE_FOLDER ? dirname(folder) : folder
  for (const file of outputs) {
    signal?.throwIfAborted()
    if (!(await isFile(join(build, file)))) return false
  }
  signal?.throwIfAborted()
  return outputs.length > 0
}

/** Lists where the manifest of a build stands. @example manifestsIn('build') // => ['build/manifest.json', 'build/.vite/manifest.json'] */
const manifestsIn = (build: string): string[] =>
  MANIFEST_PLACES.map((place) => `${build}/${place}`)

/** Lists where a manifest can be for one entry of the web root: a JSON file itself, and a link that can lead to a build. */
function placesFor({
  path,
  isLink,
}: {
  path: string
  isLink: boolean
}): string[] {
  if (path.endsWith('.json')) return [path]
  return isLink ? manifestsIn(path) : []
}

/**
 * Tells whether the project's scripts are built, so that its pages work without a dev server.
 *
 * Why it looks at every manifest below `public/`: the project can name another folder than `build` (`buildDirectory`), also one that lies deeper, and another name for the manifest (`build.manifest`). Vite writes a manifest only for pages that a server makes, so another one is hardly there; what packages published into `public/vendor` is theirs.
 * Called by {@link chooseLaravelScripts} and by {@link readLaravelApplication}.
 * @param folder - The application's folder.
 * @param signal - Ends the search with its reason.
 * @param entryLimit - How many files and folders are looked at; {@link LARAVEL_SEARCH_ENTRY_LIMIT} unless a test names its own.
 * @returns `true` when a manifest of `vite build` stands below `public/` and every file it names is there. The usual place is looked at first, so that a web root full of uploads hides no build there; one in a folder of another name counts as missing when it is not among the entries that are looked at.
 * @example await hasLaravelBuild('/repo') // => true after `npm run build`
 */
export async function hasLaravelBuild(
  folder: string,
  signal?: AbortSignal,
  entryLimit = LARAVEL_SEARCH_ENTRY_LIMIT,
): Promise<boolean> {
  const webRoot = join(folder, 'public')
  const isOfPackages = (path: string): boolean => path === 'vendor'
  const holdsBuild = async (places: readonly string[]): Promise<boolean> => {
    for (const place of places)
      if (await isManifestOfBuild(join(webRoot, place), signal)) return true
    return false
  }
  if (await holdsBuild(manifestsIn(USUAL_BUILD))) return true
  let entries = 0
  for await (const entry of filesBelow(webRoot, isOfPackages, signal)) {
    entries += 1
    if (entries > entryLimit) return false
    if (await holdsBuild(placesFor(entry))) return true
  }
  return false
}
