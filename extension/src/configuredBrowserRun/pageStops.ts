import { join, posix } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type { Protocol } from 'devtools-protocol'
import type * as vscode from 'vscode'

import type { ObservedPage } from '../configuredStudySchemas'
import {
  ACTIVE_TIMEOUT_MS,
  ANOTHER_SITE_PLACE,
  GUARD_LAYER,
  MILLISECONDS_PER_SECOND,
  ROUTE_HANDLER_REQUEST_POLL_MS,
  ROUTE_HANDLER_REQUEST_WAIT_MS,
} from '../constants'
import type { Participant, StopIndex } from '../domainTypes'
import {
  nextPageNotFoundRefusal,
  pageStopRefusal,
  samePlaceRefusal,
  tooManyPagesRefusal,
} from '../nextRefusals'
import type { OperationsRepositoryConfiguration } from '../repositoryConfigSchemas'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { afterOperationOf } from '../utils/afterOperationOf'
import type {
  HeldPause,
  PageStop,
  PageStopPause,
} from '../utils/configuredBrowserRunHelpers'
import { configuredStops, type ConfiguredStop } from '../utils/configuredStops'
import { declaredOperationsOf } from '../utils/declaredOperationsOf'
import { guardHitVerdictOf } from '../utils/guardHitVerdictOf'
import { guardNameOf } from '../utils/guardNameOf'
import { isPageOf, isPagePattern } from '../utils/isPageOf'
import { keptRequestPathOf } from '../utils/keptRequestPathOf'
import { mostSpecificNextRouteOf } from '../utils/mostSpecificNextRouteOf'
import { nextLayerOf } from '../utils/nextLayerOf'
import { nextPagesOf, type NextPage } from '../utils/nextPagesOf'
import {
  dataFunctionHitVerdictOf,
  pageHitVerdictOf,
  renderHitVerdictOf,
  type PageMoment,
  type PageStopHitVerdict,
} from '../utils/pageStopHitVerdictOf'
import { StopNotPlacedError } from '../utils/stopNotPlacedError'

import { readGuardedRequest } from './guardRequest'
import { ModuleStarts } from './moduleStarts'
import type { PageStopsHost } from './pageStopsHost'
import type { PageRedirect, PageWay } from './pageWay'

/** The layers in which a page's own code runs in the browser; the empty one is the Pages Router's before Next 15.2. */
const PAGE_LAYERS: ReadonlySet<string> = new Set([
  'app-pages-browser',
  'pages-dir-browser',
  '',
])
/** The layers in which the server runs an App Router page's own code: its components, and its server actions with what they call. */
const RENDER_LAYERS: ReadonlySet<string> = new Set(['rsc', 'action-browser'])
/** The layers of a Pages Router page in the server. */
const DATA_LAYERS: ReadonlySet<string> = new Set(['pages-dir-node', ''])

type ResumedHit = Extract<PageStopHitVerdict, { action: 'resume' }> & {
  /** The cookies of the request that a hit in the proxy serves; it can still be shown, at a breakpoint of the learner's own. */
  cookies?: string
}
/** Whether a stop can still be the learner's next pause: neither shown nor given up. */
const isWaiting = ({ prepared, givenUp }: PageStop): boolean =>
  prepared === undefined && givenUp === undefined
/** A hit that is the learner's pause, with what Next's page renderer said of it in the Pages Router, and with the cookies of the request that the project's proxy serves. */
type PausedHit = Extract<PageStopHitVerdict, { action: 'pause' }> & {
  classified?: PageStopPause['classified']
  cookies?: string
}

/** What a chat reads of a hit that was let go on for a reason of its own, in the order it is told. */
const LET_GO_SENTENCES: readonly [ResumedHit['reason'], string][] = [
  [
    'no-visit',
    'Its line ran for a request that is no visit of the page, such as a prefetch or an image.',
  ],
  [
    'unnamed-request',
    "Its line ran for a request whose address Next no longer tells there (before Next 15): declare the stop above the first await of the project's own code.",
  ],
  [
    'unread-request',
    'Its line ran where Next no longer tells which request it serves. Such a request can carry the sign-in of the learner, so Codebook did not pause there: declare the stop above the first await.',
  ],
  [
    'outside-guard',
    "Its line ran in a page's own code and not in the project's proxy or middleware: a stop there declares no runsIn.",
  ],
  [
    'in-guard',
    'Its line ran in the project\'s proxy or middleware: declare runsIn "proxy" to pause there.',
  ],
  [
    'outside-data-function',
    'The server ran the line outside getServerSideProps and getStaticProps: declare participant "browser" for a line the page runs too.',
  ],
]
/** What it reads where only the server drew the component, by the participant the stop declares. */
const SERVER_COPY_SENTENCES: Record<Participant, string> = {
  server:
    'The line stands in a client component, which Next only draws on the server: declare participant "browser" for it.',
  browser: "Only Next's drawing on the server ran the line, not the page.",
}

/** Lists what a chat reads of the hits of a stop that were let go on, besides those for another page. Called by {@link PageStops.notReachedText}. @example letGoSentencesOf({ …entry, resumed: new Map([['no-visit', 1]]) }) // => ['Its line ran for a request that is no visit of the page, …'] */
function letGoSentencesOf({ stop, isGuard, resumed }: PageStop): string[] {
  // A guard that never ran was not asked, as far as anybody saw.
  if (isGuard && resumed.size === 0)
    return [
      'Next runs a proxy or middleware only for the addresses that its matcher names.',
    ]
  const sentences = LET_GO_SENTENCES.filter(([reason]) =>
    resumed.has(reason),
  ).map(([, sentence]) => sentence)
  return resumed.has('server-copy')
    ? [...sentences, SERVER_COPY_SENTENCES[stop.participant]]
    : sentences
}

/** Words how often a line ran for another page. Called by {@link PageStops.notReachedText}. @example otherPagesTextOf(2, false) // => 'Its line ran 2 times for another page, where Codebook let it go on.' */
function otherPagesTextOf(count: number, mayComeFromCache: boolean): string {
  const times = count === 1 ? 'time' : 'times'
  const cache = mayComeFromCache
    ? "; the page itself may have come from the router's cache, whose first drawing cannot be told from the page before"
    : ''
  return `Its line ran ${count} ${times} for another page, where Codebook let it go on${cache}.`
}

/** Why a hit is let go on before anybody asks whose page it belongs to. */
type UnjudgedReason = 'repeat-hit' | 'before-operation' | 'outside-citation'

/**
 * Holds the stops of the pages a run comes to: each waits for its page, is armed by file and line just before its operation, judged at the hit and sealed from the script that paused. It also names the page of every other pause.
 *
 * Why it exists: Next compiles a page when it is first asked for, so nothing of a later page can be sealed before the browser opens, and Codebook asks for no page itself, since that would run the page's server code. One module runs for several pages and in several layers, so a hit is the learner's only when it belongs to the declared page.
 * Created by {@link ConfiguredBrowserRun} for a run that names pages. Its stops stand in the run's one list of stops that wait ({@link ConfiguredBrowserRun.routeHandlerStops}), so completion, time limits, giving up and clean-up treat them like a stop in a route handler.
 * @example
 * const pageStops = new PageStops(createPageStopsHost(run), pageWay)
 * run.routeHandlerStops.push(...(await pageStops.collect('/repo')))
 */
export class PageStops {
  /** The pages of a Next application, from its files; `undefined` under another adapter, or for an application with too many. */
  private pages?: readonly NextPage[]
  /** The stops this part made, by their declared place. */
  private entries: readonly PageStop[] = []
  /** Where the page stood when the browser paused, by the pause: read at once, since the address may change an instant later. */
  private readonly moments = new WeakMap<object, PageMoment>()
  /** How many operations had been sent when the page first loaded a stop's file. */
  private readonly fileWindows = new Map<StopIndex, number>()

  /** The page's pauses at the first lines of the modules in which these stops wait. */
  private readonly moduleStarts: ModuleStarts

  constructor(
    private readonly host: PageStopsHost,
    private readonly way: PageWay,
  ) {
    this.moduleStarts = new ModuleStarts(host)
  }

  /**
   * Checks every declared page against the application's files and makes a waiting stop of each stop that names one.
   * Called by {@link ConfiguredBrowserRun} for a Next run before anything starts.
   * @param root - The real path of the Next application's folder.
   * @returns The stops, in declared order.
   * @throws `NEXT_PAGE_NOT_FOUND` for a page no file answers, and `NEXT_STOP_NOT_SEALED` for a stop whose file holds a route handler; nothing has started.
   * @example await pageStops.collect('/repo') // => [{ kind: 'page', index: 1, page: '/orders/new', … }]
   */
  async collect(root: string): Promise<PageStop[]> {
    const nextPackage = this.host.nextPackageOrRoot
    const configuration = this.host.definition
      .configuration as OperationsRepositoryConfiguration
    this.pages = await nextPagesOf(
      root,
      nextPackage.pageExtensions,
      this.host.abort.signal,
    )
    for (const [index, operation] of declaredOperationsOf(
      configuration,
    ).entries())
      if (operation.page !== undefined)
        this.pageOf(operation.page, `configuration.operations[${index}].page`)
    const entries: PageStop[] = []
    for (const [index, stop] of configuredStops(configuration).entries()) {
      // Only a version 3 stop has the field, and only such a run has this part.
      if ('page' in stop && typeof stop.page === 'string')
        entries.push(await this.waitingStopOf(root, stop, index, stop.page))
    }
    this.assertPlacesDiffer(entries)
    this.entries = entries
    return entries
  }

  /** Whether a breakpoint of a stop of the page's own code, or the one at the start of its module, can still pause the page, so that such a pause is judged here. */
  get awaitsPagePause(): boolean {
    return (
      this.moduleStarts.isArmed ||
      this.entries.some(
        (entry) =>
          entry.stop.participant === 'browser' &&
          entry.breakpoint !== undefined &&
          (isWaiting(entry) || entry.givenUp === 'leaving'),
      )
    )
  }

  /** The files of the stops, as Next names their modules, for the pauses a debugger makes for itself at the first line of such a module. */
  get modulePaths(): readonly string[] {
    return this.entries.map(({ modulePath }) => modulePath)
  }

  /**
   * Says whether a debugger ever gave an id to a breakpoint of these stops, also to one that is removed by now.
   * Called before a hit is taken for one at a breakpoint of the learner.
   * @example pageStops.isOwnId(serverSession, 7) // => true after the stop with breakpoint 7 was shown
   */
  isOwnId(session: vscode.DebugSession, id: number): boolean {
    this.rememberIds()
    return this.entries.some(({ ownIds }) => ownIds.get(session.id)?.has(id))
  }

  /** Whether a stop lies in a page of the Pages Router, whose server hits are judged by Next's page renderer. */
  get readsPagesData(): boolean {
    return this.entries.some(
      ({ stop, router }) => stop.participant === 'server' && router === 'pages',
    )
  }

  /** Whether the main frame shows a page of the application, and no other site. */
  get isAtHome(): boolean {
    const address = this.host.mainFrameUrl
    const parsed = address === undefined ? null : URL.parse(address)
    return parsed !== null && this.host.isOwned(parsed.origin)
  }

  /**
   * Says whether the main frame shows a declared page.
   * Called by the wait before an operation, and once more right before its input.
   * @param declared - The declared page: a path or a route pattern.
   * @returns `true` when the application's own page stands there.
   * @example pageStops.isShown('/orders/[id]') // => true while http://localhost:3000/orders/17 stands
   */
  isShown(declared: string): boolean {
    const address = this.host.mainFrameUrl
    return (
      address !== undefined && this.isAtHome && this.isPage(declared, address)
    )
  }

  /** The path the main frame shows, as the run may say and save it: as it was sent, or `/[masked]`; another site is named by no address. @example pageStops.shownPath() // => '/orders/17' */
  shownPath(): string {
    if (this.host.isOnOtherSite) return ANOTHER_SITE_PLACE
    return this.pathOf(this.host.mainFrameUrl ?? this.entryAddress())
  }

  /**
   * Arms the stops of an operation by file and line, each acknowledged by its debugger before the input is sent.
   * Called by {@link ConfiguredBrowserRun} just before the operation's input.
   * @param operation - The operation about to be sent (1-based).
   * @throws The registration failures of {@link OwnedRepositoryBreakpoint.registered}.
   * @example await pageStops.arm(2) // journal: page-stop.armed
   */
  async arm(operation: number): Promise<void> {
    for (const entry of this.entries) {
      if (
        entry.operationIndex !== operation ||
        entry.breakpoint ||
        !isWaiting(entry)
      )
        continue
      const { stop, requestedLine } = entry
      const session = this.host.participants[stop.participant].selected
      if (!session) throw new Error('Declared debugger was not acquired')
      if (stop.participant === 'browser') await this.moduleStarts.arm(entry)
      const { endLine } =
        this.host.definition.descriptor.anchors[stop.anchorIndex]!
      entry.breakpoint = this.host.ownBreakpoint(
        entry.sourcePath,
        requestedLine,
        requestedLine === stop.source.line ? stop.source.column : 1,
        // The debugger binds the breakpoint when the page's module is compiled, at the declared line or a later one of its citation.
        (line) => line >= stop.source.line && line <= endLine,
      )
      try {
        await entry.breakpoint.registered(session, this.host.abort.signal)
      } catch (error) {
        // A page that ran before is compiled already, so the debugger places the breakpoint at once, perhaps past the cited lines.
        if (!(await this.goOnWithout(entry, session))) throw error
        continue
      }
      this.host.alive()
      this.host.evidence.record('page-stop.armed', {
        declaredIndex: entry.index,
        operationIndex: operation,
        participant: stop.participant,
        page: entry.page,
        requestedLine,
      })
    }
  }

  /**
   * Notes that the page loaded a script: the first load of a waiting stop's file tells later whether the file came with the operation.
   * Called for every script the page announces.
   * @param scriptUrl - The script's address.
   * @example pageStops.noteScript('webpack-internal:///(app-pages-browser)/./components/order-form.tsx')
   */
  noteScript(scriptUrl: string): void {
    for (const { index, modulePath } of this.entries)
      if (
        !this.fileWindows.has(index) &&
        PAGE_LAYERS.has(nextLayerOf(scriptUrl, modulePath) ?? 'none')
      )
        this.fileWindows.set(index, this.host.operationsDispatched)
  }

  /**
   * Keeps where the page stood at the very moment it paused.
   * Called when the page's runtime reports a pause, before anything is awaited.
   * @param event - The pause as the runtime reported it.
   * @example pageStops.notePause(event)
   */
  notePause(event: Protocol.Debugger.PausedEvent): void {
    const moment = this.way.moment(this.host.operationsDispatched)
    if (moment) this.moments.set(event, moment)
  }

  /**
   * Names the page of a pause that is no waiting stop's: the one the browser showed, or the entry page it was on its way to.
   * Called for the snapshot of every other stop of the run.
   * @param event - The pause as the runtime reported it.
   * @param server - Set for a pause of the server, with the path of the request that the paused code is known to serve. While an answer of the server is owed, its code runs for the page that was asked for and not for the one that stands.
   * @returns The page, with its route when the application's files name one.
   * @example pageStops.standingPage(event) // => { path: '/sign-in', route: '/sign-in', basis: 'address' }
   */
  standingPage(
    event: Protocol.Debugger.PausedEvent,
    server?: { servedPath?: string },
  ): ObservedPage {
    const owed = server && this.owedPageOf(server)
    if (owed !== undefined)
      return this.observedPage(owed, this.basisOfOwed(server))
    const moment =
      this.moments.get(event) ?? this.way.moment(this.host.operationsDispatched)
    if (!moment) return this.observedPage(this.entryAddress(), 'navigation')
    // While the next page is drawn, code that both pages use can belong to either; while another site stands, none of the application's does.
    const isCertain = moment.ahead === undefined && !this.host.isOnOtherSite
    return this.observedPage(
      moment.address,
      isCertain ? 'address' : 'unconfirmed',
    )
  }

  /**
   * Says whether the page's `stopped` is a hit of a waiting stop, so that it is judged here and not taken for a stop out of turn.
   * @param session - The page's session.
   * @param event - The `stopped` event.
   * @returns `true` when the event names the breakpoint of a waiting stop of the page's code, or none at all while the page may stand at the start of a module.
   * @example pageStops.isPageHit(session, event)
   */
  isPageHit(session: vscode.DebugSession, event: DebugProtocol.Event): boolean {
    const entry = this.entryOf(session, event)
    if (!entry)
      return this.moduleStarts.isArmed && !event.body?.hitBreakpointIds?.length
    // The editor sets a server stop's breakpoint in the page, too, where React's copy of the file can stop at it after the stop was shown.
    if (entry.stop.participant !== 'browser') return !isWaiting(entry)
    // While the learner reads this very stop, a further event is the debugger's news about the same pause.
    return isWaiting(entry) || !this.host.participants.browser.stopped
  }

  /** Says whether the page stands at the start of a module in which a stop waits, where this run holds it. @example pageStops.isModuleStart(held.event) */
  isModuleStart(event: Protocol.Debugger.PausedEvent): boolean {
    return this.moduleStarts.isStart(event)
  }

  /**
   * Judges a pause at a waiting stop's breakpoint: the learner's pause, sealed from the script that paused and put into the run's order, or a hit the run resumes and counts.
   * Hits of both runtimes take turns, first come first served, and each waits until the stop before it was continued.
   * Called by {@link ConfiguredBrowserRun} for a `stopped` of either runtime, once its pause was read.
   * @param session - The session that stopped.
   * @param event - The `stopped` event.
   * @param name - The runtime that paused.
   * @returns `true` once the pause was published or resumed; `false` when it is no waiting stop's, or the learner's breakpoint stands there too, so the run's other handling goes on.
   * @throws The seal's refusal after the runtime was resumed.
   * @example if (await pageStops.settle(session, event, 'server')) return
   */
  async settle(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    name: Participant,
  ): Promise<boolean> {
    const entry = this.entryOf(session, event)
    const held = this.host.heldPauseOf(name)
    if (!held) return false
    if (name === 'browser' && this.moduleStarts.isStart(held.event)) {
      await this.moduleStarts.goOn(
        session,
        event,
        held,
        this.entries.filter(isWaiting),
      )
      return true
    }
    if (!entry) return false
    const layer = this.layerOf(entry, name, held)
    // Neither React's copy of the file nor a stop that was shown or given up can be the learner's pause: such a hit waits for nobody.
    if (layer === undefined || !isWaiting(entry))
      return this.resume(session, event, name, {
        event:
          layer === undefined
            ? 'breakpoint.react-copy'
            : 'breakpoint.repeat-hit',
      })
    // Read before the first wait: while the hit waits for its turn the page can go on in the other runtime.
    const moment =
      this.moments.get(held.event) ??
      this.way.moment(this.host.operationsDispatched)
    return this.host.inHitTurn(name, entry, async (heldMs) => {
      // The debugger resumed the pause by itself meanwhile: there is nothing to judge.
      if (this.host.heldPauseOf(name)?.event !== held.event) return true
      const unjudged = this.unjudgedReasonOf(session, name, entry)
      if (unjudged)
        return this.goOnUnjudged(session, event, name, entry, unjudged)
      const hit = await this.judge(entry, name, layer, event, held, moment)
      if (hit.action === 'resume') {
        const { reason } = hit
        entry.resumed.set(reason, (entry.resumed.get(reason) ?? 0) + 1)
        return this.resume(
          session,
          event,
          name,
          {
            event: 'breakpoint.page-stop-resumed',
            reason,
            declaredIndex: entry.index,
          },
          hit.cookies,
        )
      }
      await this.publish(session, event, name, { entry, held, heldMs, hit })
      return true
    })
  }

  /**
   * Says why a hit whose turn has come cannot be the stop's pause, whatever page it belongs to.
   * Called by {@link settle} before the page is judged.
   * @param session - The session that stopped.
   * @param name - The runtime that paused.
   * @param entry - The stop whose breakpoint was hit.
   * @returns The reason; `undefined` when the page decides.
   * @example this.unjudgedReasonOf(session, 'browser', entry) // => 'before-operation'
   */
  private unjudgedReasonOf(
    session: vscode.DebugSession,
    name: Participant,
    entry: PageStop,
  ): UnjudgedReason | undefined {
    if (!isWaiting(entry)) return 'repeat-hit'
    // The page drew itself between the arming and the input: that is not what the operation led to.
    if (this.host.operationsDispatched < entry.operationIndex)
      return 'before-operation'
    // The page was compiled just now, and the debugger placed the breakpoint past the cited lines: no pause there is this stop's.
    return name === entry.stop.participant &&
      entry.breakpoint?.refusedPlace(session)
      ? 'outside-citation'
      : undefined
  }

  /** Lets a hit go on for a reason of {@link unjudgedReasonOf}; a stop that was placed past its cited lines is given up with it. Called by {@link settle}. */
  private async goOnUnjudged(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    name: Participant,
    entry: PageStop,
    reason: UnjudgedReason,
  ): Promise<boolean> {
    const isResumed = await this.resume(
      session,
      event,
      name,
      reason === 'repeat-hit'
        ? { event: 'breakpoint.repeat-hit' }
        : {
            event: 'breakpoint.page-stop-resumed',
            reason,
            declaredIndex: entry.index,
          },
    )
    if (isResumed && reason === 'outside-citation')
      await this.goOnWithout(entry, session)
    return isResumed
  }

  /**
   * Says what the run knows of a stop its operation did not reach.
   * @param entry - The stop.
   * @returns One to three sentences: that it was not reached, what ran instead, and where the browser stands.
   * @example pageStops.notReachedText(entry) // 'Declared stop components/order-form.tsx:12 of the page /orders/new was not reached within 20 s after operation 3. The browser shows /sign-in.'
   */
  notReachedText(entry: PageStop): string {
    const { stop, page, operationIndex, resumed } = entry
    const address = this.way.moment(operationIndex)?.address
    const sentences = [
      `Declared stop ${stop.source.path}:${stop.source.line} of the page ${page} was not reached in the ${Math.max(ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND, this.way.waitedSeconds(operationIndex))} s after operation ${operationIndex}.`,
    ]
    const isShown = address !== undefined && this.isPage(page, address)
    const others = resumed.get('other-page') ?? 0
    if (others > 0)
      sentences.push(otherPagesTextOf(others, isShown && !entry.isGuard))
    sentences.push(...letGoSentencesOf(entry))
    if (address !== undefined && !(isShown && !this.host.isOnOtherSite))
      sentences.push(`The browser shows ${this.shownPath()}.`)
    return sentences.join(' ')
  }

  /**
   * Gives up a stop whose breakpoint the debugger placed past the lines its citation holds, so the path so far is not lost for one stop.
   * Called by {@link arm} and by {@link settle}.
   * @returns `false` when the breakpoint was refused for another reason than its place: the run cannot go on then.
   */
  private async goOnWithout(
    entry: PageStop,
    session: vscode.DebugSession,
  ): Promise<boolean> {
    const place = entry.breakpoint?.refusedPlace(session)
    if (!place) return false
    const { stop } = entry
    const { endLine } =
      this.host.definition.descriptor.anchors[stop.anchorIndex]!
    entry.givenUp = 'leaving'
    this.rememberIds()
    await this.host.giveUpPageStop(
      entry,
      new StopNotPlacedError(
        `The first place from ${stop.source.path}:${stop.source.line} on where the debugger can pause is line ${place.line}, and the citation of the stop ends at line ${endLine}: cite the lines up to ${place.line}, or declare the stop on line ${place.line}.`,
      ),
    )
    entry.givenUp = 'gone'
    return true
  }

  /** Makes the waiting stop of one declaration, or refuses it. Called by {@link collect}. */
  private async waitingStopOf(
    root: string,
    stop: ConfiguredStop,
    index: StopIndex,
    declared: string,
  ): Promise<PageStop> {
    const field =
      index === 0
        ? 'configuration.page'
        : `configuration.additionalStops[${index - 1}].page`
    // The path from the application's folder, which leaves it for a file of another package of the repository.
    const modulePath = posix.relative(
      this.host.nextPackageOrRoot.packageRootRelative,
      stop.source.path,
    )
    const isGuard = this.isInGuard(stop, modulePath)
    const { route, router } = isGuard
      ? this.guardedPageOf(declared)
      : this.pageOf(declared, field)
    this.refuseUnfitStop(stop, index, field, isGuard)
    const sourcePath = join(root, modulePath)
    const sourceText = await this.host.readStopSourceText(sourcePath)
    return {
      kind: 'page',
      stop,
      index,
      page: declared,
      isGuard,
      route,
      router,
      operationIndex: afterOperationOf(stop)!,
      sourcePath,
      // A source that cannot be read is refused by the verification of the sources, as for every stop.
      sourceText: sourceText ?? '',
      packageRelative: modulePath,
      modulePath,
      requestedLine: this.host.windowRequestedLine(stop, sourceText ?? ''),
      ownIds: new Map(),
      resumed: new Map(),
    }
  }

  /** Whether a stop belongs to the project's proxy or middleware: in its own file, or where the declaration says so. Called by {@link waitingStopOf}. */
  private isInGuard(stop: ConfiguredStop, modulePath: string): boolean {
    if (stop.participant !== 'server') return false
    return (
      ('runsIn' in stop && stop.runsIn === 'proxy') ||
      guardNameOf(modulePath, this.host.nextPackageOrRoot) !== undefined
    )
  }

  /** Refuses a stop that cannot belong to the page it names, before anything starts. Called by {@link waitingStopOf}. */
  private refuseUnfitStop(
    { source: { path, line }, participant }: ConfiguredStop,
    index: StopIndex,
    field: string,
    isGuard: boolean,
  ): void {
    const place = `${path}:${line}`
    if (this.host.isInRequestHandler(index))
      throw pageStopRefusal(place, index, field)
    // Without the application's routes nothing tells which page a render on the server belongs to.
    if (!this.pages && participant === 'server' && !isGuard)
      throw tooManyPagesRefusal(place, index, field)
  }

  /** Gives the page that a stop in the proxy names. The proxy also answers for an address that no page file stands behind, and no router's own renderer judges it. */
  private guardedPageOf(declared: string): NextPage {
    return { route: this.fileOf(declared)?.route ?? declared, router: 'app' }
  }

  /** Finds the page a declaration names, or refuses it with the pages the application has. Called for each `page` before anything starts. */
  private pageOf(declared: string, field: string): NextPage {
    // An application with more pages than Codebook reads is judged while it runs.
    if (!this.pages) return { route: declared, router: 'app' }
    const found = this.fileOf(declared)
    if (!found)
      throw nextPageNotFoundRefusal(
        declared,
        field,
        this.pages.map(({ route }) => route),
      )
    return found
  }

  /** Finds the page of the application's files that answers a declared path or pattern. */
  private fileOf(declared: string): NextPage | undefined {
    return isPagePattern(declared)
      ? this.pages?.find(
          ({ route }) => route === declared.replace(/(.)\/$/, '$1'),
        )
      : mostSpecificNextRouteOf(
          this.pages?.map((page) => [page.route, page] as const) ?? [],
          declared,
        )
  }

  /** Whether an address shows a declared page. */
  private isPage(declared: string, address: string): boolean {
    return isPageOf(declared, address, this.routesOf())
  }

  /**
   * Gives a redirect as the run may say and save it: each address by its path.
   * Called by {@link ConfiguredBrowserRun} for each one the browser reports.
   * @example pageStops.redirectOf({ status: 307, from: 'http://localhost:3000/orders?tab=open', to: 'http://localhost:3000/sign-in' }) // => { status: 307, from: '/orders', to: '/sign-in' }
   */
  redirectOf({ status, from, to }: PageRedirect): PageRedirect {
    return {
      status,
      ...(from !== undefined && { from: this.pathOf(from) }),
      ...(to !== undefined && { to: this.pathOf(to) }),
    }
  }

  /** Says how sure it is that a paused server draws the page it owes: a page that the browser fetches ahead runs the same code, and nothing tells the two apart where the request is not known. Called by {@link standingPage}. */
  private basisOfOwed(
    server: { servedPath?: string } | undefined,
  ): ObservedPage['basis'] {
    const isFetchingAhead = this.way
      .besideSince(this.host.operationsDispatched)
      .some(({ isPrefetch }) => isPrefetch)
    return isFetchingAhead && server?.servedPath === undefined
      ? 'unconfirmed'
      : 'navigation'
  }

  /** Gives the page that a paused server can draw: the one that is asked for, unless the request it is known to serve is another one. Called by {@link standingPage}. @example this.owedPageOf({ servedPath: '/api/items' }) // => undefined while /orders is asked for */
  private owedPageOf({
    servedPath,
  }: {
    servedPath?: string
  }): string | undefined {
    const owed = this.way.owedPage()
    if (owed === undefined || servedPath === undefined) return owed
    return servedPath === this.pathOf(owed) ? owed : undefined
  }

  /** An address as the run may say and save it: its path, unless one of the run's masks changes it. @example pageStops.pathOf('http://localhost:3000/orders?tab=new') // => '/orders' */
  pathOf(address: string): string {
    return keptRequestPathOf(new URL(address), this.host.pathMasking())
  }

  /** The address the run opens first. */
  private entryAddress(): string {
    const { entryPath = '/' } = this.host.definition.configuration
    // A module that the server runs for Codebook's own first request pauses before the run knows its origin; only the path is read of this address.
    return new URL(entryPath, this.host.origin ?? 'http://localhost').href
  }

  private routesOf(): readonly string[] {
    return this.pages?.map(({ route }) => route) ?? []
  }

  /** Refuses two stops at one place after one operation, whichever runtime they are declared for: the editor holds one breakpoint there. Called by {@link collect}. */
  private assertPlacesDiffer(entries: readonly PageStop[]): void {
    const placeOf = ({ stop, operationIndex }: PageStop): string =>
      [operationIndex, stop.source.path, stop.source.line, stop.source.column]
        .map(String)
        .join('\0')
    for (const [position, entry] of entries.entries()) {
      const other = entries.findIndex(
        (candidate) => placeOf(candidate) === placeOf(entry),
      )
      if (other < position)
        throw samePlaceRefusal(
          `${entry.stop.source.path}:${entry.stop.source.line}`,
          [entries[other]!.index, entry.index],
          entry.operationIndex,
        )
    }
  }

  /** Keeps the ids the debuggers gave each breakpoint, before a removal forgets them. Called at every hit and before a breakpoint goes. */
  private rememberIds(): void {
    for (const { breakpoint, ownIds } of this.entries)
      for (const [sessionId, ids] of breakpoint?.answeredIds() ?? []) {
        const known = ownIds.get(sessionId) ?? new Set<number>()
        for (const id of ids) known.add(id)
        ownIds.set(sessionId, known)
      }
  }

  /** Names the layer whose module of the stop's file a runtime stands in; `undefined` for another script, such as React's copy of the file. */
  private layerOf(
    entry: PageStop,
    name: Participant,
    held: HeldPause,
  ): string | undefined {
    const scriptId = held.event.callFrames[0]?.location.scriptId
    return nextLayerOf(
      scriptId === undefined
        ? undefined
        : this.host.participants[name].scriptUrls.get(scriptId),
      entry.modulePath,
    )
  }

  /** Finds the stop whose breakpoint a `stopped` names, whichever runtime it is of; one that still waits before one that is shown or given up. */
  private entryOf(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
  ): PageStop | undefined {
    if (event.body?.reason !== 'breakpoint') return undefined
    const hitIds: readonly number[] =
      (event.body.hitBreakpointIds as number[] | undefined) ?? []
    this.rememberIds()
    const hit = this.entries.filter(({ ownIds }) =>
      hitIds.some((id) => ownIds.get(session.id)?.has(id)),
    )
    return hit.find(isWaiting) ?? hit[0]
  }

  /** Decides what a hit is. Called by {@link settle}. */
  private async judge(
    entry: PageStop,
    name: Participant,
    layer: string,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const isPage = (address: string): boolean =>
      this.isPage(entry.page, address)
    const resumed = (reason: ResumedHit['reason']): ResumedHit => ({
      action: 'resume',
      reason,
    })
    if (name === 'browser')
      return moment && PAGE_LAYERS.has(layer)
        ? pageHitVerdictOf(
            moment,
            isPage,
            (this.fileWindows.get(entry.index) ?? 0) >= entry.operationIndex,
          )
        : resumed('other-page')
    // One file can serve the proxy and the pages; each stop is declared for one of the two.
    if (entry.isGuard && layer === GUARD_LAYER)
      return this.judgeGuard(entry, held, isPage)
    if (entry.isGuard) return resumed('outside-guard')
    if (layer === GUARD_LAYER) return resumed('in-guard')
    return this.judgeServer(entry, layer, event, held, moment)
  }

  /** Decides what a hit of a page's own code in the server is. Called by {@link judge}. */
  private async judgeServer(
    entry: PageStop,
    layer: string,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const isPage = (address: string): boolean =>
      this.isPage(entry.page, address)
    // The server draws a client component before the page runs it: the page's own stop comes later.
    if (entry.stop.participant === 'browser' || layer === 'ssr')
      return { action: 'resume', reason: 'server-copy' }
    if (RENDER_LAYERS.has(layer))
      return this.judgeRender(entry, event, layer, moment, isPage)
    return DATA_LAYERS.has(layer) && entry.router === 'pages'
      ? this.judgeData(entry, held, moment, isPage)
      : { action: 'resume', reason: 'other-page' }
  }

  /** Judges a pause in the project's proxy by the request it serves, which only the server can name, and by what the page asked for. */
  private async judgeGuard(
    entry: PageStop,
    held: HeldPause,
    isPage: (address: string) => boolean,
  ): Promise<PausedHit | ResumedHit> {
    const { cdp, scriptUrls } = this.host.participants.server
    const served = cdp
      ? await readGuardedRequest(cdp, held.event, (scriptId) =>
          scriptUrls.get(scriptId),
        )
      : {}
    const isOwed = (): boolean =>
      served.cookies !== undefined &&
      (served.address === undefined || isPage(served.address)) &&
      !this.way
        .requestsSince(entry.operationIndex)
        .some((request) => isPage(request.address))
    await this.whileOwed(isOwed)
    const verdict = guardHitVerdictOf(
      {
        served,
        requests: this.way.requestsSince(entry.operationIndex),
        beside: this.way.besideSince(entry.operationIndex),
      },
      isPage,
    )
    return { ...verdict, cookies: served.cookies }
  }

  /** Judges a pause in an App Router page's server code. The page's request and the server's pause arrive on two channels, so the request is waited for a moment. */
  private async judgeRender(
    entry: PageStop,
    event: DebugProtocol.Event,
    layer: string,
    moment: PageMoment | undefined,
    isPage: (address: string) => boolean,
  ): Promise<PageStopHitVerdict> {
    const rendered = await this.host.renderedRouteAt(event.body?.threadId)
    const verdict = (): PageStopHitVerdict =>
      renderHitVerdictOf(
        {
          renderedRoute: rendered,
          isAction: layer === 'action-browser',
          requests: this.way.requestsSince(entry.operationIndex),
          address: moment?.address ?? '',
          declared: entry.page,
          route: entry.route,
        },
        isPage,
        (address) => this.isPage(entry.route, address),
      )
    return this.whenRequestArrived(entry, verdict)
  }

  /** Judges a pause in a Pages Router page's server code by Next's page renderer, then by the page's own request, which tells one page of a route from another. */
  private async judgeData(
    entry: PageStop,
    held: HeldPause,
    moment: PageMoment | undefined,
    isPage: (address: string) => boolean,
  ): Promise<PausedHit | ResumedHit> {
    const { address, hasMoved } = moment ?? { address: '', hasMoved: false }
    const classified = await this.host.pagesVerdictOf(held.event, {
      route: entry.route,
      isBrowserThere: hasMoved || isPage(address),
      group: entry.operationIndex,
    })
    if (classified.action === 'resume')
      return {
        action: 'resume',
        reason:
          classified.event === 'breakpoint.outside-data-function'
            ? 'outside-data-function'
            : 'other-page',
      }
    if (classified.attribution === 'unconfirmed')
      return { action: 'pause', address, basis: 'unconfirmed', classified }
    const verdict = await this.whenRequestArrived(entry, () =>
      dataFunctionHitVerdictOf(
        this.way.requestsSince(entry.operationIndex),
        isPage,
        address,
      ),
    )
    // A page that could not be told from another one of its route is unconfirmed, whatever the renderer proved of the route.
    return verdict.action === 'resume' || verdict.basis === 'unconfirmed'
      ? verdict
      : { ...verdict, classified }
  }

  /** Asks for a verdict again until it is certain, for as long as the browser's own event may take to arrive. */
  private async whenRequestArrived(
    entry: PageStop,
    verdict: () => PageStopHitVerdict,
  ): Promise<PageStopHitVerdict> {
    const isUncertain = (): boolean => {
      const answer = verdict()
      return (
        answer.action === 'pause' &&
        answer.basis === 'unconfirmed' &&
        this.way.requestsSince(entry.operationIndex).length === 0
      )
    }
    await this.whileOwed(isUncertain)
    return verdict()
  }

  /** Waits as long as the browser's own event may take to arrive: it and the server's pause come on two channels. */
  private async whileOwed(isOwed: () => boolean): Promise<void> {
    if (!isOwed()) return
    await waitUntil(
      () => !isOwed(),
      "the browser's request behind a page's server pause",
      ROUTE_HANDLER_REQUEST_WAIT_MS,
      this.host.abort.signal,
      ROUTE_HANDLER_REQUEST_POLL_MS,
    ).catch((error: unknown) => {
      if (!(error instanceof WaitTimeoutError)) throw error
    })
  }

  /** Lets a hit go on; one that also stands at a breakpoint of the learner stays paused for them, with the cookies of its request hidden. */
  private async resume(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    name: Participant,
    verdict: Parameters<PageStopsHost['resumeHit']>[3],
    cookies?: string,
  ): Promise<boolean> {
    if (this.host.namesForeignBreakpoint(session, event)) {
      if (cookies !== undefined) await this.host.hideCookies(cookies)
      return false
    }
    await this.host.resumeHit(session, event, name, verdict)
    return true
  }

  /** Seals the stop from the script that paused and hands the pause to the run. */
  private async publish(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
    name: Participant,
    {
      entry,
      held,
      heldMs,
      hit: { address, basis, classified, cookies },
    }: { entry: PageStop; held: HeldPause; heldMs: number; hit: PausedHit },
  ): Promise<void> {
    // Without a file of the application the route is what the chat declared, which names a value of the learner's when it is a path.
    const isRouteKnown =
      isPagePattern(entry.route) || this.fileOf(entry.page) !== undefined
    // The code of a proxy reads the session's cookie and hands it on under any name.
    if (cookies !== undefined) await this.host.hideCookies(cookies)
    const page = this.observedPage(
      address,
      basis,
      isRouteKnown ? entry.route : undefined,
    )
    await this.host.settleSealedPage(session, event, name, held, entry, {
      page,
      isGuard: entry.isGuard,
      router: entry.router,
      classified:
        classified ??
        (basis === 'unconfirmed'
          ? { action: 'pause', attribution: 'unconfirmed' }
          : { action: 'pause', attribution: 'after-operation' }),
    })
    this.host.evidence.record('page-stop.published', {
      declaredIndex: entry.index,
      operationIndex: entry.operationIndex,
      participant: name,
      page,
      heldMs,
    })
  }

  /** Builds the page of a pause as it is shown and saved: a path the run's masks let through, and the route of the application's own files. */
  private observedPage(
    address: string | undefined,
    basis: ObservedPage['basis'],
    declaredRoute?: string,
  ): ObservedPage {
    const route =
      declaredRoute ??
      (address === undefined
        ? undefined
        : mostSpecificNextRouteOf(
            this.routesOf().map((known) => [known, known] as const),
            address,
          ))
    return {
      ...(address === undefined ? {} : { path: this.pathOf(address) }),
      ...(route === undefined ? {} : { route }),
      basis,
    }
  }
}
