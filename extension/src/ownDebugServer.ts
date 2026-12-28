import { spawn } from 'node:child_process'
import { createServer, type Server, type Socket } from 'node:net'
import type { Readable } from 'node:stream'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  DEBUG_GREETING_TIMEOUT_MS,
  LLDB_DAP_HEADER_SEPARATOR,
  NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
} from './constants'
import { DebuggedProcess, type DebuggedProcessEnd } from './debuggedProcess'
import type { DebugThreadId } from './domainTypes'
import type { SpawnedLldbProcess } from './lldbDebugAdapter'
import type { ProcessTreeSignal } from './utils/buildProcessTypes'
import { scheduleWithRealTimer } from './utils/captureProcessOutput'
import type { FoundValueMask } from './utils/createFoundValueMaskStage'
import {
  createKnownValueMaskStage,
  type KnownValueMask,
} from './utils/createKnownValueMaskStage'

/** The sealed `launch` arguments {@link InlineLldbDebugAdapter} forwards. */
export type OwnLaunchArguments = {
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
}

/** The program a debugger of Codebook's own starts, and what its output must not show. */
export type OwnProgram = {
  command: string
  args: readonly string[]
  cwd: string
  env: NodeJS.ProcessEnv
  known: KnownValueMask | FoundValueMask | undefined
}

/** What the editor may offer in a session of such a debugger. */
const CAPABILITIES: DebugProtocol.Capabilities = {
  supportsConfigurationDoneRequest: true,
  supportsTerminateRequest: true,
}

/** The requests that let the paused program go on. */
const RESUMES: ReadonlySet<string> = new Set([
  'continue',
  'next',
  'stepIn',
  'stepOut',
])

/**
 * The half every debugger of Codebook's own has: it speaks `lldb-dap`'s framed messages to {@link InlineLldbDebugAdapter}, starts one program as the leader of its own process group, listens for that program on 127.0.0.1, and shows one pause at a time.
 *
 * Why it exists: Bash and PHP have no debugger the editor brings along, and the adapter with its gate decides whose pause it is for every language alike. What differs is how the program is asked, which the subclass knows.
 * Extended by {@link BashDebugServer} and {@link PhpSessionServer}; the generic is one pause as the subclass keeps it.
 *
 * @example
 * const server = new BashDebugServer(target)
 * server.onStdout((frame) => adapter.read(frame))
 * server.writeStdin(encodeDapMessage({ seq: 1, type: 'request', command: 'initialize' }))
 */
export abstract class OwnDebugServer<
  Pause extends object,
> implements SpawnedLldbProcess {
  private readonly outputListeners: Array<(chunk: Buffer) => void> = []
  private readonly exitListeners: Array<
    (code: number | null, signal: NodeJS.Signals | null) => void
  > = []
  private readonly openSockets = new Set<Socket>()
  /** Give what the output masks still hold. */
  private readonly heldOutputs: Array<() => void> = []
  /** The pause the last request to go on was for; it stands on the list until its open question is answered. */
  private leaving?: Pause
  private lastSeq = 0
  private listener?: Server
  private launch?: OwnLaunchArguments
  protected program?: DebuggedProcess
  /** Between `configurationDone` and the program's start; an end asked for meanwhile keeps it from starting. */
  protected isStarting = false
  /** Whether the end was asked for; nothing pauses or goes on from then on. */
  protected isEnding = false
  protected hasEnded = false

  /** The pauses in the order they came; the first one is shown. */
  protected abstract get waiting(): Pause[]
  /** How each request is answered that every such debugger serves alike. */
  private readonly commonAnswers: Readonly<
    Record<string, (args: unknown) => unknown>
  > = {
    initialize: () => CAPABILITIES,
    launch: (args) => {
      this.launch = args as OwnLaunchArguments
      this.prepare()
    },
    setExceptionBreakpoints: () => ({ breakpoints: [] }),
    setFunctionBreakpoints: () => ({ breakpoints: [] }),
    configurationDone: () => this.start(),
    threads: () => ({ threads: [this.thread()] }),
    terminate: () => this.end(),
    disconnect: () => this.end(),
  }
  /** How each other request the debugger serves is answered; the arguments are the ones the protocol names for it. */
  protected abstract readonly answers: Readonly<
    Record<string, (args: unknown) => unknown>
  >
  /** Whether what the program started ends with it at once ({@link DebuggedProcess}). */
  protected readonly endsWithLeader: boolean = false
  /** The answer to a request that needs a pause when there is none. */
  protected abstract readonly notPaused: string
  /** The sentence for a request the debugger does not serve. */
  protected abstract refusalFor(command: string): string
  /** The first contact of a connection. `onKnown` ends its time to say who it is; a rejection closes it without an answer. */
  protected abstract greet(socket: Socket, onKnown: () => void): Promise<void>
  /** How the editor names what the shown pause belongs to. */
  protected abstract thread(): DebugProtocol.Thread
  /** Shows the first waiting pause, if there is one. */
  protected abstract publishPause(): void
  /** Gives what is started, once the program's port is open. A rejection is told as a program that did not start. */
  protected abstract programFor(
    launch: OwnLaunchArguments,
    port: number,
  ): OwnProgram | Promise<OwnProgram>
  /** Ends the program; before it was started, nothing starts any more. */
  protected abstract end(): void
  /**
   * The program's end, told once its process group was cleared.
   * @param end - How its process ended; `undefined` when it never started.
   * @param startError - Why it did not start.
   */
  protected abstract finish(
    end: DebuggedProcessEnd | undefined,
    startError?: Error,
  ): void

  /** Called at the `launch`, before the editor names its breakpoints. */
  protected prepare(): void {}

  /** Whether something still waits at a pause, asked once the program itself has ended: the end waits for a process it started. */
  protected hasPauseLeft(): boolean {
    return this.waiting.length > 0
  }

  /** Called right after the program was started. */
  protected onProgramStarted(_processId: number): void {}

  get pid(): number | undefined {
    return this.program?.pid
  }

  /** The pause that is shown now, for the run to read a declared stop from. */
  get paused(): Pause | undefined {
    return this.waiting[0]
  }

  onStdout(listener: (chunk: Buffer) => void): void {
    this.outputListeners.push(listener)
  }

  /** The debugger has no messages of its own; the program's error output is a DAP event. */
  onStderr(): void {}

  onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void {
    this.exitListeners.push(listener)
  }

  /** A program that did not start is reported to the run and by the session's end. */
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
    return this.program ? this.program.isGone() : !this.isStarting
  }

  /** A stop's signals: `SIGTERM` asks for the end, `SIGKILL` says that the stop's time is over. */
  signalTree(signal: ProcessTreeSignal): void {
    if (this.program?.hasExited()) this.program.signal(signal)
    else if (signal === 'SIGKILL') this.program?.kill()
    else this.end()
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

  private bodyOf(command: string, args: unknown): unknown {
    const answer = this.commonAnswers[command] ?? this.answers[command]
    if (answer) return answer(args)
    throw new Error(this.refusalFor(command))
  }

  /** What has to follow an answer, never come before it. */
  private afterAnswer(command: string): void {
    if (command === 'initialize') this.sendEvent('initialized')
    if (RESUMES.has(command)) this.publishPause()
  }

  /** The launch that may start now. @throws Without one, and for a second start. */
  private takeLaunch(): OwnLaunchArguments {
    if (!this.launch || this.isEnding || this.isStarting || this.program)
      throw new Error('Nothing was launched.')
    return this.launch
  }

  /** Every breakpoint is known: the port opens, then the program starts; its connections go to {@link OwnDebugServer.greet}. */
  private async start(): Promise<void> {
    const launch = this.takeLaunch()
    this.isStarting = true
    const listener = createServer((socket) => this.receive(socket))
    this.listener = listener
    try {
      const port = await listenOnLoopback(listener)
      const program = await this.programFor(launch, port)
      // The end may have been asked for meanwhile; the listener can have opened after its close.
      if (this.isEnding)
        throw new Error('The run was stopped before the program started.')
      this.isStarting = false
      this.startProgram(program)
    } catch (error) {
      listener.close()
      this.finish(undefined, error instanceof Error ? error : undefined)
      throw error
    }
    if (this.pid !== undefined) this.onProgramStarted(this.pid)
  }

  /** One connection of the program. */
  private receive(socket: Socket): void {
    this.openSockets.add(socket)
    socket.once('close', () => this.openSockets.delete(socket))
    socket.setNoDelay(true)
    const tooLate = setTimeout(
      () => socket.destroy(),
      DEBUG_GREETING_TIMEOUT_MS,
    )
    this.greet(socket, () => clearTimeout(tooLate)).catch(() => {
      clearTimeout(tooLate)
      socket.destroy()
    })
  }

  /** Starts the program; its end, also that of one that did not start, comes to {@link OwnDebugServer.finish}. */
  private startProgram({ command, args, cwd, env, known }: OwnProgram): void {
    const child = spawn(command, args, {
      cwd,
      // Its own process group, so that a stop reaches everything the program started.
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
    })
    // Without a process id the program never started; a failed signal to a live one is no end.
    child.on('error', (error) => {
      if (child.pid === undefined) this.finish(undefined, error)
    })
    if (child.pid === undefined) return
    // Decoded per stream, so a character split between two chunks stays whole.
    this.passOutput('stdout', child.stdout.setEncoding('utf8'), known)
    this.passOutput('stderr', child.stderr.setEncoding('utf8'), known)
    this.program = new DebuggedProcess(child, child.pid, {
      isPaused: () => this.hasPauseLeft(),
      endsWithLeader: this.endsWithLeader,
      onEnd: (end) => this.finish(end),
    })
  }

  /** Passes a stream on. In a run with known secrets its last characters wait for the next chunk, up to a second; a pause and the end let them go. */
  private passOutput(
    category: 'stdout' | 'stderr',
    stream: Readable,
    known: KnownValueMask | FoundValueMask | undefined,
  ): void {
    const send = (output: string): void => {
      if (!this.hasEnded && output) this.sendOutput(category, output)
    }
    if (!known) {
      stream.on('data', send)
      return
    }
    const stage = createKnownValueMaskStage(known, {
      holdMs: NODE_SERVER_OUTPUT_ROOT_HOLD_MS,
      schedule: scheduleWithRealTimer,
      release: send,
    })
    const release = (): void => send(stage.end())
    this.heldOutputs.push(release)
    stream.on('data', (text: string) => {
      send(stage.write(text))
      // The pause came before this text of the line above it.
      if (this.paused) release()
    })
  }

  /** Hands a piece of the program's output to the editor, its known secrets masked. */
  protected sendOutput(category: 'stdout' | 'stderr', output: string): void {
    this.sendEvent('output', { category, output })
  }

  /** Sends what waits at the end of both streams, a secret that has only begun masked too. */
  protected releaseOutputs(): void {
    for (const release of this.heldOutputs) release()
  }

  /** Nothing pauses, connects or writes any more. Who is connected stays so until {@link OwnDebugServer.closeConnections}. */
  protected stopServing(): void {
    this.releaseOutputs()
    this.hasEnded = true
    this.listener?.close()
    this.waiting.length = 0
  }

  /** Closes every connection, as the last step of an end: a paused program can run on from then on, so everyone has to know the end before. */
  protected closeConnections(): void {
    for (const socket of this.openSockets) socket.destroy()
  }

  /** Tells the adapter that its debugger is over, after the session's `terminated`. */
  protected tellExit(exitCode: number | undefined): void {
    for (const listener of this.exitListeners) listener(exitCode ?? null, null)
  }

  /** Puts a pause on the list. One is shown at a time; another waits until this one goes on. */
  protected addPause(paused: Pause): void {
    this.waiting.push(paused)
    if (this.waiting.length === 1) this.publishPause()
  }

  /** Takes back the pause of a program that died at it; one that went on, or was told to end, is not in the list any more. */
  protected dropPause(paused: Pause): void {
    const index = this.waiting.indexOf(paused)
    if (index === -1 || this.isEnding || this.hasEnded) return
    const threadId = this.thread().id
    this.waiting.splice(index, 1)
    if (index > 0) return
    this.tellResumed(threadId)
    this.publishPause()
  }

  protected requirePause(): Pause {
    const { paused } = this
    if (!paused) throw new Error(this.notPaused)
    return paused
  }

  /**
   * Lets the shown pause go on; the next waiting one is shown after the answer.
   * @param letGo - Tells the program to go on; settles once it was told, not once it stops again.
   */
  protected async leavePause(
    letGo: (paused: Pause) => Promise<void>,
    beforeTold: () => Promise<void> = async () => undefined,
  ): Promise<DebugProtocol.ContinueResponse['body']> {
    const paused = this.requirePause()
    // A key that repeats, or the learner beside the chat: a second request must not let the next pause go, which nobody has seen.
    if (paused === this.leaving || this.isEnding)
      throw new Error(this.notPaused)
    this.leaving = paused
    const threadId = this.thread().id
    try {
      await letGo(paused)
    } catch (error) {
      // It stands there still, so the next request may try again.
      this.leaving = undefined
      throw error
    }
    const index = this.waiting.indexOf(paused)
    // It died meanwhile, and the editor has heard so; or Stop came first, and the signal has to find it here.
    if (index === -1 || this.isEnding) throw new Error(this.notPaused)
    this.waiting.splice(index, 1)
    await beforeTold()
    this.tellResumed(threadId)
    return { allThreadsContinued: false }
  }

  /** Tells the editor that a pause is over. When the chat let the program go on, the editor asked for nothing and would show the pause until the next one. */
  private tellResumed(threadId: DebugThreadId): void {
    this.sendEvent('continued', { threadId, allThreadsContinued: false })
  }

  /** Writes one sentence of Codebook's own to the Debug Console. */
  protected tellConsole(sentence: string): void {
    this.sendEvent('output', { category: 'console', output: `${sentence}\n` })
  }

  protected sendEvent(event: string, body?: unknown): void {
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

/** Opens a listener on a free port of 127.0.0.1 and gives the port. Called by {@link OwnDebugServer} and {@link readPhpCodeLines}. @example await listenOnLoopback(createServer()) // => 52114 */
export function listenOnLoopback(listener: Server): Promise<number> {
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
