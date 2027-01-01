import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  REQUEST_SENDER_EXPRESSION,
  TURBOPACK_PROOF_LIMIT_MS,
  TURBOPACK_STORE_EXPRESSION,
} from '../constants'
import type { DebugThreadId, Participant } from '../domainTypes'
import { awaitResponse } from '../runtimeSupport/utils/awaitResponse'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { bundleOfTurbopackChunk } from '../utils/bundleOfTurbopackChunk'
import type {
  BreakpointStop,
  HeldPause,
  PageStop,
} from '../utils/configuredBrowserRunHelpers'
import { executionOfTurbopackServerPause } from '../utils/executionOfTurbopackServerPause'
import { isOwnModuleLoading } from '../utils/isOwnModuleLoading'
import { isReactServerCopyUrl } from '../utils/isReactServerCopyUrl'
import { missedTurbopackStopWords } from '../utils/missedTurbopackStopWords'
import type { PagesStackFrame } from '../utils/pagesStackFramesOf'
import { requestSenderOf, type RequestSender } from '../utils/requestSenderOf'
import { turbopackModuleAt } from '../utils/turbopackModuleAt'
import { turbopackPagesModuleUrl } from '../utils/turbopackPagesModuleUrl'
import { turbopackStoreOf } from '../utils/turbopackStoreOf'

import type { ChunkStarts } from './chunkStarts'
import type { PageStopsHost } from './pageStopsHost'
import type {
  PausedModule,
  PausedModules,
  ProvenModule,
  ServerCaller,
} from './pausedModules'
import type { TurbopackScripts } from './turbopackScripts'

/** What is read of a stop to find its module: where it is declared, and the operation it waits for. */
type StopInModule = Pick<
  BreakpointStop,
  'stop' | 'sourcePath' | 'sourceText' | 'operationIndex'
>

/** What Next's store answered at a pause, and who sent the request where that was asked for; empty when the time was over. */
type StoreAnswer = { answer?: string; sender?: RequestSender }

/** Whether the server runs the paused module for the first time, as its file is loaded. */
const isFirstRunOf = (
  proven: ProvenModule | undefined,
  pause: HeldPause['event'],
): boolean => proven !== undefined && isOwnModuleLoading(proven.place, pause)

/** Whether that is the first run for a page: a route handler, the proxy and the drawing of the HTML have copies of the file in layers of their own. */
const isFirstRunForPage = (
  proven: ProvenModule | undefined,
  pause: HeldPause['event'],
): boolean => proven?.bundlerLayer === 'app-rsc' && isFirstRunOf(proven, pause)

/**
 * Knows the modules of a run on Turbopack by what ran: the script that paused, the map beside it, and Next's own frames below the learner's code.
 *
 * Created by {@link PageStops} for such a run. A hit whose module or caller is not proven counts for no stop, and the reason stays with the stop.
 * @example await modules.moduleAt(entry, 'server', held) // => { kind: 'module', layer: 'rsc', isFileNew: false, proven: { bundle, … } }
 */
export class TurbopackModules implements PausedModules {
  /** How many operations had been sent when the page first loaded each script. */
  private readonly scriptWindows = new Map<string, number>()
  /** What {@link layerInServer} found, by the place in the server's script. */
  private readonly layersInServer = new Map<
    string,
    Promise<string | undefined>
  >()

  constructor(
    private readonly host: PageStopsHost,
    private readonly scripts: TurbopackScripts,
    private readonly starts: ChunkStarts,
  ) {}

  /** Notes the first load of a script. Which files it holds is known only at a pause in it. */
  noteScript(scriptUrl: string): void {
    if (!this.scriptWindows.has(scriptUrl))
      this.scriptWindows.set(scriptUrl, this.host.operationsDispatched)
  }

  /** React's copies, of which each drawing of a page makes several. */
  isCopy(_entry: PageStop, name: Participant, held: HeldPause): boolean {
    return isReactServerCopyUrl(this.addressOf(name, held))
  }

  async moduleAt(
    entry: StopInModule,
    name: Participant,
    held: HeldPause,
  ): Promise<PausedModule> {
    if (name === 'server' && entry.stop.participant === 'browser')
      return this.moduleInServer(held)
    const { scriptId, lineNumber, columnNumber } =
      held.event.callFrames[0]!.location
    const startedAtMs = performance.now()
    const read = await this.scripts.inTime(name, scriptId)
    if (read.kind === 'refused') return { ...read, kind: 'unproven' }
    const proof = bundleOfTurbopackChunk({
      script: read.script,
      place: { line: lineNumber, column: columnNumber ?? 0 },
      buildFolder: this.scripts.buildFolder,
      sourcePath: entry.sourcePath,
      sourceText: entry.sourceText,
    })
    if (proof.kind === 'refused') return { ...proof, kind: 'unproven' }
    const { module, bundle } = proof
    return {
      kind: 'module',
      layer: module.layer,
      callerLimitMs:
        TURBOPACK_PROOF_LIMIT_MS - (performance.now() - startedAtMs),
      isFileNew:
        (this.scriptWindows.get(bundle.scriptUrl) ?? 0) >= entry.operationIndex,
      proven: {
        bundle,
        bundlerLayer: module.turbopackLayer,
        place: {
          scriptId,
          script: read.script.chunk.script,
          range: module.range,
        },
        facts: {
          bundler: 'turbopack',
          chunk: basename(bundle.chunkPath),
          chunkHash: bundle.chunkHash,
          module: module.name,
          layer: module.turbopackLayer,
          ...(name === 'server' ? this.starts.counts() : {}),
        },
      },
    }
  }

  /** Gives the module of a stop of the page where the server ran its line: nothing is proven of it, since such a hit goes on in any case. Called by {@link moduleAt}. */
  private async moduleInServer(held: HeldPause): Promise<PausedModule> {
    return {
      kind: 'module',
      layer: (await this.layerInServer(held)) ?? 'unknown',
      isFileNew: false,
    }
  }

  /** Says in which layer the server ran the line of a stop of the page: as a component it draws, or in code of its own. No text is compared; a place is looked up once, as a list draws its items hundreds of times. Called by {@link moduleInServer}. @returns `undefined` where nothing tells it. */
  private layerInServer({ event }: HeldPause): Promise<string | undefined> {
    const {
      scriptId,
      lineNumber,
      columnNumber = 0,
    } = event.callFrames[0]!.location
    const key = `${scriptId}:${lineNumber}:${columnNumber}`
    const known = this.layersInServer.get(key)
    if (known) return known
    const layer = this.scripts.inTime('server', scriptId).then((read) => {
      if (read.kind === 'refused') return undefined
      const found = turbopackModuleAt(read.script.chunk, {
        line: lineNumber,
        column: columnNumber,
      })
      return found.kind === 'module' ? found.module.layer : undefined
    })
    this.layersInServer.set(key, layer)
    return layer
  }

  /** Asks Next's store what runs, and at a render who sent its request; that of a Server Action is left alone ({@link REQUEST_SENDER_EXPRESSION}). Called by {@link callerAt}. */
  private async storeAt(
    threadId: DebugThreadId | undefined,
    asksForSender: boolean,
  ): Promise<StoreAnswer> {
    const answer = await this.host.answerAt(
      threadId,
      TURBOPACK_STORE_EXPRESSION,
    )
    return asksForSender && turbopackStoreOf(answer)?.phase === 'render'
      ? {
          answer,
          sender: requestSenderOf(
            await this.host.answerAt(threadId, REQUEST_SENDER_EXPRESSION),
          ),
        }
      : { answer }
  }

  /** Reads Next's frames below the pause and its store: Turbopack has no layer of its own for Server Actions. A store that does not answer in what the proof has left leaves the route open. */
  async callerAt(
    { proven, callerLimitMs }: Extract<PausedModule, { kind: 'module' }>,
    event: DebugProtocol.Event,
    { event: pause }: HeldPause,
    asksForSender: boolean,
  ): Promise<ServerCaller> {
    const { scriptUrls } = this.host.participants.server
    const { answer, sender } = await awaitResponse(
      this.storeAt(event.body?.threadId, asksForSender),
      "Next's store",
      this.host.abort.signal,
      Math.max(0, callerLimitMs ?? TURBOPACK_PROOF_LIMIT_MS),
    ).catch((error: unknown): StoreAnswer => {
      if (error instanceof WaitTimeoutError) return {}
      throw error
    })
    const ran = executionOfTurbopackServerPause({
      turbopackLayer: proven?.bundlerLayer ?? '',
      // The runtime names the script of a frame that still runs by its id alone.
      callFrames: pause.callFrames.map(({ functionName, location }) => ({
        functionName,
        url: scriptUrls.get(location.scriptId),
      })),
      asyncStackTrace: pause.asyncStackTrace,
      store: turbopackStoreOf(answer),
    })
    if (ran.kind === 'unknown')
      return {
        kind: 'unproven',
        reason: ran.reason,
        detail: String(answer),
        isFirstRun:
          ran.reason === 'module-loading' && isFirstRunForPage(proven, pause),
        sender,
      }
    return ran.execution === 'route-handler'
      ? { kind: 'route-handler', route: ran.route }
      : {
          kind: 'page',
          route: ran.route,
          isAction: ran.execution === 'server-action',
          isUnconfirmed: ran.isUnconfirmed,
          sender,
        }
  }

  isFirstRun(
    { proven }: Extract<PausedModule, { kind: 'module' }>,
    { event }: HeldPause,
  ): boolean {
    return isFirstRunOf(proven, event)
  }

  /** A script holds many modules: the place of each frame names its own. */
  async moduleUrlsOf(
    frames: readonly PagesStackFrame[],
  ): Promise<readonly string[]> {
    return Promise.all(
      frames.map(async ({ scriptId, lineNumber, columnNumber }) => {
        const read = await this.scripts.inTime('server', scriptId)
        return read.kind === 'refused'
          ? ''
          : turbopackPagesModuleUrl(
              read.script,
              { line: lineNumber, column: columnNumber },
              {
                buildFolder: this.scripts.buildFolder,
                packageRoot: this.host.nextPackageOrRoot.packageRoot,
              },
            )
      }),
    )
  }

  missedSentences(entry: BreakpointStop): string[] {
    const session = this.host.participants[entry.stop.participant].selected
    return missedTurbopackStopWords({
      stop: entry.stop,
      sourceText: entry.sourceText,
      operationIndex: entry.operationIndex,
      isPlaced:
        session !== undefined &&
        entry.breakpoint?.boundPlace(session) !== undefined,
      isLoaded: this.starts.hasMet(entry),
      wentOnBefore: this.starts.hasLeft(entry),
      hits: [...entry.resumed.values()].reduce((sum, count) => sum + count, 0),
      unproven: entry.unproven,
    })
  }

  private addressOf(name: Participant, held: HeldPause): string | undefined {
    const scriptId = held.event.callFrames[0]?.location.scriptId
    return scriptId === undefined
      ? undefined
      : this.host.participants[name].scriptUrls.get(scriptId)
  }
}
