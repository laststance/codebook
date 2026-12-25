import { spawn } from 'node:child_process'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type Server, type Socket } from 'node:net'
import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  BashBreakpoints,
  type BashDecline,
  type BashHit,
  type LocatedBashFrame,
} from './bashBreakpoints'
import { BASH_DEBUG_HELPER } from './bashDebugHelperPath'
import { type BashProcessEnd, BashScriptProcess } from './bashScriptProcess'
import type { BashStopDoubt } from './bashSourceReads'
import { BashSteps } from './bashSteps'
import { BashStopValues } from './bashStopValues'
import { BashVariableTree } from './bashVariableTree'
import {
  BASH_DEBUG_GREETING_TIMEOUT_MS,
  BASH_NO_CONTACT_EXIT_CODE,
  LLDB_DAP_HEADER_SEPARATOR,
} from './constants'
import type { SpawnedLldbProcess } from './lldbDebugAdapter'
import {
  BashFieldReader,
  type BashStepKind,
  type BashStopReport,
  PausedBashShell,
  readBashFileReport,
  readBashStopReport,
} from './pausedBashShell'
import { bashCommandReading } from './utils/bashCommandReading'
import { describeBashLeftProgram } from './utils/describeBashLeftProgram'
import { describeBashStopDoubt } from './utils/describeBashStopDoubt'
import {
  type BashEndingWay,
  bashEndingWay,
  type BashTraps,
  readBashTraps,
} from './utils/readBashTraps'

/** How one run of a script ended. */
export type BashRunEnd = Pick<
  BashProcessEnd,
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
  citedFiles: ReadonlyArray<{ realPath: string; text: string }>
  /** Hides private folders and masks secrets in a value before the editor shows it. */
  sanitizeValue(text: string): string
  /** The shell asked for its first breakpoints; nothing of the script has run yet. */
  onContact(bashVersion: string): void
  /** Bash did not start, or could not reach Codebook; nothing of the script ran. */
  onNoContact(): void
  /** The run is over, whoever ended it; told once, before the editor hears of it. */
  onEnd(end: BashRunEnd): void
}

/** The sealed `launch` arguments {@link InlineLldbDebugAdapter} forwards. */
type LaunchArguments = { args: string[]; cwd: string; env: NodeJS.ProcessEnv }

/** Why a shell pauses: a breakpoint, or without one the learner's step ends there; with the stack. */
type BashPause = {
  readonly breakpointId?: number
  readonly frames: LocatedBashFrame[]
  /** Why each command that a step passed could not be shown for certain. */
  readonly passed?: readonly BashStopDoubt[]
}

/** A shell that waits at a breakpoint or at the end of a step. */
type PausedBash = BashPause & {
  readonly shell: PausedBashShell
  readonly values: BashStopValues
}

/** The requests that let the paused shell go on. */
const RESUMES: ReadonlySet<string> = new Set([
  'continue',
  'next',
  'stepIn',
  'stepOut',
])

/** What the editor may offer in a Bash session. */
const CAPABILITIES: DebugProtocol.Capabilities = {
  supportsConfigurationDoneRequest: true,
  supportsTerminateRequest: true,
}

/** Requests this debugger does not serve, each with what the learner can do. */
const NOT_SERVED: Readonly<Record<string, string>> = {
  pause:
    'Codebook cannot pause a Bash script between breakpoints. Stop the run, or wait for its next breakpoint.',
}

/** What the Debug Console says when nobody saw whether the script was in its `EXIT` trap already: it was ended then, because the other choice is to let its commands run on. */
const EXIT_TRAP_NOT_SEEN =
  'Codebook could not see whether the EXIT trap of the script was already running when it was stopped. If it was, the rest of that trap did not run.'

/** The end of a run the learner or Codebook stopped while its port was opened. */
const ENDED_BEFORE_START: BashRunEnd = {
  wasAskedToEnd: true,
  wasKilled: false,
  declined: [],
}

/** Compares a secret without telling by its time how much of it was right. */
function isSameSecret(given: string, expected: string): boolean {
  const givenBytes = Buffer.from(given)
  const expectedBytes = Buffer.from(expected)
  return (
    givenBytes.length === expectedBytes.length &&
    timingSafeEqual(givenBytes, expectedBytes)
  )
}

/**
 * Codebook's Bash debugger: the DAP server that stands where `lldb-dap` stands in a compiled language's run. It starts the `bash` process and hands its end to {@link BashScriptProcess}.
 *
 * Why it exists: no maintained debugger pauses the Bash 3.2 of macOS. The shell half ({@link BASH_DEBUG_HELPER}) is a `DEBUG` trap that connects to this server at each line of its table; this half decides whether the line is a breakpoint, answers the editor from the waiting shell, and lets it go on. It speaks framed DAP as `lldb-dap` does, so {@link InlineLldbDebugAdapter} and its gate decide whose pause it is, unchanged.
 * Created by {@link OwnedBashScriptRun} for one launch.
 *
 * @example
 * const server = new BashDebugServer(target)
 * server.onStdout((frame) => adapter.read(frame))
 * server.writeStdin(encodeDapMessage({ seq: 1, type: 'request', command: 'initialize' }))
 */
export class BashDebugServer implements SpawnedLldbProcess {
  private readonly secret = randomBytes(16).toString('hex')
  private readonly outputListeners: Array<(chunk: Buffer) => void> = []
  private readonly exitListeners: Array<
    (code: number | null, signal: NodeJS.Signals | null) => void
  > = []
  private readonly waitingShells: PausedBash[] = []
  private readonly openSockets = new Set<Socket>()
  private readonly steps = new BashSteps()
  /** The breakpoints declined so far, by place; one that pauses later is taken out. */
  private readonly declined = new Map<string, BashDecline>()
  private lastSeq = 0
  private launch?: LaunchArguments
  private listener?: Server
  private script?: BashScriptProcess
  private breakpoints?: BashBreakpoints
  private variables?: BashVariableTree
  private hasContact = false
  private bashVersion = ''
  /** Between `configurationDone` and Bash's start; an end asked for meanwhile keeps Bash from starting. */
  private isStarting = false
  /** Whether the end was asked for; no shell pauses from then on. */
  private isEnding = false
  /** Settles once the script was sent its signals; no shell that waits for an answer goes on before, or the script would run on with what a cut `$( … )` gave. */
  private signalsSent: Promise<void> = Promise.resolve()
  /** The traps of the script's own shell, as it last told them. */
  private traps: BashTraps = new Map()
  /** Whether a subshell ends the script because it got no answer. */
  private hasLostShell = false
  /** Whether that shell told that its `EXIT` trap has begun. */
  private isInExitTrap = false
  private hasEnded = false

  constructor(private readonly target: BashDebugTarget) {}

  get pid(): number | undefined {
    return this.script?.pid
  }

  onStdout(listener: (chunk: Buffer) => void): void {
    this.outputListeners.push(listener)
  }

  /** The debugger has no messages of its own; the script's error output is a DAP event. */
  onStderr(): void {}

  onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void {
    this.exitListeners.push(listener)
  }

  /** A Bash that did not start is reported by {@link BashDebugTarget.onNoContact} and the session's end. */
  onError(): void {}

  writeStdin(data: Buffer): void {
    const bodyStart =
      data.indexOf(LLDB_DAP_HEADER_SEPARATOR) + LLDB_DAP_HEADER_SEPARATOR.length
    const message: DebugProtocol.ProtocolMessage = JSON.parse(
      data.subarray(bodyStart).toString('utf8'),
    )
    if (message.type !== 'request') return
    // Answered after this call returns, as another process would.
    void Promise.resolve().then(() =>
      this.answer(message as DebugProtocol.Request),
    )
  }

  isTreeGone(): boolean {
    return this.script ? this.script.isGone() : !this.isStarting
  }

  /** A stop's signals: `SIGTERM` asks for the end, `SIGKILL` says that the stop's time is over. */
  signalTree(signal: 'SIGTERM' | 'SIGKILL'): void {
    if (this.script?.hasExited()) this.script.signal(signal)
    else if (signal === 'SIGKILL') this.script?.kill()
    else this.end()
  }

  /** The shell that is paused now, for the run to read a declared stop from. */
  get paused(): PausedBash | undefined {
    return this.waitingShells[0]
  }

  private async answer(request: DebugProtocol.Request): Promise<void> {
    const response = {
      type: 'response',
      request_seq: request.seq,
      command: request.command,
    }
    try {
      const body = await this.bodyOf(request.command, request.arguments ?? {})
      this.send({ ...response, success: true, body })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.send({ ...response, success: false, message })
      return
    }
    this.afterAnswer(request.command)
  }

  /** What has to follow an answer, never come before it. */
  private afterAnswer(command: string): void {
    if (command === 'initialize') this.sendEvent('initialized')
    if (RESUMES.has(command)) this.publishPause()
  }

  /** How each request the debugger serves is answered; the arguments are the ones the protocol names for it. */
  private readonly answers: Readonly<
    Record<string, (args: unknown) => unknown>
  > = {
    initialize: () => CAPABILITIES,
    launch: (args) => this.prepareLaunch(args as LaunchArguments),
    setBreakpoints: (args) =>
      this.setBreakpoints(args as DebugProtocol.SetBreakpointsArguments),
    setExceptionBreakpoints: () => ({ breakpoints: [] }),
    setFunctionBreakpoints: () => ({ breakpoints: [] }),
    configurationDone: () => this.start(),
    threads: () => ({ threads: [this.thread()] }),
    stackTrace: () => this.stackTrace(),
    scopes: (args) => this.readVariables('scopes', args),
    variables: (args) => this.readVariables('variables', args),
    continue: () => this.resume(),
    next: () => this.resume('over'),
    stepIn: () => this.resume('into'),
    stepOut: () => this.resume('out'),
    terminate: () => this.end(),
    disconnect: () => this.end(),
  }

  private bodyOf(command: string, args: unknown): unknown {
    const answer = this.answers[command]
    if (answer) return answer(args)
    throw new Error(
      NOT_SERVED[command] ??
        `Codebook's Bash debugger does not answer ${command}.`,
    )
  }

  private prepareLaunch(launch: LaunchArguments): void {
    this.launch = launch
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

  /** Every breakpoint is known: Bash starts, and its first contact gets the lines. */
  private async start(): Promise<void> {
    const { launch, target } = this
    if (!launch || this.isEnding || this.isStarting || this.script)
      throw new Error('Nothing was launched.')
    this.isStarting = true
    const listener = createServer((socket) => this.receive(socket))
    this.listener = listener
    const port = await listenOnLoopback(listener).catch((error: unknown) => {
      this.finish(undefined)
      throw error
    })
    // The end may have been asked for while the port was opened; the listener then opened after its close.
    if (this.isEnding) {
      listener.close()
      throw new Error('The run was stopped before the script started.')
    }
    this.isStarting = false
    const child = spawn(
      target.bash,
      // The name may begin with a hyphen, relative to its folder; it is no option then.
      [...target.bashOptions, '--', target.scriptName, ...launch.args],
      {
        cwd: launch.cwd,
        // Its own process group, so that a stop reaches everything the script started.
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...launch.env,
          // Bash expands this value as if it stood in double quotes.
          BASH_ENV: BASH_DEBUG_HELPER.replaceAll(/[\\$`"]/g, String.raw`\$&`),
          CODEBOOK_DEBUG_PORT: String(port),
          CODEBOOK_DEBUG_SECRET: this.secret,
        },
      },
    )
    // Without a process id Bash never started; a failed signal to a live one is no end.
    child.on('error', () => {
      if (child.pid === undefined) this.finish(undefined)
    })
    if (child.pid === undefined) return
    // Decoded per stream, so a character split between two chunks stays whole.
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (text: string) => this.sendOutput('stdout', text))
    child.stderr.on('data', (text: string) => this.sendOutput('stderr', text))
    this.script = new BashScriptProcess(child, child.pid, {
      isPaused: () => this.waitingShells.length > 0,
      onEnd: (end) => this.finish(end),
    })
  }

  private sendOutput(category: 'stdout' | 'stderr', output: string): void {
    if (!this.hasEnded) this.sendEvent('output', { category, output })
  }

  /**
   * Tells the run's end once: to the run, then to the editor.
   * @param end - How the script's process ended; `undefined` when Bash never started.
   */
  private finish(end: BashProcessEnd | undefined): void {
    if (this.hasEnded) return
    this.hasEnded = true
    this.listener?.close()
    for (const socket of this.openSockets) socket.destroy()
    this.waitingShells.length = 0
    this.tellRun(end)
    this.isStarting = false
    if (end && this.hasRun(end))
      this.sendEvent('exited', { exitCode: end.exitCode })
    this.sendEvent('terminated')
    for (const listener of this.exitListeners)
      listener(end?.exitCode ?? null, null)
  }

  /** Whether anything of the script ran: Bash reached the debugger, or it ended otherwise than the shell half ends without an answer. */
  private hasRun({ exitCode }: BashProcessEnd): boolean {
    return this.hasContact || exitCode !== BASH_NO_CONTACT_EXIT_CODE
  }

  private tellRun(end: BashProcessEnd | undefined): void {
    const declined = [...this.declined.values()]
    // A breakpoint of the learner has no run to tell it.
    for (const { path, line, doubt } of declined)
      this.tellConsole(
        describeBashStopDoubt(`${basename(path)} line ${line}`, doubt),
      )
    // The step ran on to the end, and no pause says why.
    this.tellPassed(this.steps.passed())
    if (end?.leftGroup !== undefined)
      this.tellConsole(
        `The script ended, but ${describeBashLeftProgram(end.leftGroup)}.`,
      )
    if (end && (end.wasAskedToEnd || this.hasRun(end))) {
      this.target.onEnd({ ...end, declined })
      return
    }
    if (!this.isEnding) this.target.onNoContact()
    // An end before `configurationDone` is the editor's: nothing was to run yet.
    else if (this.isStarting) this.target.onEnd(ENDED_BEFORE_START)
  }

  /** One connection of a shell: its first contact, a command it asks about, a file it read, or a line it stopped on. */
  private receive(socket: Socket): void {
    this.openSockets.add(socket)
    socket.once('close', () => this.openSockets.delete(socket))
    socket.setNoDelay(true)
    const tooLate = setTimeout(
      () => socket.destroy(),
      BASH_DEBUG_GREETING_TIMEOUT_MS,
    )
    const fields = new BashFieldReader(socket)
    this.greet(socket, fields, () => clearTimeout(tooLate)).catch(() => {
      clearTimeout(tooLate)
      // The shell reads the end of its connection and ends the script.
      socket.destroy()
    })
  }

  private async greet(
    socket: Socket,
    fields: BashFieldReader,
    onKnown: () => void,
  ): Promise<void> {
    const kind = await fields.next()
    if (!isSameSecret(await fields.next(), this.secret))
      throw new Error('A connection named another secret.')
    onKnown()
    const take = this.reports[kind] ?? this.takeStop
    await take.call(this, socket, fields)
  }

  /** What a shell may report beside a pause, by its first word. */
  private readonly reports: Readonly<
    Record<string, (socket: Socket, fields: BashFieldReader) => Promise<void>>
  > = {
    hello: this.welcome,
    file: this.takeFile,
    command: this.takeCommand,
    traps: this.takeTraps,
    cleanup: this.takeCleanup,
    over: this.takeOver,
    lost: this.takeLost,
  }

  /** The script's own shell has run a command that may set a trap: it hears how it would be ended from outside, and whether it has an `EXIT` trap. When the end was asked for before Codebook knew the trap, the signal may have done nothing. */
  private async takeTraps(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    this.traps = readBashTraps(await fields.next())
    const exit = this.traps.get('EXIT') ? 'exit' : 'none'
    await this.answerOrEnd(
      socket,
      'end',
      () => `traps ${bashEndingWay(this.traps)} ${exit}`,
    )
  }

  /** The script's own shell runs its `EXIT` trap. */
  private async takeCleanup(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    await fields.next()
    this.isInExitTrap = true
    socket.end('seen/\n')
  }

  /** A subshell got no answer at its pause, although this one arrives, and ends the script. */
  private async takeLost(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    await fields.next()
    this.hasLostShell = true
    socket.end('seen/\n')
  }

  /** The script's own shell got the signal behind which it ends. */
  private async takeOver(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    await fields.next()
    await this.signalsSent
    const isMeant = this.isEnding || this.hasLostShell
    socket.end(isMeant ? 'end/\n' : 'go/\n')
  }

  /** A shell is about to run a command whose first word is not plain, and asks whether it can read a file. */
  private async takeCommand(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const command = await fields.next()
    await this.answerOrEnd(socket, 'never', () => bashCommandReading(command))
  }

  /**
   * Answers a shell that waits before a command. Once the end was asked for it hears that it ends; the shell itself knows whether it is in the script's `EXIT` trap, and finishes that.
   * @param rest - The answer that lets a script with nothing but a handler for `SIGTERM` finish that one: the debugger's own signal ends it right behind it.
   * @param answer - The answer while the script runs.
   */
  private async answerOrEnd(
    socket: Socket,
    rest: string,
    answer: () => string,
  ): Promise<void> {
    await this.signalsSent
    const late = this.isFinishingHandler ? rest : 'end'
    socket.end(`${this.isEnding ? late : answer()}/\n`)
  }

  /** Whether the script was sent the signal behind which it ends by itself. */
  private get isFinishingHandler(): boolean {
    return this.endingWay === 'handler'
  }

  /** The first contact: Bash is there, and nothing of the script runs before it has the lines. */
  private async welcome(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const version = await fields.next()
    this.bashVersion = version
    if (this.isEnding) {
      socket.end('end/\n')
      return
    }
    this.hasContact = true
    this.target.onContact(version)
    this.sendEvent('process', {
      name: this.target.scriptName,
      systemProcessId: this.pid,
    })
    socket.end(`go ${this.requireBreakpoints().lineTable()}/\n`)
  }

  /** A shell read a file and waits until Codebook looked at it. */
  private async takeFile(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const file = await readBashFileReport(fields)
    await this.answerOrEnd(socket, 'read 0 |', () => {
      const breakpoints: BashBreakpoints = this.requireBreakpoints()
      return `read ${breakpoints.recordFile(file)} ${breakpoints.lineTable()}`
    })
  }

  /** A shell is about to run a line of its table, or a command at which a step may end: a pause when a breakpoint stands there or the step ends, else it goes on. */
  private async takeStop(
    socket: Socket,
    fields: BashFieldReader,
  ): Promise<void> {
    const report = await readBashStopReport(fields)
    const shell = new PausedBashShell(socket, fields, report)
    if (!this.isEnding) await this.learnShell(shell)
    // The end may have been asked for while the shell answered.
    if (this.isEnding) await this.endLate(shell)
    else await this.judgeStop(socket, shell)
  }

  private async judgeStop(
    socket: Socket,
    shell: PausedBashShell,
  ): Promise<void> {
    const { report } = shell
    const breakpoints = this.requireBreakpoints()
    const pause =
      this.hitOf(breakpoints, report) ?? this.stepEndOf(breakpoints, report)
    if (!pause) {
      const lines = breakpoints.lineTable()
      const isOver = report.step !== 0 && !this.steps.openAt(report)
      await (isOver ? shell.goOn(lines) : shell.keepStepping(lines))
      return
    }
    const values = new BashStopValues(
      shell,
      Object.keys(this.launch?.env ?? {}),
      (text) => this.target.sanitizeValue(text),
    )
    const paused = { ...pause, shell, values }
    this.steps.end(report)
    this.waitingShells.push(paused)
    socket.once('close', () => this.dropShell(paused))
    // One shell is shown at a time; another waits until this one goes on.
    if (this.waitingShells.length === 1) this.publishPause()
  }

  /** Takes back the pause of a shell that died at it; one that went on, or was told to end, is not in the list any more. */
  private dropShell(paused: PausedBash): void {
    const index = this.waitingShells.indexOf(paused)
    if (index === -1 || this.hasEnded) return
    const threadId = this.thread().id
    this.waitingShells.splice(index, 1)
    if (index > 0) return
    this.tellResumed(threadId)
    this.publishPause()
  }

  /** Tells the editor that a shell is not paused any more. When the chat let it go on, the editor asked for nothing and would show the pause until the next one. */
  private tellResumed(threadId: number): void {
    this.sendEvent('continued', { threadId, allThreadsContinued: false })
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
    const placeOf = ({ path, line }: { path: string; line: number }): string =>
      `${path}:${line}`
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
    const place = step && breakpoints.locate(report)
    if (Array.isArray(place))
      return { frames: place, passed: step?.passed.splice(0) }
    if (place) step?.passed.push(place.doubt)
    return undefined
  }

  private publishPause(): void {
    const { paused } = this
    if (!paused) return
    // Again, for a shell that waited: a step asked for meanwhile in a shell it started is over.
    this.steps.end(paused.shell.report)
    this.variables = new BashVariableTree(paused.values)
    const threadId = this.thread().id
    if (paused.breakpointId !== undefined) {
      this.sendEvent('stopped', {
        reason: 'breakpoint',
        threadId,
        hitBreakpointIds: [paused.breakpointId],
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

  private thread(): DebugProtocol.Thread {
    const { isScriptShell, subshell = '0' } = this.paused?.shell.report ?? {}
    const depth = Math.max(
      Number(subshell) || 0,
      isScriptShell === false ? 1 : 0,
    )
    const name =
      depth === 0
        ? this.target.scriptName
        : `${this.target.scriptName} (subshell ${depth})`
    return { id: depth + 1, name }
  }

  private requirePause(): PausedBash {
    const { paused } = this
    if (!paused) throw new Error('The script is not paused.')
    return paused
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
    if (!this.variables) throw new Error('The script is not paused.')
    if (command === 'scopes') {
      const { frameId } = args as DebugProtocol.ScopesArguments
      return { scopes: await this.variables.scopesOf(frameId) }
    }
    const { variablesReference } = args as DebugProtocol.VariablesArguments
    return { variables: await this.variables.childrenOf(variablesReference) }
  }

  /** Lets the paused shell go on: up to its next breakpoint, or as far as a step goes. */
  private async resume(
    kind?: BashStepKind,
  ): Promise<DebugProtocol.ContinueResponse['body']> {
    const { shell } = this.requirePause()
    const threadId = this.thread().id
    const lines = this.breakpoints?.lineTable() ?? '|'
    await this.letGo(shell, lines, kind)
    this.waitingShells.shift()
    if (!kind) await this.releaseSteps(lines)
    this.tellResumed(threadId)
    return { allThreadsContinued: false }
  }

  private async letGo(
    shell: PausedBashShell,
    lines: string,
    kind?: BashStepKind,
  ): Promise<void> {
    if (kind) {
      await shell.stepOn(kind, this.steps.begin(), lines)
      return
    }
    this.steps.cancel()
    await shell.goOn(lines)
  }

  /** Lets the shells go on that wait only because a step ended in them: nobody steps any more after Continue. */
  private async releaseSteps(lines: string): Promise<void> {
    const ended = this.waitingShells.filter(
      ({ breakpointId }) => breakpointId === undefined,
    )
    for (const paused of ended)
      this.waitingShells.splice(this.waitingShells.indexOf(paused), 1)
    for (const { shell } of ended) await shell.goOn(lines)
  }

  /** How the script was sent its end; absent before. */
  private endingWay?: BashEndingWay | 'alone'

  /**
   * Ends the script so that no other command of it runs, but its cleanup does. At a pause its own shell exits; an `EXIT` trap that runs comes to its end; else a signal reaches it. Before Bash was started, nothing starts any more.
   */
  private end(): void {
    this.isEnding = true
    const { script } = this
    if (!script) {
      this.finish(undefined)
      return
    }
    // Asked for once: a later call finds nobody waiting.
    if (this.endingWay) return
    this.endingWay = 'alone'
    this.signalsSent = this.endWaiting(
      script,
      this.waitingShells.map(({ shell }) => shell),
    )
    this.waitingShells.length = 0
  }

  private async endWaiting(
    script: BashScriptProcess,
    waiting: readonly PausedBashShell[],
  ): Promise<void> {
    const isAsked = script.beginEnd()
    // What a pipeline costs does not matter any more.
    for (const shell of waiting) {
      shell.mayStartProcess = true
      await shell.learnItself().catch(() => undefined)
    }
    const reports = waiting.map(({ report }) => report)
    this.endingWay = this.wayToEnd(reports)
    this.tellUnseenTrap(reports)
    if (isAsked) await script.sendEnd(this.endingWay)
    for (const shell of waiting) shell.end()
  }

  private wayToEnd(
    reports: readonly BashStopReport[],
  ): BashEndingWay | 'alone' {
    const endsAlone =
      this.isInExitTrap ||
      reports.some(
        ({ isScriptShell, exitTrap }) => isScriptShell || exitTrap === 'script',
      )
    return endsAlone ? 'alone' : bashEndingWay(this.traps)
  }

  /** Says so when the script is ended although its `EXIT` trap may run already. */
  private tellUnseenTrap(reports: readonly BashStopReport[]): void {
    const exitHandler = this.traps.get('EXIT') ?? ''
    const isSeen = this.endingWay === 'alone' || exitHandler === ''
    const isUnseen = reports.some(
      (report) =>
        report.isTrapUnknown ||
        this.breakpoints?.mayBeInExitTrap(report, exitHandler),
    )
    if (isUnseen || (!isSeen && reports.length === 0))
      this.tellConsole(EXIT_TRAP_NOT_SEEN)
  }

  /** Completes what a shell reports: by the script's own traps, because Bash hides the `ERR` trap from most functions and 3.2 lists none in a `( … )`, and by asking the shell what it leaves open, which only Bash 3.2 does. */
  private async learnShell(shell: PausedBashShell): Promise<void> {
    const { report } = shell
    report.traps = new Map([...this.traps, ...report.traps])
    shell.mayStartProcess =
      !this.bashVersion.startsWith('3.') ||
      !this.breakpoints?.mayStandInPipe(report)
    await shell.learnItself()
  }

  /** Answers a pause that is reported after the end was asked for. */
  private async endLate(shell: PausedBashShell): Promise<void> {
    await this.signalsSent
    if (this.isFinishingHandler) await shell.goOn('|')
    else shell.end()
  }

  /** Writes one sentence of Codebook's own to the Debug Console. */
  private tellConsole(sentence: string): void {
    this.sendEvent('output', { category: 'console', output: `${sentence}\n` })
  }

  private sendEvent(event: string, body?: unknown): void {
    this.send({ type: 'event', event, ...(body === undefined ? {} : { body }) })
  }

  private send(message: Record<string, unknown>): void {
    const text = Buffer.from(
      JSON.stringify({ seq: (this.lastSeq += 1), ...message }),
    )
    const frame = Buffer.concat([
      Buffer.from(`Content-Length: ${text.length}${LLDB_DAP_HEADER_SEPARATOR}`),
      text,
    ])
    for (const listener of this.outputListeners) listener(frame)
  }
}

/** Opens the listener on a free port of 127.0.0.1 and gives the port. */
function listenOnLoopback(listener: Server): Promise<number> {
  return new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(0, '127.0.0.1', () => {
      const address = listener.address()
      if (address === null || typeof address === 'string')
        reject(new Error('Codebook could not open its local debugger port.'))
      else resolve(address.port)
    })
  })
}
