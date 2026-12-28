import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { TestContext } from 'node:test'

import { REPOSITORY_RUN_TIMEOUT_MS } from '../../constants'
import type { RepositoryOperation } from '../../repositoryConfigSchemas'
import type { RuntimeControl } from '../../runtime'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import { configuredRuntimeHarness } from './configuredRuntimeHarness'
import { ADD, APP_ORIGIN } from './routeHandlerRunHarness'
import type { ServerHit } from './serverRenderParticipant'

/** The page file the harness declares its browser stop in. */
export const PAGE_FILE = 'src/routes/page.ts'
/** The file of the server stop, which the Vite dev server runs in its own process. */
export const SERVER_FILE = 'src/server/notes.ts'

/** The operation that asks the learner for a password before the click. */
const PASSWORD: RepositoryOperation = {
  kind: 'text',
  title: 'Password',
  selector: '#password',
  secret: 'ask-learner',
}

/** The harness of a run with a stop in the Vite dev server's process ({@link viteServerRunHarness}). */
export type ViteServerRunHarness = Awaited<
  ReturnType<typeof viteServerRunHarness>
>

/**
 * Builds the control the service gives a run; the whole-run deadline is far away so a test moves only the clock it means to.
 * @param context - The test, whose end aborts the run.
 * @example controlOf(context).runId // => 'service-run-203'
 */
function controlOf(context: TestContext): RuntimeControl {
  const abort = new AbortController()
  context.after(() => abort.abort())
  return {
    signal: abort.signal,
    deadlineAt: Date.now() + REPOSITORY_RUN_TIMEOUT_MS,
    preparationDeadlineAt: Date.now() + 300_000,
    runId: 'service-run-203',
  }
}

/**
 * Opens a prepared version 3 `vite-dev` run with one click, a page stop and a server stop after it, whose server side is the Vite dev server's own process.
 * Why it exists: every run-level test of a Vite server stop starts the same way. The stand-in process answers what the real one does (read in Cycle 0203): scripts named by their file's path, one inline map per module, and the launcher's reader for the stamp of the request the paused code serves.
 * @param context - The test.
 * @param options - `serverFile` puts the server stop into another file, such as the page stop's own; `password` puts an operation before the click that asks the learner for a password, and both stops then follow operation 2.
 * @returns The harness, prepared, with `serves` (what the reader answers from now on).
 * @example const harness = await viteServerRunHarness(context)
 */
export async function viteServerRunHarness(
  context: TestContext,
  options: { serverFile?: string; password?: boolean } = {},
) {
  let served: string | undefined
  const harness = await configuredRuntimeHarness(
    context,
    controlOf(context),
    [
      {
        line: 1,
        // A column apart from the page stop's, since the stand-in editor reports every breakpoint with each file's replacement.
        column: 7,
        inspections: [{ path: 'nextTheme', mode: 'value', required: true }],
      },
    ],
    {
      participant: 'browser',
      adapter: 'vite-dev',
      serverRuntime: { route: null },
      entryPath: '/',
      realSourceRoot: true,
      sourcePath: PAGE_FILE,
      additionalStopFile: options.serverFile ?? SERVER_FILE,
      inspectionScope: { __codebookViteRequest: () => served },
      operations: {
        operations: options.password ? [PASSWORD, ADD] : [ADD],
        stopOperations: options.password ? [2, 2] : [1, 1],
        controls: { '#password': { tagName: 'input', type: 'password' } },
        stopParticipants: ['browser', 'server'],
      },
    },
  )
  await harness.run.prepare()
  return {
    ...harness,
    /** Sets the stamp of the request the paused server code serves; `undefined` for code that serves no stamped request. */
    serves: (stamp: string | undefined): void => {
      served = stamp
    },
  }
}

/**
 * Sends one request of the page to the dev server, as its browser does: the `Network` event, then the request held until the run lets it go on.
 * @param harness - The run's harness.
 * @param requestId - The request's id.
 * @param method - Its method.
 * @param path - Its path with its query and its fragment.
 * @param options - `startedAtMs` is when the browser says it started (now by default); `report` is when its `Network` event comes: before the hold by default, after it, or never; `origin` is the server's, the stand-in application's by default; `type` is `Document` for a form without scripts or a link; `hop` tells a later hop of a redirected request, which the browser names by the same id and holds anew.
 * @returns The stamp the run gave the request, which the server side then serves.
 * @example harness.serves(await sendPageRequest(harness, '9', 'POST', '/api/notes'))
 */
export async function sendPageRequest(
  harness: Pick<ViteServerRunHarness, 'emitPageEvent' | 'continuedRequests'>,
  requestId: string,
  method: string,
  path: string,
  options: {
    startedAtMs?: number
    report?: 'after-hold' | 'never'
    origin?: string
    type?: 'Fetch' | 'Document'
    hop?: number
  } = {},
): Promise<string> {
  const [target, fragment] = path.split('#')
  const type = options.type ?? 'Fetch'
  const heldId = `held-${requestId}${options.hop === undefined ? '' : `-${options.hop}`}`
  const request = {
    method,
    url: `${options.origin ?? APP_ORIGIN}${target}`,
    ...(fragment === undefined ? {} : { urlFragment: `#${fragment}` }),
    headers: { Accept: 'application/json' },
  }
  const reportStart = (): void =>
    harness.emitPageEvent('Network.requestWillBeSent', {
      requestId,
      frameId: 'main',
      loaderId: 'loader',
      timestamp: 100,
      wallTime: (options.startedAtMs ?? Date.now()) / 1000,
      type,
      request,
      // The browser reports a later hop together with the answer that led to it.
      ...(options.hop !== undefined && { redirectResponse: { status: 302 } }),
    })
  if (options.report === undefined) reportStart()
  harness.emitPageEvent('Fetch.requestPaused', {
    requestId: heldId,
    networkId: requestId,
    frameId: 'main',
    resourceType: type,
    request,
  })
  if (options.report === 'after-hold') reportStart()
  const released = await waitUntil(
    () =>
      harness.continuedRequests.find(
        (continued) => continued.requestId === heldId,
      ),
    'the run let the request go on',
  )
  return released.headers!.find(({ name }) => name === 'x-codebook-request')!
    .value
}

/**
 * Sends the hit of the server stop's breakpoint in the Vite process: the script is the file's module, named by its path, with the inline map Vite writes.
 * @param harness - The run's harness.
 * @param options - `file` names the module that runs (the server stop's by default), in the letters the server loaded it by; `mappings` and `retained` change the module's map; `hit` holds further fields of the hit.
 * @returns The number of the hit.
 * @example await viteServerHit(harness)
 */
export async function viteServerHit(
  harness: ViteServerRunHarness,
  options: {
    file?: string
    mappings?: string
    retained?: string
    hit?: ServerHit
  } = {},
): Promise<number> {
  const server = harness.server!
  const path = join(
    await realpath(harness.directory),
    options.file ?? SERVER_FILE,
  )
  const text = await readFile(path, 'utf8')
  const map = {
    version: 3,
    sources: [path.slice(path.lastIndexOf('/') + 1)],
    sourcesContent: [options.retained ?? text],
    names: [],
    // Three lines of the runner's function, then the file's own first line, with a position at the server stop's column 7.
    mappings: options.mappings ?? ';;;AAAA,MAAM',
    // The launcher's proof: three lines stand before the module, which has no line break of its own.
    x_codebook: { addedLines: 3, moduleLines: 0 },
  }
  const scriptId = `vite-module-${path}`
  server.announceScript(scriptId, path)
  server.setScriptText(
    scriptId,
    `(async function anonymous(__vite_ssr_exports__\n) {\n"use strict";\n${text.trimEnd()}\n//# sourceURL=${path}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(map)).toString('base64')}\n\n})`,
  )
  return server.hit({
    scriptId,
    generated: { line: 3, column: 6 },
    source: { line: 1, column: 7, path },
    // The adapter names the breakpoint that paused: the page stop's in the server's copy of the page file, else the server stop's.
    hitBreakpoints: [
      options.file === PAGE_FILE ? 'owned-breakpoint' : 'owned-breakpoint-2',
    ],
    ...options.hit,
  })
}
