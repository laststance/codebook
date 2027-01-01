import type { DebugProtocol } from '@vscode/debugprotocol'

import { REQUEST_SENDER_EXPRESSION } from '../constants'
import type { DebugThreadId, Participant, StopIndex } from '../domainTypes'
import type { HeldPause, PageStop } from '../utils/configuredBrowserRunHelpers'
import { nextLayerOf } from '../utils/nextLayerOf'
import type { PagesStackFrame } from '../utils/pagesStackFramesOf'
import { requestSenderOf } from '../utils/requestSenderOf'

import type { PageStopsHost } from './pageStopsHost'
import {
  PAGE_LAYERS,
  type PausedModule,
  type PausedModules,
  type ServerCaller,
} from './pausedModules'

/**
 * Knows the modules of a run on webpack by their addresses: `webpack-internal:///(<layer>)/./<file>`. It answers for the applications of every other adapter too, which name no layer.
 *
 * Created by {@link PageStops}. The stop itself is sealed by the run, from the module's own text.
 * @example await modules.moduleAt(entry, 'browser', held) // => { kind: 'module', layer: 'app-pages-browser', isFileNew: true }
 */
export class WebpackModules implements PausedModules {
  /** How many operations had been sent when the page first loaded a stop's file. */
  private readonly fileWindows = new Map<StopIndex, number>()

  constructor(private readonly host: PageStopsHost) {}

  /** Notes the first load of a waiting stop's file. */
  noteScript(scriptUrl: string, entries: readonly PageStop[]): void {
    for (const { index, modulePath } of entries)
      if (
        !this.fileWindows.has(index) &&
        PAGE_LAYERS.has(nextLayerOf(scriptUrl, modulePath) ?? 'none')
      )
        this.fileWindows.set(index, this.host.operationsDispatched)
  }

  /** Another script than the stop's file, such as React's copy of it. */
  isCopy(entry: PageStop, name: Participant, held: HeldPause): boolean {
    return this.layerOf(entry, name, held) === undefined
  }

  async moduleAt(
    entry: PageStop,
    name: Participant,
    held: HeldPause,
  ): Promise<PausedModule> {
    return {
      kind: 'module',
      layer: this.layerOf(entry, name, held) ?? '',
      isFileNew:
        (this.fileWindows.get(entry.index) ?? 0) >= entry.operationIndex,
    }
  }

  /** Reads the route from Next's store, and who sent the request; Server Actions have a layer of their own. */
  async callerAt(
    { layer }: Extract<PausedModule, { kind: 'module' }>,
    event: DebugProtocol.Event,
    _held: HeldPause,
    asksForSender: boolean,
  ): Promise<ServerCaller> {
    const threadId: DebugThreadId | undefined = event.body?.threadId
    const isAction = layer === 'action-browser'
    return {
      kind: 'page',
      route: await this.host.renderedRouteAt(threadId),
      isAction,
      sender:
        asksForSender && !isAction
          ? requestSenderOf(
              await this.host.answerAt(threadId, REQUEST_SENDER_EXPRESSION),
            )
          : undefined,
    }
  }

  isFirstRun(): boolean {
    return false
  }

  /** A script is one module, whose address names it. */
  async moduleUrlsOf(
    frames: readonly PagesStackFrame[],
  ): Promise<readonly string[]> {
    return frames.map(({ url }) => url)
  }

  missedSentences(): string[] {
    return []
  }

  /** Names the layer whose module of the stop's file a runtime stands in; `undefined` for another script, such as React's copy of the file. */
  private layerOf(
    { modulePath }: PageStop,
    name: Participant,
    held: HeldPause,
  ): string | undefined {
    const scriptId = held.event.callFrames[0]?.location.scriptId
    return nextLayerOf(
      scriptId === undefined
        ? undefined
        : this.host.participants[name].scriptUrls.get(scriptId),
      modulePath,
    )
  }
}
