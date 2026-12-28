import type { Socket } from 'node:net'

import type { DebugProtocol } from '@vscode/debugprotocol'

import { PHP_FIRST_LINES, PHP_FIRST_LINES_MAX_CHARS } from './constants'
import {
  DbgpConnection,
  type DbgpEvent,
  type DbgpFrame,
  type DbgpInit,
  type DbgpPlace,
  type DbgpResume,
} from './dbgpConnection'
import type { DebuggedProcessEnd } from './debuggedProcess'
import { DebugVariableTree } from './debugVariableTree'
import {
  OwnDebugServer,
  type OwnLaunchArguments,
  type OwnProgram,
} from './ownDebugServer'
import type { PhpBreakpoints, PhpHit } from './phpBreakpoints'
import type {
  PhpEvaluator,
  PhpFrame,
  PhpRunOutcome,
  PhpSessionTarget,
  PhpStopReader,
  ShownPhpVariable,
} from './phpDebugTypes'
import { phpFramesOf } from './utils/phpFramesOf'

/** One PHP that connected and is followed, from its connection to its last statement. */
export type ConnectedPhp = {
  readonly connection: DbgpConnection
  readonly processId: number
  /** Counts its breaks; what was read at an earlier one names nothing any more. */
  breaks: number
  /** Whether it was last told to go one step. */
  isStepping: boolean
  /** Whether nobody follows it any more: its connection was given up, or the debugger was taken away from it. */
  isLost: boolean
  /** What it told so far, handled one after the other. */
  work: Promise<void>
}

/** A PHP that waits at a breakpoint of the editor or at the end of a step. */
export type PhpPause<Php extends ConnectedPhp> = {
  /** Counts the pauses of the run; an answer that belongs to an earlier one is dropped. */
  readonly generation: number
  readonly frames: readonly PhpFrame[]
  readonly reader: PhpStopReader
  readonly php: Php
  /** The breakpoints it stands on; none at the end of a step elsewhere. */
  readonly hitIds: number[]
}

/** A place where PHP stands, before anybody decided whether that is a pause. */
export type PhpBreak<Php extends ConnectedPhp> = {
  readonly php: Php
  readonly at: DbgpPlace
  readonly stack: readonly DbgpFrame[]
  /** The breakpoints of the editor that stand there. */
  readonly hits: readonly PhpHit[]
}

/** Why a run ends before PHP did. */
type PhpEndCause = Exclude<PhpRunOutcome['kind'], 'ended' | 'not-started'>
/** The ends that every run of PHP can have alike. */
export type PhpCommonOutcome = Extract<
  PhpRunOutcome,
  { kind: 'stopped' | 'not-started' }
>

/** Requests this debugger does not serve, each with what the learner can do. */
const NOT_SERVED: Readonly<Record<string, string>> = {
  pause:
    'Codebook cannot pause PHP between breakpoints. Stop the run, or wait for its next breakpoint.',
}

/** The words under which the editor folds a row of frames that are not the project's own. */
function originOf(path: string): string {
  const folder = /\/(vendor|\.phpunit)\//.exec(path)?.[1]
  return folder === undefined ? 'outside the project' : `below ${folder}/`
}

/** One frame as the editor lists it; those of a dependency stand back, but never the one PHP is paused in, or the editor would open its caller. */
function stackFrameOf({
  level,
  name,
  path,
  line,
  isDependency,
}: PhpFrame): DebugProtocol.StackFrame {
  const standsBack = isDependency && level > 0
  const source: DebugProtocol.Source | undefined =
    path === undefined
      ? undefined
      : {
          path,
          ...(standsBack
            ? { presentationHint: 'deemphasize', origin: originOf(path) }
            : {}),
        }
  return {
    id: level + 1,
    name,
    line,
    column: 1,
    ...(source ? { source } : {}),
    ...(standsBack ? { presentationHint: 'subtle' } : {}),
  }
}

/** A PHP that just connected, as every debugger of PHP begins with it. Called by the `connect` of each {@link PhpSessionServer}. */
export function connectedPhp(
  connection: DbgpConnection,
  { processId }: DbgpInit,
): ConnectedPhp {
  return {
    connection,
    processId,
    breaks: 0,
    isStepping: false,
    isLost: false,
    work: Promise.resolve(),
  }
}

/**
 * The half every debugger of PHP has: it starts `php` with Xdebug, which connects back over DBGp, gives each connection the editor's breakpoints before anything runs, and shows the pauses one at a time with their frames and values.
 *
 * Why it exists: a test and a web server differ in what a connection is (a process, or one request of a worker), in whose break counts and in what ends the run; how a connection is driven, what the editor is told, and that PHP hears a signal before any connection closes is one matter.
 * Extended by {@link PhpDebugServer} and {@link PhpRequestDebugServer}. The generics are what each keeps of a connection and of a pause, and the ends only its run can have.
 *
 * @example
 * class PhpDebugServer extends PhpSessionServer<TestPhp, TestPause, TestEnd> {}
 */
export abstract class PhpSessionServer<
  Php extends ConnectedPhp,
  Pause extends PhpPause<Php>,
  End extends PhpRunOutcome,
> extends OwnDebugServer<Pause> {
  protected readonly notPaused = 'PHP is not paused.'
  protected readonly waiting: Pause[] = []
  /** Why the run ends before PHP did; the first cause stays. */
  protected cause?: PhpEndCause
  private readonly timers = new Set<NodeJS.Timeout>()
  /** Sentences the Debug Console has shown; a loop would repeat them. */
  private readonly toldSentences = new Set<string>()
  /** The open connections of the run. */
  private readonly connections = new Set<DbgpConnection>()
  private variables?: DebugVariableTree<ShownPhpVariable>
  private pauseCount = 0
  /** How many processes stand at a place that nobody has judged yet. */
  private unjudgedBreaks = 0

  constructor(
    protected readonly target: PhpSessionTarget,
    protected readonly breakpoints: PhpBreakpoints,
  ) {
    super()
  }

  /** Whether a PHP stands somewhere and it is not decided yet whether that is a pause. */
  get isJudgingBreak(): boolean {
    return this.unjudgedBreaks > 0
  }

  /** What the Debug Console calls the code that runs: `A program that the test put into a session of its own …`. */
  protected abstract readonly subject: 'test' | 'application'
  /** Decides over a connection by its first packet; `undefined` closes it without a command. */
  protected abstract connect(
    init: DbgpInit,
    connection: DbgpConnection,
  ): Promise<Php | undefined>
  /** What comes before the program's first statement. @returns Whether PHP gets the breakpoints and goes on; `false` when it stays, or runs on without a debugger. */
  protected abstract open(php: Php): Promise<boolean>
  /** Decides whether PHP pauses where it stands; `undefined` lets it go on. */
  protected abstract judgeBreak(at: PhpBreak<Php>): Promise<Pause | undefined>
  /** Nobody follows a PHP any more: its connection closed without PHP's last word, or cannot be followed. */
  protected abstract onLost(php: Php): void
  /** The end of a PHP that was started and that nobody stopped. */
  protected abstract endOf(end: DebuggedProcessEnd): End
  /** Tells the run its one end. @param leftGroup - The process group in which something outlived `SIGKILL`, when there is one. */
  protected abstract tellOutcome(
    outcome: PhpCommonOutcome | End,
    leftGroup: number | undefined,
  ): void

  /** The last statement of a PHP ran; it can connect again once it goes on. */
  protected onLastStatement(_php: Php): void {}

  protected readonly answers: Readonly<
    Record<string, (args: unknown) => unknown>
  > = {
    setBreakpoints: (args) =>
      this.setBreakpoints(args as DebugProtocol.SetBreakpointsArguments),
    stackTrace: (args) =>
      this.stackTrace(args as DebugProtocol.StackTraceArguments),
    scopes: (args) => this.scopes(args as DebugProtocol.ScopesArguments),
    variables: (args) =>
      this.variablesOf(args as DebugProtocol.VariablesArguments),
    continue: () => this.resume('run'),
    next: () => this.resume('step_over'),
    stepIn: () => this.resume('step_into'),
    stepOut: () => this.resume('step_out'),
  }

  protected refusalFor(command: string): string {
    return (
      NOT_SERVED[command] ??
      `Codebook's PHP debugger does not answer ${command}.`
    )
  }

  private setBreakpoints({
    source,
    breakpoints = [],
  }: DebugProtocol.SetBreakpointsArguments): DebugProtocol.SetBreakpointsResponse['body'] {
    if (!source.path) throw new Error('The breakpoint names no file.')
    const isPhpRunning = this.program !== undefined && !this.paused
    return {
      breakpoints: this.breakpoints.set(source.path, breakpoints, isPhpRunning),
    }
  }

  /** PHP with the run's settings behind the learner's own; its Xdebug connects before the first statement. */
  protected async programFor(
    launch: OwnLaunchArguments,
    port: number,
  ): Promise<OwnProgram> {
    const { target } = this
    return {
      command: target.php,
      args: launch.args,
      cwd: launch.cwd,
      env: {
        ...launch.env,
        PHP_INI_SCAN_DIR: await target.writeSettings(port),
        DBGP_COOKIE: target.connectionToken,
      },
      known: target.mask.knownOutput,
    }
  }

  /** Does something after a time, unless the run is over by then. */
  protected later(delayMs: number, act: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      act()
    }, delayMs)
    this.timers.add(timer)
    return timer
  }

  /** One connection. Whose it is, its first packet says; one that is not of this run gets no command and no answer. */
  protected async greet(socket: Socket, onKnown: () => void): Promise<void> {
    // Nobody is told of a connection before it is the run's.
    let tell: (event: DbgpEvent) => void = () => undefined
    const connection = new DbgpConnection(socket, (event) => tell(event))
    const php = await this.connect(await connection.init, connection)
    if (!php) throw new Error('A connection that is not followed.')
    onKnown()
    this.connections.add(connection)
    tell = (event): void => this.follow(php, () => this.handle(php, event))
    // It waits: nothing of it runs before it has the breakpoints.
    this.follow(php, async () => {
      if (await this.open(php)) await this.goOn(php, 'run')
    })
  }

  /** Says that a PHP of the run runs on without its debugger, so nobody sees whether it runs over a stop. */
  protected tellUnfollowed(sentence: string): void {
    this.tellOnce(sentence)
  }

  /** Handles what a PHP told behind what it told before. One that cannot be followed any more is given up. */
  protected follow(php: Php, work: () => Promise<void>): void {
    php.work = php.work.then(work).catch((error: unknown) => {
      if (this.isEnding || this.hasEnded || php.isLost) return
      if (!php.connection.isClosed)
        this.tellUnfollowed(
          `Codebook cannot follow PHP process ${php.processId} any more: ${String(error)}`,
        )
      this.lose(php)
    })
  }

  private lose(php: Php): void {
    if (php.isLost || this.hasEnded) return
    php.isLost = true
    this.onLost(php)
  }

  /** Gives a paused PHP the breakpoints that changed and lets it go on. When the run is ending it stays, and the signal finds it here. */
  protected async goOn(php: Php, how: DbgpResume): Promise<void> {
    await this.breakpoints.applyTo(php.connection, (sentence) =>
      this.tellOnce(sentence),
    )
    if (this.isEnding) return
    php.isStepping = how !== 'run'
    await php.connection.resume(how)
  }

  private async handle(php: Php, event: DbgpEvent): Promise<void> {
    if (event.kind === 'closed') {
      this.connections.delete(php.connection)
      if (!event.sawStopping) this.lose(php)
    } else if (this.isEnding || php.isLost) return
    else if (event.kind === 'resolved')
      this.tellChanged(
        this.breakpoints.resolved(php.connection, event.id, event.line),
      )
    else if (event.kind === 'break') await this.takeBreak(php, event.at)
    else await this.letEnd(php)
  }

  /** The last statement ran: PHP ends with its own exit code once it goes on, and the end is told by the process. */
  private async letEnd(php: Php): Promise<void> {
    this.onLastStatement(php)
    await php.connection.resume('run')
  }

  /** Tells the editor what became of breakpoints, and the Debug Console why one pauses nowhere. */
  private tellChanged(breakpoints: readonly DebugProtocol.Breakpoint[]): void {
    for (const breakpoint of breakpoints) {
      this.sendEvent('breakpoint', { reason: 'changed', breakpoint })
      if (breakpoint.message) this.tellOnce(breakpoint.message)
    }
  }

  /** PHP stands somewhere: a pause when the run says so, else it goes on. */
  private async takeBreak(php: Php, at: DbgpPlace): Promise<void> {
    const { connection }: ConnectedPhp = php
    php.breaks += 1
    this.unjudgedBreaks += 1
    let pause: Pause | undefined
    try {
      const stack = await connection.stack()
      const hits = this.breakpoints.hitsAt(at)
      pause = await this.judgeBreak({ php, at, stack, hits })
    } finally {
      this.unjudgedBreaks -= 1
    }
    if (this.isEnding) return
    if (pause) this.addPause(pause)
    else await this.goOn(php, 'run')
  }

  /**
   * Makes the pause of a place where PHP stands.
   * @param reader - Reads its values ({@link PhpSessionServer.readerOf}).
   * @param shown - The breakpoints that make it a pause; none at the end of a step.
   */
  protected pauseAt(
    { php, stack }: PhpBreak<Php>,
    reader: PhpStopReader,
    shown: readonly PhpHit[],
  ): PhpPause<Php> {
    return {
      generation: (this.pauseCount += 1),
      // The reader keeps the places PHP told: by them it finds a frame in PHP's own trace.
      frames: phpFramesOf(
        stack.map((frame) => this.shown(frame)),
        this.target.projectRoot,
      ),
      reader,
      php,
      hitIds: shown.map(({ breakpointId }) => breakpointId),
    }
  }

  /** Gives a frame the place somebody wrote, when PHP runs a copy of it. */
  private shown(frame: DbgpFrame): DbgpFrame {
    const { path, line } = frame
    if (path === undefined) return frame
    return { ...frame, ...this.target.copies?.sourceOf({ path, line }) }
  }

  /** Makes the reader of the place where PHP stands; once it went on, the reader gives nothing, also at a later pause. */
  protected readerOf({ php, stack }: PhpBreak<Php>): PhpStopReader {
    const { breaks, connection }: ConnectedPhp = php
    const evaluator: PhpEvaluator = {
      stack,
      evaluate: async (expression) => {
        if (php.breaks !== breaks) throw new Error(this.notPaused)
        return connection.evaluate(expression)
      },
    }
    return this.target.createReader(evaluator)
  }

  protected publishPause(): void {
    const { paused } = this
    if (!paused) return
    this.releaseOutputs()
    this.variables = new DebugVariableTree((shown) => shown)
    const { hitIds } = paused
    this.sendEvent('stopped', {
      ...(hitIds.length > 0
        ? { reason: 'breakpoint', hitBreakpointIds: hitIds }
        : { reason: 'step' }),
      threadId: this.thread().id,
      allThreadsStopped: false,
    })
  }

  private stackTrace({
    startFrame = 0,
    levels = 0,
  }: DebugProtocol.StackTraceArguments): DebugProtocol.StackTraceResponse['body'] {
    const { frames } = this.requirePause()
    // No number of levels asks for all of them.
    const end = levels > 0 ? startFrame + levels : undefined
    return {
      totalFrames: frames.length,
      stackFrames: frames.slice(startFrame, end).map(stackFrameOf),
    }
  }

  /** The scopes of a frame, 1 being the paused one. */
  private async scopes({
    frameId,
  }: DebugProtocol.ScopesArguments): Promise<
    DebugProtocol.ScopesResponse['body']
  > {
    const { reader } = this.requirePause()
    const { variables } = this
    if (!variables) throw new Error(this.notPaused)
    const scopes = await reader.scopes(frameId - 1)
    return {
      scopes: scopes.map((scope) => ({
        name: scope.name,
        expensive: false,
        variablesReference: variables.reference(() => scope.read()),
      })),
    }
  }

  private async variablesOf({
    variablesReference,
  }: DebugProtocol.VariablesArguments): Promise<
    DebugProtocol.VariablesResponse['body']
  > {
    this.requirePause()
    if (!this.variables) throw new Error(this.notPaused)
    return { variables: await this.variables.childrenOf(variablesReference) }
  }

  /** Lets the paused PHP go on. Answered once PHP was told: it may run longer than the editor waits for an answer. */
  private resume(
    how: DbgpResume,
  ): Promise<DebugProtocol.ContinueResponse['body']> {
    return this.leavePause(({ php }) => this.goOn(php, how))
  }

  protected end(): void {
    this.settle('stopped')
  }

  /** Ends the run for one cause; the first one stays. PHP is told by a signal before any connection closes, since one that is closed would let it run on. */
  protected settle(cause: PhpEndCause): void {
    if (this.cause || this.isOver()) return
    this.cause = cause
    this.isEnding = true
    const { program } = this
    if (!program) {
      this.finish(undefined)
      return
    }
    if (program.askToEnd() && cause === 'stopped')
      this.tellConsole(
        `Codebook sent SIGTERM to PHP and to every program of its process group; what is left there after 5 seconds is killed. A program that the ${this.subject} put into a session of its own runs on.`,
      )
    this.waiting.length = 0
  }

  /** Whether PHP ended by itself and is told as it ended; not while a process of it still waits at a pause, unless that one ends with it. */
  private isOver(): boolean {
    const waitsForPause = this.paused !== undefined && !this.endsWithLeader
    return (
      this.hasEnded || (this.program?.hasExited() === true && !waitsForPause)
    )
  }

  protected override stopServing(): void {
    for (const timer of this.timers) clearTimeout(timer)
    super.stopServing()
  }

  protected finish(
    end: DebuggedProcessEnd | undefined,
    startError?: Error,
  ): void {
    if (this.hasEnded) return
    this.stopServing()
    const outcome = this.outcomeOf(end, startError)
    const { leftGroup, exitCode }: Partial<DebuggedProcessEnd> = end ?? {}
    // An end before `configurationDone` is the editor's: nothing was to run yet, and the launch says why.
    if (end || startError || this.isStarting)
      this.tellOutcome(outcome, leftGroup)
    this.isStarting = false
    if (outcome.kind === 'ended')
      this.sendEvent('exited', { exitCode: outcome.exitCode })
    this.sendEvent('terminated')
    this.tellExit(exitCode)
    this.leaveConnections(leftGroup)
  }

  /** The last step of an end. While something of the run is left that outlived `SIGKILL`, each PHP stays where it stands until its process ends: a paused one would run on without its debugger once its connection closes. */
  private leaveConnections(leftGroup: number | undefined): void {
    if (leftGroup === undefined) {
      this.closeConnections()
      return
    }
    this.isEnding = true
    for (const connection of this.connections) connection.hold()
  }

  private outcomeOf(
    end: DebuggedProcessEnd | undefined,
    startError: Error | undefined,
  ): PhpCommonOutcome | End {
    if (this.cause === 'stopped')
      return { kind: 'stopped', ...(end ? { exitCode: end.exitCode } : {}) }
    return end
      ? this.endOf(end)
      : {
          kind: 'not-started',
          reason: this.firstLinesOf(startError?.message),
        }
  }

  /** The beginning of a text the run quotes, its secrets masked. */
  protected firstLinesOf(text = ''): string {
    return this.target.mask
      .hide(text)
      .trim()
      .split('\n')
      .slice(0, PHP_FIRST_LINES)
      .join('\n')
      .slice(0, PHP_FIRST_LINES_MAX_CHARS)
  }

  protected tellOnce(sentence: string): void {
    if (this.toldSentences.has(sentence)) return
    this.toldSentences.add(sentence)
    this.tellConsole(this.target.mask.hide(sentence))
  }
}
