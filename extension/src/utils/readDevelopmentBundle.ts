import { realpath } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { setImmediate } from 'node:timers/promises'

import { z } from 'zod'

import {
  REPOSITORY_CHUNK_LIMIT_BYTES,
  REPOSITORY_DISCOVERY_LIMIT_BYTES,
  REPOSITORY_DISCOVERY_TIMEOUT_MS,
  REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
  REPOSITORY_SOURCE_LIMIT_BYTES,
  NAME_THE_PAGE_RULE,
} from '../constants'
import type { BundleSource } from '../repositoryBundle'
import type { RepositoryConfiguration } from '../repositoryConfigSchemas'
import { repositoryEntryPathSchema } from '../repositoryConfigSchemas'
import { sha256 } from '../runtimeSupport/utils/sha256'

import { BuildFileTooLargeError } from './buildFileTooLargeError'
import { clientComponentRefusal } from './clientComponentRefusal'
import { createBundleVerifier } from './createBundleVerifier'
import { DiscoveryBudgetError } from './discoveryBudgetError'
import {
  evaluatedModuleTexts,
  extractDevelopmentModule,
  selectEvaluatedModule,
} from './extractDevelopmentModule'
import { findNextClientReferenceStub } from './findNextClientReferenceStub'
import { readAppClientChunks } from './readAppClientChunks'
import { readRepositoryBuildText } from './readRepositoryBuildText'
import { servedNextPageOf } from './resolveNextClientManifest'
import { rootNextPackage, type ResolvedNextPackage } from './resolveNextPackage'
import { serverChunkOfRoute } from './serverChunkOfRoute'
import { singleBundleOf } from './singleBundleOf'

/** Which webpack layer a server stop was sealed from: `action-browser` or `rsc` in the entry route's App Router server chunk ({@link readDevelopmentBundle}), `pages-dir-node` in a Pages page's server compile or the server chunks it loads ({@link readPagesServerBundle}). */
export type DevelopmentServerLayer =
  'action-browser' | 'rsc' | 'pages-dir-node' | 'api-node'

/**
 * Seals selected-route source for runtime preparation; a server stop uses its `(action-browser)` module, else the `(rsc)` module of the same route chunk, and reports which layer it sealed (a client component's reference stub is refused), rather than an SSR reference.
 *
 * Build files are read in the package's development build folder ({@link ResolvedNextPackage.buildFolder}) and the module is found by the stop's package-relative path; the sealed source keeps its absolute path and the accepted SHA-256, so the recorded identity does not depend on `packageRoot`.
 * @param workspace - The opened repository's root (the Next package root of a root app).
 * @param selected - The stop's source (repository-relative path) and accepted hash.
 * @param signal - Ends the read with the run.
 * @param entryPath - The configured entry path.
 * @param execution - `server-action` for a server stop, else a browser stop.
 * @param nextPackage - The Next app the run resolved; absent for a root app ({@link rootNextPackage} of `workspace`).
 * @returns The sealed module, its layer for a server stop and what the discovery measured.
 * @throws When the stop lies outside the package, the source differs from the accepted article, a build file is unreadable or absent, or the module is not in the selected route's code.
 * @example await readDevelopmentBundle(workspace, selected, signal, '/login', 'server-action', run.resolvedNextPackage)
 */
export async function readDevelopmentBundle(
  workspace: string,
  selected: RepositoryConfiguration['source'],
  signal?: AbortSignal,
  entryPath = '/',
  execution: 'browser' | 'server-action' = 'browser',
  nextPackage: ResolvedNextPackage = rootNextPackage(workspace),
) {
  repositoryEntryPathSchema.parse(entryPath)
  // Next names a module by its package-relative path; a stop outside the package is no module of this package's build.
  const packageRelative = nextPackage.toPackageRelative(selected.path)
  if (packageRelative === undefined)
    throw new Error('Selected source is outside the Next package')
  const started = performance.now(),
    deadline = started + REPOSITORY_DISCOVERY_TIMEOUT_MS,
    root = await realpath(nextPackage.packageRoot),
    buildRoot = resolve(root, nextPackage.buildFolder)
  let readBytes = 0
  const read = async (path: string, limit: number) => {
    signal?.throwIfAborted()
    if (
      performance.now() >= deadline ||
      readBytes >= REPOSITORY_DISCOVERY_LIMIT_BYTES
    )
      throw new DiscoveryBudgetError()
    const timeout = AbortSignal.timeout(
      Math.max(1, Math.ceil(deadline - performance.now())),
    )
    const text = await readRepositoryBuildText(
      root,
      path,
      Math.min(limit, REPOSITORY_DISCOVERY_LIMIT_BYTES - readBytes),
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    ).catch((error: unknown) => {
      // The file alone is not too large: the page's files together are.
      throw error instanceof BuildFileTooLargeError && error.sizeBytes! <= limit
        ? new DiscoveryBudgetError()
        : error
    })
    readBytes += Buffer.byteLength(text)
    return text
  }
  const sourcePath = join(root, packageRelative),
    source = await read(sourcePath, REPOSITORY_SOURCE_LIMIT_BYTES)
  if (sha256(source) !== selected.hash)
    throw new Error('Selected source differs from the accepted article')
  // The page of `/` is looked up like every other one: it may stand in a route group or below a locale.
  const routeManifest = await read(
      join(buildRoot, 'server/app-paths-manifest.json'),
      REPOSITORY_JAVASCRIPT_LIMIT_BYTES,
    ),
    routes = z.record(z.string(), z.string()).parse(JSON.parse(routeManifest)),
    route = servedNextPageOf(routes, entryPath)
  // A cold action may not be loaded yet; seal its compiled bytes without importing or executing them.
  if (execution === 'server-action') {
    const candidate = serverChunkOfRoute(routes, route.key),
      chunkPath = resolve(buildRoot, candidate)
    const chunk = await read(chunkPath, REPOSITORY_CHUNK_LIMIT_BYTES)
    const actionScriptUrl = `webpack-internal:///(action-browser)/./${packageRelative}`,
      rscScriptUrl = `webpack-internal:///(rsc)/./${packageRelative}`
    // Decode the file's modules once; both server layers are searched in the same ones.
    const moduleTexts = [
        ...evaluatedModuleTexts(chunk, deadline, [
          actionScriptUrl,
          rscScriptUrl,
        ]),
      ],
      identity = {
        sourcePath,
        source,
        chunkPath,
        chunkHash: sha256(chunk),
      }
    // The executable action layer first, as before; the `(rsc)` module of the same chunk only when that layer lacks the file.
    let layer: DevelopmentServerLayer = 'action-browser'
    let bundle = selectEvaluatedModule(
      moduleTexts,
      identity,
      actionScriptUrl,
      deadline,
    )
    if (!bundle) {
      // A client component's `(rsc)` module is a reference stub: its code runs only in the browser.
      if (findNextClientReferenceStub(moduleTexts, chunk, rscScriptUrl))
        throw clientComponentRefusal(selected)
      layer = 'rsc'
      bundle = selectEvaluatedModule(
        moduleTexts,
        identity,
        rscScriptUrl,
        deadline,
      )
    }
    if (!bundle)
      throw new Error(
        `The server code of the entry page does not hold ${selected.path}. A server stop stands in the entry page's own server code (its server components, its server actions and what they call) or in the file of a route handler itself. A file that only a route handler calls takes none. ${NAME_THE_PAGE_RULE} Otherwise move the stop, or explain that file from its source and say that it was not observed.`,
      )
    createBundleVerifier(bundle)
    if (performance.now() >= deadline) throw new DiscoveryBudgetError()
    signal?.throwIfAborted()
    return {
      bundle,
      layer,
      discovery: {
        readBytes,
        durationMs: performance.now() - started,
        candidates: [candidate],
        manifestHash: sha256(routeManifest),
      },
    }
  }
  const { candidates, manifestHash } = await readAppClientChunks(
    (path, limit) => read(join(buildRoot, path), limit),
    route,
  )
  const bundles: BundleSource[] = [],
    scriptUrl = `webpack-internal:///(app-pages-browser)/./${packageRelative}`
  for (const candidate of candidates) {
    const chunkPath = resolve(buildRoot, candidate)
    if (!chunkPath.startsWith(`${buildRoot}${sep}`))
      throw new Error('Declared chunk escapes the selected build')
    const chunk = await read(chunkPath, REPOSITORY_CHUNK_LIMIT_BYTES),
      bundle = extractDevelopmentModule(
        chunk,
        sourcePath,
        source,
        chunkPath,
        scriptUrl,
        deadline,
      )
    if (bundle) bundles.push(bundle)
    // Yield between bounded chunks so state/stop remain responsive during preparation.
    await setImmediate(undefined, { signal })
  }
  if (performance.now() >= deadline) throw new DiscoveryBudgetError()
  signal?.throwIfAborted()
  // An unchanged tracked file may still belong to a route outside the launched page: the stop is armed before input, in the code the launched page loads, so the refusal names that page and where a stop can go (Cycle 0052 task 7b).
  const bundle = singleBundleOf(bundles)
  if (!bundle)
    throw new Error(
      `Selected source ${selected.path} is not in the client code that the launched page (entryPath "${entryPath}") loads, where a stop without page has to stand. ${NAME_THE_PAGE_RULE} Otherwise start the run at the page whose component holds the stop (set entryPath to it), or choose a stop in the launched page's own components`,
    )
  return {
    bundle,
    discovery: {
      readBytes,
      durationMs: performance.now() - started,
      candidates,
      manifestHash,
    },
  }
}
