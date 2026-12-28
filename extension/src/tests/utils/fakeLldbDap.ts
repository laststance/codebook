import { resolve } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type * as AdapterModule from '../../lldbDebugAdapter'
import type {
  LldbProcessSpawner,
  SpawnedLldbProcess,
} from '../../lldbDebugAdapter'
import type * as DebuggerModule from '../../vscodeRustLldbDebugger'

import { loadModule } from './loadModule'

/** Encodes one DAP message as `lldb-dap` writes it. */
export function dapFrame(message: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  return Buffer.concat([
    Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, 'utf8'),
    body,
  ])
}

/** A stack frame the fake adapter answers `stackTrace` with. */
export type FakeFrame = {
  path: string
  line: number
  column: number
  name: string
}

/** How the fake `lldb-dap` behaves; every field has a default of a healthy adapter. */
export type FakeDapScript = {
  /** The line a requested breakpoint binds on; `undefined` leaves it unverified. Default: the requested line. */
  boundLine?: (path: string, line: number) => number | undefined
  /** Whether `initialize` is answered; `false` holds the launch forever. */
  answersInitialize?: boolean
  /** Called on `launch` after the answer. */
  onLaunch?: (dap: FakeLldbDap) => void
  /** The reason `lldb-dap` refuses the `launch` with (an error answer, no target); default: the launch is accepted. */
  refusesLaunch?: string
  /** Called on `configurationDone` after the answer; default: the `process` event of pid 4242. */
  onConfigurationDone?: (dap: FakeLldbDap) => void
  /** Called on `disconnect`; default: answer, `exited` (code 9), `terminated`, then the adapter exits. */
  onDisconnect?: (dap: FakeLldbDap, request: DebugProtocol.Request) => void
  /** Holds the answers of `setBreakpoints` sent after `configurationDone` until `releaseHeldAnswers`. */
  holdsLaterSetBreakpoints?: boolean
  /** Which signal ends the adapter's process group; `never` keeps it alive. */
  endsOn?: 'SIGTERM' | 'SIGKILL' | 'never'
  /** Called on `scopes` before the answer, e.g. to mirror `lldb-dap` replacing shared `VARREF_LOCALS` with the requested frame's locals. */
  onScopes?: (dap: FakeLldbDap, request: DebugProtocol.Request) => void
  /** The scopes and variables answered for every paused frame. */
  scopes?: DebugProtocol.Scope[]
  variables?: Record<number, DebugProtocol.Variable[]>
}

/** A request {@link FakeLldbDap.holdFirst} holds: every request after it waits behind it, as `lldb-dap` serves one request at a time. */
export type HeldDapRequest = {
  /** Whether the held request reached the fake and waits. */
  isHeld(): boolean
  /** The commands of the requests that wait behind it, in order. */
  queued(): string[]
  /** Answers the held request (as the fake does, or with the debugger's error), then every request behind it in order; later requests are answered at once. */
  release(outcome?: 'answer' | 'error'): void
  /** Answers the held request alone: the first request waiting behind it becomes the held one and later requests keep waiting behind it, as `lldb-dap` writes each answer on its own; with nothing waiting the hold ends. */
  releaseOne(): void
}

/**
 * A fake `lldb-dap` process behind the inline adapter: it reads the framed requests the adapter writes, answers them as `lldb-dap` does, and records each request and signal.
 * It serves one request at a time, as the measured `lldb-dap` does: each request is answered before the next is read, and a request {@link FakeLldbDap.holdFirst} holds keeps every later one (a `continue` too) unanswered until the test releases it.
 */
export class FakeLldbDap implements SpawnedLldbProcess {
  readonly pid: number
  readonly requests: DebugProtocol.Request[] = []
  readonly signals: string[] = []
  /** Throws from the next `isTreeGone` look, once. */
  failNextTreeLook = false
  /** The frame the next `stackTrace` answers. */
  frame?: FakeFrame
  /** The frames below {@link FakeLldbDap.frame} the next `stackTrace` answers, as many as its `levels` allow. */
  callers: FakeFrame[] = []
  /** The `totalFrames` the next `stackTrace` answers; absent by default, as a fake that names no count. */
  totalFrames?: number
  /** The variables the next answers give in place of the script's, by reference. */
  variables?: Record<number, DebugProtocol.Variable[]>
  /** The request held by {@link FakeLldbDap.holdFirst} and the ones waiting behind it. */
  private hold?: {
    readonly picks: (request: DebugProtocol.Request) => boolean
    held?: DebugProtocol.Request
    readonly waiting: DebugProtocol.Request[]
    released: boolean
  }
  private exited = false
  private sequence = 1000
  private readonly breakpointIds = new Map<string, number>()
  private readonly heldAnswers: Array<() => void> = []
  private configurationDone = false
  private readonly stdoutListeners: Array<(chunk: Buffer) => void> = []
  private readonly exitListeners: Array<
    (code: number | null, signal: NodeJS.Signals | null) => void
  > = []

  constructor(
    readonly environment: NodeJS.ProcessEnv,
    private readonly script: FakeDapScript,
    pid: number,
  ) {
    this.pid = pid
  }

  writeStdin(data: Buffer): void {
    if (this.exited) return
    const text = data.toString('utf8')
    const body = text.slice(text.indexOf('\r\n\r\n') + 4)
    const request = JSON.parse(body) as DebugProtocol.Request
    this.requests.push(request)
    const hold = this.hold
    // While a request is held, every later one waits behind it in order: nothing is answered out of turn.
    if (hold && !hold.released && (hold.held || hold.picks(request))) {
      if (hold.held) hold.waiting.push(request)
      else hold.held = request
      return
    }
    this.answer(request)
  }

  /**
   * Holds the first request the predicate picks from now on, unanswered, with every request after it waiting behind it, as a slow `lldb-dap` does.
   * @param picks - Which request is the slow one.
   * @returns The handle the test releases it with.
   */
  holdFirst(
    picks: (request: DebugProtocol.Request) => boolean,
  ): HeldDapRequest {
    const hold = {
      picks,
      held: undefined as DebugProtocol.Request | undefined,
      waiting: [] as DebugProtocol.Request[],
      released: false,
    }
    this.hold = hold
    return {
      isHeld: () => hold.held !== undefined && !hold.released,
      queued: () => hold.waiting.map((request) => request.command),
      release: (outcome = 'answer'): void => {
        const held = hold.held
        if (!held) throw new Error('no request was held')
        hold.released = true
        if (outcome === 'answer') this.answer(held)
        else this.respond(held, undefined, false)
        for (const request of hold.waiting.splice(0)) this.answer(request)
      },
      releaseOne: (): void => {
        const held = hold.held
        if (!held) throw new Error('no request was held')
        hold.held = hold.waiting.shift()
        // Nothing left behind it: the hold ends and later requests are answered at once.
        if (!hold.held) hold.released = true
        this.answer(held)
      },
    }
  }

  onStdout(listener: (chunk: Buffer) => void): void {
    this.stdoutListeners.push(listener)
  }

  onStderr(): void {}

  onExit(
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void {
    this.exitListeners.push(listener)
  }

  onError(): void {}

  signalTree(signal: 'SIGTERM' | 'SIGKILL'): void {
    this.signals.push(signal)
    if (signal === (this.script.endsOn ?? 'SIGTERM')) this.exit(null)
  }

  isTreeGone(): boolean {
    if (this.failNextTreeLook) {
      this.failNextTreeLook = false
      throw new Error('the process group probe failed')
    }
    return this.exited
  }

  /** The commands of the requests received, in order. */
  commands(): string[] {
    return this.requests.map((request) => request.command)
  }

  /** Writes raw bytes to the adapter's stdout, as one chunk. */
  writeRaw(chunk: Buffer): void {
    for (const listener of this.stdoutListeners) listener(chunk)
  }

  /** Sends one DAP message to the adapter. */
  send(
    message: Omit<DebugProtocol.ProtocolMessage, 'seq'> &
      Record<string, unknown>,
  ): void {
    this.writeRaw(dapFrame({ seq: ++this.sequence, ...message }))
  }

  /** Sends one DAP event. */
  event(event: string, body?: unknown): void {
    this.send({ type: 'event', event, ...(body === undefined ? {} : { body }) })
  }

  /** The adapter's id of the breakpoint at a file's line, as it numbered it when it was set. */
  breakpointId(path: string, line: number): number {
    return this.breakpointIds.get(`${path}:${line}`) ?? -1
  }

  /** Pauses the target at a frame for a reason, naming the breakpoints hit. */
  stop(
    frame: FakeFrame,
    reason: string,
    hitBreakpointIds: number[] = [],
  ): void {
    this.frame = frame
    this.event('stopped', { reason, threadId: 1, hitBreakpointIds })
  }

  /** Answers the `setBreakpoints` held by {@link FakeDapScript.holdsLaterSetBreakpoints}. */
  releaseHeldAnswers(): void {
    for (const answer of this.heldAnswers.splice(0)) answer()
  }

  /** The adapter process exits. */
  exit(code: number | null): void {
    if (this.exited) return
    this.exited = true
    for (const listener of this.exitListeners) listener(code, null)
  }

  private respond(
    request: DebugProtocol.Request,
    body?: unknown,
    success = true,
  ): void {
    this.send({
      type: 'response',
      request_seq: request.seq,
      command: request.command,
      success,
      ...(body === undefined ? {} : { body }),
    })
  }

  private answer(request: DebugProtocol.Request): void {
    switch (request.command) {
      case 'initialize':
        if (this.script.answersInitialize !== false) this.respond(request, {})
        return
      case 'launch':
        if (this.script.refusesLaunch === undefined) this.respond(request)
        else
          this.send({
            type: 'response',
            request_seq: request.seq,
            command: 'launch',
            success: false,
            message: 'error',
            body: { error: { id: 1, format: this.script.refusesLaunch } },
          })
        this.script.onLaunch?.(this)
        return
      case 'setBreakpoints':
        this.answerSetBreakpoints(request)
        return
      case 'configurationDone':
        this.configurationDone = true
        this.respond(request)
        if (this.script.onConfigurationDone)
          this.script.onConfigurationDone(this)
        else
          this.event('process', {
            name: '/repo/target/debug/deps/pantry_types-1a2b3c',
            systemProcessId: 4242,
          })
        return
      case 'disconnect':
        if (this.script.onDisconnect) this.script.onDisconnect(this, request)
        else {
          this.respond(request)
          this.event('exited', { exitCode: 9 })
          this.event('terminated')
          this.exit(0)
        }
        return
      case 'stackTrace':
        this.answerStackTrace(request)
        return
      case 'scopes':
        this.script.onScopes?.(this, request)
        this.respond(request, { scopes: this.script.scopes ?? [] })
        return
      case 'variables': {
        const reference = (request.arguments as { variablesReference: number })
          .variablesReference
        this.respond(request, {
          variables:
            (this.variables ?? this.script.variables)?.[reference] ?? [],
        })
        return
      }
      default:
        this.respond(request)
    }
  }

  /** Answers `stackTrace` with the paused frame and its callers, as many as the request's `levels` allow, numbered from 1. */
  private answerStackTrace(request: DebugProtocol.Request): void {
    const levels =
      (request.arguments as { levels?: number } | undefined)?.levels ??
      Number.POSITIVE_INFINITY
    const frames = this.frame ? [this.frame, ...this.callers] : []
    this.respond(request, {
      stackFrames: frames.slice(0, levels).map((frame, index) => ({
        id: index + 1,
        name: frame.name,
        line: frame.line,
        column: frame.column,
        source: { path: frame.path },
      })),
      ...(this.totalFrames === undefined
        ? {}
        : { totalFrames: this.totalFrames }),
    })
  }

  private answerSetBreakpoints(request: DebugProtocol.Request): void {
    const args = request.arguments as DebugProtocol.SetBreakpointsArguments
    const path = args.source.path ?? ''
    const breakpoints = (args.breakpoints ?? []).map((requested) => {
      const key = `${path}:${requested.line}`
      if (!this.breakpointIds.has(key))
        this.breakpointIds.set(key, this.breakpointIds.size + 1)
      const line = (this.script.boundLine ?? ((_path, wanted) => wanted))(
        path,
        requested.line,
      )
      return {
        id: this.breakpointIds.get(key),
        verified: line !== undefined,
        ...(line === undefined ? {} : { line }),
        source: { path },
      }
    })
    const answer = (): void => this.respond(request, { breakpoints })
    if (this.configurationDone && this.script.holdsLaterSetBreakpoints)
      this.heldAnswers.push(answer)
    else answer()
  }
}

/** A breakpoint of the fake editor. */
type FakeSourceBreakpoint = {
  readonly enabled: boolean
  readonly condition?: string
  readonly location: {
    uri: { fsPath: string }
    range: { start: { line: number; character: number } }
  }
}

/**
 * A fake editor with the real {@link LldbDebugAdapterHost} and {@link VscodeRustLldbDebugger} loaded against it: it starts sessions through the host's factory as VS Code does (`initialize`, `launch`, one `setBreakpoints` per file, `configurationDone`), keeps the breakpoints, and sends `setBreakpoints` again when a breakpoint is removed.
 * @param script - How the fake `lldb-dap` behaves.
 * @param createDap - Makes the adapter process; a {@link FakeLldbDap} with the script by default.
 * @returns The editor, the host, each fake adapter process, and the loaded debugger module.
 */
export async function fakeLldbEditor(
  script: FakeDapScript = {},
  createDap = (environment: NodeJS.ProcessEnv, pid: number): FakeLldbDap =>
    new FakeLldbDap(environment, script, pid),
) {
  let factory: vscode.DebugAdapterDescriptorFactory | undefined
  const adapters: FakeLldbDap[] = []
  const editorEvents: DebugProtocol.ProtocolMessage[] = []
  const terminateListeners: Array<(session: vscode.DebugSession) => void> = []
  const stopDebuggingCalls: string[] = []
  /** What `debug.breakpoints` names. */
  const breakpoints: FakeSourceBreakpoint[] = []
  /** What the editor shows and sends; fewer than it names once it keeps one for a line. */
  const shown: FakeSourceBreakpoint[] = []
  let isOnePerLine = false
  let activeSession:
    { session: vscode.DebugSession; adapter: vscode.DebugAdapter } | undefined
  let requestSequence = 0
  const pending = new Map<number, (response: DebugProtocol.Response) => void>()

  class EventEmitter<Value> {
    private readonly listeners = new Set<(value: Value) => void>()
    event = (listener: (value: Value) => void): vscode.Disposable => {
      this.listeners.add(listener)
      return { dispose: () => this.listeners.delete(listener) }
    }
    fire(value: Value): void {
      for (const listener of this.listeners) listener(value)
    }
    dispose(): void {
      this.listeners.clear()
    }
  }
  class Position {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  }
  class Location {
    readonly range: { start: Position }
    constructor(
      readonly uri: { fsPath: string },
      start: Position,
    ) {
      this.range = { start }
    }
  }
  class SourceBreakpoint {
    constructor(
      readonly location: Location,
      readonly enabled = true,
      readonly condition?: string,
    ) {}
  }
  class DebugAdapterInlineImplementation {
    constructor(readonly implementation: vscode.DebugAdapter) {}
  }

  /** Sends a request through the adapter and resolves with its answer. */
  const request = (
    adapter: vscode.DebugAdapter,
    command: string,
    args?: unknown,
  ): Promise<DebugProtocol.Response> => {
    const seq = ++requestSequence
    const answered = new Promise<DebugProtocol.Response>((resolveAnswer) =>
      pending.set(seq, resolveAnswer),
    )
    adapter.handleMessage({ seq, type: 'request', command, arguments: args })
    return answered
  }

  /** Takes a breakpoint in; where the editor keeps one for a line, the one that stands there stays. */
  const addBreakpoint = (added: FakeSourceBreakpoint): void => {
    breakpoints.push(added)
    const { uri, range } = added.location
    if (!isOnePerLine || !shownAt(uri.fsPath, range.start.line + 1))
      shown.push(added)
  }

  const shownAt = (
    path: string,
    line: number,
  ): FakeSourceBreakpoint | undefined =>
    shown.find(
      ({ location: { uri, range } }) =>
        uri.fsPath === path && range.start.line + 1 === line,
    )

  /** Sends `setBreakpoints` for one file with the editor's breakpoints in it. */
  const sendBreakpointsOf = (
    adapter: vscode.DebugAdapter,
    path: string,
  ): Promise<DebugProtocol.Response> =>
    request(adapter, 'setBreakpoints', {
      source: { path },
      breakpoints: shown
        .filter(
          ({ location, enabled }) => enabled && location.uri.fsPath === path,
        )
        .map(({ location, condition }) => ({
          line: location.range.start.line + 1,
          ...(condition === undefined ? {} : { condition }),
        })),
    })

  const learnersBreakpoint = (
    path: string,
    line: number,
    enabled = true,
    condition?: string,
  ): FakeSourceBreakpoint =>
    new SourceBreakpoint(
      new Location({ fsPath: path }, new Position(line - 1, 0)),
      enabled,
      condition,
    )

  const editor = {
    EventEmitter,
    DebugAdapterInlineImplementation,
    Position,
    Location,
    SourceBreakpoint,
    Uri: { file: (path: string) => ({ fsPath: path, scheme: 'file' }) },
    workspace: {
      getWorkspaceFolder: (uri: { fsPath: string }) => ({
        uri,
        name: 'repo',
        index: 0,
      }),
      textDocuments: [],
    },
    debug: {
      get breakpoints() {
        return [...breakpoints]
      },
      registerDebugAdapterDescriptorFactory(
        _type: string,
        registered: vscode.DebugAdapterDescriptorFactory,
      ) {
        factory = registered
        return { dispose: () => undefined }
      },
      addBreakpoints(added: FakeSourceBreakpoint[]): void {
        for (const breakpoint of added) addBreakpoint(breakpoint)
      },
      removeBreakpoints(removed: FakeSourceBreakpoint[]): void {
        const paths = new Set<string>()
        for (const breakpoint of removed) {
          const index = breakpoints.indexOf(breakpoint)
          if (index !== -1) breakpoints.splice(index, 1)
          const place = shown.indexOf(breakpoint)
          if (place !== -1) shown.splice(place, 1)
          // One the editor dropped before is gone for the session already.
          if (place !== -1 || !isOnePerLine)
            paths.add(breakpoint.location.uri.fsPath)
        }
        // A live session gets each changed file's breakpoints again, as VS Code sends them.
        if (activeSession)
          for (const path of paths)
            void sendBreakpointsOf(activeSession.adapter, path)
      },
      onDidTerminateDebugSession(
        listener: (session: vscode.DebugSession) => void,
      ) {
        terminateListeners.push(listener)
        return {
          dispose: () =>
            terminateListeners.splice(terminateListeners.indexOf(listener), 1),
        }
      },
      async startDebugging(
        folder: unknown,
        configuration: vscode.DebugConfiguration,
      ): Promise<boolean> {
        const session = {
          id: 'lldb-session-1',
          name: configuration.name,
          type: configuration.type,
          configuration: { ...configuration },
          workspaceFolder: folder,
          customRequest: async (command: string, args?: unknown) => {
            const answer = await request(adapter, command, args)
            if (!answer.success)
              throw new Error(answer.message ?? `${command} failed`)
            return answer.body
          },
        } as unknown as vscode.DebugSession
        let adapter: vscode.DebugAdapter
        try {
          const descriptor = (await factory?.createDebugAdapterDescriptor(
            session,
            undefined,
          )) as unknown as DebugAdapterInlineImplementation
          adapter = descriptor.implementation
        } catch (error) {
          editorEvents.push({
            seq: 0,
            type: 'refused',
            message: error instanceof Error ? error.message : String(error),
          } as unknown as DebugProtocol.ProtocolMessage)
          return false
        }
        activeSession = { session, adapter }
        adapter.onDidSendMessage((message) => {
          const protocolMessage = message as DebugProtocol.ProtocolMessage
          editorEvents.push(protocolMessage)
          if (protocolMessage.type === 'response') {
            const response = protocolMessage as DebugProtocol.Response
            pending.get(response.request_seq)?.(response)
            pending.delete(response.request_seq)
          }
        })
        await request(adapter, 'initialize', { adapterID: 'codebook-lldb' })
        await request(adapter, 'launch', session.configuration)
        const paths = [
          ...new Set(shown.map((item) => item.location.uri.fsPath)),
        ]
        for (const path of paths) await sendBreakpointsOf(adapter, path)
        void request(adapter, 'configurationDone')
        return true
      },
      async stopDebugging(session?: vscode.DebugSession): Promise<void> {
        stopDebuggingCalls.push(session?.id ?? 'none')
        const current = activeSession
        if (!current) return
        await request(current.adapter, 'disconnect', {
          terminateDebuggee: true,
        })
        // Only the session this call disconnected ends; a later session stays.
        if (activeSession === current) activeSession = undefined
        for (const listener of [...terminateListeners])
          listener(current.session)
      },
    },
  }

  const adapterModule = await loadModule<typeof AdapterModule>(
    resolve(__dirname, '../../lldbDebugAdapter.js'),
    { vscode: editor },
  )
  const debuggerModule = await loadModule<typeof DebuggerModule>(
    resolve(__dirname, '../../vscodeRustLldbDebugger.js'),
    { vscode: editor },
  )
  let nowMs = 0
  const spawner: LldbProcessSpawner = (_executable, environment) => {
    const dap = createDap(environment, 4100 + adapters.length)
    adapters.push(dap)
    return dap
  }
  const host = new adapterModule.LldbDebugAdapterHost(
    editor,
    spawner,
    () => nowMs,
  )
  return {
    editor,
    host,
    adapters,
    adapterModule,
    debuggerModule,
    editorEvents,
    stopDebuggingCalls,
    /** The editor's breakpoints. */
    breakpoints: () => [...breakpoints],
    /** The factory VS Code would call for a session. */
    factory: () => factory,
    /** The inline debug adapter of the active session, when one is running. */
    activeAdapter: () => activeSession?.adapter,
    /** Moves the host's token clock. */
    advanceTokenClock: (milliseconds: number): void => {
      nowMs += milliseconds
    },
    /** Adds a breakpoint of the learner. */
    addLearnerBreakpoint: (
      path: string,
      line: number,
      enabled = true,
      condition?: string,
    ): void =>
      addBreakpoint(learnersBreakpoint(path, line, enabled, condition)),
    /**
     * Makes the editor keep one breakpoint for a line, as VS Code does: the first one is shown and sent, while `debug.breakpoints` goes on naming all, and taking out one that is not shown sends nothing.
     * Called before any breakpoint is set, by tests of a line that both the learner and Codebook marked.
     */
    keepOneBreakpointPerLine: (): void => {
      isOnePerLine = true
    },
    /** The lines of a file that show a breakpoint. */
    linesShownIn: (path: string): number[] =>
      shown
        .filter(({ location }) => location.uri.fsPath === path)
        .map(({ location }) => location.range.start.line + 1),
    /** The learner clicks the gutter: the breakpoint of the line goes, whosever it is, or theirs comes. Settles once the session knows, long before a hand clicks again. */
    clickGutter: async (path: string, line: number): Promise<void> => {
      const there = shownAt(path, line)
      if (there) {
        shown.splice(shown.indexOf(there), 1)
        breakpoints.splice(breakpoints.indexOf(there), 1)
      } else addBreakpoint(learnersBreakpoint(path, line))
      if (activeSession) await sendBreakpointsOf(activeSession.adapter, path)
    },
    /** Sends a file's breakpoints to the running session, as VS Code does when the learner changed one. */
    sendBreakpointsOf: (path: string): void => {
      if (activeSession) void sendBreakpointsOf(activeSession.adapter, path)
    },
    /** Sends a request of the learner to the running session, as a button of the debug toolbar does. */
    learnerRequest: (command: string, args?: unknown): void => {
      if (activeSession) void request(activeSession.adapter, command, args)
    },
  }
}
