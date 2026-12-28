import type { Protocol } from 'devtools-protocol'

import { PACKAGE_CDNS, STATIC_PAGE_CACHE_CONTROL } from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import type { StaticPageLibraryPathCause } from '../staticPageRefusals'

import { blankCommentsAndTemplates } from './blankCommentsAndTemplates'
import { HeldPageRequests } from './heldPageRequests'
import { isUnresolvedSpecifier } from './isUnresolvedSpecifier'
import { listStaticImportSpecifiers } from './listStaticImportSpecifiers'
import {
  matchCdnPackageUrl,
  type CdnPackageRequest,
} from './matchCdnPackageUrl'
import { packedFileOfCdnAddress } from './packedFileOfCdnAddress'
import type {
  PackedLibraryFiles,
  ServedPackedFile,
} from './servePackedLibraryFile'

/** What {@link CdnImportRedirect} needs from the run. */
type CdnImportRedirectOptions = Readonly<{
  /** The run's page session, reached through js-debug's `requestCDPProxy`. */
  cdp: Pick<Cdp, 'request' | 'on' | 'subscribe'>
  /** The declared library's package name. */
  packageName: string
  /** The packed copy's files, read through the same instance the library seal reads. */
  files: PackedLibraryFiles
  /** Appends to the run's evidence journal. */
  record: (type: string, detail?: unknown) => unknown
  /** The specifier keys of the page's import maps. */
  importMapKeys: readonly string[]
  /** Called once per request that the packed build cannot answer; the run ends with the library refusal. */
  onPathAbsent: (path: string, cause: StaticPageLibraryPathCause) => void
}>

/**
 * Serves the packed checked-out build of a declared library in place of the page's CDN import of that package.
 *
 * Why it exists: a plain page imports its library from a CDN, a URL no bundler resolves, so the only place to put the checked-out build is the browser's own network layer. The redirect subscribes to `Fetch.requestPaused` before it enables `Fetch` (js-debug forwards an event only after `JsDebug.subscribe` names it), answers a matching request with the packed file and lets every other request through. An address that leaves the choice of the file to the CDN (`https://unpkg.com/lib`) is answered with the chosen file, or with a redirect to it when the file imports its neighbours by relative specifier ({@link packedFileOfCdnAddress}). Created by {@link ConfiguredBrowserRun} before the page's first load for a `static-page` run that declares `library`.
 * @example
 * const redirect = new CdnImportRedirect({ cdp, packageName: 'lib', files, record, onPathAbsent })
 * await redirect.enable() // before the page's first load
 * await redirect.disable() // when the run ends, before the browser closes
 */
export class CdnImportRedirect {
  private readonly held: HeldPageRequests
  private continuedCount = 0
  private fulfilledCount = 0

  constructor(private readonly options: CdnImportRedirectOptions) {
    this.held = new HeldPageRequests({
      cdp: options.cdp,
      label: 'cdn-redirect',
      answer: (event) => this.answer(event),
      record: options.record,
    })
  }

  /**
   * Starts the interception: subscribes to the paused-request event, then enables `Fetch` for every address of {@link PACKAGE_CDNS} that may name the package; {@link matchCdnPackageUrl} decides.
   * @throws When the page session refuses the subscription or `Fetch.enable`.
   * @example await redirect.enable()
   */
  async enable(): Promise<void> {
    const { packageName } = this.options
    await this.held.enable(
      [...new Set(PACKAGE_CDNS.map(({ host }) => host))].map((host) => ({
        urlPattern: `https://${host}/*${packageName}*`,
        requestStage: 'Request',
      })),
    )
    this.options.record('cdn-redirect.enabled', { package: packageName })
  }

  /**
   * Ends the interception; safe to call again and after the page session closed.
   * Called when the run ends, fails or is cancelled, before its browser closes.
   * @example await redirect.disable()
   */
  async disable(): Promise<void> {
    if (!(await this.held.disable())) return
    this.options.record('cdn-redirect.disabled', {
      fulfilled: this.fulfilledCount,
      continued: this.continuedCount,
    })
  }

  /**
   * Judges one paused request: a GET for the library is answered from the packed copy, one the copy cannot answer ends the run, every other request continues unchanged.
   * @param event - The paused request.
   * @example await this.answer(event)
   */
  private async answer(
    event: Protocol.Fetch.RequestPausedEvent,
  ): Promise<void> {
    const { cdp, packageName } = this.options
    const { requestId } = event
    const match = matchCdnPackageUrl(event.request.url, packageName)
    if (match === undefined || event.request.method !== 'GET') {
      this.continuedCount++
      await cdp.request('Fetch.continueRequest', { requestId })
      return
    }
    let answer: Awaited<ReturnType<CdnImportRedirect['answerOf']>>
    try {
      answer = await this.answerOf(match, event.request.url)
    } catch (error) {
      // A serving failure must not leave the paused request hanging: the browser's request fails.
      this.options.record('cdn-redirect.failed', { cause: String(error) })
      await cdp.request('Fetch.failRequest', {
        requestId,
        errorReason: 'Failed',
      })
      return
    }
    if ('cause' in answer) {
      this.options.record('cdn-redirect.path-absent', answer)
      this.options.onPathAbsent(answer.path, answer.cause)
      await cdp.request('Fetch.failRequest', {
        requestId,
        errorReason: 'BlockedByClient',
      })
      return
    }
    await cdp.request('Fetch.fulfillRequest', { requestId, ...answer })
  }

  /**
   * Says how the packed copy answers a request for the library.
   * Called by {@link answer}.
   * @param match - What the address asks for.
   * @param address - The address.
   * @returns The response; or the path with the cause when the packed copy cannot answer.
   * @example await this.answerOf(match, 'https://unpkg.com/lib') // => { responseCode: 200, responseHeaders: […], body: '…' }
   */
  private async answerOf(
    match: CdnPackageRequest,
    address: string,
  ): Promise<
    | Omit<Protocol.Fetch.FulfillRequestRequest, 'requestId'>
    | { path: string; cause: StaticPageLibraryPathCause }
  > {
    const { files, packageName } = this.options
    const file = await packedFileOfCdnAddress(files, packageName, address)
    if (file === undefined)
      return { path: match.path, cause: await files.absenceCause(match.path) }
    const { url, served } = file
    if (url !== address)
      return {
        responseCode: 302,
        responseHeaders: [
          { name: 'Location', value: url },
          { name: 'Access-Control-Allow-Origin', value: '*' },
        ],
      }
    const byName = this.importByName(served)
    if (byName !== undefined)
      return { path: `${served.path} (${byName})`, cause: 'imports-by-name' }
    this.fulfilledCount++
    this.options.record('cdn-redirect.fulfilled', {
      path: served.path,
      ...(match.version === undefined ? {} : { version: match.version }),
      bytes: served.body.length,
      mapInlined: served.map !== undefined,
    })
    return {
      responseCode: 200,
      responseHeaders: [
        { name: 'Content-Type', value: served.contentType },
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Cache-Control', value: STATIC_PAGE_CACHE_CONTROL },
      ],
      body: served.body.toString('base64'),
    }
  }

  /** The first package that a module imports by a name nothing on the page resolves: a CDN rewrites such an import, the packed build keeps it as written. */
  private importByName({ text }: ServedPackedFile): string | undefined {
    const firstIn = (code: string): string | undefined =>
      listStaticImportSpecifiers(code).find((specifier) =>
        isUnresolvedSpecifier(specifier, this.options.importMapKeys),
      )
    const code = text ?? ''
    // An import inside a comment or a template is not an import; blanking them costs memory, so only a file that seems to hold one is looked at twice.
    return firstIn(code) && firstIn(blankCommentsAndTemplates(code))
  }
}
