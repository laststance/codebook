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
  edgePageRefusal,
  nextPageNotFoundRefusal,
  pageStopRefusal,
  samePlaceRefusal,
  tooManyPagesRefusal,
} from '../nextRefusals'
import type { OperationsRepositoryConfiguration } from '../repositoryConfigSchemas'
import { WaitTimeoutError } from '../runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { afterOperationOf } from '../utils/afterOperationOf'
import { blankCommentsAndTemplates } from '../utils/blankCommentsAndTemplates'
import { EDGE_RUNTIME_DECLARATION } from '../utils/configuredBrowserRunHelpers'
import type {
  BreakpointStop,
  HeldPause,
  PageStop,
  PageStopPause,
  ProvisionalStop,
  RouteHandlerStop,
} from '../utils/configuredBrowserRunHelpers'
import { configuredStops, type ConfiguredStop } from '../utils/configuredStops'
import { declaredOperationsOf } from '../utils/declaredOperationsOf'
import { declaresEdgeApiRuntime } from '../utils/declaresEdgeApiRuntime'
import type { EntryStopAhead } from '../utils/entryStopNotReachedWords'
import { projectSourceOverrides } from '../utils/filePathsOfSource'
import {
  findNextRouteFolder,
  type NextRouteFolder,
} from '../utils/findNextRouteFolder'
import { guardHitVerdictOf } from '../utils/guardHitVerdictOf'
import { guardNameOf } from '../utils/guardNameOf'
import { isPageOf, isPagePattern } from '../utils/isPageOf'
import { keepPausedFileClosed } from '../utils/keepPausedFileClosed'
import { keptRequestPathOf } from '../utils/keptRequestPathOf'
import { mayRunWhileLoading } from '../utils/mayRunWhileLoading'
import { ownProcessWords } from '../utils/missedTurbopackStopWords'
import { mostSpecificNextRouteOf } from '../utils/mostSpecificNextRouteOf'
import { nextPagesOf, type NextPage } from '../utils/nextPagesOf'
import type { PagesStackFrame } from '../utils/pagesStackFramesOf'
import {
  dataFunctionHitVerdictOf,
  pageHitVerdictOf,
  renderHitVerdictOf,
  type PageMoment,
  type PageStopHitVerdict,
} from '../utils/pageStopHitVerdictOf'
import { realPathOf } from '../utils/realPathOf'
import { refuseServerOnlyPagesLine } from '../utils/refuseServerOnlyPagesLine'
import { StopNotPlacedError } from '../utils/stopNotPlacedError'

import { readGuardedRequest } from './guardRequest'
import { moduleReadersOf, type ModuleReaders } from './moduleReaders'
import type { PageStopsHost } from './pageStopsHost'
import type { PageRedirect, PageWay } from './pageWay'
import {
  PAGE_LAYERS,
  type PausedModule,
  type ProvenModule,
  type ServerCaller,
  type Unproven,
} from './pausedModules'

/** The layers in which the server runs an App Router page's own code: its components, and its server actions with what they call. */
const RENDER_LAYERS: ReadonlySet<string> = new Set(['rsc', 'action-browser'])
/** The layers of a Pages Router page in the server. */
const DATA_LAYERS: ReadonlySet<string> = new Set(['pages-dir-node', ''])
/** The layer of an API route of the Pages Router. */
const API_LAYER = 'api-node'
/** What the server runs of its own in each layer, for a line that is declared for the page; in those of the Pages Router the stack tells it. */
const SERVER_CODE: ReadonlyMap<string, ResumedHit['reason']> = new Map([
  ['ssr', 'server-copy'],
  ['rsc', 'in-server'],
  ['action-browser', 'in-server'],
  [API_LAYER, 'in-api-route'],
  [GUARD_LAYER, 'in-guard'],
])
/** Why a hit in the server code of a page of the Pages Router goes on, by what was found of it there. */
const LET_GO_BY_RENDERER = {
  'breakpoint.outside-data-function': 'outside-data-function',
  'breakpoint.other-route': 'other-page',
  'breakpoint.unattributed-resumed': 'other-page',
  'breakpoint.preparation-hit-resumed': 'preparation',
} as const
/** How many times the stack is read to tell a component that Next draws from a data function. */
const COPIES_ASKED_FOR = 20

type ResumedHit = Extract<PageStopHitVerdict, { action: 'resume' }> & {
  /** The cookies of the request that a hit in the proxy serves; it can still be shown, at a breakpoint of the learner's own. */
  cookies?: string
}
/** Whether a stop can still be the learner's next pause: neither shown nor given up. */
const isWaiting = ({ prepared, givenUp }: PageStop): boolean =>
  prepared === undefined && givenUp === undefined
/** Whether a stop stands in the server code of a page of the Pages Router. */
const isDataStop = ({ stop, router }: PageStop): boolean =>
  stop.participant === 'server' && router === 'pages'
/** A hit that is the learner's pause, with what Next's page renderer said of it in the Pages Router, with the cookies of the request that the project's proxy serves, and with what a Turbopack run proved of it. A hit of the entry load brings its page along. */
type PausedHit = Extract<PageStopHitVerdict, { action: 'pause' }> &
  Partial<PageStopPause> & {
    cookies?: string
    proven?: ProvenModule
  }
/** The module of a hit, once it is known. */
type FoundModule = Extract<PausedModule, { kind: 'module' }>

/** What a chat reads of a hit that was let go on for a reason of its own, in the order it is told. */
const LET_GO_SENTENCES: readonly [ResumedHit['reason'], string][] = [
  [
    'no-visit',
    'Its line ran for a request that is no visit of the page, such as a prefetch or an image.',
  ],
  [
    'preparation',
    'Its line ran in a request that Codebook made itself to prepare the page, which counts for no stop, and not again for the page: Next can keep the result in a cache, and what runs as a file is loaded runs once. Declare the stop inside the component or function that runs on every render, or on the line of the call where another file calls its function as that file is loaded.',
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
    'Its line ran in the project\'s proxy or middleware: declare participant "server" with runsIn "proxy" to pause there.',
  ],
  [
    'in-server',
    'Its line ran on the server, such as in a Server Component, a Server Action or a route handler, and no run of it in the page was seen: declare participant "server" to pause there.',
  ],
  [
    'server-run',
    'The server ran the line, and no run of it in the page was seen.',
  ],
  [
    'in-data-function',
    'Its line ran on the server, in getServerSideProps or getStaticProps or in code they call: declare participant "server" to pause there.',
  ],
  [
    'in-api-route',
    'Its line ran in an API route: to pause there, declare participant "server" in the route\'s own file, after the operation that sends the request.',
  ],
  [
    'outside-data-function',
    'The server ran the line outside getServerSideProps and getStaticProps: declare participant "browser" for a line the page runs too.',
  ],
]
/** What it reads of a line in the server code of a page of the Pages Router that was not seen to run. */
const WHERE_DATA_STOPS_PAUSE =
  'In a page of the Pages Router a stop on the server pauses inside getServerSideProps or getStaticProps and in the code they call, and the line may stand in a branch that they did not take. To see it run, declare it on a line that runs there for this request, or declare participant "browser" for a line of the component.'
/** What it reads of a line of the proxy that was not seen to run. */
const WHY_GUARD_MISSED =
  'Next runs a proxy or middleware only for the addresses that its matcher names, and the line may stand in a branch that it did not take for this one.'
/** What tells nothing of the page where the server ran a line of it: Next drew the component there, or nobody can say for what it ran. */
const TELLS_NOTHING_OF_PAGE: ReadonlySet<ResumedHit['reason']> = new Set([
  'server-copy',
  'server-run',
])
/** Whether what the run saw of a missed stop of the load is its reason, or words of its own say what may be, so that no general cause is named beside them. Read by {@link PageStops.entryStopsAhead}. */
const isExplained = (entry: PageStop): boolean =>
  entry.stop.participant === 'browser'
    ? [...entry.resumed.keys()].some(
        (reason) => !TELLS_NOTHING_OF_PAGE.has(reason),
      )
    : entry.resumed.size > 0 ||
      entry.isGuard ||
      isDataStop(entry) ||
      ownProcessWords(entry.stop, entry.sourceText) !== undefined
/** What it reads of Codebook's own request where the proxy ran the line for it. */
const OWN_REQUEST_IN_GUARD =
  "Its line ran in a request that Codebook made itself to prepare the page, which carries none of the browser's cookies, and not again for the page."
/** What it reads where the server drew the component, by the participant the stop declares. That the page never ran it nobody can say: its breakpoint can come later than the line. */
const SERVER_COPY_SENTENCES: Record<Participant, string> = {
  server:
    'Only client components ran the line, as Next drew them on the server: declare participant "browser" for it.',
  browser:
    'The server ran the line as Next drew the component there, and no run of it in the page was seen.',
}

/** Lists what a chat reads of the hits of a stop that were let go on, besides those for another page. A hit of which nothing was proven can have been the page's own, so Codebook's own request is then not told as the only one. Called by {@link PageStops.notReachedText}. @example letGoSentencesOf({ …entry, resumed: new Map([['no-visit', 1]]) }) // => ['Its line ran for a request that is no visit of the page, …'] */
function letGoSentencesOf({
  stop,
  isGuard,
  resumed,
  unproven,
}: PageStop): string[] {
  // A guard that never ran was not asked, as far as anybody saw.
  if (isGuard && resumed.size === 0) return [WHY_GUARD_MISSED]
  const sentences = LET_GO_SENTENCES.filter(
    ([reason]) =>
      resumed.has(reason) && !(reason === 'preparation' && unproven.size > 0),
  ).map(([reason, sentence]) =>
    isGuard && reason === 'preparation' ? OWN_REQUEST_IN_GUARD : sentence,
  )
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

/** A page's code that the server runs, for a drawing or an action. */
type PageCaller = Extract<ServerCaller, { kind: 'page' }>

/** Says why what the server runs is no page's code. Called by {@link PageStops}. */
const whyNoPageOf = (
  caller: Exclude<ServerCaller, PageCaller>,
): Pick<Unproven, 'reason' | 'detail'> =>
  caller.kind === 'unproven'
    ? caller
    : { reason: 'route-handler', detail: caller.route ?? '' }

/** Whether a render of the entry load can be the rest of Codebook's own request, since the project left out who sent it. An action cannot: Codebook sends none. Called by {@link PageStops}. */
const mayServeCodebook = ({ isAction, sender }: PageCaller): boolean =>
  !isAction && sender !== 'other'

/** Says what a hit was found to be, but for the page it names. Called by {@link PageStops} when it publishes the hit. */
const laterPauseOf = (
  { isGuard, router, operationIndex }: PageStop,
  { classified, basis, execution, scope, preparationRequest }: PausedHit,
): Omit<PageStopPause, 'page'> => ({
  isGuard,
  router,
  classified:
    classified ??
    (basis === 'unconfirmed'
      ? { action: 'pause', attribution: 'unconfirmed' }
      : {
          action: 'pause',
          attribution: operationIndex === 0 ? 'entry-load' : 'after-operation',
        }),
  execution: isGuard ? 'proxy' : execution,
  scope,
  preparationRequest,
})

/** Names the field in which a stop declares its page, for a refusal. Called by {@link PageStops}. @example pageFieldOf(1) // => 'configuration.additionalStops[0].page' */
const pageFieldOf = (index: StopIndex): string =>
  index === 0
    ? 'configuration.page'
    : `configuration.additionalStops[${index - 1}].page`

/** Says what the server ran for a stop of the page, by what Next's page renderer said of the hit. A line that runs as its file is loaded has no data function below it, nor has a callback of a connection. Called by {@link PageStops}. */
function reasonInPagesServer(
  classified: Awaited<ReturnType<PageStopsHost['pagesVerdictOf']>>,
): ResumedHit['reason'] {
  if (classified.action === 'pause')
    return classified.attribution === 'unconfirmed' &&
      classified.reason !== 'route-unreadable'
      ? 'server-run'
      : 'in-data-function'
  return classified.event === 'breakpoint.outside-data-function'
    ? 'server-copy'
    : 'in-data-function'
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
  /** The folder of the Pages Router, as Next finds it. */
  private pagesFolder?: NextRouteFolder<'pages'>
  /** The stops this part made, by their declared place. */
  private entries: readonly PageStop[] = []
  /** Where the page stood when the browser paused, by the pause: read at once, since the address may change an instant later. */
  private readonly moments = new WeakMap<object, PageMoment>()
  /** What the run's bundler decides: how a paused script is known, and where a runtime is held until its stops are placed. */
  private readers: ModuleReaders
  /** Where the entry page stood when the first operation was about to be sent. */
  private entryStandsAt?: string
  /** The page that the browser was on its way to when it first loaded each script; none for a script of the page that stood. */
  private readonly pageOfScript = new Map<string, string | undefined>()

  constructor(
    private readonly host: PageStopsHost,
    private readonly way: PageWay,
  ) {
    this.readers = moduleReadersOf(host, 'webpack')
  }

  /**
   * Checks every declared page against the application's files and makes a waiting stop of each stop that names one; on Turbopack also of every other one, for the page that answers the entry path ({@link nameEntryPage}).
   * Called by {@link ConfiguredBrowserRun} for a Next run before anything starts.
   * @param root - The real path of the Next application's folder.
   * @returns The stops, in declared order.
   * @throws `NEXT_PAGE_NOT_FOUND` for a page no file answers, `NEXT_STOP_NOT_SEALED` for a stop whose file holds a route handler, and `NEXT_SERVER_ONLY_STOP` for a browser stop on a line that the Pages Router runs on the server alone; nothing has started.
   * @example await pageStops.collect('/repo') // => [{ kind: 'page', index: 1, page: '/orders/new', … }]
   */
  async collect(root: string): Promise<PageStop[]> {
    this.readers = moduleReadersOf(this.host, this.host.bundler)
    const nextPackage = this.host.nextPackageOrRoot
    const configuration = this.host.definition
      .configuration as OperationsRepositoryConfiguration
    this.pages = await nextPagesOf(
      root,
      nextPackage.pageExtensions,
      this.host.abort.signal,
    )
    this.pagesFolder = await findNextRouteFolder(root, 'pages')
    for (const [index, operation] of declaredOperationsOf(
      configuration,
    ).entries())
      if (operation.page !== undefined)
        this.pageOf(operation.page, `configuration.operations[${index}].page`)
    const entries: PageStop[] = []
    for (const [index, stop] of configuredStops(configuration).entries()) {
      // Only a version 3 stop has the field, and only such a run has this part.
      const declared =
        'page' in stop && typeof stop.page === 'string' ? stop.page : undefined
      if (declared !== undefined || this.waitsForEntryPage(index))
        entries.push(await this.waitingStopOf(root, stop, index, declared))
    }
    this.assertPlacesDiffer(entries)
    this.entries = entries
    return entries
  }

  /**
   * Says where the server's debugger finds the files of the stops that a map of the Edge runtime names without their folder.
   * Called by {@link ConfiguredBrowserRun} when it attaches to the server of a Turbopack run.
   * @returns js-debug's `sourceMapPathOverrides`, one for each folder that the name can begin at ({@link projectSourceOverrides}). A stop outside the proxy has them too: where the proxy runs its file as well, the debugger places it there, and the miss can say so.
   * @example pageStops.serverSourceOverrides() // => { 'turbopack:///[project]/middleware.ts': '/shop/middleware.ts', … }
   */
  serverSourceOverrides(): Record<string, string> {
    const { packageRoot } = this.host.nextPackageOrRoot
    return projectSourceOverrides(
      this.entries.map(({ sourcePath }) => sourcePath),
      realPathOf(packageRoot) ?? packageRoot,
    )
  }

  /** Whether a stop that names no page waits here too; one in a request handler waits for its request. */
  private waitsForEntryPage(index: StopIndex): boolean {
    return (
      this.readers.waitsForEntryPage && !this.host.isInRequestHandler(index)
    )
  }

  /**
   * Gives the stops that name no page the one that answered the entry path.
   * Called by {@link ConfiguredBrowserRun} once the entry page answered, while it is the only page Next has built. Next's own answer is taken and not the list of page files, since a proxy or a rewrite can serve the path from another file.
   * @param route - The route Next names for it; `undefined` when it cannot be read, and the files decide.
   * @param router - The router that answered.
   * @example pageStops.nameEntryPage('/[lang]') // a stop declared without a page now waits for '/[lang]'
   */
  nameEntryPage(
    route: string | undefined,
    router: NextPage['router'] = 'app',
  ): void {
    if (route === undefined) return
    for (const entry of this.entries)
      if (entry.isOfEntryPage)
        Object.assign(entry, {
          page: route,
          route,
          // The renderer of the page judges nothing in the proxy.
          ...(!entry.isGuard && { router }),
          isOpen: false,
        })
  }

  /** Whether the page can stand at the first line of a script where this run holds it. */
  private get holdsPage(): boolean {
    const { participant, isArmed } = this.readers.starts
    return participant === 'browser' && isArmed
  }

  /** Whether a breakpoint of a stop of the page's own code, or the one at the start of its module, can still pause the page, so that such a pause is judged here. */
  get awaitsPagePause(): boolean {
    return (
      this.holdsPage ||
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

  /** Gives the addresses of the modules that frames of the server stand in, for {@link PagesHitReader.moduleUrlsOf}. Called by {@link ConfiguredBrowserRun}. @example await pageStops.moduleUrlsOf(frames) // => ['(pages-dir-node)/./pages/orders/[id].tsx'] */
  moduleUrlsOf(frames: readonly PagesStackFrame[]): Promise<readonly string[]> {
    return this.readers.modules.moduleUrlsOf(frames)
  }

  /** Whether a stop lies in a page of the Pages Router, whose server hits are judged by Next's page renderer. */
  get readsPagesData(): boolean {
    return this.entries.some(isDataStop)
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
   * Arms the stops of an operation by file and line, each acknowledged by its debugger before the input is sent; those of the entry load before the page is asked for.
   * Called by {@link ConfiguredBrowserRun} just before either.
   * @param operation - The operation about to be sent (1-based), or 0 for the entry load.
   * @throws The registration failures of {@link OwnedRepositoryBreakpoint.registered}, and {@link StopNotPlacedError} for a stop of the entry load past its cited lines.
   * @example await pageStops.arm(2) // journal: page-stop.armed
   */
  async arm(operation: number): Promise<void> {
    if (operation > 0) this.entryStandsAt ??= this.host.mainFrameUrl
    // A stop that was shown or given up keeps its breakpoint, as one that is armed already does.
    for (const entry of this.entries)
      if (entry.operationIndex === operation && !entry.breakpoint)
        await this.armOne(entry)
  }

  /** Arms one stop. Called by {@link arm} and {@link armFirstRuns}. */
  private async armOne(entry: PageStop): Promise<void> {
    const { starts } = this.readers
    const { stop, requestedLine } = entry
    const session = this.host.participants[stop.participant].selected
    if (!session) throw new Error('Declared debugger was not acquired')
    if (stop.participant === starts.participant) await starts.arm(entry)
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
      return
    }
    this.host.alive()
    this.host.evidence.record('page-stop.armed', {
      declaredIndex: entry.index,
      operationIndex: entry.operationIndex,
      participant: stop.participant,
      page: this.keptPageOf(entry),
      requestedLine,
    })
  }

  /**
   * Lists the stops of the entry load whose line can run as its file is loaded by the server. That happens once, and mostly in the first request Codebook makes itself; every other line runs again for the page.
   * Called by {@link ConfiguredBrowserRun}, which watches that request only for these stops.
   * @example pageStops.firstRunStops().length // => 1 for `const db = connect()` in lib/db.ts, afterOperation 0
   */
  firstRunStops(): readonly PageStop[] {
    return this.entries.filter(
      ({ operationIndex, stop, sourceText, requestedLine }) =>
        operationIndex === 0 &&
        stop.participant === 'server' &&
        mayRunWhileLoading(sourceText, stop.source.path, requestedLine),
    )
  }

  /**
   * Arms the stops of {@link firstRunStops} before Codebook's own first request, and has the server held at the first line of its scripts.
   * Called by {@link ConfiguredBrowserRun} once it watches the server for that request.
   * @returns The stops, each with its breakpoint.
   * @example window.provisional.push(...(await pageStops.armFirstRuns()))
   */
  async armFirstRuns(): Promise<ProvisionalStop[]> {
    const armed: ProvisionalStop[] = []
    for (const entry of this.firstRunStops()) {
      await this.armOne(entry)
      const { breakpoint } = entry
      if (breakpoint) armed.push(Object.assign(entry, { breakpoint }))
    }
    return armed
  }

  /**
   * Forgets the breakpoints that stood for Codebook's own requests, once they are removed, so that the page's load arms its stops anew; a stop that paused keeps its own.
   * Called by {@link ConfiguredBrowserRun} around that removal: `remove` does it.
   * @param remove - Removes the breakpoints.
   * @example await pageStops.endFirstRuns(async () => { … })
   */
  async endFirstRuns(remove: () => Promise<void>): Promise<void> {
    await remove()
    for (const entry of this.entries)
      if (entry.operationIndex === 0 && isWaiting(entry))
        entry.breakpoint = undefined
    await this.endStarts()
  }

  /**
   * Lists the stops of the entry load that did not pause yet, each with a way to ask what is known of it.
   * Called by {@link ConfiguredBrowserRun} while the entry page loads: to end the load, and to word a stop that was not reached.
   * @example pageStops.entryStopsAhead()[0]?.place // => 'app/reception/page.tsx:12'
   */
  entryStopsAhead(): EntryStopAhead[] {
    return this.entries
      .filter((entry) => entry.operationIndex === 0 && isWaiting(entry))
      .map((entry) => ({
        declaredIndex: entry.index,
        participant: entry.stop.participant,
        place: `${entry.stop.source.path}:${entry.stop.source.line}`,
        isPagesStop: false,
        breakpoint: entry.breakpoint,
        known: () => ({
          isExplained: isExplained(entry),
          words: [...this.knownOf(entry), ...this.leftEntryWords()],
        }),
      }))
  }

  /**
   * Passes over stops that the run goes on without: no hit is theirs any more, and no script is held for them.
   * Called by {@link ConfiguredBrowserRun} once their breakpoints are gone and the reasons told.
   * @param indexes - The declared indexes of the stops, those of other stops of the run included.
   * @example await pageStops.passOver(new Set([2]))
   */
  async passOver(indexes: ReadonlySet<StopIndex>): Promise<void> {
    for (const entry of this.entries)
      if (indexes.has(entry.index) && isWaiting(entry)) entry.givenUp = 'gone'
    await this.endStarts()
  }

  /**
   * Has the server held at the first lines of its scripts for a stop in a route handler too, where only the paused script tells which module it is.
   * Called by {@link ConfiguredBrowserRun} before it arms the stop; the stop itself stays the run's.
   * @example await pageStops.armHandlerStart(entry)
   */
  async armHandlerStart(entry: RouteHandlerStop): Promise<void> {
    await this.readers.handlers?.starts.arm(entry)
  }

  /**
   * Proves what a pause at the breakpoint of a stop in a route handler is, before the run asks which request it serves.
   * Called by {@link ConfiguredBrowserRun} for each such hit, in its turn.
   * @param entry - The stop.
   * @param event - The `stopped` event.
   * @param held - The pause behind it.
   * @returns
   * - The handler's route, where Next told it, and the module, from which the stop is sealed
   * - `unproven` when a page or nobody known called the line; the reason stays with the stop
   * - `undefined` in a run on webpack, where the script's address and Next's frames tell it
   * @example await pageStops.handlerAt(entry, event, held) // => { kind: 'route-handler', route: '/api/orders', proven: { bundle, … } }
   */
  async handlerAt(
    entry: RouteHandlerStop,
    event: DebugProtocol.Event,
    held: HeldPause,
  ): Promise<
    | {
        kind: 'route-handler'
        route: string | undefined
        proven: ProvenModule | undefined
      }
    | { kind: 'unproven' }
    | undefined
  > {
    const { handlers } = this.readers
    if (!handlers) return undefined
    const module = await handlers.modules.moduleAt(entry, 'server', held)
    const caller =
      module.kind === 'module'
        ? await handlers.modules.callerAt(module, event, held, false)
        : module
    if (module.kind === 'module' && caller.kind === 'route-handler')
      return { ...caller, proven: module.proven }
    this.unproven(
      entry,
      caller.kind === 'unproven'
        ? caller
        : { reason: 'page-code', detail: caller.route ?? '' },
    )
    return { kind: 'unproven' }
  }

  /** Says what a run on Turbopack knows of a stop in a route handler that no request reached, after the possible causes; nothing on webpack. Called by {@link ConfiguredBrowserRun}. @example pageStops.missedHandlerText(entry) // => ' The server loaded the file, and the debugger found no code at the line.' */
  missedHandlerText(entry: RouteHandlerStop): string {
    return (this.readers.handlers?.modules.missedSentences(entry) ?? [])
      .map((sentence) => ` ${sentence}`)
      .join('')
  }

  /**
   * Notes that the page loaded a script: the first load of a waiting stop's file tells later whether the file came with the operation, and with which page it came where the browser was on its way to one.
   * Called for every script the page announces.
   * @param scriptUrl - The script's address.
   * @example pageStops.noteScript('webpack-internal:///(app-pages-browser)/./components/order-form.tsx')
   */
  noteScript(scriptUrl: string): void {
    this.readers.modules.noteScript(scriptUrl, this.entries)
    if (!this.pageOfScript.has(scriptUrl))
      this.pageOfScript.set(scriptUrl, this.way.moment(0)?.ahead)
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
    if (!entry) return this.holdsPage && !event.body?.hitBreakpointIds?.length
    // The editor sets a server stop's breakpoint in the page, too, where React's copy of the file can stop at it after the stop was shown.
    if (entry.stop.participant !== 'browser') return !isWaiting(entry)
    // While the learner reads this very stop, a further event is the debugger's news about the same pause.
    return isWaiting(entry) || !this.host.participants.browser.stopped
  }

  /** Says whether the page stands at the start of a module in which a stop waits, where this run holds it. @example pageStops.isModuleStart(held.event) */
  isModuleStart(event: Protocol.Debugger.PausedEvent): boolean {
    return this.holdsPage && this.readers.starts.isStart(event)
  }

  /**
   * Has the editor open no file for a `stopped` that is this run holding a runtime at the first line of a script ({@link keepPausedFileClosed}).
   * Called by {@link ConfiguredBrowserRun} as the event arrives, before the editor hears of it.
   * @param name - The runtime that paused.
   * @param body - The `stopped` event's body, changed in place.
   * @example pageStops.hideHold('server', event.body)
   */
  hideHold(name: Participant, body: DebugProtocol.StoppedEvent['body']): void {
    if (this.isHold(name, body)) keepPausedFileClosed(body)
  }

  /** Says whether a `stopped` is such a hold. The runtime's own report of the pause comes on another channel and can be late: then the event itself decides, which names no breakpoint of the editor. The learner's Pause and a `debugger` statement give another reason. Called by {@link hideHold}. */
  private isHold(
    name: Participant,
    body: DebugProtocol.StoppedEvent['body'],
  ): boolean {
    const { starts } = this.readers
    if (
      name !== starts.participant ||
      body.reason !== 'breakpoint' ||
      body.hitBreakpointIds?.length
    )
      return false
    const held = this.host.heldPauseOf(name)
    return held ? starts.isStart(held.event) : starts.isArmed
  }

  /**
   * Ends the holding of a runtime at the first lines of its scripts when no stop needs it any more, so that a page's scripts load as fast as without the run.
   * Called once a stop was shown, and by {@link ConfiguredBrowserRun} once stops were given up.
   * @example await pageStops.endStarts()
   */
  async endStarts(): Promise<void> {
    await this.readers.starts.endWithout(this.entries.filter(isWaiting))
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
    const { modules, starts } = this.readers
    if (name === starts.participant && starts.isStart(held.event)) {
      await starts.goOn(session, event, held, this.entries.filter(isWaiting))
      return true
    }
    if (!entry) return false
    // Neither React's copy of the file nor a stop that was shown or given up can be the learner's pause: such a hit waits for nobody.
    const isCopy = modules.isCopy(entry, name, held)
    if (isCopy || !isWaiting(entry))
      return this.resume(session, event, name, {
        event: isCopy ? 'breakpoint.react-copy' : 'breakpoint.repeat-hit',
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
      const hit = await this.judge(entry, name, event, held, moment)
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
    if (this.isBeforeItsTurn(entry)) return 'before-operation'
    // The page was compiled just now, and the debugger placed the breakpoint past the cited lines: no pause there is this stop's.
    return name === entry.stop.participant &&
      entry.breakpoint?.refusedPlace(session)
      ? 'outside-citation'
      : undefined
  }

  /** Whether what ran comes before the turn of a stop: before the input of its operation, or for the entry load between Codebook's own requests and the load for the learner. Called by {@link unjudgedReasonOf}. */
  private isBeforeItsTurn({ operationIndex }: PageStop): boolean {
    return operationIndex === 0
      ? !this.host.isEntryLoading && this.host.preparationRequest === undefined
      : this.host.operationsDispatched < operationIndex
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
    const { stop, operationIndex } = entry
    const address = this.way.moment(operationIndex)?.address
    const sentences = [
      `Declared stop ${stop.source.path}:${stop.source.line} of the page ${this.keptPageOf(entry)} was not reached in the ${Math.max(ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND, this.way.waitedSeconds(operationIndex))} s after operation ${operationIndex}.`,
    ]
    const isShown = address !== undefined && this.isPageOfStop(entry, address)
    sentences.push(...this.knownOf(entry, isShown && !entry.isGuard))
    if (address !== undefined && !(isShown && !this.host.isOnOtherSite))
      sentences.push(`The browser shows ${this.shownPath()}.`)
    return sentences.join(' ')
  }

  /** Says where the load of the entry page led, for a stop that it did not reach: a redirect, or a page that goes on by itself. Nothing where the page still stands. Called by {@link entryStopsAhead}. */
  private leftEntryWords(): string[] {
    const shown = this.shownPath()
    const asked = this.pathOf(this.entryAddress())
    return shown === asked || this.host.isOnOtherSite
      ? []
      : [
          `The page went on to ${shown} as it loaded: to pause in what runs there, start a new run with that page as its entryPath.`,
        ]
  }

  /** Lists what the run knows of a stop that was not reached: for which other pages its line ran, why each hit was let go on, and what the scripts tell; first of all that a hit was let go on for want of a proof, since that one can have been the page's. Called by {@link notReachedText} and {@link entryStopsAhead}. */
  private knownOf(entry: PageStop, mayComeFromCache = false): string[] {
    const others = entry.resumed.get('other-page') ?? 0
    const letGo = [
      ...(others > 0 ? [otherPagesTextOf(others, mayComeFromCache)] : []),
      ...letGoSentencesOf(entry),
    ]
    const missed = [
      ...this.readers.modules.missedSentences(entry),
      ...(isDataStop(entry) &&
      entry.resumed.size === 0 &&
      !ownProcessWords(entry.stop, entry.sourceText)
        ? [WHERE_DATA_STOPS_PAUSE]
        : []),
    ]
    return entry.unproven.size > 0
      ? [...missed, ...letGo]
      : [...letGo, ...missed]
  }

  /**
   * Gives up a stop whose breakpoint the debugger placed past the lines its citation holds, so the path so far is not lost for one stop.
   * Called by {@link armOne} and by {@link settle}.
   * @returns `false` when the breakpoint was refused for another reason than its place: the run cannot go on then.
   * @throws {@link StopNotPlacedError} for a stop of the entry load: nothing was sent yet, so the declaration is put right first, as a run on webpack asks before the browser opens.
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
    const refusal = new StopNotPlacedError(
      `The first place from ${stop.source.path}:${stop.source.line} on where the debugger can pause is line ${place.line}, and the citation of the stop ends at line ${endLine}: cite the lines up to ${place.line}, or declare the stop on line ${place.line}.`,
    )
    if (entry.operationIndex === 0) throw refusal
    entry.givenUp = 'leaving'
    await this.host.giveUpPageStop(entry, refusal)
    entry.givenUp = 'gone'
    await this.endStarts()
    return true
  }

  /** Makes the waiting stop of one declaration, or refuses it. Without a declared page it waits for the entry page. Called by {@link collect}. */
  private async waitingStopOf(
    root: string,
    stop: ConfiguredStop,
    index: StopIndex,
    declared: string | undefined,
  ): Promise<PageStop> {
    const field = pageFieldOf(index)
    // The path from the application's folder, which leaves it for a file of another package of the repository.
    const modulePath = posix.relative(
      this.host.nextPackageOrRoot.packageRootRelative,
      stop.source.path,
    )
    const isGuard = this.isInGuard(stop, modulePath)
    const page = declared ?? this.pathOfEntry()
    const { route, router } = this.answeringPageOf(declared, field, isGuard)
    // Next's own answer names the route of the entry page, however many pages there are.
    if (declared !== undefined)
      this.refuseUnfitStop(stop, index, field, isGuard)
    const sourcePath = join(root, modulePath)
    // A source that cannot be read is refused by the verification of the sources, as for every stop.
    const sourceText = (await this.host.readStopSourceText(sourcePath)) ?? ''
    if (!isGuard) this.refuseEdgePage(stop, index, sourceText)
    refuseServerOnlyPagesLine(stop, {
      path: modulePath,
      text: sourceText,
      folder: this.pagesFolder,
      pageExtensions: this.host.nextPackageOrRoot.pageExtensions,
    })
    return {
      kind: 'page',
      stop,
      index,
      page,
      isOfEntryPage: declared === undefined,
      isGuard,
      route,
      router,
      isOpen: declared === undefined && !isGuard && !this.fileOf(page),
      operationIndex: afterOperationOf(stop)!,
      sourcePath,
      sourceText,
      packageRelative: modulePath,
      modulePath,
      requestedLine: this.host.windowRequestedLine(stop, sourceText),
      ownIds: new Map(),
      resumed: new Map(),
      unproven: new Map(),
    }
  }

  /** Finds the page that a stop waits for. The entry path needs no page file of its own: a proxy or a rewrite can answer it from another one. Called by {@link waitingStopOf}. */
  private answeringPageOf(
    declared: string | undefined,
    field: string,
    isGuard: boolean,
  ): NextPage {
    return isGuard || declared === undefined
      ? this.likelyPageOf(declared ?? this.pathOfEntry(), isGuard)
      : this.pageOf(declared, field)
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

  /** Refuses a server stop in a page that runs on the Edge runtime, where Turbopack's scripts prove nothing. Called by {@link waitingStopOf}. */
  private refuseEdgePage(
    { source: { path, line }, participant }: ConfiguredStop,
    index: StopIndex,
    sourceText: string,
  ): void {
    if (
      participant === 'server' &&
      this.host.bundler === 'turbopack' &&
      (EDGE_RUNTIME_DECLARATION.test(blankCommentsAndTemplates(sourceText)) ||
        declaresEdgeApiRuntime(sourceText))
    )
      throw edgePageRefusal(`${path}:${line}`, index)
  }

  /** Gives the page that a stop in the proxy names, or the one that a path is likely to be answered by. An address without a page file is taken as it stands: the proxy answers for it too, and the renderer of the page's router judges nothing there. */
  private likelyPageOf(declared: string, isGuard: boolean): NextPage {
    const found = this.fileOf(declared) ?? { route: declared, router: 'app' }
    return isGuard ? { ...found, router: 'app' } : found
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

  /** Whether an address shows the page of a stop, or another one of its route. The entry page keeps the address at which it stood, whatever file answers there. */
  private isPageOfStop(
    { page, isOfEntryPage }: PageStop,
    address: string,
  ): boolean {
    // Until an operation is sent it stands where the run opened it.
    const stoodAt = isOfEntryPage
      ? URL.parse(this.entryStandsAt ?? this.entryAddress())
      : null
    return (
      this.isPage(page, address) ||
      (stoodAt !== null && isPageOf(stoodAt.pathname, address))
    )
  }

  /** The path the run opens first, as it is asked for. */
  private pathOfEntry(): string {
    return new URL(this.entryAddress()).pathname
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

  /** The page of a stop as the journal and the run's words may hold it: a pattern of Next's names no value, and an address is masked as every other one. The first address is one, however its segments are written: only Next's answer gives its route ({@link nameEntryPage}). */
  private keptPageOf({ page, isOfEntryPage }: PageStop): string {
    const isAddress = isOfEntryPage && page === this.pathOfEntry()
    return isPagePattern(page) && !isAddress
      ? page
      : this.pathOf(new URL(page, this.entryAddress()).href)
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

  /** Keeps the ids the debuggers gave each breakpoint, before a removal forgets them. Called at every hit, and by {@link ConfiguredBrowserRun} before a breakpoint goes. @example pageStops.rememberIds() */
  rememberIds(): void {
    for (const { breakpoint, ownIds } of this.entries)
      for (const [sessionId, ids] of breakpoint?.answeredIds() ?? []) {
        const known = ownIds.get(sessionId) ?? new Set<number>()
        for (const id of ids) known.add(id)
        ownIds.set(sessionId, known)
      }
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

  /** Decides what a hit is, once it has its turn: first which code ran, then for which page. Called by {@link settle}. */
  private async judge(
    entry: PageStop,
    name: Participant,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const module = await this.readers.modules.moduleAt(entry, name, held)
    if (module.kind === 'unproven') return this.unproven(entry, module)
    const hit =
      name === 'browser'
        ? this.judgePage(entry, module, held, moment)
        : await this.judgeServer(entry, module, event, held, moment)
    return hit.action === 'pause' && module.proven
      ? { ...hit, proven: module.proven }
      : hit
  }

  /** Notes why nothing proves what ran at a hit; the first one of each reason is journaled with what was seen. Called by {@link judge} and {@link judgeRender}. */
  private unproven(
    { index, unproven }: BreakpointStop,
    { reason, detail }: Pick<Unproven, 'reason' | 'detail'>,
  ): ResumedHit {
    const count = unproven.get(reason) ?? 0
    unproven.set(reason, count + 1)
    if (count === 0)
      this.host.evidence.record('page-stop.unproven', {
        declaredIndex: index,
        reason,
        detail,
      })
    return { action: 'resume', reason: 'unproven' }
  }

  /** Decides what a hit in the page is. Called by {@link judge}. */
  private judgePage(
    entry: PageStop,
    { layer, isFileNew }: FoundModule,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): PausedHit | ResumedHit {
    // Everything the page runs before the first operation is its load, wherever its own code has led it by then.
    if (entry.operationIndex === 0 && PAGE_LAYERS.has(layer))
      return this.pageLoadPause(held.event, moment?.ahead)
    return moment && PAGE_LAYERS.has(layer)
      ? pageHitVerdictOf(
          moment,
          (address) => this.isPageOfStop(entry, address),
          isFileNew,
        )
      : { action: 'resume', reason: 'other-page' }
  }

  /** Decides what a hit in the server is. Called by {@link judge}. */
  private async judgeServer(
    entry: PageStop,
    module: FoundModule,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const { layer } = module
    if (entry.stop.participant === 'browser')
      return {
        action: 'resume',
        reason: await this.ranInServer(entry, layer, event, held),
      }
    if (entry.isGuard || layer === GUARD_LAYER)
      return this.judgeGuard(entry, module, held)
    // The server draws a client component before the page runs it.
    return layer === 'ssr'
      ? { action: 'resume', reason: 'server-copy' }
      : this.judgeOwnCode(entry, module, event, held, moment)
  }

  /** Decides what a hit in the code that the server runs for a page is, by the router whose layer it lies in. Called by {@link judgeServer}. */
  private async judgeOwnCode(
    entry: PageStop,
    module: FoundModule,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const { layer } = module
    if (RENDER_LAYERS.has(layer))
      return this.judgeRender(entry, module, event, held, moment)
    if (DATA_LAYERS.has(layer) && (entry.router === 'pages' || entry.isOpen))
      return this.judgePagesServer(entry, module, event, held, moment)
    return {
      action: 'resume',
      reason: layer === API_LAYER ? 'in-api-route' : 'other-page',
    }
  }

  /** Says where the server ran the line of a stop that is declared for the page: as a component that Next drew there, or in code of its own. Called by {@link judgeServer}. */
  private async ranInServer(
    entry: PageStop,
    layer: string,
    event: DebugProtocol.Event,
    held: HeldPause,
  ): Promise<ResumedHit['reason']> {
    const known = SERVER_CODE.get(layer)
    if (known) return known
    if (!DATA_LAYERS.has(layer)) return 'server-run'
    // A list draws its items hundreds of times, each with the same answer.
    if ((entry.resumed.get('server-copy') ?? 0) >= COPIES_ASKED_FOR)
      return 'server-copy'
    return reasonInPagesServer(
      await this.host.pagesVerdictOf(held.event, {
        route: entry.route,
        isBrowserThere: true,
        group: entry.operationIndex,
        threadId: event.body?.threadId,
      }),
    )
  }

  /** Decides what a hit in the server code of a page of the Pages Router is. Called by {@link judgeServer}. */
  private async judgePagesServer(
    entry: PageStop,
    module: FoundModule,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const before = this.judgeBeforePage(entry, module, held)
    // A file that only the rest of Codebook's own request loads was not loaded for the page.
    if (
      before?.action === 'pause' &&
      this.host.preparationRequest === undefined &&
      (await this.host.isOwnPagesRequest(event.body?.threadId))
    )
      return { action: 'resume', reason: 'preparation' }
    if (before) return before
    // What runs once as its file is loaded belongs to no operation.
    return this.readers.modules.isFirstRun(module, held)
      ? this.unproven(entry, { reason: 'module-loading', detail: '' })
      : this.judgeData(entry, event, held, moment)
  }

  /**
   * Judges what a stop can meet before its page is asked for: the first run of its file, which does not come again, and otherwise a request of Codebook's own, as every one is until then.
   * Called by {@link judgePagesServer} and {@link judgeGuard}; a page of the App Router is judged by who calls its code ({@link judgeOwnRequest}).
   * @returns The verdict; `undefined` where the page's own request decides.
   */
  private judgeBeforePage(
    { operationIndex }: PageStop,
    module: FoundModule,
    held: HeldPause,
  ): PausedHit | ResumedHit | undefined {
    if (operationIndex === 0 && this.readers.modules.isFirstRun(module, held))
      return this.firstRunPause(held)
    return this.host.preparationRequest === undefined
      ? undefined
      : { action: 'resume', reason: 'preparation' }
  }

  /** Judges a pause in the project's proxy. One file can serve the proxy and the pages; each stop is declared for one of the two. Called by {@link judgeServer}. */
  private async judgeGuard(
    entry: PageStop,
    module: FoundModule,
    held: HeldPause,
  ): Promise<PausedHit | ResumedHit> {
    if (!entry.isGuard) return { action: 'resume', reason: 'in-guard' }
    if (module.layer !== GUARD_LAYER)
      return { action: 'resume', reason: 'outside-guard' }
    return (
      this.judgeBeforePage(entry, module, held) ?? this.judgeVisit(entry, held)
    )
  }

  /** Judges a pause in the proxy by the request it serves, which only the server can name, and by what the page asked for. Called by {@link judgeGuard}. */
  private async judgeVisit(
    entry: PageStop,
    held: HeldPause,
  ): Promise<PausedHit | ResumedHit> {
    const isPage = (address: string): boolean =>
      this.isPageOfStop(entry, address)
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
    module: FoundModule,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const caller = await this.readers.modules.callerAt(
      module,
      event,
      held,
      // Until the page is asked for, every request is Codebook's own.
      this.host.preparationRequest === undefined,
    )
    const besideThePage = this.judgeOwnRequest(entry, caller, held)
    if (besideThePage) return besideThePage
    if (caller.kind !== 'page') return this.unproven(entry, whyNoPageOf(caller))
    const hit = await this.judgeDrawing(entry, caller, moment)
    return hit.action === 'pause' && module.proven
      ? {
          ...hit,
          execution: caller.isAction ? 'server-action' : 'server-render',
        }
      : hit
  }

  /** Judges for which page the server draws, by the route that Next names and by what the page asked for. Called by {@link judgeRender}. */
  private async judgeDrawing(
    entry: PageStop,
    caller: PageCaller,
    moment: PageMoment | undefined,
  ): Promise<PageStopHitVerdict> {
    const verdict = (): PageStopHitVerdict =>
      renderHitVerdictOf(
        {
          renderedRoute: caller.route,
          isAction: caller.isAction,
          requests: this.way.requestsSince(entry.operationIndex),
          // While the first page is still held back, the one that was asked for stands for it.
          address: moment?.address ?? this.entryAddress(),
          declared: entry.page,
          route: entry.route,
        },
        (address) => this.isPageOfStop(entry, address),
        (address) => this.isPage(entry.route, address),
      )
    const hit = await this.whenRequestArrived(entry, verdict)
    return hit.action === 'pause' &&
      (caller.isUnconfirmed ||
        (entry.operationIndex === 0 && mayServeCodebook(caller)))
      ? { ...hit, basis: 'unconfirmed' }
      : hit
  }

  /**
   * Judges whether the server runs the line for Codebook's own request, or as it loads the file for the first page. What the server still draws for that request can come as late as after an operation, and is no page of the learner's.
   * Called by {@link judgeRender}.
   * @returns The verdict; `undefined` where the page's own request decides.
   */
  private judgeOwnRequest(
    { operationIndex }: PageStop,
    caller: ServerCaller,
    held: HeldPause,
  ): PausedHit | ResumedHit | undefined {
    if (caller.kind !== 'route-handler' && caller.sender === 'codebook')
      return { action: 'resume', reason: 'preparation' }
    return operationIndex === 0 ? this.judgeEntryRun(caller, held) : undefined
  }

  /**
   * Judges what only a stop of the entry load can meet: the first run of its file, which counts in Codebook's own request too since it does not come again, and everything else that such a request runs, which does not count.
   * Called by {@link judgeOwnRequest}.
   * @returns The verdict; `undefined` for the render of the page the learner waits for, and for what is no render.
   */
  private judgeEntryRun(
    caller: ServerCaller,
    held: HeldPause,
  ): PausedHit | ResumedHit | undefined {
    if (caller.kind === 'unproven' && caller.isFirstRun) {
      const pause = this.firstRunPause(held)
      return caller.sender === 'unnamed'
        ? { ...pause, basis: 'unconfirmed' }
        : pause
    }
    return this.host.preparationRequest === undefined
      ? undefined
      : { action: 'resume', reason: 'preparation' }
  }

  /** Makes the pause of a line that runs once, as the server loads its file. Next names no page for it: it is the one that was asked for. Called by {@link judgeEntryRun} and {@link judgeBeforePage}. */
  private firstRunPause(held: HeldPause): PausedHit {
    const { page, basis } = this.entryPause(held.event, {})
    return {
      action: 'pause',
      page,
      basis,
      scope: 'module',
      preparationRequest: this.host.preparationRequest,
    }
  }

  /** Makes the pause of a stop of the entry load in the page. While the browser goes on to another page, a script that came with that one is its code, though the address still reads the page before. Called by {@link judgePage}. */
  private pageLoadPause(
    event: Protocol.Debugger.PausedEvent,
    ahead: string | undefined,
  ): PausedHit {
    const scriptUrl = this.host.participants.browser.scriptUrls.get(
      event.callFrames[0]!.location.scriptId,
    )
    return ahead !== undefined &&
      scriptUrl !== undefined &&
      this.pageOfScript.get(scriptUrl) === ahead
      ? {
          action: 'pause',
          basis: 'navigation',
          page: this.observedPage(ahead, 'navigation'),
        }
      : this.entryPause(event)
  }

  /** Makes the pause of a stop of the entry load, with the page that stands or is asked for. Called by {@link judgePage} and {@link judgeEntryRun}. */
  private entryPause(
    event: Protocol.Debugger.PausedEvent,
    server?: { servedPath?: string },
  ): PausedHit {
    const page = this.standingPage(event, server)
    return { action: 'pause', basis: page.basis, page }
  }

  /** Judges a pause in a Pages Router page's server code by Next's page renderer, then by the page's own request, which tells one page of a route from another. */
  private async judgeData(
    entry: PageStop,
    event: DebugProtocol.Event,
    held: HeldPause,
    moment: PageMoment | undefined,
  ): Promise<PausedHit | ResumedHit> {
    const isPage = (address: string): boolean =>
      this.isPageOfStop(entry, address)
    const { address, hasMoved } = moment ?? { address: '', hasMoved: false }
    const classified = await this.host.pagesVerdictOf(held.event, {
      route: entry.route,
      isBrowserThere: hasMoved || isPage(address),
      group: entry.operationIndex,
      threadId: event.body?.threadId,
    })
    if (classified.action === 'resume')
      return {
        action: 'resume',
        reason: LET_GO_BY_RENDERER[classified.event],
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
      hit,
    }: { entry: PageStop; held: HeldPause; heldMs: number; hit: PausedHit },
  ): Promise<void> {
    const { cookies, proven, execution } = hit
    // The code of a proxy reads the session's cookie and hands it on under any name.
    if (cookies !== undefined) await this.host.hideCookies(cookies)
    const page =
      hit.page ??
      this.observedPage(hit.address, hit.basis, this.knownRouteOf(entry))
    await this.host.settleSealedPage(
      session,
      event,
      name,
      held,
      entry,
      { ...laterPauseOf(entry, hit), page },
      proven?.bundle,
    )
    await this.endStarts()
    this.host.evidence.record('page-stop.published', {
      declaredIndex: entry.index,
      operationIndex: entry.operationIndex,
      participant: name,
      page,
      heldMs,
      ...proven?.facts,
      ...(execution && { execution }),
    })
  }

  /** Gives the route of a stop's page as it may be shown. Without a file of the application it is what the chat declared, which names a value of the learner's when it is a path. Called by {@link publish}. */
  private knownRouteOf({ page, route }: PageStop): string | undefined {
    return isPagePattern(route) || this.fileOf(page) !== undefined
      ? route
      : undefined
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
