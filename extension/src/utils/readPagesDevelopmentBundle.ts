import { setImmediate } from 'node:timers/promises'

import { z } from 'zod'

import {
  REPOSITORY_DISCOVERY_CANDIDATE_LIMIT,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
} from '../constants'
import type { BundleSource } from '../repositoryBundle'
import type { RepositoryConfiguration } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import type {
  NextPagesChunkModules,
  NextPagesDiscoveryCache,
} from './createNextPagesDiscoveryCache'
import { parseNextManifest } from './parseNextManifest'
import { spendOnAcceptedPagesSource } from './readAcceptedPagesSource'
import type { readDevelopmentBundle } from './readDevelopmentBundle'
import { readNextChunkModules } from './readNextChunkModules'
import { redactNextEntryPath } from './redactNextEntryPath'
import {
  type PackageRelativePath,
  type ResolvedNextPackage,
} from './resolveNextPackage'
import type { NextPagesRoute } from './resolveNextPagesRoute'
import { selectNextModule } from './selectNextModule'
import { singleBundleOf } from './singleBundleOf'
import type {
  NextPagesChunkFetcher,
  NextPagesDiscoveryStep,
} from './spendNextPagesDiscovery'

/** The build manifest, in the build folder. */
const BUILD_MANIFEST = 'build-manifest.json'
/** Where Next's per-page entry chunks live; `webpack.js` and `main.js` hold no application module. */
const PAGES_CHUNK_PREFIX = 'static/chunks/pages/'

const buildManifestSchema = z.object({
  pages: z.record(z.string(), z.array(z.string())),
})

/** What the discovery of one sealed stop measured, in the shape {@link readDevelopmentBundle} reports it. */
type DevelopmentDiscovery = Awaited<
  ReturnType<typeof readDevelopmentBundle>
>['discovery']

/** What {@link readPagesDevelopmentBundle} needs to seal one declared browser stop of a Pages route. */
type PagesDevelopmentBundleRequest = {
  /** The opened repository's root; the Next package root of a root app. Read only through {@link PagesDevelopmentBundleRequest.nextPackage} when that is given. */
  workspace: string
  /** The Next app the run resolved: build files are read below its package root and the stop is matched by its package-relative path. Absent for a root app (the package is then the root app of `workspace`, as {@link spendOnAcceptedPagesSource} resolves it). */
  nextPackage?: ResolvedNextPackage
  /** The declared stop's source (repository-relative path), with the hash the configuration accepted. */
  selected: RepositoryConfiguration['source']
  /** The Pages route the entry path resolved to ({@link resolveNextPagesRoute}), e.g. `/` or `/posts/[id]`. */
  route: NextPagesRoute['route']
  signal?: AbortSignal
  /** The run's discovery cache, shared by every stop of the run. */
  cache: NextPagesDiscoveryCache
  /** Fetches a listed chunk from the owned server when no file of it exists in the build folder. */
  fetchChunk?: NextPagesChunkFetcher
}

/** What {@link readPagesDevelopmentBundle} found for a stop. */
type PagesDevelopmentBundleResult =
  | { kind: 'sealed'; bundle: BundleSource; discovery: DevelopmentDiscovery }
  | {
      kind: 'not-in-initial-chunks'
      route: NextPagesRoute['route']
      /** The page and `_app` chunks searched, as the build manifest lists them. */
      chunks: string[]
    }

/**
 * Seals one declared browser stop of a Pages route from the chunks the page loads first, before the browser opens, so the debugger can bind it when the page's scripts are parsed.
 * Called by the Next run for each declared stop once {@link readNextRouteManifests} resolved the entry path as a Pages route. It verifies the stop's source against the accepted hash (the source keeps its absolute path and SHA-256 whichever package it is in), reads the route's and `_app`'s entry chunks under `static/chunks/pages/` from `.next/dev/build-manifest.json` (never `webpack.js`, `main.js` or a `*.hot-update.js`), and takes the eval module `webpack-internal:///(pages-dir-browser)/./<package-relative path>` below the package root without executing it. Chunks are read once per run through the cache, within the run's discovery budget.
 * @param request - The repository, the Next package, the stop's source (repository-relative), the route, the run's cache and the served-chunk fallback.
 * @returns
 * - `sealed` with the module and what its discovery measured, as {@link readDevelopmentBundle} returns them
 * - `not-in-initial-chunks` when no page or `_app` entry chunk holds the module (a lazily loaded module, or code the browser never runs)
 * @throws When the source differs from the accepted article, the build manifest is unreadable, a listed chunk escapes the build or is absent without a fallback, two chunks hold different modules of the source, or the run's discovery budget is spent.
 * @example
 * await readPagesDevelopmentBundle({ workspace: '/repo', selected, route: '/', cache })
 * // => { kind: 'sealed', bundle: { scriptUrl: 'webpack-internal:///(pages-dir-browser)/./src/pages/index.tsx', … }, discovery: { … } }
 */
export async function readPagesDevelopmentBundle(
  request: PagesDevelopmentBundleRequest,
): Promise<PagesDevelopmentBundleResult> {
  const { route } = request
  // Throws for a stop outside the package: its module is never one of this package's chunks.
  return spendOnAcceptedPagesSource(
    request,
    async ({ step, original, measure }) => {
      const { candidates, manifestHash } = await readInitialPageChunks(
        step,
        route,
      )
      const bundle = await sealFromChunks(step, request, candidates, original)
      if (!bundle)
        return { kind: 'not-in-initial-chunks', route, chunks: candidates }
      return {
        kind: 'sealed',
        bundle,
        discovery: {
          ...measure(),
          candidates,
          manifestHash,
        },
      }
    },
  )
}

/**
 * Reads one listed entry chunk and decodes its eval modules, from its file or else from the owned server.
 * Called by {@link sealFromChunks} for an app's own stop and by {@link sealLibraryStop} for a browser library stop.
 * @param step - The discovery step.
 * @param cache - The run's discovery cache.
 * @param chunkPath - The chunk's path in the build folder, as the build manifest lists it.
 * @param fetchChunk - Fetches the chunk from the owned server when no file of it exists.
 * @returns The decoded chunk.
 * @throws `Declared chunk … is absent from the selected build` without a file and without a fetcher (the name is cleaned by {@link redactNextEntryPath}); read, budget and decoding failures.
 * @example (await readEntryChunk(step, cache, 'static/chunks/pages/index.js')).moduleTexts.length // => 8
 */
export async function readEntryChunk(
  step: NextPagesDiscoveryStep,
  cache: NextPagesDiscoveryCache,
  chunkPath: string,
  fetchChunk?: NextPagesChunkFetcher,
): Promise<NextPagesChunkModules> {
  const chunk = await readNextChunkModules(step, cache, chunkPath, fetchChunk)
  if (!chunk)
    throw new Error(
      `Declared chunk ${redactNextEntryPath(chunkPath)} is absent from the selected build`,
    )
  return chunk
}

/**
 * Reads the build manifest and lists the entry chunks the page of a route loads first.
 * Called by {@link readPagesDevelopmentBundle} for an app's own stop and by {@link sealLibraryStop} for a browser library stop, so both search the same chunks.
 * @param step - The discovery step, which charges the manifest read to the run's budget.
 * @param route - The Pages route.
 * @returns The distinct entry chunks and the manifest's hash.
 * @throws When the manifest is unreadable or malformed, or the chunks exceed the candidate limit.
 * @example await readInitialPageChunks(step, '/') // => { candidates: ['static/chunks/pages/index.js', 'static/chunks/pages/_app.js'], manifestHash: '9f2c…' }
 */
export async function readInitialPageChunks(
  step: NextPagesDiscoveryStep,
  route: NextPagesRoute['route'],
): Promise<{ candidates: string[]; manifestHash: string }> {
  const file = `${step.buildFolder}/${BUILD_MANIFEST}`
  const manifest = await step.readBuildText(
    file,
    REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  )
  return {
    candidates: initialPageChunksOf(
      parseNextManifest(file, manifest, buildManifestSchema).pages,
      route,
    ),
    manifestHash: sha256(manifest),
  }
}

/**
 * Lists the entry chunks the page of a route loads first, from the build manifest: the route's and `_app`'s chunks under `static/chunks/pages/`, without hot updates; called by {@link readPagesDevelopmentBundle}.
 * @param pages - The build manifest's `pages`: route keys to the chunks each loads.
 * @param route - The Pages route.
 * @returns The distinct candidates in manifest order, the route's before `_app`'s.
 * @throws When the candidates exceed {@link REPOSITORY_DISCOVERY_CANDIDATE_LIMIT}.
 * @example
 * initialPageChunksOf({ '/': ['static/chunks/webpack.js', 'static/chunks/pages/index.js'], '/_app': ['static/chunks/pages/_app.js'] }, '/')
 * // => ['static/chunks/pages/index.js', 'static/chunks/pages/_app.js']
 */
function initialPageChunksOf(
  pages: Readonly<Record<string, readonly string[]>>,
  route: string,
): string[] {
  const candidates = new Set<string>()
  for (const chunk of [...(pages[route] ?? []), ...(pages['/_app'] ?? [])])
    // Only per-page entry chunks hold application modules; a hot update is never sealed.
    if (
      chunk.startsWith(PAGES_CHUNK_PREFIX) &&
      chunk.endsWith('.js') &&
      !chunk.endsWith('.hot-update.js')
    )
      candidates.add(chunk)
  if (candidates.size > REPOSITORY_DISCOVERY_CANDIDATE_LIMIT)
    throw new Error('Application chunk count exceeds contract')
  return [...candidates]
}

/**
 * Finds the stop's module in the candidate chunks; called by {@link readPagesDevelopmentBundle}.
 * A module that two chunks both carry with identical bytes is one module (the page and `_app` may share an import); different bytes are ambiguous.
 * @param step - The discovery step.
 * @param request - The stop's request (cache, source path, fallback).
 * @param candidates - The entry chunks to search.
 * @param original - The source's absolute path, its verified text and its package-relative path.
 * @returns The sealed module of the first chunk that carries it, or `undefined` when none does.
 * @throws `Declared chunk … is absent from the selected build` without a fallback (the name is cleaned by {@link redactNextEntryPath}: no control character, length capped); `Ambiguous application source chunk` for differing copies.
 * @example
 * await sealFromChunks(step, request, ['static/chunks/pages/index.js'], { sourcePath, source }) // => BundleSource
 */
async function sealFromChunks(
  step: NextPagesDiscoveryStep,
  request: PagesDevelopmentBundleRequest,
  candidates: readonly string[],
  original: Pick<BundleSource, 'sourcePath' | 'source'> & {
    packageRelative: PackageRelativePath
  },
): Promise<BundleSource | undefined> {
  // Next names the module by its package-relative path, never by the repository-relative one.
  const module = {
    layer: 'pages-dir-browser',
    modulePath: `./${original.packageRelative}`,
  }
  const bundles: BundleSource[] = []
  for (const candidate of candidates) {
    const chunk = await readEntryChunk(
      step,
      request.cache,
      candidate,
      request.fetchChunk,
    )
    const bundle = selectNextModule(
      chunk.moduleTexts,
      { ...original, chunkPath: chunk.chunkPath, chunkHash: chunk.chunkHash },
      module,
      step.deadline,
    )
    if (bundle) bundles.push(bundle)
    // Yield between bounded chunks so state/stop remain responsive during preparation.
    await setImmediate(undefined, { signal: request.signal })
  }
  return singleBundleOf(bundles)
}
