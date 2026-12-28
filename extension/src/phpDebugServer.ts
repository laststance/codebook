import type { Socket } from 'node:net'
import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  PHP_CONNECTION_LOSS_GRACE_MS,
  PHP_CONTACT_TIMEOUT_MS,
  PHP_FIRST_LINES,
  PHP_FIRST_LINES_MAX_CHARS,
} from './constants'
import {
  DbgpConnection,
  type DbgpEvent,
  type DbgpFrame,
  type DbgpPlace,
  type DbgpResume,
} from './dbgpConnection'
import type { DebuggedProcessEnd } from './debuggedProcess'
import { DebugVariableTree } from './debugVariableTree'
import type { DebugThreadId, OneBasedLine } from './domainTypes'
import {
  OwnDebugServer,
  type OwnLaunchArguments,
  type OwnProgram,
} from './ownDebugServer'
import { PhpBreakpoints, type PhpHit } from './phpBreakpoints'
import type {
  PausedPhp,
  PhpDebugTarget,
  PhpEvaluator,
  PhpFrame,
  PhpProcess,
  PhpRunningTest,
  PhpRunOutcome,
  PhpStopReader,
  ShownPhpVariable,
} from './phpDebugTypes'
import { type PhpAdmission, PhpProcesses } from './phpProcesses'
import { isProcessRunning } from './utils/isProcessRunning'
import { phpFramesOf } from './utils/phpFramesOf'

/** One PHP process of the run that connected. */
type ConnectedPhp = {
  readonly connection: DbgpConnection
  process: PhpProcess
  /** The number of its process in the editor. */
  readonly threadId: DebugThreadId
  /** The stack it connected with; empty before the process's first statement. */
  atStart: readonly DbgpFrame[]
  /** Counts its breaks; what was read at an earlier one names nothing any more. */
  breaks: number
  /** Whether it was last told to go one step. */
  isStepping: boolean
  /** Whether its connection was given up. */
  isLost: boolean
  /** What it told so far, handled one after the other. */
  work: Promise<void>
}

/** A process that waits at a breakpoint of the editor or at the end of a step. */
type PhpPause = PausedPhp & {
  readonly php: ConnectedPhp
  /** The breakpoints it stands on; none at the end of a step elsewhere. */
  readonly hitIds: number[]
}

/** Why the run ends before PHP did. */
type PhpEndCause = Exclude<PhpRunOutcome['kind'], 'ended' | 'not-started'>

/** Why a process of the run is not followed, for the Debug Console. */
const NOT_FOLLOWED: Readonly<
  Record<Exclude<PhpAdmission, 'admitted' | 'stranger'>, string>
> = {
  second: 'it connected again while its first connection is open',
  'other-group':
    'it left the process group of the test, so Stop would not end it',
}

/** Requests this debugger does not serve, each with what the learner can do. */
const NOT_SERVED: Readonly<Record<string, string>> = {
  pause:
    'Codebook cannot pause PHP between breakpoints. Stop the run, or wait for its next breakpoint.',
}

/** What the Debug Console says when the run is stopped. */
const ENDS_AS_KILLED =
  'Codebook sent SIGTERM to PHP and to every program of its process group; what is left there after 5 seconds is killed. A program that the test put into a session of its own runs on.'

function isDeclared({ declaredStopIndex }: PhpHit): boolean {
  return declaredStopIndex !== undefined
}

/** The process group in which something outlived `SIGKILL`, when there is one. */
function leftGroupOf(
  end: DebuggedProcessEnd | undefined,
): Pick<PhpRunOutcome, 'leftGroup'> {
  return end?.leftGroup === undefined ? {} : { leftGroup: end.leftGroup }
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

/**
 * Codebook's PHP debugger: the DAP server that stands where `lldb-dap` stands in a compiled language's run. It starts `php` with Xdebug, which connects back over DBGp, and shows the pauses of that run's processes one at a time.
 *
 * Why it exists: the editor brings no PHP debugger, and a test run is more than one process: PHPUnit's own, an isolated test, forks and other programs, each with a connection of its own. A declared stop is a pause only in the runner or an isolated test while the chosen test runs; everywhere else the program goes on and the stop is counted. Whatever ends the run, one {@link PhpRunOutcome} is told, after the process group was cleared and before the editor hears of an end.
 * Created by {@link OwnedPhpTestRun} for one launch; what it shares with the Bash debugger is {@link OwnDebugServer}.
 *
 * @example
 * const server = new PhpDebugServer(target)
 * server.onStdout((frame) => adapter.read(frame))
 * server.writeStdin(encodeDapMessage({ seq: 1, type: 'request', command: 'initialize' }))
 */
export class PhpDebugServer extends OwnDebugServer<PhpPause> {
  protected readonly notPaused = 'PHP is not paused.'
  protected readonly waiting: PhpPause[] = []
  private readonly processes: PhpProcesses
  private readonly breakpoints: PhpBreakpoints
  /** How often each declared stop was run over outside the chosen test. */
  private readonly passedStops = new Map<number, number>()
  private readonly timers = new Set<NodeJS.Timeout>()
  /** The looks at a process that lost its connection, by its id, until each is due. */
  private readonly losses = new Map<number, NodeJS.Timeout>()
  /** Sentences the Debug Console has shown; a loop would repeat them. */
  private readonly toldSentences = new Set<string>()
  /** The open connections of the run. */
  private readonly connections = new Set<DbgpConnection>()
  private variables?: DebugVariableTree<ShownPhpVariable>
  /** What PHP wrote before Xdebug connected. */
  private firstOutput = ''
  private hasContact = false
  private pauseCount = 0
  /** Whether a process of the run runs without its debugger, so a stop in it is not seen. */
  private hasUnfollowed = false
  private cause?: PhpEndCause

  constructor(private readonly target: PhpDebugTarget) {
    super()
    this.processes = new PhpProcesses(target.connectionToken)
    this.breakpoints = new PhpBreakpoints(target.stops, target.hasChanged)
  }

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

  protected override onProgramStarted(processId: number): void {
    this.later(PHP_CONTACT_TIMEOUT_MS, () => {
      if (!this.hasContact) this.settle('no-contact')
    })
    this.target.onStarted(processId)
  }

  /** A process PHP forked can hold the connection of one that was killed at its pause, so that pause is over with the process. */
  protected override hasPauseLeft(): boolean {
    return this.waiting.some(({ process }) => process.processId !== this.pid)
  }

  /** Does something after a time, unless the run is over by then. */
  private later(delayMs: number, act: () => void): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.timers.delete(timer)
      act()
    }, delayMs)
    this.timers.add(timer)
    return timer
  }

  protected override sendOutput(
    category: 'stdout' | 'stderr',
    output: string,
  ): void {
    if (!this.hasContact && this.firstOutput.length < PHP_FIRST_LINES_MAX_CHARS)
      this.firstOutput += output
    super.sendOutput(category, output)
  }

  /** One connection. Whose it is, its first packet says; one that is not of this run gets no command and no answer. */
  protected async greet(socket: Socket, onKnown: () => void): Promise<void> {
    // Nobody is told of a connection before it is the run's.
    let tell: (event: DbgpEvent) => void = () => undefined
    const connection = new DbgpConnection(socket, (event) => tell(event))
    const init = await connection.init
    const { pid } = this
    const { processId } = init
    const admission =
      pid === undefined ? 'stranger' : await this.processes.admit(init, pid)
    if (admission !== 'admitted') {
      // One that was ended while it was checked runs nothing any more.
      if (!connection.isClosed) this.refuse(processId, admission)
      throw new Error('A connection that is not followed.')
    }
    onKnown()
    this.connections.add(connection)
    const php: ConnectedPhp = {
      connection,
      process: {
        processId,
        role: this.processes.roleOf(processId, { atStart: [] }),
      },
      threadId: this.processes.threadIdOf(processId),
      atStart: [],
      breaks: 0,
      isStepping: false,
      isLost: false,
      work: Promise.resolve(),
    }
    tell = (event): void => this.follow(php, () => this.handle(php, event))
    this.follow(php, () => this.begin(php))
  }

  /** Says why a PHP of the run is not followed. Another program is none of the learner's business. */
  private refuse(
    processId: number,
    admission: Exclude<PhpAdmission, 'admitted'>,
  ): void {
    if (admission === 'stranger' || this.isEnding || this.hasEnded) return
    this.tellUnfollowed(
      `Codebook does not follow PHP process ${processId}: ${NOT_FOLLOWED[admission]}. It runs on without a pause, and nobody sees whether it runs over a stop.`,
    )
  }

  /** A PHP of the run runs on without its debugger: the Debug Console says so now, and the run's end that a stop may have been missed. */
  private tellUnfollowed(sentence: string): void {
    this.hasUnfollowed = true
    this.tellOnce(sentence)
  }

  /** Handles what a process told behind what it told before. A process that cannot be followed any more is given up. */
  private follow(php: ConnectedPhp, work: () => Promise<void>): void {
    php.work = php.work.then(work).catch((error: unknown) => {
      if (this.isEnding || this.hasEnded || php.isLost) return
      if (!php.connection.isClosed)
        this.tellUnfollowed(
          `Codebook cannot follow PHP process ${php.process.processId} any more: ${String(error)}`,
        )
      this.lose(php)
    })
  }

  /** A process of the run connected and waits: nothing of it runs before it has the breakpoints. */
  private async begin(php: ConnectedPhp): Promise<void> {
    await php.connection.setFeatures()
    php.atStart = await php.connection.stack()
    if (php.atStart.length === 0) this.takeStart(php.process.processId)
    this.recognize(php)
    if (this.isEnding) return
    if (!this.hasContact) {
      this.hasContact = true
      this.target.onContact()
      this.sendEvent('process', {
        name: this.target.shownName,
        systemProcessId: this.pid,
      })
    }
    await this.goOn(php, 'run')
  }

  /** A PHP is seen from its first statement on, so whatever its process ran before, or lost its connection with, is over. */
  private takeStart(processId: number): void {
    clearTimeout(this.losses.get(processId))
    if (this.program?.hasExited() === false)
      this.processes.succeedRunner(processId, this.pid)
  }

  private recognize(php: ConnectedPhp, now?: readonly DbgpFrame[]): void {
    const { process, atStart } = php
    const { processId } = process
    php.process = {
      processId,
      role: this.processes.roleOf(
        processId,
        now === undefined ? { atStart } : { atStart, now },
      ),
    }
  }

  /** Gives a paused process the breakpoints that changed and lets it go on. When the run is ending it stays, and the signal finds it here. */
  private async goOn(php: ConnectedPhp, how: DbgpResume): Promise<void> {
    this.tellChanged(await this.breakpoints.applyTo(php.connection))
    if (this.isEnding) return
    php.isStepping = how !== 'run'
    await php.connection.resume(how)
  }

  private async handle(php: ConnectedPhp, event: DbgpEvent): Promise<void> {
    if (event.kind === 'closed') {
      this.connections.delete(php.connection)
      if (!event.sawStopping) this.lose(php)
    } else if (this.isEnding || php.isLost) return
    else if (event.kind === 'resolved') this.takeLine(php, event.id, event.line)
    else if (event.kind === 'break') await this.takeBreak(php, event.at)
    else await this.letEnd(php)
  }

  /** The last statement ran: PHP ends with its own exit code once it goes on, and the end is told by the process. */
  private async letEnd(php: ConnectedPhp): Promise<void> {
    this.processes.ended(php.process.processId)
    await php.connection.resume('run')
  }

  /** PHP loaded the file of a breakpoint and put it on a line. */
  private takeLine(php: ConnectedPhp, name: string, line: OneBasedLine): void {
    this.tellChanged(this.breakpoints.resolved(php.connection, name, line))
  }

  /** Tells the editor what became of breakpoints, and the Debug Console why one pauses nowhere. */
  private tellChanged(breakpoints: readonly DebugProtocol.Breakpoint[]): void {
    for (const breakpoint of breakpoints) {
      this.sendEvent('breakpoint', { reason: 'changed', breakpoint })
      if (breakpoint.message) this.tellOnce(breakpoint.message)
    }
  }

  /** PHP stands somewhere: a pause at a breakpoint that counts there and at the end of a step, else it goes on. */
  private async takeBreak(php: ConnectedPhp, at: DbgpPlace): Promise<void> {
    php.breaks += 1
    const stack = await php.connection.stack()
    this.recognize(php, stack)
    const hits = this.breakpoints.hitsAt(at)
    if (!php.isStepping && this.isNobodysBreak(php, hits)) {
      await this.passOver(php, hits)
      return
    }
    const reader = this.target.createReader(this.evaluatorOf(php, stack))
    const { test, doubt } = await this.readTest(php, reader)
    const shown = this.shownHits(php, hits, test)
    if (this.isEnding) return
    if (shown.length === 0 && !php.isStepping) {
      await this.passOver(php, hits, at, doubt)
      return
    }
    if (doubt === undefined) this.countBeside(php, hits, shown)
    this.addPause({
      generation: (this.pauseCount += 1),
      process: php.process,
      frames: phpFramesOf(stack, this.target.projectRoot),
      reader,
      ...(test ? { runningTest: test } : {}),
      php,
      hitIds: shown.map(({ breakpointId }) => breakpointId),
    })
  }

  /** Whether a break needs no look at the running test: nothing of the editor stands there (the program called `xdebug_break`), or only declared stops, which never count in this process. */
  private isNobodysBreak(php: ConnectedPhp, hits: readonly PhpHit[]): boolean {
    return hits.every((hit) => php.process.role === 'other' && isDeclared(hit))
  }

  /** The breakpoints that make a break a pause: the learner's own anywhere, a declared stop only in the runner or an isolated test while the chosen test runs. */
  private shownHits(
    { process }: ConnectedPhp,
    hits: readonly PhpHit[],
    test: PhpRunningTest | undefined,
  ): PhpHit[] {
    const doDeclaredCount = process.role !== 'other' && this.isChosen(test)
    return hits.filter((hit) => doDeclaredCount || !isDeclared(hit))
  }

  /**
   * Lets a process go on from a break that is nobody's pause, and counts the declared stops it ran over outside the chosen test.
   * @param doubt - Why the running test could not be told; nothing is counted then, and the Debug Console says so.
   */
  private async passOver(
    php: ConnectedPhp,
    hits: readonly PhpHit[],
    at?: DbgpPlace,
    doubt?: string,
  ): Promise<void> {
    if (this.isEnding) return
    if (doubt === undefined) this.countPassed(hits)
    else
      this.tellOnce(
        `Codebook could not tell which test runs at ${basename(at?.path ?? '')} line ${at?.line}, so it did not pause there: ${doubt}`,
      )
    await this.goOn(php, 'run')
  }

  /** Counts the declared stops on a line at which only the learner's own breakpoint pauses: they were run over outside the chosen test all the same. A step is no run over a stop. */
  private countBeside(
    php: ConnectedPhp,
    hits: readonly PhpHit[],
    shown: readonly PhpHit[],
  ): void {
    if (!php.isStepping)
      this.countPassed(hits.filter((hit) => !shown.includes(hit)))
  }

  private countPassed(hits: readonly PhpHit[]): void {
    for (const { declaredStopIndex: stopIndex } of hits) {
      if (stopIndex === undefined) continue
      const count = (this.passedStops.get(stopIndex) ?? 0) + 1
      this.passedStops.set(stopIndex, count)
      this.target.onPassed({ stopIndex, count })
    }
  }

  /** Asks a paused process which test it runs; what it cannot say is a doubt, never "no test". */
  private async readTest(
    php: ConnectedPhp,
    reader: PhpStopReader,
  ): Promise<{ test?: PhpRunningTest; doubt?: string }> {
    try {
      const test = await reader.runningTest()
      return test ? { test } : {}
    } catch (error) {
      if (php.connection.isClosed) throw error
      return { doubt: error instanceof Error ? error.message : String(error) }
    }
  }

  private isChosen(test: PhpRunningTest | undefined): boolean {
    const { testClass = test?.testClass, testName } = this.target.test
    return test?.testClass === testClass && test?.testName === testName
  }

  /** What the reader of one pause asks through; once the process went on it gives nothing, also at a later pause. */
  private evaluatorOf(
    php: ConnectedPhp,
    stack: PhpEvaluator['stack'],
  ): PhpEvaluator {
    const { breaks } = php
    return {
      stack,
      evaluate: async (expression) => {
        if (php.breaks !== breaks) throw new Error(this.notPaused)
        return php.connection.evaluate(expression)
      },
    }
  }

  /**
   * A connection closed without PHP's last word, or cannot be followed. Its pause is over at once.
   * A runner or an isolated test that still lives a moment later runs without its debugger, so the run is ended. When it has ended meanwhile, killed or crashed, the run ends as every other. Of another process nothing is said: libraries end a fork this way.
   */
  private lose(php: ConnectedPhp): void {
    if (php.isLost || this.hasEnded) return
    php.isLost = true
    const { role, processId } = php.process
    if (role === 'other') php.connection.close()
    if (php.connection.isClosed) this.processes.lost(processId)
    const pause = this.waiting.find((paused) => paused.php === php)
    if (pause) this.dropPause(pause)
    if (role === 'other') return
    this.losses.set(
      processId,
      this.later(PHP_CONNECTION_LOSS_GRACE_MS, () => {
        void this.judgeLoss(processId)
      }),
    )
  }

  private async judgeLoss(processId: number): Promise<void> {
    const isRunning =
      processId === this.pid
        ? this.program?.hasExited() === false
        : await isProcessRunning(processId)
    if (isRunning) this.settle('connection-lost')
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

  protected thread(): DebugProtocol.Thread {
    const { shownName } = this.target
    const { threadId = 1, process } = this.paused?.php ?? {}
    return {
      id: threadId,
      name:
        process === undefined || process.role === 'runner'
          ? shownName
          : `${shownName} (process ${process.processId})`,
    }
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

  /** Lets the paused process go on. Answered once PHP was told: a test may run longer than the editor waits for an answer. */
  private resume(
    how: DbgpResume,
  ): Promise<DebugProtocol.ContinueResponse['body']> {
    return this.leavePause(({ php }) => this.goOn(php, how))
  }

  protected end(): void {
    this.settle('stopped')
  }

  /** Ends the run for one cause; the first one stays. PHP is told by a signal before any connection closes, since one that is closed would let it run on. */
  private settle(cause: PhpEndCause): void {
    if (this.cause || this.isOver()) return
    this.cause = cause
    this.isEnding = true
    const { program } = this
    if (!program) {
      this.finish(undefined)
      return
    }
    if (program.askToEnd() && cause === 'stopped')
      this.tellConsole(ENDS_AS_KILLED)
    this.waiting.length = 0
  }

  /** Whether PHP ended by itself and is told as it ended; not while a process of it still waits at a pause. */
  private isOver(): boolean {
    return this.hasEnded || (this.program?.hasExited() === true && !this.paused)
  }

  protected finish(
    end: DebuggedProcessEnd | undefined,
    startError?: Error,
  ): void {
    if (this.hasEnded) return
    for (const timer of this.timers) clearTimeout(timer)
    this.stopServing()
    const outcome = this.outcomeOf(end, startError)
    const left = leftGroupOf(end)
    // An end before `configurationDone` is the editor's: nothing was to run yet, and the launch says why.
    if (end || startError || this.isStarting)
      this.target.onOutcome({ ...outcome, ...left })
    this.isStarting = false
    if (outcome.kind === 'ended')
      this.sendEvent('exited', { exitCode: outcome.exitCode })
    this.sendEvent('terminated')
    this.tellExit(end?.exitCode)
    this.leaveConnections(left)
  }

  /** The last step of an end. While something of the run is left that outlived `SIGKILL`, each PHP stays where it stands until its process ends: a paused one would run on without its debugger once its connection closes. */
  private leaveConnections({
    leftGroup,
  }: Pick<PhpRunOutcome, 'leftGroup'>): void {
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
  ): PhpRunOutcome {
    if (this.cause === 'stopped')
      return { kind: 'stopped', ...(end ? { exitCode: end.exitCode } : {}) }
    if (!end)
      return {
        kind: 'not-started',
        reason: this.firstLinesOf(startError?.message),
      }
    if (!this.hasContact) return this.outcomeWithoutContact(end)
    if (this.cause === 'connection-lost') return { kind: 'connection-lost' }
    return {
      kind: 'ended',
      exitCode: end.exitCode,
      ...(this.isEndSeen() ? {} : { isEndUnseen: true }),
    }
  }

  /** Whether every PHP of the run was followed to its end. One that was killed, crashed or not followed may have run over a stop unseen. */
  private isEndSeen(): boolean {
    return this.processes.hasRunnerSaidEnd && !this.hasUnfollowed
  }

  /** PHP ended by itself, with its own exit code, or Codebook ended it when the time was over. */
  private outcomeWithoutContact({
    exitCode,
  }: DebuggedProcessEnd): PhpRunOutcome {
    const firstLines = this.firstLinesOf(this.firstOutput)
    return this.cause
      ? { kind: 'no-contact', firstLines }
      : { kind: 'no-contact', firstLines, exitCode }
  }

  /** The beginning of a text the run quotes, its secrets masked. */
  private firstLinesOf(text = ''): string {
    return this.target.mask
      .hide(text)
      .trim()
      .split('\n')
      .slice(0, PHP_FIRST_LINES)
      .join('\n')
      .slice(0, PHP_FIRST_LINES_MAX_CHARS)
  }

  private tellOnce(sentence: string): void {
    if (this.toldSentences.has(sentence)) return
    this.toldSentences.add(sentence)
    this.tellConsole(this.target.mask.hide(sentence))
  }
}
