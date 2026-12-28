import { setImmediate } from 'node:timers/promises'

import { z } from 'zod'

import {
  NEXT_SERVER_BUILD_DIRECTORY,
  NEXT_SERVER_VENDOR_CHUNK_PREFIX,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
} from '../constants'
import type { BundleSource } from '../repositoryBundle'
import type { RepositoryConfiguration } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { isComponentSourcePath } from './componentScriptLines'
import type {
  NextPagesChunkModules,
  NextPagesDiscoveryCache,
} from './createNextPagesDiscoveryCache'
import { parseNextManifest } from './parseNextManifest'
import { spendOnAcceptedPagesSource } from './readAcceptedPagesSource'
import type { readDevelopmentBundle } from './readDevelopmentBundle'
import { readNextChunkModules } from './readNextChunkModules'
import {
  rootNextPackage,
  type PackageRelativePath,
  type ResolvedNextPackage,
} from './resolveNextPackage'
import {
  isSafeCompiledPagePath,
  type NextPagesRoute,
} from './resolveNextPagesRoute'
import { selectNextModule } from './selectNextModule'
import { singleBundleOf } from './singleBundleOf'
import { sourceExclusion } from './sourceExclusion'
import type { NextPagesDiscoveryStep } from './spendNextPagesDiscovery'

/** The Pages manifest, in the build folder. */
const PAGES_MANIFEST = 'server/pages-manifest.json'

const pagesManifestSchema = z.record(z.string(), z.string())

/** What the discovery of one sealed stop measured, in the shape {@link readDevelopmentBundle} reports it. */
type DevelopmentDiscovery = Awaited<
  ReturnType<typeof readDevelopmentBundle>
>['discovery']

/** What {@link readPagesServerBundle} needs to seal one declared server stop of a Pages route. */
type PagesServerBundleRequest = {
  /** The opened repository's root; the Next package root of a root app. Read only through {@link PagesServerBundleRequest.nextPackage} when that is given. */
  workspace: string
  /** The Next app the run resolved: build files are read below its package root and the stop is matched by its package-relative path. Absent for a root app (the package is then {@link rootNextPackage} of `workspace`). */
  nextPackage?: ResolvedNextPackage
  /** The declared stop's source (repository-relative path), with the hash the configuration accepted. */
  selected: RepositoryConfiguration['source']
  /** The Pages route the entry path resolved to ({@link resolveNextPagesRoute}), e.g. `/` or `/posts/[id]`. */
  route: NextPagesRoute['route']
  signal?: AbortSignal
  /** The run's discovery cache, shared by every stop of the run and by the browser seals. */
  cache: NextPagesDiscoveryCache
}

/** What {@link readPagesServerBundle} found for a stop. */
type PagesServerBundleResult =
  | {
      kind: 'sealed'
      bundle: BundleSource
      /** The webpack layer the module was sealed from: always `pages-dir-node`, the layer Next compiles a Pages page's server code in. */
      layer: 'pages-dir-node'
      discovery: DevelopmentDiscovery
    }
  | {
      kind: 'not-in-server-compile'
      route: NextPagesRoute['route']
      /** The compile and the server chunks searched, as paths in the build folder. */
      chunks: string[]
    }
  | {
      /** The stop's file is no source of a Pages compile: a module under `node_modules`, a lockfile, a component of another framework, a name Codebook never reads. */
      kind: 'not-a-workspace-source'
    }

/**
 * Seals one declared server stop of a Pages route from the page's server compile and the server chunks it requires, before the browser opens, so the Next server's debugger can bind it when the server parses the module.
 *
 * Why it exists: the App Router reader ({@link readDevelopmentBundle}) reads only `app-paths-manifest.json` and the `rsc` and `action-browser` layers, and a Pages page's server code lives elsewhere: `pages-manifest.json` names the page's compile (`server/pages/index.js` in the build folder), whose `(pages-dir-node)` modules are the page and the workspace code it imports. Called by {@link sealPagesServerStop} for each server stop of a Pages run.
 * It verifies the stop's source against the accepted hash (the source keeps its absolute path and SHA-256 whichever package it is in), resolves the route in the build's `server/pages-manifest.json` to the compile, and takes the eval module `webpack-internal:///(pages-dir-node)/./<package-relative path>` from the compile, else from the server chunks the compile's startup call requires (never a `vendor-chunks/` chunk: it holds `node_modules` code, never a tracked workspace source), without executing any of it. The compile and each server chunk are read and decoded once per run through the cache; the Pages manifest and the stop's source are read again for each stop. Every read is charged to the run's discovery budget ({@link spendOnAcceptedPagesSource}). A module the sealed map does not attribute to the exact workspace original is no match, so Next's own code and a `node_modules` module are never sealed.
 * @param request - The repository, the Next package, the stop's source (repository-relative), the route and the run's cache.
 * @returns
 * - `sealed` with the module, the layer `pages-dir-node` and what its discovery measured
 * - `not-in-server-compile` when neither the compile nor a chunk it requires holds the module (code loaded later, or code the page's server never runs), or the route has no compile
 * - `not-a-workspace-source` when the stop's file can never be a tracked workspace source (checked before any file is read)
 * @throws When the source differs from the accepted article, the Pages manifest is unreadable, a file escapes the build or changed while it was read, two files carry different modules of the source, or the run's discovery budget is spent.
 * @example
 * await readPagesServerBundle({ workspace: '/repo', selected, route: '/', cache })
 * // => { kind: 'sealed', layer: 'pages-dir-node', bundle: { scriptUrl: 'webpack-internal:///(pages-dir-node)/./src/pages/index.tsx', … }, discovery: { … } }
 */
export async function readPagesServerBundle(
  request: PagesServerBundleRequest,
): Promise<PagesServerBundleResult> {
  const { selected, route } = request
  const nextPackage = request.nextPackage ?? rootNextPackage(request.workspace)
  // A file under node_modules or with a name Codebook never reads is no tracked workspace source, and Next compiles no Svelte, Vue or Astro component: nothing is read for it.
  if (
    sourceExclusion(selected.path) !== undefined ||
    isComponentSourcePath(selected.path)
  )
    return { kind: 'not-a-workspace-source' }
  // A file outside the package (a `../` module of Next) is no module of this package's compile: it never seals one.
  if (nextPackage.toPackageRelative(selected.path) === undefined)
    return { kind: 'not-a-workspace-source' }
  return spendOnAcceptedPagesSource(
    request,
    async ({ step, original, measure }) => {
      const { manifestHash, compilePath } = await compileOfRoute(step, route)
      // A route the Pages manifest does not list has no compile to search.
      const found = compilePath
        ? await searchServerBuild(step, request, compilePath, original)
        : { searched: [] }
      if (!found.bundle)
        return { kind: 'not-in-server-compile', route, chunks: found.searched }
      return {
        kind: 'sealed',
        bundle: found.bundle,
        layer: 'pages-dir-node',
        discovery: {
          ...measure(),
          candidates: found.searched,
          manifestHash,
        },
      }
    },
  )
}

/**
 * Resolves a route in the Pages manifest to the path of its server compile; called by {@link readPagesServerBundle}.
 * @param step - The discovery step, which charges the manifest read to the run's budget.
 * @param route - The Pages manifest key, e.g. `/posts/[id]`.
 * @returns The manifest's hash and the compile's path in the build folder (`server/pages/index.js`), absent when the manifest does not list the route or lists an unsafe path.
 * @throws When the manifest is unreadable, not JSON or not a record of strings.
 * @example
 * await compileOfRoute(step, '/') // => { manifestHash: '9f2c…', compilePath: 'server/pages/index.js' }
 */
export async function compileOfRoute(
  step: NextPagesDiscoveryStep,
  route: NextPagesRoute['route'],
): Promise<{ manifestHash: string; compilePath?: string }> {
  const file = `${step.buildFolder}/${PAGES_MANIFEST}`
  const manifest = await step.readBuildText(
    file,
    REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  )
  const compiledPath = parseNextManifest(file, manifest, pagesManifestSchema)[
    route
  ]
  return {
    manifestHash: sha256(manifest),
    ...(compiledPath !== undefined && isSafeCompiledPagePath(compiledPath)
      ? { compilePath: `${NEXT_SERVER_BUILD_DIRECTORY}/${compiledPath}` }
      : {}),
  }
}

/**
 * Finds the stop's module in the page's server compile, then in the server chunks the compile requires; called by {@link readPagesServerBundle}.
 * The compile is searched first and the chunks are read only when it does not hold the module, so a stop in the page itself costs no chunk read.
 * @param step - The discovery step.
 * @param request - The stop's request (cache, selected source).
 * @param compilePath - The compile's path in the build folder, e.g. `server/pages/index.js`.
 * @param original - The source's absolute path, its verified text and its package-relative path.
 * @returns The sealed module (`undefined` when none of the files carries it) and the path of every file searched, in order.
 * @throws `Ambiguous application source chunk` for differing copies; a read, budget or decoding failure.
 * @example
 * await searchServerBuild(step, request, 'server/pages/index.js', { sourcePath, source })
 * // => { bundle: BundleSource, searched: ['server/pages/index.js'] }
 */
async function searchServerBuild(
  step: NextPagesDiscoveryStep,
  request: PagesServerBundleRequest,
  compilePath: string,
  original: Pick<BundleSource, 'sourcePath' | 'source'> & {
    packageRelative: PackageRelativePath
  },
): Promise<{ bundle?: BundleSource; searched: string[] }> {
  // Next names the module by its package-relative path, never by the repository-relative one.
  const modulePath = `./${original.packageRelative}`
  const searched = [compilePath]
  const compile = await readNextChunkModules(step, request.cache, compilePath)
  if (!compile) return { searched }
  const inCompile = moduleOf(step, compile, original, modulePath)
  if (inCompile) return { bundle: inCompile, searched }
  const bundles: BundleSource[] = []
  for (const id of compile.requiredChunks) {
    // A vendor chunk holds node_modules code only; reading the framework-sized chunks would spend the run's budget for nothing.
    if (id.startsWith(NEXT_SERVER_VENDOR_CHUNK_PREFIX)) continue
    const chunkPath = `${NEXT_SERVER_BUILD_DIRECTORY}/${id}.js`
    searched.push(chunkPath)
    // A listed chunk with no file establishes nothing about the module.
    const chunk = await readNextChunkModules(step, request.cache, chunkPath)
    const bundle = chunk && moduleOf(step, chunk, original, modulePath)
    if (bundle) bundles.push(bundle)
    // Yield between bounded chunks so state/stop remain responsive during preparation.
    await setImmediate(undefined, { signal: request.signal })
  }
  return { bundle: singleBundleOf(bundles), searched }
}

/**
 * Takes the stop's Pages module out of one decoded file; called by {@link searchServerBuild}.
 * @param step - The discovery step, whose deadline bounds the search.
 * @param chunk - The decoded compile or server chunk.
 * @param original - The source's absolute path and its verified text.
 * @param modulePath - The module as Next names it, e.g. `./src/pages/index.tsx`.
 * @returns The sealed module, or `undefined` when the file does not carry it.
 * @throws When two modules carry the address, a module's identity or map is malformed, or the deadline passes.
 * @example
 * moduleOf(step, compile, { sourcePath, source }, './src/pages/index.tsx') // => BundleSource
 */
function moduleOf(
  step: NextPagesDiscoveryStep,
  chunk: NextPagesChunkModules,
  original: Pick<BundleSource, 'sourcePath' | 'source'>,
  modulePath: string,
): BundleSource | undefined {
  return selectNextModule(
    chunk.moduleTexts,
    { ...original, chunkPath: chunk.chunkPath, chunkHash: chunk.chunkHash },
    { layer: 'pages-dir-node', modulePath },
    step.deadline,
  )
}
