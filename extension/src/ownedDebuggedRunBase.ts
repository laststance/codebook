import { NODE_SERVER_STOP_DEADLINE_MS } from './constants'
import type { OutputChannel } from './domainTypes'
import { StudyError, type ErrorCode } from './errors'
import type {
  DebuggedRunEnd,
  DebuggedRunStopper,
  LldbRunEndStops,
  ObservedExitCode,
} from './lldbRunTypes'
import { type BaseLldbHistorySink, OwnedLldbRunBase } from './ownedLldbRunBase'
import { awaitRunConfirmation } from './utils/awaitRunConfirmation'
import { describeBashLeftProgram } from './utils/describeBashLeftProgram'

/** A history that also hears of an end the program came to by itself, and of one that somebody asked for. */
type DebuggedRunSink<Stops extends LldbRunEndStops> = BaseLldbHistorySink & {
  end(elapsedMs: number, end: DebuggedRunEnd<Stops>): void
}

/** The program's one end, as the debugger tells it once the process group was cleared. */
type SettledProgramEnd = {
  /** Absent when the end was asked for before the program was started. */
  exitCode?: number
  /** Whether somebody asked for the end before the program came to it by itself. */
  wasAskedToEnd: boolean
  /** The program's process group while something is left in it that outlived `SIGKILL`. */
  leftGroup?: number
}

/**
 * What every run under a debugger of Codebook's own has beyond {@link OwnedLldbRunBase}: the learner's question, a program that is its own debugged process, its one end, and a stop that lets the program come to it.
 *
 * Why it exists: `lldb-dap` tells the end of a compiled program, but Bash and PHP are started by Codebook itself, so who asked for the end, what is left of the program and what its history hears are decided here, once for both languages.
 * Extended by {@link OwnedBashScriptRun} and {@link OwnedPhpTestRun}.
 *
 * @example
 * class OwnedBashScriptRun extends OwnedDebuggedRunBase<BashScriptState, BashScriptHistorySink, BashScriptEndStops> { … }
 */
export abstract class OwnedDebuggedRunBase<
  State extends string,
  Sink extends DebuggedRunSink<Stops>,
  Stops extends LldbRunEndStops,
> extends OwnedLldbRunBase<State, Sink> {
  protected history?: Sink
  protected result?: ObservedExitCode
  protected stoppedBy?: DebuggedRunStopper
  /** From Codebook's stop until the program told its end. */
  private isStopping = false

  /** The declared stops at the end, with what the language adds about them. */
  protected abstract override endStops(): Stops
  /** The exit code the declaration expects. */
  protected abstract readonly expectedExitCode: number
  /** Whether the run's debugger was made; until then a stop ends the run at once. */
  protected abstract hasDebugger(): boolean

  protected currentHistory(): Sink | undefined {
    return this.history
  }

  protected isPreparationAborted(): boolean {
    return this.runAbort.signal.aborted
  }

  /** No process of a compiled language's debugger is started. */
  protected adapterEnvironment(): Record<string, string> {
    return {}
  }

  protected async checkExtraFailureCleanup(): Promise<{
    allTreesGone: boolean
    extraUnconfirmable: string[]
  }> {
    return { allTreesGone: true, extraUnconfirmable: [] }
  }

  /** The part of the view that says how the run ended. */
  protected endViewFields(): {
    result?: ObservedExitCode
    stoppedBy?: DebuggedRunStopper
  } {
    return {
      ...(this.result ? { result: this.result } : {}),
      ...(this.stoppedBy ? { stoppedBy: this.stoppedBy } : {}),
    }
  }

  /** The article's text of a cited file, for the debugger and the reading of a stop. */
  protected citedTextOf(path: string): string | undefined {
    return this.baseDeps.citedSources.find((source) => source.path === path)
      ?.text
  }

  /**
   * Asks the learner once; nothing of the program has run before the answer.
   * @param ask - Opens the dialog; it closes when the signal aborts.
   * @param refusal - The profile's code for an answer that is no yes, what the dialog is about (`Bash script`), and how long it stays open.
   * @throws `refusal.code` with `declined` or `timeout`.
   */
  protected async confirmOnce(
    ask: (closed: AbortSignal) => Promise<boolean>,
    refusal: { code: ErrorCode; subject: string; timeoutMs: number },
  ): Promise<void> {
    const { signal } = this.runAbort
    signal.throwIfAborted()
    this.transition('confirming' as State)
    const outcome = await awaitRunConfirmation(
      ask,
      signal,
      refusal.timeoutMs,
      this.baseDeps.runClock,
    )
    signal.throwIfAborted()
    if (outcome === 'confirmed') return
    const isLate = outcome === 'timeout'
    throw new StudyError(
      refusal.code,
      isLate
        ? `The learner did not answer the ${refusal.subject} confirmation dialog in time, so nothing was run.`
        : `The learner declined running the ${refusal.subject}, so nothing was run.`,
      undefined,
      undefined,
      undefined,
      { reason: isLate ? 'timeout' : 'declined', sideEffects: 'none' },
    )
  }

  /** Starts the program under its debugger; its running time counts from here. */
  protected async launchDebugger(
    input: Parameters<OwnedLldbRunBase<State, Sink>['buildLaunchInput']>[0],
  ): Promise<void> {
    this.launchedAtMs = this.baseDeps.runClock.now()
    this.runningLimit.start()
    await this.baseDeps.debugger.launch(
      this.buildLaunchInput(input),
      this.runAbort.signal,
    )
    // A stop may have been reached before the launch answered.
    if (this.state === 'confirming') this.transition('running' as State)
  }

  /**
   * Takes the program's one end as its debugger tells it, before the editor's session ends: whether anything is left, and who asked for it. The history hears of it before the state changes.
   * Called once per run by the debugger's owner.
   */
  protected settleEnd(end: SettledProgramEnd): void {
    this.cleanupConfirmed = end.leftGroup === undefined
    if (end.leftGroup !== undefined)
      this.cleanupUnconfirmable = [
        describeBashLeftProgram(end.leftGroup, this.words.subject),
      ]
    const isCodebooksStop = this.isStopping
    this.isStopping = false
    if (!end.wasAskedToEnd) {
      // The program ended by itself while Codebook began to stop it, and the debugger tells nothing more.
      if (isCodebooksStop) this.handleEnded(end.exitCode ?? null)
      return
    }
    // Nobody but the learner asks for the end when Codebook did not.
    this.enterStopped(isCodebooksStop ? 'codebook' : 'learner')
  }

  /** Reads `stopped` from now on, and tells the history by whom. */
  private enterStopped(stoppedBy: DebuggedRunStopper): void {
    if (this.isTerminal()) return
    this.stoppedBy = stoppedBy
    this.enterStoppedState(() =>
      this.tellHistory((history) =>
        history.end(this.elapsedSinceLaunchMs(), {
          kind: 'stopped',
          stoppedBy,
          ...this.endStops(),
        }),
      ),
    )
  }

  stop(): Promise<void> {
    const { language, subject } = this.words
    this.runAbort.abort(
      new Error(`The ${language} ${subject} run was stopped.`),
    )
    this.beginStop()
    return this.runDeduplicatedStop(() => this.performStop())
  }

  /** Before the program was started the run is over at once. Else the program still ends by itself, a Bash script through its `EXIT` trap, whose output belongs to the run: {@link OwnedDebuggedRunBase.settleEnd} ends it. */
  private beginStop(): void {
    if (this.isTerminal()) return
    if (!this.hasDebugger()) {
      this.enterStopped('codebook')
      return
    }
    this.isStopping = true
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    this.transition('running' as State)
  }

  /** While the run is being stopped, a late pause or failure counts as little as after its end; only the output and the program's end still do. */
  protected override isTerminal(): boolean {
    return this.isStopping || super.isTerminal()
  }

  private async performStop(): Promise<void> {
    const { debuggerStop, unsettled } = await this.endPreparationAndDebugger(
      this.baseDeps.runClock.now() + NODE_SERVER_STOP_DEADLINE_MS,
    )
    // Nobody told the program's end: the debugger did not get to it in time.
    this.isStopping = false
    this.enterStopped('codebook')
    this.settleStop({
      debuggerStop,
      remaining: [...unsettled, ...debuggerStop.remainingProcesses],
      unconfirmable: debuggerStop.unconfirmableProcesses ?? [],
    })
  }

  protected handleRawOutput(text: string, channel: OutputChannel): void {
    if (super.isTerminal() || !text) return
    this.showOutput(this.redactors[channel].write(text), channel)
  }

  /** The terminal shows a secret Codebook knows as little as the chat does. */
  protected override showOutput(masked: string, channel: OutputChannel): void {
    super.showOutput(this.hideRoots(masked), channel)
  }

  protected handleEnded(exitCode: number | null): void {
    if (!this.beginNaturalEnd()) return
    const result: ObservedExitCode = {
      exitCode: exitCode ?? 1,
      expectedExitCode: this.expectedExitCode,
    }
    this.result = result
    this.endWithResult((history, elapsedMs) =>
      history.end(elapsedMs, { kind: 'exited', result, ...this.endStops() }),
    )
  }
}
