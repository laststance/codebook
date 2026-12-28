import { basename } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'

import {
  PHP_CONNECTION_LOSS_GRACE_MS,
  PHP_CONTACT_TIMEOUT_MS,
  PHP_FIRST_LINES_MAX_CHARS,
} from './constants'
import type {
  DbgpConnection,
  DbgpFrame,
  DbgpInit,
  DbgpPlace,
} from './dbgpConnection'
import type { DebuggedProcessEnd } from './debuggedProcess'
import type { DebugThreadId } from './domainTypes'
import { isDeclaredHit, PhpBreakpoints, type PhpHit } from './phpBreakpoints'
import type {
  PausedPhp,
  PhpDebugTarget,
  PhpProcess,
  PhpRunningTest,
  PhpRunOutcome,
  PhpStopReader,
} from './phpDebugTypes'
import { type PhpAdmission, PhpProcesses } from './phpProcesses'
import {
  connectedPhp,
  type ConnectedPhp,
  type PhpBreak,
  type PhpCommonOutcome,
  type PhpPause,
  PhpSessionServer,
} from './phpSessionServer'
import { isProcessRunning } from './utils/isProcessRunning'

/** One PHP process of the run that connected. */
type TestPhp = ConnectedPhp & {
  process: PhpProcess
  /** The number of its process in the editor. */
  readonly threadId: DebugThreadId
  /** The stack it connected with; empty before the process's first statement. */
  atStart: readonly DbgpFrame[]
}
/** A process that waits, with the part of the run it is and the test it runs. */
type TestPause = PausedPhp &
  PhpPause<TestPhp> & { readonly process: PhpProcess }
/** The ends of a test that nobody stopped. */
type TestEnd = Extract<
  PhpRunOutcome,
  { kind: 'ended' | 'no-contact' | 'connection-lost' }
>

/** Why a process of the run is not followed, for the Debug Console. */
const NOT_FOLLOWED: Readonly<
  Record<Exclude<PhpAdmission, 'admitted' | 'stranger'>, string>
> = {
  second: 'it connected again while its first connection is open',
  'other-group':
    'it left the process group of the test, so Stop would not end it',
}

/**
 * Codebook's PHP debugger of a `php-test` run: the DAP server that stands where `lldb-dap` stands in a compiled language's run. It starts `php` with Xdebug, which connects back over DBGp, and shows the pauses of that run's processes one at a time.
 *
 * Why it exists: the editor brings no PHP debugger, and a test run is more than one process: PHPUnit's own, an isolated test, forks and other programs, each with a connection of its own. A declared stop is a pause only in the runner or an isolated test while the chosen test runs; everywhere else the program goes on and the stop is counted. Whatever ends the run, one {@link PhpRunOutcome} is told, after the process group was cleared and before the editor hears of an end.
 * Created by {@link OwnedPhpTestRun} for one launch; what it shares with the debugger of a web server's requests is {@link PhpSessionServer}.
 *
 * @example
 * const server = new PhpDebugServer(target)
 * server.onStdout((frame) => adapter.read(frame))
 * server.writeStdin(encodeDapMessage({ seq: 1, type: 'request', command: 'initialize' }))
 */
export class PhpDebugServer extends PhpSessionServer<
  TestPhp,
  TestPause,
  TestEnd
> {
  protected readonly subject = 'test'
  private readonly processes: PhpProcesses
  /** How often each declared stop was run over outside the chosen test. */
  private readonly passedStops = new Map<number, number>()
  /** The looks at a process that lost its connection, by its id, until each is due. */
  private readonly losses = new Map<number, NodeJS.Timeout>()
  /** What PHP wrote before Xdebug connected. */
  private firstOutput = ''
  private hasContact = false
  /** Whether a process of the run runs without its debugger, so a stop in it is not seen. */
  private hasUnfollowed = false

  constructor(protected override readonly target: PhpDebugTarget) {
    super(target, new PhpBreakpoints(target))
    this.processes = new PhpProcesses(target.connectionToken)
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

  protected override sendOutput(
    category: 'stdout' | 'stderr',
    output: string,
  ): void {
    if (!this.hasContact && this.firstOutput.length < PHP_FIRST_LINES_MAX_CHARS)
      this.firstOutput += output
    super.sendOutput(category, output)
  }

  protected async connect(
    init: DbgpInit,
    connection: DbgpConnection,
  ): Promise<TestPhp | undefined> {
    const { pid } = this
    const { processId } = init
    const admission =
      pid === undefined ? 'stranger' : await this.processes.admit(init, pid)
    if (admission !== 'admitted') {
      // One that was ended while it was checked runs nothing any more.
      if (!connection.isClosed) this.refuse(processId, admission)
      return undefined
    }
    return {
      ...connectedPhp(connection, init),
      process: {
        processId,
        role: this.processes.roleOf(processId, { atStart: [] }),
      },
      threadId: this.processes.threadIdOf(processId),
      atStart: [],
    }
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

  /** The Debug Console says it now, and the run's end that a stop may have been missed. */
  protected override tellUnfollowed(sentence: string): void {
    this.hasUnfollowed = true
    super.tellUnfollowed(sentence)
  }

  protected async open(php: TestPhp): Promise<boolean> {
    await php.connection.setFeatures()
    php.atStart = await php.connection.stack()
    if (php.atStart.length === 0) this.takeStart(php.processId)
    this.recognize(php)
    if (this.isEnding) return false
    if (!this.hasContact) {
      this.hasContact = true
      this.target.onContact()
      this.sendEvent('process', {
        name: this.target.shownName,
        systemProcessId: this.pid,
      })
    }
    return true
  }

  /** A PHP is seen from its first statement on, so whatever its process ran before, or lost its connection with, is over. */
  private takeStart(processId: number): void {
    clearTimeout(this.losses.get(processId))
    if (this.program?.hasExited() === false)
      this.processes.succeedRunner(processId, this.pid)
  }

  private recognize(php: TestPhp, now?: readonly DbgpFrame[]): void {
    const { processId, atStart } = php
    php.process = {
      processId,
      role: this.processes.roleOf(
        processId,
        now === undefined ? { atStart } : { atStart, now },
      ),
    }
  }

  protected override onLastStatement({ processId }: TestPhp): void {
    this.processes.ended(processId)
  }

  /** A pause at a breakpoint that counts there and at the end of a step. */
  protected async judgeBreak(
    at: PhpBreak<TestPhp>,
  ): Promise<TestPause | undefined> {
    const { php, stack, hits } = at
    this.recognize(php, stack)
    if (!php.isStepping && this.isNobodysBreak(php, hits)) {
      this.countPassedAt(hits)
      return undefined
    }
    const reader = this.readerOf(at)
    const { test, doubt } = await this.readTest(php, reader)
    const shown = this.shownHits(php, hits, test)
    if (this.isEnding) return undefined
    if (shown.length === 0 && !php.isStepping) {
      this.countPassedAt(hits, at.at, doubt)
      return undefined
    }
    if (doubt === undefined) this.countBeside(php, hits, shown)
    this.settleStops(shown)
    return {
      ...this.pauseAt(at, reader, shown),
      process: php.process,
      ...(test ? { runningTest: test } : {}),
    }
  }

  /** The declared stops of a pause have had it now. */
  private settleStops(shown: readonly PhpHit[]): void {
    for (const { declaredStopIndex } of shown.filter(isDeclaredHit))
      this.breakpoints.settle(declaredStopIndex)
  }

  /** Whether a break needs no look at the running test: nothing of the editor stands there (the program called `xdebug_break`), or only declared stops, which never count in this process. */
  private isNobodysBreak(php: TestPhp, hits: readonly PhpHit[]): boolean {
    return hits.every(
      (hit) => php.process.role === 'other' && isDeclaredHit(hit),
    )
  }

  /** The breakpoints that make a break a pause: the learner's own anywhere, a declared stop only in the runner or an isolated test while the chosen test runs. */
  private shownHits(
    { process }: TestPhp,
    hits: readonly PhpHit[],
    test: PhpRunningTest | undefined,
  ): PhpHit[] {
    const doDeclaredCount = process.role !== 'other' && this.isChosen(test)
    return doDeclaredCount
      ? [...this.breakpoints.stopsMarkedAgain(hits), ...hits]
      : hits.filter((hit) => !isDeclaredHit(hit))
  }

  /**
   * Counts the declared stops of a break that is nobody's pause: the process ran over them outside the chosen test.
   * @param doubt - Why the running test could not be told; nothing is counted then, and the Debug Console says so.
   */
  private countPassedAt(
    hits: readonly PhpHit[],
    at?: DbgpPlace,
    doubt?: string,
  ): void {
    if (this.isEnding) return
    if (doubt === undefined) this.countPassed(hits)
    else
      this.tellOnce(
        `Codebook could not tell which test runs at ${basename(at?.path ?? '')} line ${at?.line}, so it did not pause there: ${doubt}`,
      )
  }

  /** Counts the declared stops on a line at which only the learner's own breakpoint pauses: they were run over outside the chosen test all the same. A step is no run over a stop. */
  private countBeside(
    php: TestPhp,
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
    php: TestPhp,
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

  /**
   * Its pause is over at once.
   * A runner or an isolated test that still lives a moment later runs without its debugger, so the run is ended. When it has ended meanwhile, killed or crashed, the run ends as every other. Of another process nothing is said: libraries end a fork this way.
   */
  protected onLost(php: TestPhp): void {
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

  protected tellOutcome(
    outcome: PhpCommonOutcome | TestEnd,
    leftGroup: number | undefined,
  ): void {
    this.target.onOutcome({
      ...outcome,
      ...(leftGroup === undefined ? {} : { leftGroup }),
    })
  }

  protected endOf(end: DebuggedProcessEnd): TestEnd {
    if (!this.hasContact) return this.endWithoutContact(end)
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
  private endWithoutContact({ exitCode }: DebuggedProcessEnd): TestEnd {
    const firstLines = this.firstLinesOf(this.firstOutput)
    return this.cause
      ? { kind: 'no-contact', firstLines }
      : { kind: 'no-contact', firstLines, exitCode }
  }
}
