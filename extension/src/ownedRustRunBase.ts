import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  MILLISECONDS_PER_SECOND,
  NODE_SERVER_STOP_DEADLINE_MS,
  RUST_TEST_FAILED_RUN_TERMINAL_CLOSE_MS,
} from './constants'
import { StudyError } from './errors'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type {
  RustTestCapture,
  RustTestHeldPause,
  RustTestPause,
  RustTestStop,
} from './rustTestRuntimeTypes'
import type { BuildProcess, BuildSpawner } from './utils/buildProcessTypes'
import { buildRustEnvironment } from './utils/buildRustEnvironment'
import { createOutputRedactor } from './utils/createOutputRedactor'
import {
  createRustOutputTail,
  type RustOutputEnding,
  type RustOutputTail,
} from './utils/createRustOutputTail'
import { ProcessOutputTerminalSlot } from './utils/openRunOutputTerminal'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import type { FileIdentity } from './utils/readFileIdentity'
import {
  resolveWorkspaceRustPrettyPrinter,
  type ResolveRustToolchainDependencies,
} from './utils/resolveRustToolchain'
import { RunChangeListeners } from './utils/RunChangeListeners'
import { RunningTimeLimit, type RunClock } from './utils/runningTimeLimit'
import {
  computeRustEndStops,
  isSameRustPause,
  settlesBeforeOnClock,
  UNREADABLE_RUST_DEBUGGER_STOP,
} from './utils/rustRunShared'
import { rustSummaryBoundCommand } from './utils/rustSummaryBoundCommand'
import { createRootHider, type CauseRoots } from './utils/sanitizeCause'
import type { DirectoryIdentity } from './utils/verifyRustBinCwd'
import type {
  RustDebuggerStop,
  RustLldbLaunchInput,
  RustLldbRunProfile,
  RustTestDebugger,
} from './vscodeRustLldbDebugger'

/** Common sink surface shared by `RustTestHistorySink` and `RustBinHistorySink`. */
type BaseRustHistorySink = {
  output(elapsedMs: number, channel: 'stdout' | 'stderr', text: string): void
  stop(
    elapsedMs: number,
    generation: number,
    capture: RustTestCapture,
    snapshot: ReplayDebugSnapshot | undefined,
  ): void
  end(
    elapsedMs: number,
    end: {
      kind: 'failed'
      failure: { code: string; reason?: string }
      stopsReached: number[]
      stopsNotReached: number[]
    },
  ): void
}

/** Shared constructor inputs passed by both `OwnedRustTestRun` and `OwnedRustBinRun`. */
type SharedRustRunInput = {
  runId: string
  workspace: string
  configuration: {
    source: { path: string; line: number }
    additionalStops?: ReadonlyArray<{ path: string; line: number }>
  }
  citedSources: ConfiguredDescriptor['sources']
  debugger: RustTestDebugger
  editor?: OutputTerminalEditor
  prepareOutputTerminalPlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  privateRoots?: CauseRoots
  record?: (type: string, detail?: unknown) => unknown
  toolchainDeps?: ResolveRustToolchainDependencies
  runClock: RunClock
  env?: NodeJS.ProcessEnv
  resolvePrettyPrinter?: typeof resolveWorkspaceRustPrettyPrinter
}

/** Profile-specific parameters supplied to {@link OwnedRustRunBase}. */
type RustRunProfileConfig = {
  runTimeoutMs: number
  subjectNoun: 'test' | 'binary'
  failureCode: 'RUST_TEST_FAILED' | 'RUST_BIN_FAILED'
  /** Optional profile-specific sanitizer layered on top of private-root hiding for recorded output and captured debugger values (for example `rust-bin` CLI argument masking). */
  sanitizeText?: (
    hideRoots: (text: string) => string,
  ) => (text: string) => string
}

/**
 * Shared runtime core for owned `codebook-lldb` runs (`OwnedRustTestRun` and `OwnedRustBinRun`): lifecycle preparation/failure wrapper, pause ownership, output redaction/tailing, left-column output terminal, Rust pretty-printer + 3-level summary bound resolution, running-time limit, and debugger callback wiring.
 *
 * Why it exists: keeps live LLDB lifecycle mechanics single-sourced across `rust-test` and `rust-bin` so both share identical pause/resume, secret redaction, failure cleanup, and replay-snapshot invariants with zero duplicated state-machine code.
 * Extended by {@link OwnedRustTestRun} and {@link OwnedRustBinRun}.
 */
export abstract class OwnedRustRunBase<
  TState extends string,
  THistory extends BaseRustHistorySink,
> {
  readonly id: string
  protected readonly listeners = new RunChangeListeners()
  protected readonly terminalSlot = new ProcessOutputTerminalSlot()
  protected readonly runAbort = new AbortController()
  protected readonly runningLimit: RunningTimeLimit
  /** Private-root hider alone (used for learner confirmation previews where non-secret positional args must stay visible). */
  protected readonly privateRootHider: (text: string) => string
  /** Combined text sanitizer (private roots + optional profile sanitizer) applied to output tails, history output, and live debugger captures. */
  protected readonly hideRoots: (text: string) => string
  protected readonly outputTail: RustOutputTail
  protected readonly stops: RustTestStop[]
  protected readonly stopsReached: number[] = []
  protected readonly captures: RustTestCapture[] = []
  protected readonly redactors = {
    stdout: createOutputRedactor(),
    stderr: createOutputRedactor(),
  }
  protected isLimitHeld = false
  protected state: TState
  protected prettyPrintersLoaded = false
  protected pauseGeneration = 0
  protected pause?: RustTestPause
  protected heldPause?: RustTestHeldPause
  protected runFailure?: StudyError
  protected cleanupConfirmed?: boolean
  protected cleanupUnconfirmable: string[] = []
  protected outputTruncated = false
  protected continuingGeneration?: number
  protected stopAttempt?: Promise<void>
  protected failureRelease?: Promise<void>
  protected preparation?: Promise<void>
  protected launchedAtMs?: number

  protected constructor(
    protected readonly baseDeps: SharedRustRunInput,
    protected readonly profile: RustRunProfileConfig,
    initialState: TState,
  ) {
    this.id = baseDeps.runId
    this.state = initialState
    this.stops = [
      baseDeps.configuration.source,
      ...(baseDeps.configuration.additionalStops ?? []),
    ].map((stop, index) => ({ index, path: stop.path, line: stop.line }))
    this.privateRootHider = baseDeps.privateRoots
      ? createRootHider(baseDeps.privateRoots)
      : (text): string => text
    this.hideRoots = profile.sanitizeText
      ? profile.sanitizeText(this.privateRootHider)
      : this.privateRootHider
    this.outputTail = createRustOutputTail(this.hideRoots, (line, channel) =>
      this.tellHistory((history) =>
        history.output(this.elapsedSinceLaunchMs(), channel, line),
      ),
    )
    this.runningLimit = new RunningTimeLimit(
      profile.runTimeoutMs,
      baseDeps.runClock,
      () => this.handleRunningTimeout(),
    )
  }

  protected abstract currentHistory(): THistory | undefined
  protected abstract runStages(): Promise<void>
  protected abstract isPreparationAborted(): boolean
  protected abstract handleRawOutput(
    text: string,
    channel: 'stdout' | 'stderr',
  ): void
  protected abstract handleEnded(exitCode: number | null): void
  protected abstract checkExtraFailureCleanup(): Promise<{
    allTreesGone: boolean
    extraUnconfirmable: string[]
  }>

  onDidChange(listener: () => void): { dispose(): void } {
    return this.listeners.add(listener)
  }

  async prepare(): Promise<void> {
    const preparation = this.runPreparation()
    this.preparation = preparation.catch(() => undefined)
    await preparation
  }

  private async runPreparation(): Promise<void> {
    try {
      await this.runStages()
    } catch (error) {
      await this.failPreparation(error)
    }
  }

  private async failPreparation(error: unknown): Promise<void> {
    if (this.isPreparationAborted()) return
    const studyError =
      error instanceof StudyError
        ? error
        : new StudyError(
            this.profile.failureCode,
            error instanceof Error ? error.message : String(error),
            undefined,
            undefined,
            error,
            { reason: 'launch-failed' },
          )
    this.handleFailure(studyError)
    await this.failureRelease
    throw studyError
  }

  /** Deduplicates concurrent `stop()` attempts and resets `stopAttempt` when a stop fails `cleanup-unconfirmed` so a retry can run. */
  protected async runDeduplicatedStop(
    perform: () => Promise<void>,
  ): Promise<void> {
    const attempt = (this.stopAttempt ??= perform())
    try {
      await attempt
    } catch (error) {
      if (this.stopAttempt === attempt) this.stopAttempt = undefined
      throw error
    }
  }

  /** Transitions a live run to `'stopped'`, stops the running limit, clears active pauses, and flushes output. */
  protected enterStoppedState(): void {
    this.runningLimit.stop()
    if (this.isTerminal()) return
    this.pause = undefined
    this.heldPause = undefined
    this.finishOutput('run-interrupted')
    this.transition('stopped' as TState)
  }

  /** Prepares a live run for natural exit (`runningLimit.stop`, clearing pauses, flushing output); returns `false` if already terminal. */
  protected beginNaturalEnd(): boolean {
    if (this.isTerminal()) return false
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    this.finishOutput('test-exited')
    return true
  }

  /** Sends `SIGKILL` to one verified-signalable tree and waits for `treeGone` up to `deadlineAtMs`. */
  protected async signalTreeBeforeDeadline(
    tree: BuildProcess,
    deadlineAtMs: number,
  ): Promise<void> {
    if (this.baseDeps.runClock.now() >= deadlineAtMs) return
    try {
      tree.signalTree('SIGKILL')
    } catch {
      // Failed signal leaves final state to re-check.
    }
    await settlesBeforeOnClock(
      tree.treeGone,
      deadlineAtMs,
      this.baseDeps.runClock,
    )
  }

  /** Stops the debugger and closes the output terminal within the remaining stop deadline. */
  protected async stopDebuggerAndTerminal(
    deadlineAtMs: number,
  ): Promise<RustDebuggerStop> {
    const { runClock } = this.baseDeps
    const debuggerStop = await this.baseDeps.debugger
      .stop(Math.max(0, deadlineAtMs - runClock.now()))
      .catch(() => UNREADABLE_RUST_DEBUGGER_STOP)
    await this.terminalSlot.close({
      clock: runClock,
      timeoutMs: Math.max(0, deadlineAtMs - runClock.now()),
    })
    return debuggerStop
  }

  /** Snapshot fields shared identically by `RustTestView` and `RustBinView`. */
  protected commonViewFields() {
    return {
      state: this.state,
      prettyPrintersLoaded: this.prettyPrintersLoaded,
      stops: [...this.stops],
      stopsReached: [...this.stopsReached],
      pauseGeneration: this.pauseGeneration,
      ...(this.pause ? { pause: this.pause } : {}),
      ...(this.heldPause ? { heldPause: this.heldPause } : {}),
      captures: [...this.captures],
      ...(this.runFailure ? { runFailure: this.runFailure } : {}),
      outputTail: this.outputTail.lines(),
      outputTruncated: this.outputTruncated,
      ...(this.cleanupConfirmed !== undefined
        ? { cleanupConfirmed: this.cleanupConfirmed }
        : {}),
      ...(this.cleanupUnconfirmable.length > 0
        ? { cleanupUnconfirmable: [...this.cleanupUnconfirmable] }
        : {}),
    }
  }

  async continue(pause: PauseIdentity): Promise<void> {
    const noun = this.profile.subjectNoun
    if (this.heldPause)
      throw new StudyError(
        'LEARNER_PAUSED',
        `The Rust ${noun} is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.`,
      )
    if (
      !isSameRustPause(this.pause, pause) ||
      this.continuingGeneration === pause.generation
    )
      throw new StudyError(
        'STALE_PAUSE',
        `That is not the current pause of the Rust ${noun}; read the run resource for the current state.`,
      )
    this.continuingGeneration = pause.generation
    try {
      await this.baseDeps.debugger.continuePause(pause)
    } catch (error) {
      if (this.continuingGeneration === pause.generation)
        this.continuingGeneration = undefined
      throw error
    }
  }

  protected async openOutputTerminal(kind: 'Test' | 'Binary'): Promise<void> {
    await this.terminalSlot.open({
      kind,
      runId: this.id,
      editor: this.baseDeps.editor,
      preparePlace: this.baseDeps.prepareOutputTerminalPlace,
      signal: this.runAbort.signal,
      privateRoots: this.baseDeps.privateRoots,
      record: this.baseDeps.record ?? (() => undefined),
    })
  }

  protected async resolveInitCommands(
    rustcExecutable: string,
    workspace: string,
    spawner: BuildSpawner,
  ): Promise<string[]> {
    const resolvePretty =
      this.baseDeps.resolvePrettyPrinter ?? resolveWorkspaceRustPrettyPrinter
    const pretty = await resolvePretty(
      rustcExecutable,
      workspace,
      this.runAbort.signal,
      { ...this.baseDeps.toolchainDeps, spawner },
    )
    this.prettyPrintersLoaded = Boolean(pretty)
    return pretty ? [...pretty.initCommands, rustSummaryBoundCommand()] : []
  }

  protected buildLaunchInput(input: {
    runProfile?: RustLldbRunProfile
    workspace: string
    cwd: string
    cwdIdentity?: DirectoryIdentity
    environment: Readonly<Record<string, string>>
    lldbDapExecutable: string
    executable: string
    executableIdentity: FileIdentity
    args?: readonly string[]
    testName?: string
    stops: readonly CheckedRustStop[]
    initCommands: readonly string[]
    sanitizeEditorOutput?: (text: string) => string
  }): RustLldbLaunchInput {
    return {
      ...(input.runProfile ? { runProfile: input.runProfile } : {}),
      runId: this.id,
      workspace: input.workspace,
      cwd: input.cwd,
      ...(input.cwdIdentity ? { cwdIdentity: input.cwdIdentity } : {}),
      environment: input.environment,
      adapterEnvironment: buildRustEnvironment(
        this.baseDeps.env ?? process.env,
      ),
      lldbDapExecutable: input.lldbDapExecutable,
      executable: input.executable,
      executableIdentity: input.executableIdentity,
      ...(input.args ? { args: input.args } : {}),
      ...(input.testName ? { testName: input.testName } : {}),
      stops: input.stops,
      initCommands: [...input.initCommands],
      citedSources: this.baseDeps.citedSources,
      hideRoots: this.hideRoots,
      hidePathRoots: this.privateRootHider,
      ...(input.sanitizeEditorOutput
        ? { sanitizeEditorOutput: input.sanitizeEditorOutput }
        : {}),
      capturesReplay: this.currentHistory() !== undefined,
      onOutput: (text, channel): void => this.handleRawOutput(text, channel),
      onDeclaredStop: (identity, capture): void =>
        this.handleDeclaredStop(identity, capture),
      onLearnerPause: (identity, reason): void =>
        this.handleLearnerPause(identity, reason),
      onResumed: (): void => this.handleResumed(),
      onEnded: (exitCode): void => this.handleEnded(exitCode),
      onFailed: (error): void => this.handleFailure(error),
    }
  }

  protected handleRunningTimeout(): void {
    this.handleFailure(
      new StudyError(
        this.profile.failureCode,
        `The Rust ${this.profile.subjectNoun} ran for ${this.profile.runTimeoutMs / MILLISECONDS_PER_SECOND} seconds in all, outside its pauses, without ending.`,
        undefined,
        undefined,
        undefined,
        { reason: 'run-timeout' },
      ),
    )
  }

  protected handleFailure(error: StudyError): void {
    if (this.isTerminal()) return
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    this.finishOutput('run-interrupted')
    this.runFailure = error
    const reason = error.details?.reason
    this.tellHistory((history) =>
      history.end(this.elapsedSinceLaunchMs(), {
        kind: 'failed',
        failure: {
          code: error.code,
          ...(typeof reason === 'string' ? { reason } : {}),
        },
        ...this.endStops(),
      }),
    )
    this.transition('failed' as TState)
    this.failureRelease = this.releaseAfterFailure()
  }

  private async releaseAfterFailure(): Promise<void> {
    const debuggerStop = await this.baseDeps.debugger
      .stop(NODE_SERVER_STOP_DEADLINE_MS)
      .catch(() => UNREADABLE_RUST_DEBUGGER_STOP)
    const { allTreesGone, extraUnconfirmable } =
      await this.checkExtraFailureCleanup()
    const unconfirmable = [
      ...(debuggerStop.unconfirmableProcesses ?? []),
      ...extraUnconfirmable,
    ]
    this.cleanupUnconfirmable = unconfirmable
    this.cleanupConfirmed =
      debuggerStop.cleanupConfirmed &&
      unconfirmable.length === 0 &&
      allTreesGone
    await this.terminalSlot.close({
      clock: this.baseDeps.runClock,
      timeoutMs: RUST_TEST_FAILED_RUN_TERMINAL_CLOSE_MS,
    })
    this.listeners.notify()
  }

  protected isTerminal(): boolean {
    return (
      this.state === 'ended' ||
      this.state === 'stopped' ||
      this.state === 'failed'
    )
  }

  protected transition(next: TState): void {
    this.state = next
    this.listeners.notify()
  }

  protected holdRunningLimit(): void {
    if (this.isLimitHeld) return
    this.isLimitHeld = true
    this.runningLimit.hold()
  }

  protected showOutput(masked: string, channel: 'stdout' | 'stderr'): void {
    if (!masked) return
    this.outputTail.push(masked, channel)
    this.terminalSlot.writeText(masked)
  }

  protected elapsedSinceLaunchMs(): number {
    return this.launchedAtMs === undefined
      ? 0
      : Math.max(0, this.baseDeps.runClock.now() - this.launchedAtMs)
  }

  protected tellHistory(report: (history: THistory) => void): void {
    const history = this.currentHistory()
    if (!history) return
    try {
      report(history)
    } catch {
      // A failing history never interrupts the live run.
    }
  }

  protected endStops(): { stopsReached: number[]; stopsNotReached: number[] } {
    return computeRustEndStops(this.stops, this.stopsReached)
  }

  protected finishOutput(ending: RustOutputEnding): void {
    for (const channel of ['stdout', 'stderr'] as const)
      this.showOutput(this.redactors[channel].end(), channel)
    this.outputTail.flush(ending)
  }

  protected handleDeclaredStop(
    identity: PauseIdentity,
    capture: RustTestCapture,
  ): void {
    if (this.isTerminal()) return
    this.holdRunningLimit()
    const { replaySnapshot, ...kept } = capture
    this.tellHistory((history) =>
      history.stop(
        this.elapsedSinceLaunchMs(),
        identity.generation,
        kept,
        replaySnapshot,
      ),
    )
    this.captures.push(kept)
    this.stopsReached.push(kept.stopIndex)
    this.pauseGeneration = identity.generation
    this.heldPause = undefined
    this.pause = {
      ...identity,
      stopIndex: kept.stopIndex,
      captureIndex: this.captures.length - 1,
    }
    this.transition('paused' as TState)
  }

  protected handleLearnerPause(identity: PauseIdentity, reason: string): void {
    if (this.isTerminal()) return
    this.holdRunningLimit()
    this.pauseGeneration = identity.generation
    this.pause = undefined
    this.heldPause = { reason }
    this.transition('learner-paused' as TState)
  }

  protected handleResumed(): void {
    if (this.isTerminal()) return
    this.pause = undefined
    this.heldPause = undefined
    if (this.isLimitHeld) {
      this.isLimitHeld = false
      this.runningLimit.release()
    }
    this.transition('running' as TState)
  }
}
