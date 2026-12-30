import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type {
  CapturedExtensionStop,
  ExtensionHitOutside,
  ExtensionServerView,
  ResolvedExtensionServer,
  ResolvedExtensionServerStop,
} from './chromeExtensionContracts'
import type { ExtensionContinueArguments } from './chromeExtensionDebugger'
import type {
  ExtensionPause,
  ExtensionPauseSet,
} from './chromeExtensionPauseSet'
import {
  EXTENSION_SERVER_CONTEXT,
  MILLISECONDS_PER_SECOND,
  OWNED_API_SERVER_LOSS_ARBITER_MS,
  NODE_TEST_EXIT_GRACE_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  SERVED_REQUEST_EXPRESSION,
} from './constants'
import type { OneBasedLine, RunId, StopNumber } from './domainTypes'
import { StudyError } from './errors'
import {
  StopBoundElsewhereError,
  type NodeServerArmedStop,
  type NodeServerDebugger,
  type NodeServerDebuggerInput,
  type NodeServerDebuggerPause,
} from './nodeServerDebugger'
import type {
  OwnedApiServer,
  OwnedApiServerExit,
  OwnedApiServerInput,
} from './ownedApiServer'
import { SERVED_REQUEST_PRELOAD } from './runtimeSupport/servedRequestPath'
import { CHROME_EXTENSION_RECOVERY } from './utils/chromeExtensionRecovery'
import type { ExtensionRequestsFact } from './utils/extensionRequestsFact'
import { extensionStopPlace } from './utils/extensionStopPlace'
import {
  isExtensionStopDue,
  sideOfOperation,
  type ExtensionRunMoment,
} from './utils/isExtensionStopDue'
import { isLineOfLearner, isLineOfStop } from './utils/isLineOfStop'
import { isSameFileInAnyCase } from './utils/isSameFileInAnyCase'
import type { NodeServerOrphanRecord } from './utils/nodeServerOrphanRecords'
import { NodeServerResumeRefusedError } from './utils/nodeServerResumeRefusedError'
import {
  servedRequestAnswerOf,
  type ServedRequestAnswer,
} from './utils/servedRequestAnswerOf'
import type { ServedRequestFact } from './utils/servedRequestFact'
import { settledWithin } from './utils/settledWithin'
import { splitSourceLines } from './utils/splitSourceLines'
import { startUnpausedClock } from './utils/unpausedClock'

/** What {@link ExtensionApiServer} uses of the {@link OwnedApiServer} that it starts. */
export type ExtensionServerProcess = Pick<
  OwnedApiServer,
  | 'pid'
  | 'processGroup'
  | 'packageRoot'
  | 'inspectorEndpoint'
  | 'waitForListener'
  | 'whenExited'
  | 'exitError'
  | 'outputTailNow'
  | 'killIfPaused'
  | 'close'
>

/** What the server of an extension run is made of; the product's in {@link createProductExtensionServerParts}, fakes in tests. */
export type ExtensionServerParts = {
  /** Checks the folder, the entry, the loader and the port, and starts nothing; {@link OwnedApiServer.check}. */
  check(
    input: OwnedApiServerInput,
  ): Promise<{ launch(): Promise<ExtensionServerProcess> }>
  createDebugger(input: NodeServerDebuggerInput): NodeServerDebugger
  /** The learner's own Node. */
  node: OwnedApiServerInput['node']
  /** The values of the `.env` files that the server may read by itself. */
  readEnvironmentValues(packageRoot: string): Promise<string[]>
  /** Keeps the process for the next window, in case this one is lost before it ends it. */
  rememberProcess(record: NodeServerOrphanRecord): Promise<void>
  forgetProcess(runId: RunId): Promise<void>
  /** Reads when a process started, by which the next window knows it again. */
  readProcessStart(pid: number): Promise<string | undefined>
  /** Whether the learner has a breakpoint of their own on a line. */
  hasLearnerBreakpointOn(place: { path: string; line: OneBasedLine }): boolean
}

/** What the run tells its server about the extension. */
export type ExtensionApiServerInput = {
  runId: RunId
  /** The opened repository's folder. */
  workspace: string
  server: ResolvedExtensionServer
  parts: ExtensionServerParts
  /** The run's open pauses, those of the extension among them. */
  pauses: ExtensionPauseSet
  /** The declared stops of the extension; in a file that both sides load they pause the server too, and nobody asked for that. */
  extensionStops(): readonly { absolutePath: string; line: OneBasedLine }[]
  /** Reads which request of the extension the paused code works for; `undefined` before the extension's requests are heard. */
  readServed(
    answer: ServedRequestAnswer,
    pausedAtMs: number,
  ): Promise<ServedRequestFact> | undefined
  /** Reads what the extension had sent up to a pause. */
  readRequests(pausedAtMs: number): Promise<ExtensionRequestsFact | undefined>
  assertSourcesUnchanged(): void | Promise<void>
  /** The values that nobody may read, as they stand at the call. */
  secrets(): ReadonlySet<string>
  /** Hides those values in a text. */
  maskKnown(text: string): string
  /** The run's whole masking of a text, private folders included. */
  maskText(text: string): string
  privateRoots: OwnedApiServerInput['privateRoots']
  record(type: string, detail?: unknown): unknown
  /** The server's state or one of its stops changed. */
  onChange(): void
  /** The run cannot go on. */
  onFailure(error: StudyError): void
}

/** A hit that the debugger reported, with the moment at which it came. */
type Arrival = { moment: ExtensionRunMoment | undefined; atMs: number }

/**
 * The extension's own server in a chrome-extension run: one Node process with its debugger, whose pauses stand among those of the extension.
 *
 * Why it exists: a learner who asks what an extension's button does wants to see the route that answers it, in the same run. The process is an {@link OwnedApiServer} and the debugger a {@link NodeServerDebugger}, both as other runs use them; this class knows the rules of an extension run: which stop belongs to which operation, that one is shown once, which request the server answers, and that a paused route never runs on when the run ends.
 * Created by {@link OwnedChromeExtensionRun} for a run that declares `apiServer`; started before Chrome, ended by {@link ExtensionApiServer.end}.
 * @example
 * const server = new ExtensionApiServer(input)
 * await server.start(signal)
 * server.noteMoment({ operation: 0, isReady: false })
 * await server.end('finish')
 */
export class ExtensionApiServer {
  private process?: ExtensionServerProcess
  private launching?: Promise<ExtensionServerProcess>
  private debug?: NodeServerDebugger
  /** Where the debugger says that the stops stand by now; a file that is loaded late binds its stops only then. */
  private placed: readonly NodeServerArmedStop[] = []
  /** The writing of the record for the next window. */
  private remembering?: Promise<void>
  /** Cancels the debugger's waits. A cancelled attach lets go of the process, so this comes only once the process is gone. */
  private readonly debuggerAbort = new AbortController()
  private state: ExtensionServerView['state'] = 'starting'
  private exit?: OwnedApiServerExit
  /** Where the run stood when the server ended by itself. */
  private endedAt?: ExtensionRunMoment
  /** The time that the listener may take, without the time at a pause. */
  private listenClock?: () => number
  private isEnding = false
  /** Whether the run ended the server and all of it. */
  private isGone = false
  private ended?: Promise<void>
  /** Where the run stands; `undefined` until the extension opens. */
  private moment: ExtensionRunMoment | undefined
  /** The hits whose stack is still being read, or whose request is looked up, by the debugger's number. */
  private readonly arrivals = new Map<number, Arrival>()
  /** The hits that are open pauses of the run, by the debugger's number. */
  private readonly open = new Map<
    number,
    { reported: NodeServerDebuggerPause; pause: ExtensionPause }
  >()
  /** The stops that were shown. */
  private readonly taken = new Set<StopNumber>()
  private readonly hitsOutside = new Map<StopNumber, ExtensionHitOutside>()
  private readonly holdTimers = new Map<number, NodeJS.Timeout>()

  constructor(private readonly input: ExtensionApiServerInput) {}

  // ---------------------------------------------------------------- start

  /**
   * Checks what can be checked without starting anything: the folder, the entry, the loader and the port. Called before a build, and again by {@link start}.
   * @throws `NODE_SERVER_SOURCE_REFUSED`, `PORT_UNAVAILABLE`.
   */
  async check(signal: AbortSignal) {
    const { declaration } = this.input.server
    const { check, node } = this.input.parts
    const { workspace, record, privateRoots, maskText, secrets } = this.input
    return check({
      workspace,
      declaration,
      node,
      record,
      signal,
      privateRoots,
      maskText,
      secrets,
      preload: SERVED_REQUEST_PRELOAD,
      now: () => this.listenClock?.() ?? performance.now(),
      // Its own code has ended; only the debugger still holds it.
      onDebuggerDisconnectNotice: () => this.debug?.release(),
    })
  }

  /**
   * Starts the server and waits until it listens: launched at a held entry, attached, every stop set, then released.
   * @param signal - Ends the waits that hold nothing; the run ends the server itself with {@link end}.
   * @throws The refusals of {@link OwnedApiServer}, `STOP_NOT_BOUND` for a stop that the debugger put on another statement.
   * @example await server.start(signal) // the port answers, and nothing of the extension has run yet
   */
  async start(signal: AbortSignal): Promise<void> {
    const checked = await this.check(signal)
    this.assertWanted()
    this.launching = checked.launch()
    const process = await this.launching
    this.process = process
    this.assertWanted()
    this.remembering = this.remember(process)
    void process.whenExited().then((exit) => this.onExited(exit))
    await this.unlessExited(this.attach(process, signal))
    this.assertWanted()
    const clock = startUnpausedClock(this.input.pauses)
    try {
      this.listenClock = clock.elapsedMs
      await process.waitForListener(signal)
    } finally {
      clock.stop()
    }
    this.assertWanted()
    // It can end right after it listens, while its port is still being looked at.
    if (this.exit) throw await process.exitError()
    this.assertStopsPlaced(this.placed)
    this.state = 'listening'
    this.input.onChange()
  }

  /** Attaches the debugger at the held entry, sets every stop and lets the server run. */
  private async attach(
    process: ExtensionServerProcess,
    signal: AbortSignal,
  ): Promise<void> {
    const { runId, workspace, server, parts, record, maskKnown } = this.input
    const endpoint = await process.inspectorEndpoint(signal)
    this.assertWanted()
    const debug = parts.createDebugger({
      runId,
      workspace,
      citedSources: server.stops.map(({ path, text, sha256 }) => ({
        path,
        text,
        hash: sha256,
        lineCount: splitSourceLines(text).length,
      })),
      stops: server.stops.map(targetOf),
      record,
      expressionAtStop: SERVED_REQUEST_EXPRESSION,
      savesLocalsFirst: true,
      maskKnownText: maskKnown,
    })
    this.debug = debug
    const held = this.debuggerAbort.signal
    await debug.attach({
      endpoint,
      packageRoot: process.packageRoot,
      pid: process.pid,
      processGroup: process.processGroup,
      signal: held,
    })
    this.assertWanted()
    debug.subscribe({
      onArrival: (token) => this.onArrival(token),
      onPause: (pause) => void this.onPause(pause),
      onResume: (token) => this.onResume(token),
      onStopsPlaced: (stops) => {
        this.placed = stops
      },
      onEnd: () => void this.onSessionEnd(),
    })
    this.assertStopsPlaced(
      await debug.armStops(server.stops.map(targetOf), held).catch(stopRefusal),
    )
    // From here on the learner's code runs, so nothing may let it go once the run ends.
    this.assertWanted()
    // Ending this wait lets nothing go, so the run's own signal may: no entry is continued once Stop came.
    await debug.releaseEntry(signal)
    debug.setRequestWindow(true)
  }

  /** Refuses a stop that the debugger put on another statement; one whose file is not loaded yet can still be placed. */
  private assertStopsPlaced(stops: readonly NodeServerArmedStop[]): void {
    const elsewhere = stops.find(({ heldBecause }) => heldBecause !== undefined)
    if (elsewhere)
      throw new StudyError(
        'STOP_NOT_BOUND',
        `Stop ${elsewhere.declaredStopIndex + 1} could not be set in the server: ${elsewhere.heldBecause}`,
      )
  }

  /** Keeps the process for the next window; a store that fails costs that alone. */
  private async remember(process: ExtensionServerProcess): Promise<void> {
    const { parts, runId, server } = this.input
    try {
      const [leaderStartedAt, endpoint] = await Promise.all([
        parts.readProcessStart(process.pid),
        process.inspectorEndpoint(this.debuggerAbort.signal),
      ])
      // Without its start time the next window could take another process for it.
      if (leaderStartedAt === undefined) return
      await parts.rememberProcess({
        runId,
        pid: process.pid,
        processGroup: process.processGroup,
        leaderStartedAt,
        cwd: process.packageRoot,
        inspectorPort: Number(new URL(endpoint).port),
        declaredPort: server.declaration.port,
      })
    } catch (error) {
      this.recordFault(error)
    }
  }

  /** Takes the process out of the store, once its record was written, so that none outlives the server. */
  private async forget(): Promise<void> {
    await this.remembering
    await this.input.parts.forgetProcess(this.input.runId)
  }

  /** Ends a wait with the server's own exit, which no debugger reports. */
  private async unlessExited<Value>(work: Promise<Value>): Promise<Value> {
    const { process } = this
    if (!process) return work
    const exited = process.whenExited().then(async () => {
      throw await process.exitError()
    })
    // The loser of the race settles later; it is no unhandled rejection.
    exited.catch(() => undefined)
    work.catch(() => undefined)
    return Promise.race([work, exited])
  }

  private assertWanted(): void {
    if (this.isEnding)
      throw new StudyError('RUNTIME_FAILED', 'The run of the server ended.')
  }

  // ---------------------------------------------------------------- stops

  /** Notes where the run stands: the opening, `ready`, or an operation right before its first input. @example server.noteMoment({ operation: 1, isReady: true }) */
  noteMoment(moment: ExtensionRunMoment): void {
    this.moment = moment
  }

  private onArrival(token: number): void {
    this.arrivals.set(token, { moment: this.moment, atMs: Date.now() })
    this.input.pauses.noteArrival(keyOf(token))
  }

  /** A thread ran on, by whoever: its hit is no pause any more. */
  private onResume(token: number): void {
    this.arrivals.delete(token)
    const known = this.open.get(token)
    this.open.delete(token)
    clearTimeout(this.holdTimers.get(token))
    this.holdTimers.delete(token)
    if (known && this.input.pauses.isCurrent(known.pause))
      this.input.pauses.close(known.pause.sessionId, known.pause.threadId)
    this.input.pauses.settleArrival(keyOf(token))
  }

  private async onPause(reported: NodeServerDebuggerPause): Promise<void> {
    const { token } = reported
    // A debugger that reports a pause without its arrival is judged by now.
    if (!this.arrivals.has(token)) this.onArrival(token)
    try {
      await this.judge(reported)
    } catch (error) {
      this.recordFault(error)
      if (this.isStanding(token)) this.keepLearnerPause(reported)
    } finally {
      this.arrivals.delete(token)
      this.input.pauses.settleArrival(keyOf(token))
    }
  }

  /** Whether a reported hit still stands, and nothing of the run ends. */
  private isStanding(token: number): boolean {
    return !this.isEnding && this.arrivals.has(token)
  }

  /** Decides whose pause a hit is, and what becomes of it. */
  private async judge(reported: NodeServerDebuggerPause): Promise<void> {
    const stop = this.declaredStopOf(reported)
    if (stop === undefined) return this.judgeUndeclared(reported)
    const { token, answerAtStop, heldBecause } = reported
    const { moment, atMs } = this.arrivalOf(token)
    const served = await this.input.readServed(
      servedRequestAnswerOf(answerAtStop),
      atMs,
    )
    if (!this.isStanding(token)) return
    // A hit at another statement says nothing about when the declared line ran.
    if (!this.taken.has(stop.index) && heldBecause === undefined) {
      const at = momentOfRequest(moment, served)
      if (isExtensionStopDue(stop.afterClick, at)) {
        // Taken at its hit: a second one while this is read is a repeat.
        this.taken.add(stop.index)
        return this.keepDeclaredPause(reported, stop, atMs, served)
      }
      this.noteHitOutside(stop, at)
    }
    return this.letGo(reported)
  }

  /** Decides on a pause at no stop of the server: one of the extension's in a file that both load runs on, any other is the learner's. */
  private async judgeUndeclared(
    reported: NodeServerDebuggerPause,
  ): Promise<void> {
    const isOfExtension =
      !reported.learnerRequested && (await this.isStopOfExtension(reported))
    if (!this.isStanding(reported.token)) return
    return isOfExtension
      ? this.letGo(reported)
      : this.keepLearnerPause(reported)
  }

  /** When a hit came, and where the run stood then; now for one whose arrival nobody told. */
  private arrivalOf(token: number): Arrival {
    return this.arrivals.get(token) ?? { moment: this.moment, atMs: Date.now() }
  }

  /** The declared stop that a hit is; `undefined` for any other pause, and for one that the learner asked for. */
  private declaredStopOf({
    declaredStopIndex,
    learnerRequested,
  }: NodeServerDebuggerPause): ResolvedExtensionServerStop | undefined {
    return learnerRequested
      ? undefined
      : this.input.server.stops.find(
          ({ index }) => index - 1 === declaredStopIndex,
        )
  }

  /** Whether the server stands at a stop of the extension, in a file that both load, and the learner has none there. */
  private async isStopOfExtension({
    reason,
    location,
  }: NodeServerDebuggerPause): Promise<boolean> {
    if (reason !== 'breakpoint' || !location || location.synthetic) return false
    const { workspace, parts } = this.input
    const path = join(workspace, location.path)
    const inThisFile = this.input
      .extensionStops()
      .filter(({ absolutePath }) => isSameFileInAnyCase(path, absolutePath))
    if (inThisFile.length === 0) return false
    const text = await readFile(path, 'utf8').catch(() => '')
    return (
      inThisFile.some(({ line }) =>
        isLineOfStop({ path, text, line }, location.line),
      ) &&
      !isLineOfLearner({ path, text }, location.line, (line) =>
        parts.hasLearnerBreakpointOn({ path, line }),
      )
    )
  }

  /** Continues a hit that nobody has to see. Where the learner came first, it stays as their pause. */
  private async letGo(reported: NodeServerDebuggerPause): Promise<void> {
    try {
      await this.debug?.resume(reported, this.debuggerAbort.signal, {
        alone: true,
      })
    } catch (error) {
      const isGone =
        error instanceof NodeServerResumeRefusedError &&
        error.reason === 'superseded'
      if (isGone || !this.isStanding(reported.token)) return
      this.recordFault(error)
      this.keepLearnerPause(reported)
    }
  }

  /** Journals a hit beside the operation of its stop, once per stop and side; the stop stays set. */
  private noteHitOutside(
    { index, path, line, context, afterClick }: ResolvedExtensionServerStop,
    at: ExtensionRunMoment | undefined,
  ): void {
    const side = sideOfOperation(afterClick, at?.operation)
    if (this.hitsOutside.get(index) === side) return
    this.hitsOutside.set(index, side)
    this.input.record('chrome-extension.hit-outside', {
      stopIndex: index,
      path,
      line,
      context,
      ...(at === undefined ? {} : { operation: at.operation }),
    })
  }

  private keepLearnerPause(reported: NodeServerDebuggerPause): void {
    const { token, sessionId, threadId, reason } = reported
    const pause = this.input.pauses.open({
      sessionId,
      threadId,
      context: EXTENSION_SERVER_CONTEXT,
      reason,
      kind: 'learner',
      status: 'not-captured',
      pausedAtMs: this.arrivalOf(token).atMs,
    })
    this.open.set(token, { reported, pause })
  }

  private keepDeclaredPause(
    reported: NodeServerDebuggerPause,
    stop: ResolvedExtensionServerStop,
    pausedAtMs: number,
    served: ServedRequestFact | undefined,
  ): void {
    const { token, sessionId, threadId, reason } = reported
    let finish: () => void = () => undefined
    const captureDone = new Promise<void>((resolve) => {
      finish = resolve
    })
    const pause = this.input.pauses.open({
      sessionId,
      threadId,
      context: EXTENSION_SERVER_CONTEXT,
      reason,
      kind: 'declared',
      stopIndex: stop.index,
      status: 'capturing',
      pausedAtMs,
      ...(served === undefined ? {} : { servesRequest: served }),
      captureDone,
    })
    this.open.set(token, { reported, pause })
    this.startHold(token)
    void this.capture(reported, pause, stop).finally(finish)
  }

  /** Ends the run when a stop is held for longer than any pause may be. */
  private startHold(token: number): void {
    const timer = setTimeout(
      () =>
        this.input.onFailure(
          new StudyError(
            'PAUSE_HOLD_EXPIRED',
            `A stop was held longer than ${REPOSITORY_PAUSE_HOLD_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s.`,
            undefined,
            CHROME_EXTENSION_RECOVERY.pauseHoldExpired(
              REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
            ),
          ),
        ),
      REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
    )
    // A held pause alone never keeps the editor process alive.
    timer.unref?.()
    this.holdTimers.set(token, timer)
  }

  /** Reads the values of a stop and what the extension had sent up to it. */
  private async capture(
    reported: NodeServerDebuggerPause,
    pause: ExtensionPause,
    stop: ResolvedExtensionServerStop,
  ): Promise<void> {
    const { pauses } = this.input
    const reading = this.input
      .readRequests(pause.pausedAtMs)
      .catch(() => undefined)
    let status: ExtensionPause['status'] = 'captured'
    try {
      pause.captured = await this.readCapture(reported, stop)
      // It is shown once; a route that a popup asks every second, or a loop, would stop the server again and again.
      await this.retire(stop)
      pauses.notify()
    } catch (error) {
      if (!pauses.isCurrent(pause)) return
      status = 'capture-failed'
      pause.captureFailure = this.input.maskText(
        error instanceof Error ? error.message : String(error),
      )
      if (error instanceof StudyError) this.input.onFailure(error)
    }
    const requests = await reading
    if (requests) pause.requests = requests
    pause.status = status
    pauses.notify()
  }

  /** Takes the breakpoint of a stop away while its thread still stands, so no other hit is on its way. One that stays costs time alone. */
  private async retire({ index }: ResolvedExtensionServerStop): Promise<void> {
    await this.debug
      ?.retireStop?.(index - 1, this.debuggerAbort.signal)
      .catch((error: unknown) => {
        if (!this.isEnding) this.recordFault(error)
      })
  }

  private async readCapture(
    reported: NodeServerDebuggerPause,
    stop: ResolvedExtensionServerStop,
  ): Promise<CapturedExtensionStop> {
    await this.input.assertSourcesUnchanged()
    if (!this.debug) throw new Error('The debugger of the server is gone.')
    const { line, snapshot } = await this.debug.capture(
      reported,
      this.debuggerAbort.signal,
    )
    await this.input.assertSourcesUnchanged()
    return {
      stopIndex: stop.index,
      path: stop.path,
      ...extensionStopPlace(stop, line),
      context: EXTENSION_SERVER_CONTEXT,
      workerGeneration: 0,
      targetUrl: this.address,
      sha256: stop.sha256,
      capturedAtMs: Date.now(),
      snapshot,
    }
  }

  /** The address under which a replay names the server. */
  get address(): string {
    return `http://127.0.0.1:${this.input.server.declaration.port}/`
  }

  /** Whether continue arguments name a pause of the server. @example server.owns({ participant: 'extension', sessionId, threadId, generation: 3 }) */
  owns({ generation }: ExtensionContinueArguments): boolean {
    return [...this.open.values()].some(
      ({ pause }) => pause.generation === generation,
    )
  }

  /** Finds the declared pause that continue arguments name. @throws `STALE_PAUSE`, also for one that is being continued already, and `LEARNER_PAUSED`. */
  private continuable(args: ExtensionContinueArguments): {
    pause: ExtensionPause
    reported: NodeServerDebuggerPause
  } {
    const pause = this.input.pauses.find(args)
    const entry = [...this.open.values()].find((open) => open.pause === pause)
    if (!entry || entry.pause.resuming) throw stalePause()
    if (entry.pause.kind === 'learner') throw learnerPaused()
    return entry
  }

  /** Continues one declared pause of the server. @throws `STALE_PAUSE`, `LEARNER_PAUSED`, `SOURCE_CHANGED`. */
  async resume(
    args: ExtensionContinueArguments,
    signal: AbortSignal,
  ): Promise<void> {
    const { pause, reported } = this.continuable(args)
    // Claimed before any await, so a second continue of the same pause is stale.
    pause.resuming = true
    try {
      await pause.captureDone
      await this.input.assertSourcesUnchanged()
      if (!this.debug || this.isEnding || !this.input.pauses.isCurrent(pause))
        throw stalePause()
      await this.debug.resume(reported, signal)
      this.onResume(reported.token)
    } catch (error) {
      pause.resuming = false
      if (!(error instanceof NodeServerResumeRefusedError)) throw error
      throw error.reason === 'superseded' ? stalePause() : learnerPaused()
    }
  }

  /** 1-based numbers of the server's stops that were not shown. */
  stopsNotReached(): StopNumber[] {
    return this.input.server.stops
      .filter(({ index }) => !this.taken.has(index))
      .map(({ index }) => index)
  }

  /** What is known of a stop that was not shown: its line ran beside its operation, or the server had ended. */
  whyMissed(
    index: StopNumber,
  ): ExtensionHitOutside | 'server-ended' | undefined {
    const known = this.hitsOutside.get(index)
    if (known !== undefined || !this.hasEnded) return known
    const stop = this.input.server.stops.find((one) => one.index === index)
    // The server was there for the operation of a stop that comes before its end.
    const couldStillCome =
      stop !== undefined &&
      (stop.afterClick === undefined ||
        this.endedAt === undefined ||
        stop.afterClick >= this.endedAt.operation)
    return couldStillCome ? 'server-ended' : undefined
  }

  // ---------------------------------------------------------------- end

  /** Whether the process ended by itself. */
  get hasEnded(): boolean {
    return this.state === 'ended'
  }

  /** How the process ended by itself, with its last output; `undefined` while it runs. */
  get exitFact(): OwnedApiServerExit | undefined {
    return this.exit
  }

  /** How the server stands now. */
  view(): ExtensionServerView {
    const { packageRoot, entry, port } = this.input.server.declaration
    const outputTail = this.exit?.outputTail ?? this.process?.outputTailNow()
    return {
      packageRoot,
      entry,
      port,
      state: this.isGone ? 'ended' : this.state,
      ...(this.exit && {
        exit: { exitCode: this.exit.exitCode, signal: this.exit.signal },
      }),
      ...(outputTail ? { outputTail } : {}),
    }
  }

  /** The process ended: the run goes on without it, unless it ends itself. */
  private onExited(exit: OwnedApiServerExit): void {
    if (this.isEnding || this.exit) return
    this.exit = exit
    this.endedAt = this.moment
    const wasListening = this.state === 'listening'
    this.state = 'ended'
    this.input.record('chrome-extension.server-ended', {
      exitCode: exit.exitCode,
      signal: exit.signal,
    })
    for (const token of [...this.open.keys(), ...this.arrivals.keys()])
      this.onResume(token)
    // The record of the process stays until {@link endOnce} has seen its whole group gone: what the server had started can live on.
    // Before it listened, the start itself tells of the exit.
    if (wasListening) this.input.onChange()
  }

  /** The debug session ended. A process that ends takes its session with it, so its exit is waited for a moment; one that lives on without a debugger ends the run. */
  private async onSessionEnd(): Promise<void> {
    if (this.isEnding || this.exit || !this.process) return
    await Promise.race([
      this.process.whenExited(),
      delay(OWNED_API_SERVER_LOSS_ARBITER_MS),
    ])
    if (this.isEnding || this.exit) return
    this.input.onFailure(
      new StudyError(
        'RUNTIME_FAILED',
        "The debug session of the extension's server ended.",
      ),
    )
  }

  /**
   * Ends the server and everything of it. Safe to call again: a second call joins the first, or tries again when the process could not be confirmed gone.
   * @param manner - `kill` ends the process before anything lets go of it, so no held entry and no paused route runs on; `finish` lets a server that stands nowhere end by itself.
   * @throws When the process could not be confirmed gone; its debugger then stays attached.
   * @example await server.end('kill')
   */
  end(manner: 'kill' | 'finish'): Promise<void> {
    this.isEnding = true
    this.ended ??= this.endOnce(manner).catch((error: unknown) => {
      this.ended = undefined
      throw error
    })
    return this.ended
  }

  private async endOnce(manner: 'kill' | 'finish'): Promise<void> {
    // A launch under way has a process soon, and it is this run's to end.
    const process =
      this.process ?? (await this.launching?.catch(() => undefined))
    if (process) await this.endProcess(process, manner)
    this.debuggerAbort.abort()
    for (const timer of this.holdTimers.values()) clearTimeout(timer)
    for (const token of [...this.open.keys(), ...this.arrivals.keys()])
      this.onResume(token)
    // The process is gone: what fails from here on leaves nothing running.
    this.isGone = true
    await this.releaseDebugger()
    if (process)
      await this.forget().catch((error: unknown) => this.recordFault(error))
  }

  /** Lets go of the debugger of a process that is gone. One that never answers holds nobody up: the run would else name a process as left that has ended. */
  private async releaseDebugger(): Promise<void> {
    const release = this.debug
      ?.release()
      .catch((error: unknown) => this.recordFault(error))
    if (!(await settledWithin(release, NODE_TEST_EXIT_GRACE_MS)))
      this.recordFault(
        new Error('The debugger of the ended server did not let go in time.'),
      )
  }

  /** Ends the process and its group; also those of a server that ended by itself, since what it had started can live on in the group, and the port is this run's until then. */
  private async endProcess(
    process: ExtensionServerProcess,
    manner: 'kill' | 'finish',
  ): Promise<void> {
    const { debug } = this
    if (manner === 'kill' || this.isHeld()) await process.killIfPaused()
    else await process.close(debug && ((): Promise<void> => debug.release()))
  }

  /** The process that could still be running, for a run that could not confirm its end. */
  get pid(): number | undefined {
    return this.process?.pid
  }

  /** Whether the server stands somewhere, or is about to. */
  private isHeld(): boolean {
    return (
      this.state === 'starting' ||
      this.open.size > 0 ||
      this.arrivals.size > 0 ||
      this.debug?.hasUnreportedPause() === true
    )
  }

  private recordFault(error: unknown): void {
    this.input.record('chrome-extension.debugger-error', {
      message: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Names a hit of the server among the arrivals of the run. */
function keyOf(token: number): string {
  return `${EXTENSION_SERVER_CONTEXT}:${token}`
}

/** The moment to which a hit belongs: a request belongs to the operation that sent it, also when the next one has begun meanwhile; code behind an answer belongs to when it ran. @example momentOfRequest({ operation: 2, isReady: true }, { state: 'named', operation: 1, … }) // => { operation: 1, isReady: true } */
function momentOfRequest(
  moment: ExtensionRunMoment | undefined,
  served: ServedRequestFact | undefined,
): ExtensionRunMoment | undefined {
  return moment && served?.state === 'named' && !served.isAnswered
    ? { ...moment, operation: served.operation }
    : moment
}

/** A stop as the server's debugger sets it: on its line, with no value of its own to read. */
function targetOf(stop: ResolvedExtensionServerStop) {
  return {
    declaredStopIndex: stop.index - 1,
    path: stop.path,
    file: stop.absolutePath,
    line: stop.line,
    column: 1,
    hash: stop.sha256,
    inspections: [],
  }
}

/** Words a stop that the debugger put on another statement as the refusal of the start; any other failure stays as it is. */
function stopRefusal(error: unknown): never {
  if (!(error instanceof StopBoundElsewhereError)) throw error
  throw new StudyError(
    'STOP_NOT_BOUND',
    `A stop could not be set in the server: ${error.message}`,
  )
}

function stalePause(): StudyError {
  return new StudyError(
    'STALE_PAUSE',
    'The stop is no longer paused or its continue arguments are out of date.',
  )
}

function learnerPaused(): StudyError {
  return new StudyError(
    'LEARNER_PAUSED',
    "The learner paused the extension's server; the learner continues it in the editor's debugger.",
    undefined,
    CHROME_EXTENSION_RECOVERY.learnerPaused,
  )
}
