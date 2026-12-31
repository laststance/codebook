import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { setTimeout } from 'node:timers/promises'

import type { RepositoryOperation } from '../../repositoryConfigSchemas'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import type { GuardedRequest } from '../../utils/guardHitVerdictOf'
import { moduleStartPatternOf } from '../../utils/moduleStartPatternOf'

import {
  configuredRuntimeHarness,
  type ConfiguredRuntimeHarness,
} from './configuredRuntimeHarness'
import { entryControl } from './entryRenderHarness'
import type { PagesHitScript, ServerHit } from './serverRenderParticipant'

/** The component of the form's page. */
export const FORM_FILE = 'components/order-form.tsx'
/** The server component of the list's page. */
export const LIST_FILE = 'app/orders/page.tsx'
const ORIGIN = 'http://localhost:4321'
/** The page files of the made-up shop. */
const PAGE_FILES = [
  'app/page.tsx',
  'app/sign-in/page.tsx',
  'app/orders/page.tsx',
  'app/orders/[id]/page.tsx',
  'app/orders/new/page.tsx',
]

/** Whose copy of a module the server runs: one of Next's layers, or React's own copy for the browser's tools. */
type ServerLayer =
  | 'rsc'
  | 'ssr'
  | 'action-browser'
  | 'middleware'
  | 'react-copy'
  | 'pages-dir-node'

/** The press that leads from one page to the next. */
export const OPEN: RepositoryOperation = {
  kind: 'click',
  title: 'Open',
  selector: 'button[type=submit]',
}

/**
 * Prepares a run over several pages of a made-up shop: its entry page stands, and the declared stops wait for theirs.
 * Why it exists: every test of such a run starts so and then sends what Chrome and js-debug sent in the experiment of Cycle 0204: the page's request, its answer, the module, the pause, the changed address.
 * @param context - The test.
 * @param operations - The harness's `operations`: the operations, and the operation, participant and page of each stop.
 * @param extra - Further options of {@link configuredRuntimeHarness}.
 * @param additionalStops - The stops after the first one.
 * @param morePages - Page files beside those of the shop.
 * @param onHarness - Gets the harness before the run is prepared, for a test of a run that is refused there.
 * @returns The harness with the shorthands of a run over pages; nothing was sent yet. A run with a stop at the entry load is still being prepared (`prepared`): the test sends the pauses of that load, and what comes before it.
 * @example const run = await pageStopsRun(context, { operations: [OPEN], stopOperations: [1], stopPages: ['/orders/new'] })
 */
export async function pageStopsRun(
  context: TestContext,
  operations: NonNullable<
    NonNullable<Parameters<typeof configuredRuntimeHarness>[3]>['operations']
  >,
  extra: Partial<Parameters<typeof configuredRuntimeHarness>[3]> = {},
  additionalStops: Parameters<typeof configuredRuntimeHarness>[2] = [],
  morePages: readonly string[] = [],
  onHarness?: (harness: ConfiguredRuntimeHarness) => void,
) {
  const harness = await configuredRuntimeHarness(
    context,
    entryControl(context),
    additionalStops,
    {
      participant: 'browser',
      entryPath: '/orders',
      sourcePath: FORM_FILE,
      realSourceRoot: true,
      operations,
      ...extra,
    },
  )
  onHarness?.(harness)
  await Promise.all(
    [...PAGE_FILES, ...morePages].map(async (file) => {
      const path = join(harness.directory, file)
      await mkdir(dirname(path), { recursive: true })
      // The file of a stop is there already, with the text the run cites.
      await writeFile(path, 'export default function Page() {}\n', {
        flag: 'wx',
      }).catch(() => undefined)
    }),
  )
  // The pauses of these stops are sent by the test, at the moment it is about.
  harness.suppressNextPause()
  harness.suppressInputPause()
  // The entry page of a Next application loads no file of a later page; a Vite page loads what it imports.
  if (!extra.adapter) harness.withholdStopModules()
  const prepared = harness.run.prepare()
  const isEntryLoadWatched = operations.stopOperations.includes(0)
  // Such a test asks for the failure itself, or for the run's.
  if (isEntryLoadWatched) prepared.catch(() => undefined)
  else await prepared
  // The stand-in page reports no commit of its own: the entry page stands from here on. A Vite run takes a commit for a reload.
  if (!extra.adapter && !isEntryLoadWatched)
    harness.landOn(extra.entryPath ?? '/orders', 'document')
  let sent = 0
  /** The column a file's stop is declared at: 7 in the second file, since the stand-in editor answers every breakpoint with each file's registration and two at one place would be one. */
  const columnOf = (file: string): number =>
    file === extra.additionalStopFile ? 7 : 1
  /** How many breakpoints the run has asked for once an operation's stops are armed. */
  const armedBy = (index: number): number =>
    operations.stopOperations.filter((after) => after <= index).length
  const readyInServer = async (
    file: string,
    layer: ServerLayer,
    route: string,
    {
      movedToLine,
      pages,
      guarded,
      adapterPauseMs,
      learnersBreakpoint,
      sender,
    }: {
      movedToLine?: number
      pages?: PagesHitScript
      guarded?: GuardedRequest
      /** How long the inspector still tells of a pause in a script of the debugger's own after the debugger announced this one. */
      adapterPauseMs?: number
      /** The id of a breakpoint of the learner's own at the same place. */
      learnersBreakpoint?: string
      /** Who sent the request that the server answers there, when it is not the page. */
      sender?: ServerHit['sender']
    } = {},
  ): Promise<() => void> => {
    const server = harness.server!
    const scriptId = `${layer}:${file}`
    const url =
      layer === 'react-copy'
        ? `about://React/Server/webpack-internal:///(rsc)/./${file}?14`
        : `webpack-internal:///(${layer})/./${file}`
    server.setScriptText(scriptId, await moduleText(harness, file, url))
    server.announceScript(scriptId, url)
    const path = join(await realpath(harness.directory), file)
    const { id } = harness.breakpoints.find(
      (breakpoint) =>
        breakpoint.id.startsWith('owned-breakpoint') &&
        breakpoint.location.uri.fsPath === path,
    )!
    if (movedToLine !== undefined)
      harness.run.onEvent(server.session, {
        type: 'event',
        seq: 90_000,
        event: 'breakpoint',
        body: {
          reason: 'changed',
          breakpoint: {
            id: server.adapterIdOf(id),
            verified: true,
            line: movedToLine,
            column: 1,
            source: { path },
          },
        },
      })
    const hit = {
      scriptId,
      route,
      generated: { line: 1, column: columnOf(file) - 1 },
      source: { line: movedToLine ?? 1, column: columnOf(file), path },
      hitBreakpoints: [
        id,
        ...(learnersBreakpoint === undefined ? [] : [learnersBreakpoint]),
      ],
      pages,
      ...(guarded && { guarded }),
      sender,
    }
    return (): void => {
      if (adapterPauseMs === undefined) return void server.hit(hit)
      server.announceScript('wasm', 'eval-984dc26a.cdp')
      server.pauseCdp({
        scriptId: 'wasm',
        generated: { line: 0, column: 402 },
        hitBreakpoints: [],
      })
      server.hit(hit, 'dap-only')
      void setTimeout(adapterPauseMs).then(() => {
        server.emitResumed()
        server.hit(hit, 'cdp-only')
      })
    }
  }
  const press = async (): Promise<number> => {
    sent += 1
    const index = sent
    harness.run.action(`op-${index}`, 'repository-operation')
    // Each stop is requested once the one before it was answered.
    for (let count = armedBy(index - 1) + 1; count <= armedBy(index); count++) {
      await waitUntil(
        () => harness.ownedBreakpointsRequested() >= count,
        `stop ${count} was requested`,
      )
      harness.acknowledgeOwnedBreakpointsInPage({ withoutPlace: true })
    }
    return index
  }
  return {
    ...harness,
    prepared,
    /** Asks for the next operation, as the chat does, and answers the breakpoints of its stops. */
    press,
    /** Sends the next operation and waits until its input reached the page. */
    async operate(): Promise<void> {
      const index = await press()
      await waitUntil(
        () => harness.inputsSeen() === index,
        `input ${index} was sent`,
      )
    },
    /** The page asks for the content of a page as the App Router does; `answer` lets it begin to arrive, and `end` tells that it is there whole. */
    follow(requestId: string, path: string): { answer(): void; end(): void } {
      harness.emitPageEvent('Network.requestWillBeSent', {
        requestId,
        frameId: 'main',
        type: 'Fetch',
        request: {
          url: `${ORIGIN}${path}?_rsc=1`,
          method: 'GET',
          headers: { rsc: '1' },
        },
      })
      return {
        answer: (): void =>
          harness.emitPageEvent('Network.responseReceived', {
            requestId,
            response: { status: 200, headers: {} },
          }),
        end: (): void =>
          harness.emitPageEvent('Network.loadingFinished', { requestId }),
      }
    },
    /** The page asks for the data of a page as the Pages Router does. */
    askForData(requestId: string, path: string): void {
      harness.emitPageEvent('Network.requestWillBeSent', {
        requestId,
        frameId: 'main',
        type: 'Fetch',
        request: {
          url: `${ORIGIN}/_next/data/development${path}.json`,
          method: 'GET',
          headers: { 'x-nextjs-data': '1' },
        },
      })
    },
    /** The page sends a server action from its own address, as Next does for a form; `answer` lets the answer arrive, with the page it leads to. */
    sendAction(
      requestId: string,
      from: string,
    ): { answer(leadsTo?: string): void } {
      harness.emitPageEvent('Network.requestWillBeSent', {
        requestId,
        frameId: 'main',
        type: 'Fetch',
        request: {
          url: `${ORIGIN}${from}`,
          method: 'POST',
          headers: { 'next-action': '4092cffd' },
        },
      })
      return {
        answer: (leadsTo): void =>
          harness.emitPageEvent('Network.responseReceived', {
            requestId,
            response: {
              status: 200,
              headers: leadsTo
                ? { 'x-action-redirect': `${leadsTo};push` }
                : {},
            },
          }),
      }
    },
    /** The server pauses in the module of one of the shop's files, in the layer and for the route it runs. */
    async pauseInServer(
      file: string,
      layer: ServerLayer,
      route: string,
    ): Promise<void> {
      const hit = await readyInServer(file, layer, route)
      hit()
    },
    /** The server pauses in the project's proxy, or in a file it imports, while it serves a request. */
    async pauseInProxy(file: string, guarded: GuardedRequest): Promise<void> {
      const hit = await readyInServer(file, 'middleware', '', { guarded })
      hit()
    },
    /** The browser asks for the document of an address; `redirect` tells that the answer sent it on. */
    openDocument(
      requestId: string,
      path: string,
    ): { redirect(to: string, status?: number): void } {
      const ask = (url: string, status?: number): void =>
        harness.emitPageEvent('Network.requestWillBeSent', {
          requestId,
          frameId: 'main',
          loaderId: `loader-${requestId}`,
          type: 'Document',
          request: {
            url: url.split('#')[0],
            ...(url.includes('#') && { urlFragment: `#${url.split('#')[1]}` }),
            method: 'GET',
            headers: {},
          },
          ...(status !== undefined && { redirectResponse: { status } }),
        })
      ask(`${ORIGIN}${path}`)
      return {
        redirect: (to, status = 307): void =>
          ask(to.startsWith('/') ? `${ORIGIN}${to}` : to, status),
      }
    },
    /** Readies such a pause, to be sent at the very moment a test is about; with `movedToLine` the debugger has placed the breakpoint there, and `pages` is the stack of Next's page renderer below it. */
    readyInServer,
    /** The page comes to the first line of the form's module, where the run holds it; `placeStops` is the debugger's news that it placed the stops there. With `behindLoader` the debugger's word comes first, while the runtime's reports still speak of Next's loader. */
    async pauseAtStartOfForm(
      scriptId = 'form',
      { behindLoader = false }: { behindLoader?: boolean } = {},
    ): Promise<{ placeStops(): void }> {
      harness.announceScript(
        scriptId,
        `webpack-internal:///(app-pages-browser)/${FORM_FILE}`,
      )
      if (behindLoader) {
        harness.announceScript(
          'loader',
          'webpack-internal:///(app-pages-browser)/node_modules/next/dist/build/webpack/loaders/next-flight-client-entry-loader.js?modules=order-form.tsx',
        )
        harness.emitCdpPauseAt({
          scriptId: 'loader',
          lineNumber: 0,
          columnNumber: 0,
          functionName: '',
          hitBreakpoints: ['br:2:0:0:order-form'],
        })
        harness.emitStopped({
          hitBreakpointIds: [],
          source: { line: 1, column: 1 },
        })
        await setTimeout(100)
        harness.emitCdpResume()
      }
      harness.emitCdpPauseAt({
        scriptId,
        lineNumber: 0,
        columnNumber: 0,
        functionName: '',
        hitBreakpoints: [`br:2:0:0:${moduleStartPatternOf(FORM_FILE)}`],
      })
      if (!behindLoader)
        harness.emitStopped({
          hitBreakpointIds: [],
          source: { line: 1, column: 1 },
        })
      return {
        placeStops: (): void => {
          for (const id of harness.acknowledgeOwnedBreakpointsInPage({
            withoutPlace: true,
          }))
            harness.emitDap('breakpoint', {
              reason: 'changed',
              breakpoint: { id, verified: true, line: 1, column: 1 },
            })
        },
      }
    },
    /** The page pauses in its own module of the form: the runtime's report, then the debugger's. With `movedToLine` the debugger placed the breakpoint there when the module loaded; `named` is the breakpoint of the form that it names, by its position among them, where several stand at one place. */
    async pauseInForm(
      scriptId = 'form',
      { movedToLine, named = 0 }: { movedToLine?: number; named?: number } = {},
    ): Promise<void> {
      const url = `webpack-internal:///(app-pages-browser)/./${FORM_FILE}`
      harness.replaceExecutedModule(await moduleText(harness, FORM_FILE, url))
      harness.announceScript(scriptId, url.replace('/./', '/'))
      const path = join(await realpath(harness.directory), FORM_FILE)
      const paths = harness.breakpoints
        .filter(({ id: name }) => name.startsWith('owned-breakpoint'))
        .map(({ location }) => location.uri.fsPath)
      // The ids come file by file, in the order in which the files come first.
      const pathsOfIds = [...new Set(paths)].flatMap((each) =>
        paths.filter((other) => other === each),
      )
      const id = harness
        .acknowledgeOwnedBreakpointsInPage()
        .filter((_id, position) => pathsOfIds[position] === path)[named]
      if (movedToLine !== undefined)
        harness.emitDap('breakpoint', {
          reason: 'changed',
          breakpoint: { id, verified: true, line: movedToLine, column: 1 },
        })
      harness.setPausedFrame(movedToLine ?? 1, 1)
      harness.emitCdpPauseAt({
        scriptId,
        lineNumber: 1,
        columnNumber: 0,
        functionName: 'OrderForm',
        hitBreakpoints: ['form'],
      })
      harness.emitStopped({
        hitBreakpointIds: [id!],
        source: { line: 1, column: 1 },
      })
    },
    /** Waits for the published pause of a participant. */
    pauseOf: (participant: 'browser' | 'server') =>
      waitUntil(
        () => harness.run.view().participants[participant]?.snapshot,
        `the published pause of the ${participant}`,
      ),
    /** The details of the journal's entries of one type. */
    journaled: (type: string): Record<string, unknown>[] =>
      harness.run
        .view()
        .events.filter((event) => event.type === type)
        .map(
          (event) =>
            JSON.parse(JSON.stringify(event.detail)) as Record<string, unknown>,
        ),
  }
}

/** The text webpack evaluates for a file: one line in front, the file's text, its address and its inline map. */
async function moduleText(
  harness: ConfiguredRuntimeHarness,
  file: string,
  url: string,
): Promise<string> {
  const path = join(await realpath(harness.directory), file)
  const text = await readFile(path, 'utf8')
  const map = JSON.stringify({
    version: 3,
    sources: [path],
    sourcesContent: [text],
    names: [],
    // The statement's first column and its seventh, where the variable's name stands.
    mappings: ';AAAA,MAAM',
  })
  return `"use strict";\n${text}\n//# sourceURL=${url}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(map).toString('base64')}`
}
