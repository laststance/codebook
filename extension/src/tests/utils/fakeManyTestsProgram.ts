import type { DebugProtocol } from '@vscode/debugprotocol'

import { dapFrame, type FakeDapScript, FakeLldbDap } from './fakeLldbDap'

/** One frame of a running program. */
type ProgramFrame = { name: string; path: string; line: number }

/** One line the program executes: the thread's stack, the executed line's frame first. */
export type ProgramStep = {
  stack: ProgramFrame[]
  /** The executing thread; 1 by default. */
  thread?: number
  /** Lines other threads execute at the same moment, so one stop of the process can hold several breakpoints; each is reported after the one before it. */
  together?: Array<{ thread: number; stack: ProgramFrame[] }>
  /** What other threads hold meanwhile. */
  otherStacks?: Record<number, ProgramFrame[]>
  /** The program waits before this line until the test calls {@link FakeManyTestsProgram.goOn}. */
  waits?: boolean
}

/**
 * A fake `lldb-dap` with a program behind it that executes lines in order and pauses at the armed ones. As the measured `lldb-dap` does, it deletes a breakpoint a file's request no longer carries and gives a new id to one that is set again.
 * Used by the tests of {@link LldbTestScope}, which drive the real adapter host, gate and debugger against it.
 */
export class FakeManyTestsProgram extends FakeLldbDap {
  private readonly armed = new Map<string, Map<number, number>>()
  private lastId = 0
  private position = -1
  private hasGoneOn = false
  /** Commands of the debugger's own that stay unanswered. */
  readonly unanswered = new Set<string>()
  private readonly held: DebugProtocol.Request[] = []

  constructor(
    environment: NodeJS.ProcessEnv,
    pid: number,
    private readonly steps: readonly ProgramStep[],
    private readonly options: Pick<FakeDapScript, 'scopes' | 'variables'> & {
      /** Lines the program holds no code for. */
      emptyLines?: readonly number[] | undefined
      /** Lines without code whose breakpoint the debugger puts on a later line. */
      movedLines?: Readonly<Record<number, number>> | undefined
    } = {},
  ) {
    super(environment, options, pid)
  }

  override writeStdin(data: Buffer): void {
    const text = data.toString('utf8')
    const request = JSON.parse(
      text.slice(text.indexOf('\r\n\r\n') + 4),
    ) as DebugProtocol.Request
    if (this.unanswered.has(request.command)) {
      this.requests.push(request)
      this.held.push(request)
      return
    }
    this.answerRequest(request, data)
  }

  /** Answers the requests that stayed unanswered, and every later one at once. */
  answerHeld(): void {
    this.unanswered.clear()
    for (const request of this.held.splice(0)) {
      this.requests.splice(this.requests.indexOf(request), 1)
      this.answerRequest(request, dapFrame(request))
    }
  }

  private answerRequest(request: DebugProtocol.Request, data: Buffer): void {
    switch (request.command) {
      case 'setBreakpoints':
        this.requests.push(request)
        this.reply(request, { breakpoints: this.setLines(request) })
        return
      case 'configurationDone':
      case 'continue':
      case 'next':
        this.requests.push(request)
        this.reply(request, { allThreadsContinued: true })
        this.event('continued', { allThreadsContinued: true })
        this.run()
        return
      case 'threads':
        this.requests.push(request)
        this.reply(request, {
          threads: [...this.stacks().keys()].map((id) => ({ id, name: '' })),
        })
        return
      case 'stackTrace':
        this.requests.push(request)
        this.reply(request, { stackFrames: this.framesOf(request) })
        return
      default:
        super.writeStdin(data)
    }
  }

  /** Lets a program that waits before a line go on. */
  goOn(): void {
    this.hasGoneOn = true
    this.run()
  }

  /** Resumes a paused program without a word, as a command of the learner in the Debug Console does. */
  resumeUnreported(): void {
    this.run()
  }

  /** The lines armed in a file. */
  armedLines(path: string): number[] {
    return [...(this.armed.get(path)?.keys() ?? [])].sort((a, b) => a - b)
  }

  private reply(request: DebugProtocol.Request, body: unknown): void {
    this.send({
      type: 'response',
      request_seq: request.seq,
      command: request.command,
      success: true,
      body,
    })
  }

  private setLines(request: DebugProtocol.Request) {
    const args = request.arguments as DebugProtocol.SetBreakpointsArguments
    const path = args.source.path ?? ''
    const before = this.armed.get(path) ?? new Map<number, number>()
    const now = new Map<number, number>()
    const reported = (args.breakpoints ?? []).map(({ line }) => {
      const id =
        before.get(this.options.movedLines?.[line] ?? line) ??
        (this.lastId += 1)
      const isEmpty = this.options.emptyLines?.includes(line) ?? false
      const bound = this.options.movedLines?.[line] ?? line
      if (!isEmpty) now.set(bound, id)
      return { id, verified: !isEmpty, line: bound, source: { path } }
    })
    this.armed.set(path, now)
    return reported
  }

  /** Executes lines until an armed one, a wait or the end. */
  private run(): void {
    for (;;) {
      const next = this.steps[this.position + 1]
      if (!next) {
        this.event('exited', { exitCode: 0 })
        this.event('terminated')
        return
      }
      if (next.waits && !this.hasGoneOn) return
      this.position += 1
      this.hasGoneOn = false
      const hits = [
        { thread: next.thread ?? 1, stack: next.stack },
        ...(next.together ?? []),
      ].flatMap(({ thread, stack: [top] }) => {
        const id = top && this.armed.get(top.path)?.get(top.line)
        return id === undefined ? [] : [{ thread, id }]
      })
      if (hits.length === 0) continue
      for (const { thread, id } of hits)
        this.event('stopped', {
          reason: 'breakpoint',
          threadId: thread,
          hitBreakpointIds: [id],
          allThreadsStopped: true,
        })
      return
    }
  }

  private stacks(): Map<number, ProgramFrame[]> {
    const step = this.steps[this.position]
    const others = Object.entries(step?.otherStacks ?? {}).map(
      ([id, stack]) => [Number(id), stack] as const,
    )
    const together = (step?.together ?? []).map(
      ({ thread, stack }) => [thread, stack] as const,
    )
    return new Map([
      [step?.thread ?? 1, step?.stack ?? []] as const,
      ...together,
      ...others,
    ])
  }

  private framesOf(request: DebugProtocol.Request) {
    const { threadId, levels = Number.POSITIVE_INFINITY } =
      request.arguments as DebugProtocol.StackTraceArguments
    return (this.stacks().get(threadId) ?? [])
      .slice(0, levels)
      .map((frame, index) => ({
        id: index + 1,
        name: frame.name,
        line: frame.line,
        column: 9,
        source: { path: frame.path },
      }))
  }
}
