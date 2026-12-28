import { EVERY_LARAVEL_SERVER_FAILURE_REASON } from '../constants'
import type {
  DevelopmentApp,
  DevelopmentServerAdapter,
} from '../developmentServerAdapter'
import { StudyError } from '../errors'
import type {
  LaravelEntryAnswer,
  LaravelPlan,
  LaravelServer,
  LaravelServerEnd,
  LaravelServerEvents,
} from '../laravelRunTypes'
import type { ConfiguredRuntimeSnapshot, LaravelRunView } from '../runtime'
import type { Cdp } from '../runtimeSupport/cdp'
import type { PhpRequestStop } from '../utils/configuredBrowserRunHelpers'
import { createApiServerOutputJournal } from '../utils/createApiServerOutputJournal'
import { formatRefusalFailure } from '../utils/formatRefusalFailure'
import {
  laravelEntryRefusal,
  type LaravelVisitor,
} from '../utils/laravelEntryRefusal'
import { matchSignInPath } from '../utils/matchSignInPath'
import { browserOriginOf } from '../utils/ownedApplicationOrigin'
import { presentFieldsOf } from '../utils/presentFieldsOf'
import type { ResolvedPackage } from '../utils/resolveNextPackage'
import { secretsOfSentRequest } from '../utils/secretsOfSentRequest'
import { thrownMessage } from '../utils/thrownMessage'

import { EntryDocument } from './entryDocument'
import { ErrorPages } from './errorPages'
import type { LaravelRunHost } from './laravelRunHost'
import type { LaravelRunParts } from './laravelRunParts'
import { LateSecrets } from './lateSecrets'
import { PhpStops } from './phpStops'
import type { PhpStopsHost } from './phpStopsHost'

/** What the adapter's start told of its launcher and of the page's place. */
type StartedLauncher = Pick<
  Awaited<ReturnType<DevelopmentServerAdapter['start']>>,
  'port' | 'page'
> & { app: DevelopmentApp }

/**
 * The Laravel side of a page's run: the plan and the learner's question before anything starts, PHP's web server beside what the adapter started, the pauses of its PHP, its error pages, and its end.
 *
 * Why it exists: {@link ConfiguredBrowserRun} serves every adapter through one preparation; what only a `laravel-dev` run has stands here, and the run calls it at one place for each step. A run of another adapter has no such object.
 * Created by {@link ConfiguredBrowserRun} for a `laravel-dev` configuration the environment gave the parts for.
 * @example
 * const laravel = new LaravelRun(createLaravelRunHost(run), createPhpStopsHost(run), parts)
 * await laravel.plan(resolvedPackage) // the learner said yes; nothing of the project runs yet
 * const origin = await laravel.serve(started) // 'http://127.0.0.1:52011', and its entry page answered
 */
export class LaravelRun {
  readonly phpStops: PhpStops
  private readonly errorPages: ErrorPages
  private readonly entryDocument: EntryDocument
  private readonly lateSecrets: LateSecrets
  private readonly journalOutput: ReturnType<
    typeof createApiServerOutputJournal
  >
  private state: LaravelRunView['state'] = 'planning'
  private planned?: LaravelPlan
  private server?: LaravelServer
  private viteOrigin?: string
  private leftGroup?: number
  private outputCount = 0

  constructor(
    private readonly host: LaravelRunHost,
    phpStopsHost: PhpStopsHost,
    private readonly parts: LaravelRunParts,
  ) {
    this.phpStops = new PhpStops(
      phpStopsHost,
      () => this.runningServer(),
      () => this.server?.isJudgingBreak ?? false,
    )
    const ofPage = {
      isOwned: (origin: string) => host.isOwned(origin),
      mask: (text: string) => host.maskRunText(text),
    }
    this.entryDocument = new EntryDocument(ofPage)
    this.errorPages = new ErrorPages({
      ...ofPage,
      gate: host.secretFrameGate,
      tell: (sentence) => host.unmetDeclarations.push(sentence),
    })
    this.lateSecrets = new LateSecrets({
      recorded: () => host.snapshots,
      hide: (secrets) => host.hideInRecorded(secrets),
    })
    this.journalOutput = createApiServerOutputJournal(
      (type, detail) => host.evidence.record(type, detail),
      (text) => host.maskRunText(text),
      'laravel-server',
    )
  }

  get adapter(): DevelopmentServerAdapter {
    return this.parts.adapter
  }

  /** What the plan found worth telling at the start, for the run's start notes. */
  get notes(): readonly string[] {
    return this.planned?.notes ?? []
  }

  /** Finds the folder with `artisan`, before the saved session is asked for. @throws `LARAVEL_REFUSED`, `not-laravel` */
  resolvePackage(
    workspace: string,
    packageRoot: string | undefined,
  ): Promise<ResolvedPackage> {
    return this.parts.resolvePackage(workspace, packageRoot)
  }

  /**
   * Plans the start and asks the learner. Nothing of the project ran when it returns.
   * @param resolved - The folder with `artisan`.
   * @returns The stops in PHP, which wait for a request of the page from now on; none for a run with page stops only.
   * @throws The first refusal of the plan, or `LARAVEL_NOT_CONFIRMED`.
   * @example run.routeHandlerStops = await laravel.plan(resolved)
   */
  async plan(resolved: ResolvedPackage): Promise<PhpRequestStop[]> {
    const { abort, definition, options } = this.host
    const plan = await this.parts.plan({
      workspace: options.workspace,
      node: options.node,
      package: resolved,
      configuration: definition.configuration,
      descriptor: definition.descriptor,
      signal: abort.signal,
    })
    this.host.alive()
    this.planned = plan
    // Before the question: a plan that names other stops than the declared ones is no start to ask the learner about.
    const stops = plan.stops.length > 0 ? this.phpStops.collect(plan) : []
    // What the learner typed in an earlier run of this window is hidden in PHP's values too.
    for (const secret of this.host.windowLearnerSecrets()) this.hide(secret)
    this.state = 'confirming'
    // What holds after the answer is what starts, and what the notes of the run say.
    this.planned = await this.host.withSetupBudgetPaused(() =>
      this.parts.confirm(plan, {
        // The question names the run as the chat and the status item do.
        id: options.control?.runId ?? this.host.id,
        signal: abort.signal,
      }),
    )
    this.host.alive()
    this.state = 'starting'
    return stops
  }

  /** Where the modules of Vite come from; `undefined` until it was started, and for a page whose scripts PHP serves. */
  get modulesOrigin(): string | undefined {
    return this.viteOrigin
  }

  /** Whether the run starts a Vite for the page's scripts; `undefined` before the plan is made. */
  get usesVite(): boolean | undefined {
    return this.planned && this.planned.scripts.from === 'dev-server'
  }

  /**
   * Starts PHP beside the started launcher and proves that the entry page answers.
   * @param started - What the adapter's start answered.
   * @returns The page's origin.
   * @throws `LARAVEL_SERVER_FAILED` when PHP does not start, does not answer in time or refuses the page to a run without a session; the run's own failure when a fresh profile meets the sign-in page. The server keeps the time itself, because it alone knows when PHP was started.
   * @example await laravel.serve(started) // => 'http://localhost:52011'
   */
  async serve({ app, page, port }: StartedLauncher): Promise<string> {
    // Nothing is started any more once the run ends: its cleanup looked for a server already.
    this.host.alive()
    if (!this.planned || !page)
      throw new Error(
        'The adapter was started without a plan or a place for the page',
      )
    if (this.usesVite) this.viteOrigin = `http://127.0.0.1:${port}`
    const server = this.parts.createServer({
      plan: this.planned,
      runId: this.host.id,
      origin: page.origin,
      vite: app,
      events: this.eventsOfServer(),
    })
    this.server = server
    await this.proveReady(server, this.host.abort.signal)
    this.state = 'serving'
    return server.origin
  }

  /** Starts PHP and asks the entry page once. Called by {@link serve}. */
  private async proveReady(
    server: LaravelServer,
    signal: AbortSignal,
  ): Promise<void> {
    const ended = server.whenEnded()
    // A server that is lost while it starts says so by its start; here the same news is nobody's yet.
    ended.catch(() => undefined)
    await server.start(signal)
    this.host.alive()
    void ended.then(
      (end) => this.failOnEnd(end),
      (error: unknown) => this.failOnLoss(error),
    )
    this.judgeEntry(
      await server.answerOf(this.entryPath, signal),
      server.origin,
    )
    this.host.alive()
  }

  private get entryPath(): string {
    return this.host.definition.configuration.entryPath ?? '/'
  }

  /**
   * Judges what the entry page answered to a request without a session.
   * A redirect on the page's own origin is ready: the page follows it, as the learner's browser does.
   * @throws `LARAVEL_SERVER_FAILED` for a page that is refused, fails or leads to another site.
   */
  private judgeEntry(answer: LaravelEntryAnswer, origin: string): void {
    // A page can hide itself from a guest, or fail for one: with a saved session its own load in the browser decides ({@link judgeEntryDocument}).
    if (this.host.session === 'saved') return
    if (answer.location?.isOwn)
      this.judgeSignIn(`${origin}${answer.location.path}`, origin)
    this.refuseEntry(answer)
  }

  /**
   * Ends the start when the application refused the entry page to the run's own browser, with what it answered there: the learner's own answer when the browser has their saved session.
   * Called by {@link ConfiguredBrowserRun} once the browser loaded the entry page, before the run waits for the page's conditions.
   * @param cdp - The page's channel.
   * @throws `LARAVEL_SERVER_FAILED` for a page that is not there, refused or failing.
   * @example await laravel.judgeEntryDocument(cdp)
   */
  async judgeEntryDocument(cdp: Pick<Cdp, 'requestQuietly'>): Promise<void> {
    const answer = await this.entryDocument.answer(cdp, this.host.abort.signal)
    if (answer) this.refuseEntry(answer)
  }

  /** Throws the refusal of an entry page that cannot be used. */
  private refuseEntry(answer: LaravelEntryAnswer): void {
    const refusal = laravelEntryRefusal({
      entryPath: this.entryPath,
      answer,
      visitor: this.visitor,
    })
    if (refusal) throw refusal
  }

  /** Whom the application answers in this run. */
  private get visitor(): LaravelVisitor {
    const { definition, freshSignInReason, session } = this.host
    if (session === 'saved') return 'saved-session'
    if (freshSignInReason === 'package-root-fresh-session')
      return 'guest-below-root'
    return 'session' in definition.configuration &&
      definition.configuration.session === 'fresh'
      ? 'declared-guest'
      : 'guest'
  }

  /** Refuses a run without a session whose entry page leads to a declared sign-in path. */
  private judgeSignIn(target: string, origin: string): void {
    const { configuration } = this.host.definition
    const signInPath = matchSignInPath(
      target,
      origin,
      'signInPaths' in configuration ? configuration.signInPaths : undefined,
    )
    if (signInPath !== undefined) this.host.refuseEntryBehindSignIn(signInPath)
  }

  /** Whom PHP's side tells: the pauses go to {@link PhpStops}, everything else ends or feeds the run. */
  private eventsOfServer(): LaravelServerEvents {
    return {
      isOfPage: (stamp) => this.phpStops.isOfPage(stamp),
      judgeHit: (hit) => this.phpStops.judgeHit(hit),
      onHitDropped: (hit): void => this.phpStops.onHitDropped(hit),
      onPause: (pause): void => this.phpStops.onPause(pause),
      onSecrets: (secrets): void => this.lateSecrets.tell(secrets),
      onOutput: (text): void =>
        this.journalOutput({
          sequence: (this.outputCount += 1),
          elapsedMs: this.host.evidence.elapsedMs(),
          text,
        }),
      onForeignMove: (): void =>
        this.host.fail('Manual or competing resume invalidated live pause'),
    }
  }

  /** Fails the run when PHP ended and nobody had asked it to. */
  private failOnEnd({ exitCode, outputTail }: LaravelServerEnd): void {
    const how = exitCode === null ? 'by a signal' : `exit code ${exitCode}`
    this.failServer(
      `PHP's web server ended during the run (${how}): ${outputTail}`,
      'server-exited',
    )
  }

  /** Fails the run when PHP runs on but its debugger can no longer follow it, with the words and the reason the debugger gives. */
  private failOnLoss(error: unknown): void {
    const reason =
      error instanceof StudyError ? error.details?.reason : undefined
    this.failServer(
      thrownMessage(error),
      // An error without a reason of its own is told as what it amounts to for the learner.
      EVERY_LARAVEL_SERVER_FAILURE_REASON.find((known) => known === reason) ??
        'connection-lost',
    )
  }

  /** Fails the run for something that happened to PHP. After a Stop the run takes no failure any more, so the end it asked for itself is told as none. */
  private failServer(
    message: string,
    reason: (typeof EVERY_LARAVEL_SERVER_FAILURE_REASON)[number],
  ): void {
    this.host.fail(
      formatRefusalFailure(
        'LARAVEL_SERVER_FAILED',
        this.host.maskRunText(message),
        reason,
      ),
    )
  }

  private runningServer(): LaravelServer {
    if (!this.server) throw new Error("PHP's web server was not made yet")
    return this.server
  }

  /** The last lines of PHP's output, hidden; empty before PHP was started. */
  private outputTail(): string {
    return this.host.maskRunText(this.server?.outputTail() ?? '')
  }

  /** Hides a text by what is known of the project's secrets. */
  mask(text: string): string {
    return this.parts.mask(text)
  }

  /** Hides a value the learner typed in PHP's values too: `$request` and `$data` hold it. Called before the value reaches the page. */
  hide(secret: string): void {
    this.parts.hide(secret)
  }

  /** Takes a pause the run recorded just now: a secret of a request can have come after the pause was read ({@link LateSecrets}). */
  noteRecorded(snapshot: ConfiguredRuntimeSnapshot): void {
    this.lateSecrets.noteRecorded(snapshot)
  }

  /**
   * Watches what the page's browser sends and gets: the secrets of each request ({@link secretsOfSentRequest}), an error page ({@link ErrorPages}), and the answer that brings the entry page ({@link EntryDocument}).
   * @returns The event names to subscribe.
   * @example events.push(...laravel.watchRequests(cdp))
   */
  watchRequests(cdp: Pick<Cdp, 'on' | 'requestQuietly'>): string[] {
    // Before any answer: the words of an error page can quote what its request brought.
    cdp.on('Network.requestWillBeSentExtraInfo', (sent) => {
      const secrets = secretsOfSentRequest(sent)
      for (const secret of secrets) this.hide(secret)
      this.lateSecrets.tell(secrets)
    })
    return [
      'Network.requestWillBeSentExtraInfo',
      ...this.errorPages.watch(cdp),
      ...this.entryDocument.watch(cdp),
    ]
  }

  /** Tells that the page's main frame committed a document. */
  noteDocument(loaderId: string | undefined): void {
    this.errorPages.noteDocument(loaderId)
  }

  /**
   * Ends PHP with every request that stands in it, before anything the page holds is let go; a second call after a confirmed end does nothing.
   * Called first by the cleanup of {@link ConfiguredBrowserRun}.
   * @throws When a process of PHP's group may still run. Its group is named, and the next Stop tries again.
   * @example await laravel.stop()
   */
  async stop(): Promise<void> {
    if (this.state === 'ended') return
    const { left } = (await this.server?.stop()) ?? {}
    this.leftGroup = left
    if (left !== undefined)
      throw new Error(
        `the end of PHP's process group ${left} could not be confirmed`,
      )
    this.state = 'ended'
  }

  /**
   * Gives the run resource's account of the application.
   * @returns The block; PHP's last lines stand in it only where they may show a cause.
   * @example laravel.view().state // => 'serving'
   */
  view(): LaravelRunView {
    const { configuration } = this.host.definition
    const known = {
      origin: this.server && browserOriginOf(this.server.origin),
      viteOrigin: this.viteOrigin,
      environment:
        'phpServer' in configuration ? configuration.phpServer?.env : undefined,
      outputTail: this.host.needsPhpOutput() ? this.outputTail() : '',
      leftGroup: this.leftGroup,
    }
    return {
      state: this.host.status === 'failed' ? 'failed' : this.state,
      ...this.versions(),
      ...presentFieldsOf(
        known,
        'origin',
        'viteOrigin',
        'environment',
        'outputTail',
        'leftGroup',
      ),
    }
  }

  /** The versions the plan found. */
  private versions(): Pick<
    LaravelRunView,
    'laravelVersion' | 'phpVersion' | 'xdebugVersion'
  > {
    if (!this.planned) return {}
    const { laravelVersion, php } = this.planned
    return {
      laravelVersion,
      phpVersion: php.version,
      ...('xdebug' in php ? { xdebugVersion: php.xdebug.version } : {}),
    }
  }
}
