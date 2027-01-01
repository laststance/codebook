import { realpath } from 'node:fs/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type { ConfiguredBrowserRun } from '../configuredBrowserRun'
import type { DebugThreadId, Participant, StopIndex } from '../domainTypes'
import {
  handlersInModulesOf,
  type HeldPause,
  type ModuleStartResumeVerdict,
  type PageStopPause,
  type PageStopHitResumeVerdict,
  type RouteHandlerStop,
} from '../utils/configuredBrowserRunHelpers'
import type { keptRequestPathOf } from '../utils/keptRequestPathOf'

/**
 * What {@link PageStops} reads and calls on the run it stands in.
 *
 * Every member forwards to the live {@link ConfiguredBrowserRun} member at call time, as {@link PhpStopsHost} does. It has no setter: the run alone writes its fields. Built by {@link createPageStopsHost}.
 */
export interface PageStopsHost {
  readonly abort: ConfiguredBrowserRun['abort']
  readonly alive: ConfiguredBrowserRun['alive']
  /** The bundler the run starts Next with; known before the stops are collected. */
  readonly bundler: 'webpack' | 'turbopack'
  readonly definition: ConfiguredBrowserRun['definition']
  readonly evidence: ConfiguredBrowserRun['evidence']
  readonly giveUpPageStop: ConfiguredBrowserRun['giveUpPageStop']
  readonly hideCookies: ConfiguredBrowserRun['hideCookies']
  readonly inHitTurn: ConfiguredBrowserRun['inHitTurn']
  readonly isOnOtherSite: boolean
  readonly isOwned: ConfiguredBrowserRun['isOwned']
  readonly isPageEntryPause: ConfiguredBrowserRun['isPageEntryPause']
  readonly mainFrameUrl: ConfiguredBrowserRun['mainFrameUrl']
  readonly namesForeignBreakpoint: ConfiguredBrowserRun['namesForeignBreakpoint']
  readonly nextPackageOrRoot: ConfiguredBrowserRun['nextPackageOrRoot']
  readonly ownBreakpoint: ConfiguredBrowserRun['ownBreakpoint']
  readonly operationsDispatched: ConfiguredBrowserRun['operationsDispatched']
  readonly origin: ConfiguredBrowserRun['origin']
  readonly pagesVerdictOf: ConfiguredBrowserRun['pagesVerdictOf']
  readonly isOwnPagesRequest: ConfiguredBrowserRun['isOwnPagesRequest']
  readonly participants: ConfiguredBrowserRun['participants']
  readonly settleSealedPage: ConfiguredBrowserRun['settleSealedPage']
  readonly windowRequestedLine: ConfiguredBrowserRun['windowRequestedLine']
  /** Whether the entry page is being loaded for the learner, so that what runs now belongs to a stop of the entry load. */
  readonly isEntryLoading: boolean
  /** The request of its own that Codebook waits for while it prepares the page; `undefined` after that, and for a run that watches none. */
  readonly preparationRequest: PageStopPause['preparationRequest']
  /** The stops in route handlers and API routes that did not pause yet. */
  readonly waitingHandlers: readonly RouteHandlerStop[]
  /** Asks the server a constant question where a thread of it stands, within the time of a judgement; `undefined` without an answer. */
  answerAt(
    threadId: DebugThreadId | undefined,
    expression: string,
  ): Promise<string | undefined>
  /** The pause of a runtime that nobody decided on yet. */
  heldPauseOf(name: Participant): HeldPause | undefined
  /** Whether the file of the stop at a declared place answers requests: a route handler or an API route. */
  isInRequestHandler(index: StopIndex): boolean
  /** Lets a runtime go on from a pause that is nobody's, without a word in the journal. */
  letGoOn(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    name: Participant,
  ): Promise<void>
  /** The masks a page's path is shown to before anyone reads it. */
  pathMasking(): Parameters<typeof keptRequestPathOf>[1]
  /** Reads a cited file of the repository. */
  readStopSourceText(path: string): Promise<string | undefined>
  /** The route Next renders where a thread of its server stands. */
  renderedRouteAt(
    threadId: DebugThreadId | undefined,
  ): Promise<string | undefined>
  /** Lets a runtime go on from a hit that is not the learner's. */
  resumeHit(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    name: Participant,
    verdict:
      | Omit<PageStopHitResumeVerdict, 'action'>
      | Omit<ModuleStartResumeVerdict, 'action'>
      | { event: 'breakpoint.react-copy' | 'breakpoint.repeat-hit' },
  ): Promise<void>
}

/**
 * Gives {@link PageStops} live access to the run's members it does not own.
 *
 * Called once by the run's constructor; reaches private members with bracket access, which the type checker allows. Never copies a value and never binds, so later changes and test replacements are seen.
 *
 * @param run - The run the part belongs to.
 * @returns A host whose members read and call the run's members by name.
 * @example new PageStops(createPageStopsHost(run), pageWay)
 */
export function createPageStopsHost(run: ConfiguredBrowserRun): PageStopsHost {
  return {
    get abort() {
      return run['abort']
    },
    alive: (...args): void => run['alive'](...args),
    get bundler() {
      return run['bundler']
    },
    get definition() {
      return run['definition']
    },
    get evidence() {
      return run['evidence']
    },
    giveUpPageStop: (...args): Promise<void> => run['giveUpPageStop'](...args),
    hideCookies: (...args): Promise<void> => run['hideCookies'](...args),
    inHitTurn: (...args) => run['inHitTurn'](...args),
    isOwned: (...args) => run['isOwned'](...args),
    isPageEntryPause: (...args) => run['isPageEntryPause'](...args),
    get isOnOtherSite() {
      return run['awaitedDocument'].isOnOtherSite
    },
    get mainFrameUrl() {
      return run['mainFrameUrl']
    },
    get nextPackageOrRoot() {
      return run['nextPackageOrRoot']
    },
    ownBreakpoint: (...args) => run['ownBreakpoint'](...args),
    get operationsDispatched() {
      return run['operationsDispatched']
    },
    get origin() {
      return run['origin']
    },
    pagesVerdictOf: (...args) => run['pagesVerdictOf'](...args),
    isOwnPagesRequest: (...args) => run['isOwnPagesRequest'](...args),
    get participants() {
      return run['participants']
    },
    get isEntryLoading() {
      return run['entryLoad'].isUnderWay
    },
    get preparationRequest() {
      return run['preparationWindow']?.request
    },
    settleSealedPage: (...args): Promise<void> =>
      run['settleSealedPage'](...args),
    get waitingHandlers() {
      return handlersInModulesOf(run['routeHandlerStops']).filter(
        ({ kind, prepared }) =>
          (kind === 'app-route' || kind === 'pages-api') &&
          prepared === undefined,
      )
    },
    windowRequestedLine: (...args) => run['windowRequestedLine'](...args),
    answerAt: (...args) => run['answerAt'](...args),
    letGoOn: (...args): Promise<void> => run['letGoOn'](...args),
    heldPauseOf: (name) =>
      run['participants'][name].copyPause ?? run['announcedPause'](name),
    isInRequestHandler: (index) =>
      run['routeHandlerStops'].some((entry) => entry.index === index),
    pathMasking: () => ({
      maskers: run['requestPathMaskers'],
      learnerSecrets: run['requestPathLearnerSecrets'](),
      sentBack: run['awaitedDocument'].sentBack,
    }),
    namesForeignBreakpoint: (...args) => run['namesForeignBreakpoint'](...args),
    // The path is the file's real one, so the folder it has to lie in is the repository's real one.
    readStopSourceText: async (path) =>
      run['readStopSourceText'](await realpath(run['options'].workspace), path),
    renderedRouteAt: (threadId) => run['routeOfHeldPause'](threadId),
    resumeHit: (session, event, name, verdict): Promise<void> =>
      run['resumeUnexpectedHit'](
        session,
        event,
        { action: 'resume', ...verdict },
        name,
      ),
  }
}
