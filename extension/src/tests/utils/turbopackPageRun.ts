import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

import { waitUntil } from '../../runtimeSupport/utils/waitUntil'

import {
  madeTurbopackChunk,
  placeOf,
  type MadeModule,
} from './madeTurbopackChunk'
import { pageStopsRun } from './pageStopsRunHarness'
import type { ServerHit } from './serverRenderParticipant'

/** Next's functions below the learner's code, as measured with 16.5.3, and what its stores say then. */
const RUNTIME =
  'file:///shop/node_modules/next/dist/compiled/next-server/app-page-turbo.runtime.dev.js'
export const DRAWING = (route: string): NonNullable<ServerHit['next']> => ({
  callers: [{ functionName: 'renderFunctionComponent', url: RUNTIME }],
  store: `request render ${route}`,
})
export const ACTION = (route: string): NonNullable<ServerHit['next']> => ({
  callers: [{ functionName: 'executeActionAndPrepareForRender', url: RUNTIME }],
  store: `request action ${route}`,
})
export const HANDLER = (route: string): NonNullable<ServerHit['next']> => ({
  paused: 'POST',
  callers: [
    {
      functionName: 'do',
      url: 'file:///shop/node_modules/next/dist/compiled/next-server/app-route-turbo.runtime.dev.js',
    },
  ],
  store: `request action ${route}`,
})

/** A script of the run: what it is announced as and what it holds. */
export type MadeScript = {
  scriptId: string
  scriptUrl: string
  scriptText: string
}

/**
 * Prepares a run of the made-up shop on Turbopack: {@link pageStopsRun} with an application whose `dev` script names it, and with the means to send its scripts.
 * Why it exists: on Turbopack nothing is sealed before the browser opens; the run reads the scripts from the build folder at the pause, so a test writes them there and says where they pause.
 * @param context - The test.
 * @param operations - As for {@link pageStopsRun}; a stop without a page waits for the entry page.
 * @param extra - Further options of the harness.
 * @param additionalStops - The stops after the first one.
 * @returns The run with the shorthands of its scripts.
 * @example
 * const run = await turbopackPageRun(context, { operations: [OPEN], stopOperations: [1], stopParticipants: ['server'] }, { participant: 'server', … })
 */
export async function turbopackPageRun(
  context: TestContext,
  operations: Parameters<typeof pageStopsRun>[1],
  extra: Parameters<typeof pageStopsRun>[2] = {},
  additionalStops: Parameters<typeof pageStopsRun>[3] = [],
) {
  const entryPath = extra.entryPath ?? '/orders'
  let directory = ''
  const run = await pageStopsRun(
    context,
    operations,
    {
      bundler: 'turbopack',
      // What Next has written once the entry page answered: Turbopack writes the same list of pages as webpack.
      onApplicationStart: () => {
        const server = join(directory, '.next/dev/server')
        const list = join(server, 'app-paths-manifest.json')
        mkdirSync(server, { recursive: true })
        // Next writes it anew with each start, by which the run knows the build as this start's; the harness has made the folder before, on a busy machine more than a second ago.
        rmSync(list, { force: true })
        writeFileSync(
          list,
          JSON.stringify(
            extra.serverRuntime?.appPaths ?? {
              [`${entryPath}/page`]: `app${entryPath}/page.js`,
            },
          ),
        )
      },
      ...extra,
    },
    additionalStops,
    [],
    (harness) => {
      directory = harness.directory
    },
  )
  const root = await realpath(run.directory)
  const sourceOf = (file: string): Promise<string> =>
    readFile(join(root, file), 'utf8')
  /** Writes a module of a file as Turbopack compiles it: the code is the file's own text. */
  const moduleOf = async (
    file: string,
    layer: string,
    change: Partial<MadeModule> = {},
  ): Promise<MadeModule> => {
    const text = await sourceOf(file)
    return {
      name: `[project]/${file} [${layer}] (ecmascript)`,
      code: text,
      source: { address: pathToFileURL(join(root, file)).href, text },
      ...change,
    }
  }
  /** Writes a script and its map where Next writes them, and gives what the runtime calls it. */
  const written = async (
    participant: 'browser' | 'server',
    name: string,
    modules: readonly MadeModule[],
    serverFolder = 'server/chunks/ssr',
  ): Promise<MadeScript> => {
    const isServer = participant === 'server'
    const made = madeTurbopackChunk(modules, isServer ? 'server' : 'page')
    const scriptText = made.scriptText.replace(
      'made._.js.map',
      `${encodeURIComponent(name)}.map`,
    )
    const folder = isServer ? serverFolder : 'static/chunks'
    const path = join(root, '.next/dev', folder, name)
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, scriptText)
    await writeFile(`${path}.map`, made.mapText)
    return {
      scriptId: `${participant}:${name}`,
      scriptUrl: isServer
        ? pathToFileURL(path).href
        : `http://localhost:4321/_next/static/chunks/${encodeURIComponent(name)}`,
      scriptText,
    }
  }
  /** Finds the editor's breakpoint in a file, by its place among those of the file. */
  const breakpointIn = async (file: string, position = 0): Promise<string> => {
    const path = join(root, file)
    return run.breakpoints.filter(
      ({ id, location }) =>
        id.startsWith('owned-breakpoint') && location.uri.fsPath === path,
    )[position]!.id
  }
  return {
    ...run,
    root,
    moduleOf,
    /** The server loads a script: Next wrote it, the runtime parsed it, and nothing of it ran yet. Those of the Edge runtime have a folder of their own, `server/edge/chunks`. */
    async loadInServer(
      name: string,
      modules: readonly MadeModule[],
      folder?: string,
    ): Promise<MadeScript> {
      const script = await written('server', name, modules, folder)
      run.server!.setScriptText(script.scriptId, script.scriptText)
      run.server!.announceScript(script.scriptId, script.scriptUrl)
      return script
    },
    /** The page loads a script. */
    async loadInPage(
      name: string,
      modules: readonly MadeModule[],
    ): Promise<MadeScript> {
      const script = await written('browser', name, modules)
      run.replaceExecutedModule(script.scriptText)
      run.announceScript(script.scriptId, script.scriptUrl)
      return script
    },
    /** The server stands at the first line of a script, where the run holds it. */
    standAtStart(
      { scriptId }: MadeScript,
      order?: Parameters<NonNullable<typeof run.server>['hit']>[1],
    ): void {
      run.server!.hit(
        {
          scriptId,
          generated: { line: 0, column: 0 },
          runtimeBreakpoints: run.server!.runtimeBreakpoints(),
          hitBreakpoints: [],
        },
        order,
      )
    },
    /** The debugger tells that it placed the stop of a file in the server's scripts. */
    async placeInServer(
      file: string,
      { line = 1, column = 1, position = 0 } = {},
    ): Promise<void> {
      run.run.onEvent(run.server!.session, {
        type: 'event',
        seq: 90_000,
        event: 'breakpoint',
        body: {
          reason: 'changed',
          breakpoint: {
            id: run.server!.adapterIdOf(await breakpointIn(file, position)),
            verified: true,
            line,
            column,
            source: { path: join(root, file) },
          },
        },
      })
    },
    /** The server pauses at the words of a script, with Next's functions below. */
    async pauseInServer(
      script: MadeScript,
      file: string,
      words: string,
      {
        source = { line: 1, column: 1 },
        behind = '',
        position = 0,
        scriptId = script.scriptId,
        order,
        ...hit
      }: Partial<Omit<ServerHit, 'source'>> & {
        /** Which of the runtime's and the debugger's word on the pause comes first. */
        order?: Parameters<NonNullable<typeof run.server>['hit']>[1]
        source?: { line: number; column: number }
        behind?: string
        position?: number
      } = {},
    ): Promise<void> {
      run.server!.hit(
        {
          scriptId,
          generated: placeOf(script.scriptText, words, behind),
          source: { ...source, path: join(root, file) },
          hitBreakpoints: [await breakpointIn(file, position)],
          ...hit,
        },
        order,
      )
    },
    /** The page pauses at the words of a script, in the file of the run's first stop: the stand-in debugger knows no other for the page. */
    pauseInPage(
      { scriptId, scriptText }: MadeScript,
      words: string,
      { line = 1, column = 1 } = {},
    ): void {
      const place = placeOf(scriptText, words)
      const [id] = run.acknowledgeOwnedBreakpointsInPage()
      run.emitCdpPauseAt({
        scriptId,
        lineNumber: place.line,
        columnNumber: place.column,
        functionName: 'OrderForm',
        hitBreakpoints: ['form'],
      })
      run.emitStopped({ hitBreakpointIds: [id!], source: { line, column } })
    },
    /** Waits until the journal holds a number of entries of one type. */
    untilJournaled: (type: string, count = 1) =>
      waitUntil(
        () => run.journaled(type).length >= count && run.journaled(type),
        `${count} journal entries ${type}`,
      ),
  }
}
