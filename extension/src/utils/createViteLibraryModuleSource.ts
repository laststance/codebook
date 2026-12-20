import {
  HTTP_REDIRECT_STATUS_END,
  HTTP_REDIRECT_STATUS_MIN,
  VITE_ENTRY_PAGE_LIMIT_BYTES,
  VITE_LIBRARY_WALK_CODE_LIMIT_BYTES,
  VITE_LIBRARY_WALK_ENTRY_LIMIT_COUNT,
  VITE_MODULE_FETCH_TIMEOUT_MS,
} from '../constants'
import { viteRefusal } from '../viteRefusals'

import { extractModuleScriptSources } from './extractModuleScriptSources'
import { isHtmlContentType } from './isHtmlContentType'
import { ownedModuleUrl } from './ownedModuleUrl'
import { readCappedBody } from './readCappedBody'
import { fetchServedModule } from './readViteServedModule'
import { redactSecretText } from './redactSecretText'
import type { ViteLibraryModuleSource } from './selectViteLibraryCandidate'
import { formatReportedContentType } from './verifyCustomHtmlEntry'
import type { ViteLibraryModules } from './viteLibraryModules'

/** Thrown by a library module read when the modules fetched for one generation pass the byte bound; the seal words it as `library-build-unmapped` with cause `bound`. */
export class ViteLibraryFetchBound extends Error {}

/** What {@link createViteLibraryModuleSource} needs. */
type ViteLibraryModuleSourceRequest = Readonly<{
  /** The origin the ready Vite server reported; everything is fetched from it only. */
  ownedOrigin: string
  /** The configuration's entry path (`/` when absent). */
  entryPath: string
  /** The library folder's real path, handed to the launcher's walk. */
  libraryRealFolder: string
  /** Asks the owned launcher to walk Vite's client graph from the entries ({@link requestViteLibraryModules} through the adapter). */
  requestWalk: (
    entries: string[],
    libraryFolder: string,
  ) => Promise<ViteLibraryModules>
  /** Masks run-learned `.env` and secret values before echoing a non-HTML `Content-Type` header in a refusal. */
  mask?: (text: string) => string
  signal: AbortSignal
}>

/**
 * Fetches the served entry page from the owned origin: no redirect, a body capped at {@link VITE_ENTRY_PAGE_LIMIT_BYTES}.
 * @param url - The entry page's absolute address on the owned origin.
 * @param signal - The run's cancellation.
 * @returns The page's HTML.
 * @throws `VITE_SEAL_FAILED` when the page cannot be read.
 * @example
 * await fetchEntryPage('http://127.0.0.1:4321/', signal) // => '<html>…<script type="module" src="/src/main.tsx"></script>…'
 */
async function fetchEntryPage(
  url: string,
  signal: AbortSignal,
  mask: (text: string) => string,
): Promise<string> {
  const refuse = (problem: string): never => {
    throw viteRefusal(
      'VITE_SEAL_FAILED',
      `The entry page ${url} cannot be read to list the library's modules: ${problem}. Check the entry path, then start again.`,
    )
  }
  const response = await fetch(url, {
    redirect: 'manual',
    headers: { accept: 'text/html' },
    signal: AbortSignal.any([
      signal,
      AbortSignal.timeout(VITE_MODULE_FETCH_TIMEOUT_MS),
    ]),
  }).catch((error: unknown) => {
    signal.throwIfAborted()
    return refuse(
      `the server did not answer (${error instanceof Error ? error.name : 'error'})`,
    )
  })
  if (
    response.status >= HTTP_REDIRECT_STATUS_MIN &&
    response.status < HTTP_REDIRECT_STATUS_END
  ) {
    await response.body?.cancel().catch(() => undefined)
    return refuse(`it redirects (status ${response.status})`)
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined)
    return refuse(`it answered status ${response.status}`)
  }
  const contentType = response.headers.get('content-type')
  if (!isHtmlContentType(contentType)) {
    await response.body?.cancel().catch(() => undefined)
    return refuse(
      `content-type was ${formatReportedContentType(contentType, mask)}, not text/html`,
    )
  }
  const html = await readCappedBody(
    response,
    VITE_ENTRY_PAGE_LIMIT_BYTES,
  ).catch((error: unknown) => {
    signal.throwIfAborted()
    if (
      error instanceof TypeError &&
      'code' in error &&
      (error as { code?: unknown }).code === 'ERR_ENCODING_INVALID_ENCODED_DATA'
    )
      return refuse('it is not valid UTF-8')
    return refuse(
      `the server stopped answering while sending the entry page (${error instanceof Error ? error.name : 'error'})`,
    )
  })
  return html ?? refuse(`it exceeds ${VITE_ENTRY_PAGE_LIMIT_BYTES} bytes`)
}

/**
 * Builds the source of one library's served modules for one page generation: the launcher's walk from the entry page's module scripts, and the served text of each listed module, each fetched once.
 *
 * Why it exists: all library stops of one page generation share one walk per library folder (decision D13), and a module is fetched once however many stops read it. Called by {@link ConfiguredBrowserRun} when it seals a library stop, with a fresh source for each page generation.
 * @param request - The owned origin, the entry path, the library's real folder, the walk and the run's signal.
 * @returns The source; its `list` fetches the entry page and walks on first use, its `read` fetches a listed module on first use.
 * @example
 * const source = createViteLibraryModuleSource({ ownedOrigin, entryPath: '/', libraryRealFolder, requestWalk, signal })
 * (await source.list()).modules // => ['/@fs/repo/packages/core/build/modern/a.js']
 */
export function createViteLibraryModuleSource(
  request: ViteLibraryModuleSourceRequest,
): ViteLibraryModuleSource {
  let walk: Promise<ViteLibraryModules> | undefined
  const texts = new Map<string, Promise<string>>()
  let fetchedBytes = 0
  const mask = request.mask ?? redactSecretText
  const list = async (): Promise<ViteLibraryModules> => {
    const entryUrl = `${request.ownedOrigin}${request.entryPath}`
    const html = await fetchEntryPage(entryUrl, request.signal, mask)
    const entries = extractModuleScriptSources(html, entryUrl)
    // The launcher refuses a longer command and the walk would only time out, so the bound is answered here.
    if (entries.length > VITE_LIBRARY_WALK_ENTRY_LIMIT_COUNT)
      throw new ViteLibraryFetchBound()
    return request.requestWalk(entries, request.libraryRealFolder)
  }
  const fetchText = async (modulePath: string): Promise<string> => {
    const url = ownedModuleUrl(request.ownedOrigin, modulePath)
    // A path that does not stay on the owned origin is never fetched.
    if (url === undefined)
      throw viteRefusal(
        'VITE_SEAL_FAILED',
        `A library module cannot be read: ${modulePath} is not a path on the owned server. Start again once; if it repeats, tell the learner.`,
      )
    const text = await fetchServedModule(
      { realPath: '', url },
      request.signal,
      (problem) => {
        throw viteRefusal(
          'VITE_SEAL_FAILED',
          `A library module cannot be read: ${problem}. Start again once; if it repeats, tell the learner.`,
        )
      },
    )
    fetchedBytes += Buffer.byteLength(text)
    if (fetchedBytes > VITE_LIBRARY_WALK_CODE_LIMIT_BYTES)
      throw new ViteLibraryFetchBound()
    return text
  }
  return {
    list: () => {
      if (walk) return walk
      const pending = list()
      walk = pending
      // A transient failure (entry page, walk answer, launcher exit) must not fail every later stop of the generation: forget it, except the bound, which stays true.
      pending.catch((error: unknown) => {
        if (!(error instanceof ViteLibraryFetchBound) && walk === pending)
          walk = undefined
      })
      return pending
    },
    read: (modulePath) => {
      let text = texts.get(modulePath)
      if (!text) {
        const pending = fetchText(modulePath)
        text = pending
        texts.set(modulePath, pending)
        // A transient failure must not refuse every later stop: forget it, except the byte bound, which stays true for the generation.
        pending.catch((error: unknown) => {
          if (
            !(error instanceof ViteLibraryFetchBound) &&
            texts.get(modulePath) === pending
          )
            texts.delete(modulePath)
        })
      }
      return text
    },
  }
}
