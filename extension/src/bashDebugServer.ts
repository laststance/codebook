import { randomBytes } from 'node:crypto'
import type { Socket } from 'node:net'
import { constants as osConstants } from 'node:os'
import { basename } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  BashBreakpoints,
  type BashDecline,
  type BashHit,
  type LocatedBashFrame,
} from './bashBreakpoints'
import { BASH_DEBUG_HELPER } from './bashDebugHelperPath'
import type { BashStopDoubt } from './bashSourceReads'
import { BashSteps } from './bashSteps'
import { BashStopValues } from './bashStopValues'
import { BashVariableTree } from './bashVariableTree'
import { BASH_NO_CONTACT_EXIT_CODE, BASH_QUESTION_WAIT_MS } from './constants'
import type { DebuggedProcess, DebuggedProcessEnd } from './debuggedProcess'
import type { OneBasedLine } from './domainTypes'
import {
  OwnDebugServer,
  type OwnLaunchArguments,
  type OwnProgram,
} from './ownDebugServer'
import {
  BashFieldReader,
  type BashStepKind,
  type BashStopReport,
  LET_GO,
  PausedBashShell,
  readBashFileReport,
  readBashStopReport,
} from './pausedBashShell'
import { bashCommandReading } from './utils/bashCommandReading'
import type { KnownValueMask } from './utils/createKnownValueMaskStage'
import { describeBashLeftProgram } from './utils/describeBashLeftProgram'
import { describeBashStopDoubt } from './utils/describeBashStopDoubt'
import { isSameSecret } from './utils/isSameSecret'

/** How one run of a script ended. */
export type BashRunEnd = Pick<
  DebuggedProcessEnd,
  'wasAskedToEnd' | 'wasKilled' | 'leftGroup'
> & {
  /** Absent when the end was asked for before Bash was started. */
  exitCode?: number
  /** The breakpoints that may have been reached, never with certain evidence. */
  declined: BashDecline[]
}

/** What {@link BashDebugServer} runs; the arguments, the folder and the environment come with the sealed `launch`. */
export type BashDebugTarget = {
  /** The Bash the script's first line names. */
  bash: string
  /** That line's options, as `-e`. */
  bashOptions: readonly string[]
  /** The script's real path. */
  script: string
  /** How the script is started, which it reads as `$0`. */
  scriptName: string
  /** Its path in the project: how the editor names it, whatever folder it runs in. */
  shownName: string
  citedFiles: ReadonlyArray<{ realPath: string; text: string }>
  /** The declared secrets: the output is masked also where two chunks divide one. */
  knownOutput?: KnownValueMask
  /** Hides private folders and masks secrets in a value before the editor shows it. */
  sanitizeValue(text: string): string
  /** The shell asked for its first breakpoints; nothing of the script has run yet. */
  onContact(bashVersion: string): void
  /** Bash did not start, or could not reach Codebook; nothing of the script ran. */
  onNoContact(): void
  /** The run is over, whoever ended it; told once, before the editor hears of it. */
  onEnd(end: BashRunEnd): void
}

/** Why a shell pauses: a breakpoint, or without one the learner's step ends there; with the stack. */
type BashPause = {
  readonly breakpointIds?: readonly number[]
  readonly frames: LocatedBashFrame[]
  /** Why each command that a step passed could not be shown for certain. */
  readonly passed?: readonly BashStopDoubt[]
}

/** A shell that waits at a breakpoint or at the end of a step. */
type PausedBash = BashPause & {
  readonly shell: PausedBashShell
  readonly values: BashStopValues
}

/** How a Bash ends that got no answer: by the shell half's own code, or by `SIGPIPE` when the connection closed while it was still greeting. */
const ENDED_WITHOUT_ANSWER: ReadonlySet<number> = new Set([
  BASH_NO_CONTACT_EXIT_CODE,
  128 + osConstants.signals.SIGPIPE,
])
/** Requests this debugger does not serve, each with what the learner can do. */
const NOT_SERVED: Readonly<Record<string, string>> = {
  pause:
    'Codebook cannot pause a Bash script between breakpoints. Stop the run, or wait for its next breakpoint.',
}

/** Exported names that Bash itself sets at its start. */
const SET_BY_BASH = /^(?:(?:OLD)?PWD|SHLVL|_)?$/

/** What the Debug Console says when the script is stopped. */
const ENDS_AS_KILLED =
  'Codebook sent SIGTERM to the script and to everything it started, as "kill" does, and its debugger lets go of it. How the script cleans up, and whether it goes on, is up to its own traps; what is left after 5 seconds is killed.'

/** What it says at the end when a step was under way and the script left programs running. */
const ENDS_JOBS_WITH_STEP =
  'The script ended while programs it had started in the background still ran, and Codebook ended them. A step in one of them ends there.'

/** The end of a run the learner or Codebook stopped while its port was opened. */
const ENDED_BEFORE_START: BashRunEnd = {
  wasAskedToEnd: true,
  wasKilled: false,
  declined: [],
}

/**
 * Codebook's Bash debugger: the DAP server that stands where `lldb-dap` stands in a compiled language's run. It starts the `bash` process and hands its end to {@link DebuggedProcess}; what it shares with the PHP debugger is {@link OwnDebugServer}.
 *
 * Why it exists: no maintained debugger pauses the Bash 3.2 of macOS. The shell half ({@link BASH_DEBUG_HELPER}) is a `DEBUG` trap that connects to this server at each line of its table; this half decides whether the line is a breakpoint, answers the editor from the waiting shell, and lets it go on. It speaks framed DAP as `lldb-dap` does, so {@link InlineLldbDebugAdapter} and its gate decide whose pause it is, unchanged.
 * Created by {@link OwnedBashScriptRun} for one launch.
 *
 * @example
 * const server = new BashDebugServer(target)
 * server.onStdout((frame) => adapter.read(frame))
 * server.writeStdin(encodeDapMessage({ seq: 1, type: 'request', command: 'initialize' }))
 */
export class BashDebugServer extends OwnDebugServer<PausedBash> {
  private readonly secret = randomBytes(16).toString('hex')
  protected readonly notPaused = 'The script is not paused.'
  private readonly waitingShells: PausedBash[] = []
  private readonly steps = new BashSteps()
  /** The breakpoints declined so far, by place; one that pauses later is taken out. */
  private readonly declined = new Map<string, BashDecline>()
  private breakpoints?: BashBreakpoints
  private variables?: BashVariableTree
  private hasContact = false
  /** The exported names the script began with; an editor may add some to those of the launch. */
  private inheritedNames: string[] = []
  /** Stands before the promise that sets it, or its own empty start would take the function away again. */
  private releaseLeft?: () => void
  /** Settles when the shells that left their pause for the signal may go on. */
  private readonly isReleased = new Promise<void>((resolve) => {
    this.releaseLeft = resolve
  })

  constructor(private readonly target: BashDebugTarget) {
    super()
  }

  protected get waiting(): PausedBash[] {
    return this.waitingShells
  }

  /** The breakpoints that may have been reached so far, never with certain evidence; for a run that ends before its script does. */
  get declinedSoFar(): BashDecline[] {
    return [...this.declined.values()]
  }

  protected readonly answers: Readonly<
    Record<string, (args: unknown) => unknown>
  > = {
    setBreakpoints: (args) =>
      this.setBreakpoints(args as DebugProtocol.SetBreakpointsArguments),
    stackTrace: () => this.stackTrace(),
    scopes: (args) => this.readVariables('scopes', args),
    variables: (args) => this.readVariables('variables', args),
    continue: () => this.resume(),
    next: () => this.resume('over'),
    stepIn: () => this.resume('into'),
    stepOut: () => this.resume('out'),
  }

  protected refusalFor(command: string): string {
    return (
      NOT_SERVED[command] ??
      `Codebook's Bash debugger does not answer ${command}.`
    )
  }

  protected override prepare(): void {
    this.breakpoints = new BashBreakpoints({
      script: this.target.script,
      scriptName: this.target.scriptName,
      citedFiles: this.target.citedFiles,
    })
  }

  private setBreakpoints({
    source,
    breakpoints = [],
  }: DebugProtocol.SetBreakpointsArguments): DebugProtocol.SetBreakpointsResponse['body'] {
    if (!this.breakpoints || !source.path)
      throw new Error('The breakpoint names no file.')
    return { breakpoints: this.breakpoints.set(source.path, breakpoints) }
  }

  /** Bash with the script; its first contact gets the lines. */
  protected programFor(launch: OwnLaunchArguments, port: number): OwnProgram {
    const { target } = this
    return {
      command: target.bash,
      // The name may begin with a hyphen, relative to its folder; it is no option then.
      args: [...target.bashOptions, '--', target.scriptName, ...launch.args],
      cwd: launch.cwd,
      env: {
        ...launch.env,
        // Bash expands this value as if it stood in double quotes.
        BASH_ENV: BASH_DEBUG_HELPER.replaceAll(/[\\$`"]/g, String.raw`\$&`),
        CODEBOOK_DEBUG_PORT: String(port),
        CODEBOOK_DEBUG_SECRET: this.secret,
      },
      known: target.knownOutput,
    }
  }

  /**
   * Tells the run's end once: to the run, then to the editor.
   * @param end - How the script's process ended; `undefined` when Bash never started.
   */
  protected finish(end: DebuggedProcessEnd | undefined): void {
    if (this.hasEnded) return
    this.stopServing()
    this.tellRun(end)
    this.isStarting = false
    if (end && this.hasRun(end))
      this.sendEvent('exited', { exitCode: end.exitCode })
    this.sendEvent('terminated')
    this.tellExit(end?.exitCode)
    this.closeConnections()
  }

  /** Whether anything of the script ran: Bash reached the debugger, or it ended otherwise than the shell half ends without an answer. */
  private hasRun({ exitCode }: DebuggedProcessEnd): boolean {
    return this.hasContact || !ENDED_WITHOUT_ANSWER.has(exitCode)
  }

  private tellRun(end: DebuggedProcessEnd | undefined): void {
    const declined = this.declinedSoFar
    // A breakpoint of the learner has no run to tell it.
    for (const { path, line, doubt } of declined)
      this.tellConsole(
        describeBashStopDoubt(`${basename(path)} line ${line}`, doubt),
      )
    // The step ran on to the end, and no pause says why.
    this.tellPassed(this.steps.passed())
    if (end) this.tellLeftPrograms(end)
    if (end && (end.wasAskedToEnd || this.hasRun(end))) {
      this.target.onEnd({ ...end, declined })
      return
    }
    if (!this.isEnding) this.target.onNoContact()
    // An end before `configurationDone` is the editor's: nothing was to run yet.
    else if (this.isStarting) this.target.onEnd(ENDED_BEFORE_START)
  }

  /** Says what became of the programs the script left running: that a step in one of them was cut short, and which ones are still there. */
  private tellLeftPrograms({
    hasEndedPrograms,
    leftGroup,
  }: DebuggedProcessEnd): void {
    if (hasEndedPrograms && this.steps.isOneOpen)
      this.tellConsole(ENDS_JOBS_WITH_STEP)
    if (leftGroup !== undefined)
      this.tellConsole(
        `The script ended, but ${describeBashLeftProgram(leftGroup)}.`,
      )
  }

  /** One connection of a shell: its first contact, a command it asks about, a file it read, or a line it stopped on. When it is refused the shell reads the end of its connection and ends the script. */
  protected async greet(socket: Socket, onKnown: () => void): Promise<void> {
    const fields = new BashFieldReader(socket)
    const kind = await fields.next()
    if (!isSameSecret(await fields.next(), this.secret))
      throw new Error('A connection named another secret.')
    onKnown()
    if (kind === 'hello') await this.welcome(socket, fields)
    else if (kind === 'file') await this.takeFile(socket, fields)
    else if (kind === 'command') await this.takeCommand(socket, fields)
    else if (kind === 'left') await this.takeLeft(socket)
    else await this.takeStop(socket, fields)
  }

  /** A shell is about to run a command whose first word is not plain, and asks whether it can read a file. */
  private async takeCommand(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const command = await fields.nextWithinBound()
    // What Codebook does not read may read a file.
    const reading =
      command === undefined ? 'always' : bashCommandReading(command)
    socket.end(this.isEnding ? LET_GO : `${reading}/\n`)
  }

  /** A shell left its pause because the script is being ended, and waits here for the signal. A handler of the script may have it go on after that. */
  private async takeLeft(socket: Socket): Promise<void> {
    await this.isReleased
    socket.end(LET_GO)
  }

  /** The first contact: Bash is there, and nothing of the script runs before it has the lines. */
  private async welcome(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const version = await fields.next()
    this.inheritedNames = (await fields.next())
      .split('\n')
      .filter((name) => !SET_BY_BASH.test(name))
    if (this.isEnding) {
      socket.end('end/\n')
      return
    }
    this.hasContact = true
    this.target.onContact(version)
    this.sendEvent('process', {
      name: this.target.shownName,
      systemProcessId: this.pid,
    })
    socket.end(`go ${this.requireBreakpoints().lineTable()}/\n`)
  }

  /** A shell read a file and waits until Codebook looked at it. */
  private async takeFile(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const file = await readBashFileReport(fields, (line) =>
      socket.write(`${line}/\n`),
    )
    if (this.isEnding) {
      socket.end(LET_GO)
      return
    }
    const breakpoints: BashBreakpoints = this.requireBreakpoints()
    const number = breakpoints.recordFile(file)
    socket.end(`read ${number} ${breakpoints.lineTable()}/\n`)
  }

  /** A shell is about to run a line of its table, or a command at which a step may end: a pause when a breakpoint stands there or the step ends, else it goes on. */
  private async takeStop(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const report = await readBashStopReport(fields)
    const shell = new PausedBashShell(socket, fields, report)
    if (this.isEnding) {
      socket.end(LET_GO)
      return
    }
    const breakpoints = this.requireBreakpoints()
    breakpoints.settleShell(report)
    const pause =
      this.hitOf(breakpoints, report) ?? this.stepEndOf(breakpoints, report)
    if (!pause) {
      const lines = breakpoints.lineTable()
      const isOver = report.step !== 0 && !this.steps.openAt(report)
      await (isOver ? shell.goOn(lines) : shell.keepStepping(lines))
      return
    }
    const values = new BashStopValues(shell, this.inheritedNames, (text) =>
      this.target.sanitizeValue(text),
    )
    const paused = { ...pause, shell, values }
    this.steps.end(report)
    socket.once('close', () => this.dropPause(paused))
    this.addPause(paused)
  }

  private requireBreakpoints(): BashBreakpoints {
    if (!this.breakpoints) throw new Error('Nothing was launched.')
    return this.breakpoints
  }

  /** The breakpoint a report stands for, when it is certain; one that is not is kept until the end. */
  private hitOf(
    breakpoints: BashBreakpoints,
    report: BashStopReport,
  ): BashHit | undefined {
    const judged = breakpoints.judge(report)
    const placeOf = ({
      path,
      line,
    }: {
      path: string
      line: OneBasedLine
    }): string => `${path}:${line}`
    if (Array.isArray(judged)) {
      for (const decline of judged) this.declined.set(placeOf(decline), decline)
      return undefined
    }
    this.declined.delete(placeOf(judged))
    return judged
  }

  /** The stack at which the learner's step ends. A command that cannot be shown for certain is passed, and the pause says so. */
  private stepEndOf(
    breakpoints: BashBreakpoints,
    report: BashStopReport,
  ): BashPause | undefined {
    const step = this.steps.openAt(report)
    // Bash 3.2 does not say whether this is the shell the step was asked in.
    const isUnknown = report.isStartedMeanwhile === undefined
    const place =
      step &&
      (isUnknown
        ? { doubt: 'other-command' as const }
        : breakpoints.locate(report))
    if (Array.isArray(place))
      return { frames: place, passed: step?.passed.splice(0) }
    if (place) step?.passed.push(place.doubt)
    return undefined
  }

  protected publishPause(): void {
    const { paused } = this
    if (!paused) return
    this.releaseOutputs()
    // Again, for a shell that waited: a step asked for meanwhile in a shell it started is over.
    this.steps.end(paused.shell.report)
    this.variables = new BashVariableTree(paused.values)
    const threadId = this.thread().id
    if (paused.breakpointIds) {
      this.sendEvent('stopped', {
        reason: 'breakpoint',
        threadId,
        hitBreakpointIds: paused.breakpointIds,
        allThreadsStopped: false,
      })
      return
    }
    this.sendEvent('stopped', {
      reason: 'step',
      threadId,
      ...this.tellPassed(paused.passed),
      allThreadsStopped: false,
    })
  }

  /** Says that a step went past commands: in the Debug Console why, and beside the paused script, if it paused again, how many. */
  private tellPassed(passed: readonly BashStopDoubt[] = []): {
    description?: string
  } {
    if (passed.length === 0) return {}
    const commands = (count: number): string =>
      count === 1 ? '1 command' : `${count} commands`
    for (const doubt of new Set(passed)) {
      const count = passed.filter((other) => other === doubt).length
      this.tellConsole(
        describeBashStopDoubt(`${commands(count)} of this step`, doubt),
      )
    }
    return {
      description: `Paused on step, behind ${commands(passed.length)} that could not be shown for certain`,
    }
  }

  protected thread(): DebugProtocol.Thread {
    const { shownName } = this.target
    const report = this.paused?.shell.report
    if (!report || report.isScriptShell) return { id: 1, name: shownName }
    const depth = Math.max(Number(report.subshell) || 0, 1)
    const what = report.isScriptShell === undefined ? 'may be a ' : ''
    return { id: depth + 1, name: `${shownName} (${what}subshell ${depth})` }
  }

  private stackTrace(): DebugProtocol.StackTraceResponse['body'] {
    const { frames } = this.requirePause()
    return {
      totalFrames: frames.length,
      stackFrames: frames.map(({ name, path, line }, index) => ({
        id: index + 1,
        name,
        line,
        column: 1,
        ...(path === undefined ? {} : { source: { path } }),
      })),
    }
  }

  private async readVariables(
    command: 'scopes' | 'variables',
    args: unknown,
  ): Promise<unknown> {
    this.requirePause()
    if (!this.variables) throw new Error(this.notPaused)
    if (command === 'scopes') {
      const { frameId } = args as DebugProtocol.ScopesArguments
      return { scopes: await this.variables.scopesOf(frameId) }
    }
    const { variablesReference } = args as DebugProtocol.VariablesArguments
    return { variables: await this.variables.childrenOf(variablesReference) }
  }

  /** Lets the paused shell go on: up to its next breakpoint, or as far as a step goes. */
  private resume(
    kind?: BashStepKind,
  ): Promise<DebugProtocol.ContinueResponse['body']> {
    const lines = this.breakpoints?.lineTable() ?? '|'
    return this.leavePause(
      ({ shell }) => this.letGo(shell, lines, kind),
      kind ? undefined : (): Promise<void> => this.releaseSteps(lines),
    )
  }

  private async letGo(
    shell: PausedBashShell,
    lines: string,
    kind?: BashStepKind,
  ): Promise<void> {
    if (kind) {
      await shell.stepOn(kind, this.steps.begin(kind), lines)
      return
    }
    this.steps.cancel()
    await shell.goOn(lines)
  }

  /** Lets the shells go on that wait only because a step ended in them: nobody steps any more after Continue. */
  private async releaseSteps(lines: string): Promise<void> {
    const ended = this.waitingShells.filter(
      ({ breakpointIds }) => breakpointIds === undefined,
    )
    for (const paused of ended)
      this.waitingShells.splice(this.waitingShells.indexOf(paused), 1)
    for (const { shell } of ended) await shell.goOn(lines)
  }

  /** Ends the script as `kill` from outside does, and lets every shell of it go. Before Bash was started, nothing starts any more. */
  protected end(): void {
    const isAsked = this.isEnding
    this.isEnding = true
    const { program } = this
    if (!program) this.finish(undefined)
    else if (!isAsked) {
      const waiting = this.waitingShells.map(({ shell }) => shell)
      void this.endScript(program, waiting)
    }
  }

  private async endScript(
    script: DebuggedProcess,
    waiting: readonly PausedBashShell[],
  ): Promise<void> {
    const late = delay(BASH_QUESTION_WAIT_MS)
    await Promise.race([
      Promise.all(waiting.map((shell) => shell.leave())),
      late,
    ])
    if (script.askToEnd()) this.tellConsole(ENDS_AS_KILLED)
    this.waitingShells.length = 0
    // A line right behind the signal would have Bash finish its `read` first: a handler then finds the `$?` of that, not the script's.
    await late
    this.releaseLeft?.()
    for (const shell of waiting) shell.release()
  }
}
