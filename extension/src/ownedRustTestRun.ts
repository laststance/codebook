import { basename } from 'node:path'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  MILLISECONDS_PER_SECOND,
  NODE_SERVER_STOP_DEADLINE_MS,
  RUST_TEST_FAILED_RUN_TERMINAL_CLOSE_MS,
  RUST_TEST_RUN_TIMEOUT_MS,
  RUST_TEST_VERDICT_OUTPUT_MAX_BYTES,
} from './constants'
import { StudyError } from './errors'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { RustTestConfiguration } from './rustTestConfigSchemas'
import type { RustTestEnd, RustTestTargetFacts } from './rustTestHistorySchemas'
import type { RustTestHistorySink } from './rustTestHistorySink'
import type {
  RustTestCapture,
  RustTestHeldPause,
  RustTestPause,
  RustTestRuntime,
  RustTestState,
  RustTestStop,
  RustTestView,
} from './rustTestRuntimeTypes'
import type {
  BuildClock,
  BuildProcess,
  BuildSpawner,
} from './utils/buildProcessTypes'
import { buildRustEnvironment } from './utils/buildRustEnvironment'
import {
  buildAndVerifyRustTestBinary,
  type BuiltRustTestBinary,
} from './utils/buildRustTestBinary'
import { createBuildSpawner } from './utils/createBuildSpawner'
import { createOutputRedactor } from './utils/createOutputRedactor'
import {
  createRustOutputTail,
  type RustOutputEnding,
  type RustOutputTail,
} from './utils/createRustOutputTail'
import { ProcessOutputTerminalSlot } from './utils/openRunOutputTerminal'
import {
  parseRustTestOutput,
  type RustLibtestVerdict,
} from './utils/parseRustTestOutput'
import {
  planRustTestExecution,
  type RustTestExecutionPlan,
} from './utils/planRustTestExecution'
import type { FileIdentity } from './utils/readFileIdentity'
import {
  probeRustToolchain,
  resolveWorkspaceRustPrettyPrinter,
  type ResolveRustToolchainDependencies,
} from './utils/resolveRustToolchain'
import { RunChangeListeners } from './utils/RunChangeListeners'
import { RunningTimeLimit, type RunClock } from './utils/runningTimeLimit'
import { rustSummaryBoundCommand } from './utils/rustSummaryBoundCommand'
import type { CauseRoots } from './utils/sanitizeCause'
import { createRootHider } from './utils/sanitizeCause'
import { verifyRustBinaryForLaunch } from './utils/verifyRustBinaryForLaunch'
import type {
  RustDebuggerStop,
  RustLldbLaunchInput,
  RustTestDebugger,
} from './vscodeRustLldbDebugger'

/** What a debugger stop that threw says: nothing is confirmed. */
const UNREADABLE_DEBUGGER_STOP: RustDebuggerStop = {
  cleanupConfirmed: false,
  remainingProcesses: ['the debug session did not confirm its end'],
}

/**
 * Says whether a stop of the run is finished: nothing it names may still run where a later stop could observe it again. A test whose exit the debugger did not confirm once `lldb-dap` is gone (the debugger's `unconfirmableProcesses`) never keeps a stop unfinished, as a node-script run's group that could not be confirmed after its own exit does not; it is reported with the run's end.
 * Called by {@link OwnedRustTestRun.performStop}.
 * @param debuggerStop - What the debugger's stop answered.
 * @param remaining - Every group of the run a later stop can still observe and signal: Cargo trees, the preparation and the debugger's `remainingProcesses` (`lldb-dap`'s group).
 * @returns `true` when the stop may complete; `false` when it fails `cleanup-unconfirmed` and can be asked again.
 * @example isStopFinished({ cleanupConfirmed: false, remainingProcesses: [], unconfirmableProcesses: ['the test binary t may still be running: …'] }, []) // => true
 */
function isStopFinished(
  debuggerStop: RustDebuggerStop,
  remaining: readonly string[],
): boolean {
  if (remaining.length > 0) return false
  // A debugger that confirmed nothing and named nothing it can never check is asked again.
  return (
    debuggerStop.cleanupConfirmed ||
    (debuggerStop.unconfirmableProcesses ?? []).length > 0
  )
}

/** Dependencies injectable into {@link OwnedRustTestRun} for full offline unit testing. */
export type OwnedRustTestRunDependencies = {
  runId: string
  workspace: string
  configuration: RustTestConfiguration
  citedSources: ConfiguredDescriptor['sources']
  debugger: RustTestDebugger
  editor?: OutputTerminalEditor
  prepareOutputTerminalPlace?: (
    signal?: AbortSignal,
  ) => Promise<OutputTerminalPlacement>
  privateRoots?: CauseRoots
  record?: (type: string, detail?: unknown) => unknown
  toolchainDeps?: ResolveRustToolchainDependencies
  spawner?: BuildSpawner
  buildClock?: BuildClock
  /** The clock the running-time limit, the stop deadline and the terminal close bounds read: the real one in the product, a hand-moved one in tests. */
  runClock: RunClock
  env?: NodeJS.ProcessEnv
  /** Allows tests to override `resolveWorkspaceRustPrettyPrinter`. */
  resolvePrettyPrinter?: typeof resolveWorkspaceRustPrettyPrinter
  /** The history recording this run, when one started: the run tells it the target, each judged output line, each declared stop with its replay snapshot and the end, synchronously and never waiting for it; with it the debugger keeps each stop's reads for the snapshot ({@link RustLldbLaunchInput.capturesReplay}). */
  history?: RustTestHistorySink
}

/**
 * One live `rust-test` run: Cargo metadata and compilation, the test under Codebook's `codebook-lldb` debugger with every declared stop bound, the output terminal, the libtest verdict and one bounded teardown.
 *
 * Why it exists: keeps the run's lifecycle in one place with no editor import, so the service drives it through {@link RustTestRuntime} exactly as it drives a node-script run, and tests drive it with a fake debugger.
 * Created by `StudyEnvironment.createRustTestRun` and owned by `StudyService`.
 *
 * @example
 * ```ts
 * const run = new OwnedRustTestRun(dependencies)
 * await run.prepare()
 * run.view().state // => 'running', or 'paused' once the first declared stop was reached
 * ```
 */
export class OwnedRustTestRun implements RustTestRuntime {
  readonly id: string
  private readonly listeners = new RunChangeListeners()
  private readonly terminalSlot = new ProcessOutputTerminalSlot()
  private readonly runAbort = new AbortController()
  private readonly runningLimit: RunningTimeLimit
  /** Whether a pause currently holds the running-time limit; keeps holds and releases paired when the debugger reports a resume twice. */
  private isLimitHeld = false
  private state: RustTestState = 'preparing'
  private packageName?: string
  private target?: { kind: 'lib' | 'bin' | 'test'; name: string }
  private prettyPrintersLoaded = false
  private readonly stops: RustTestStop[]
  private readonly stopsReached: number[] = []
  private pauseGeneration = 0
  private pause?: RustTestPause
  private heldPause?: RustTestHeldPause
  private readonly captures: RustTestCapture[] = []
  private verdict?: RustLibtestVerdict
  private runFailure?: StudyError
  private cleanupConfirmed?: boolean
  /** What the debugger's last stop could never check ({@link RustDebuggerStop.unconfirmableProcesses}); it never holds the run. */
  private cleanupUnconfirmable: string[] = []
  /** The unfinished last stdout line of the verdict's input, as the test wrote it; dropped once the input is truncated, so it never joins text from after the gap. */
  private stdoutRemainder = ''
  /** The test's stdout lines as it wrote them, unmasked: read only by {@link parseRustTestOutput}, so masking can never change a verdict; never shown, journaled or put in an error. */
  private readonly stdoutLines: string[] = []
  /**
   * One streaming redactor per channel, so a secret split across the debugger's output events is masked whole before the terminal or the tail sees a character of it.
   * Each redactor judges whole words ({@link createOutputRedactor}): it releases text up to and including the last whitespace character and holds the word after it until more text comes or the channel ends, so a token is never split between two writes, also when an event ends right after its first character.
   * Each channel holds its own text: a word or a possible secret's start that one channel holds can reach the terminal after a later line of the other channel, and stays unshown while the test is paused.
   */
  private readonly redactors = {
    stdout: createOutputRedactor(),
    stderr: createOutputRedactor(),
  }
  /** Hides the window's private folders in what the test wrote and, through the debugger's inspector, in what a stop captured ({@link createRootHider}); the projection quotes both as kept. */
  private readonly hideRoots: (text: string) => string
  private readonly outputTail: RustOutputTail
  /** The bytes the test wrote on both channels, counted as it wrote them, before any masking. */
  private outputBytes = 0
  /** Whether the verdict's input reached {@link RUST_TEST_VERDICT_OUTPUT_MAX_BYTES}; from then on it is frozen and the verdict reads unverified. */
  private outputTruncated = false
  /** The generation of the pause a continue is resuming; a second continue of it is stale before the first one's await ends. */
  private continuingGeneration?: number
  private stopAttempt?: Promise<void>
  /** The release a failure started; a stop waits for it so the two never end the debugger twice at once. */
  private failureRelease?: Promise<void>
  /** The preparation under way, settled whatever its outcome; a stop waits for it, since a cancelled Cargo call ends its own process tree. */
  private preparation?: Promise<void>
  /** Every process tree the run started through its recording spawner (the toolchain probes, `rustc --print sysroot` and its Cargo commands: metadata, build, capture, test listing), with its program's name, so a stop can signal again and name each tree not yet gone. */
  private readonly cargoTrees: Array<{ program: string; tree: BuildProcess }> =
    []
  /** The spawner of the run's probes and Cargo commands: the injected or real one, recording each tree it starts in {@link OwnedRustTestRun.cargoTrees}. */
  private readonly cargoSpawner: BuildSpawner
  /** When the test was handed to the debugger, on {@link OwnedRustTestRunDependencies.runClock}; every time the history reads is measured from it, pauses included. */
  private launchedAtMs?: number

  constructor(private readonly deps: OwnedRustTestRunDependencies) {
    this.id = deps.runId
    this.hideRoots = deps.privateRoots
      ? createRootHider(deps.privateRoots)
      : (text): string => text
    // The history stores each line as the tail judges it, at the time the line completed.
    this.outputTail = createRustOutputTail(this.hideRoots, (line, channel) =>
      this.tellHistory((history) =>
        history.output(this.elapsedSinceLaunchMs(), channel, line),
      ),
    )
    const { configuration } = deps
    this.stops = [
      configuration.source,
      ...(configuration.additionalStops ?? []),
    ].map((stop, index) => ({ index, path: stop.path, line: stop.line }))
    this.runningLimit = new RunningTimeLimit(
      RUST_TEST_RUN_TIMEOUT_MS,
      deps.runClock,
      () => this.handleRunningTimeout(),
    )
    const spawn = deps.spawner ?? createBuildSpawner
    this.cargoSpawner = (request) => {
      const tree = spawn(request)
      this.cargoTrees.push({ program: basename(request.executable), tree })
      return tree
    }
  }

  onDidChange(listener: () => void): { dispose(): void } {
    return this.listeners.add(listener)
  }

  view(): RustTestView {
    return {
      state: this.state,
      ...(this.packageName ? { packageName: this.packageName } : {}),
      ...(this.target ? { target: this.target } : {}),
      testFile: this.deps.configuration.testFile,
      testName: this.deps.configuration.testName,
      prettyPrintersLoaded: this.prettyPrintersLoaded,
      stops: [...this.stops],
      stopsReached: [...this.stopsReached],
      pauseGeneration: this.pauseGeneration,
      ...(this.pause ? { pause: this.pause } : {}),
      ...(this.heldPause ? { heldPause: this.heldPause } : {}),
      captures: [...this.captures],
      ...(this.verdict ? { verdict: this.verdict } : {}),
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

  async prepare(): Promise<void> {
    const preparation = this.runPreparation()
    this.preparation = preparation.catch(() => undefined)
    await preparation
  }

  /** The stages of {@link OwnedRustTestRun.prepare}: toolchain, plan, build, formatters, launch; a failure is reported once its release ended. */
  private async runPreparation(): Promise<void> {
    try {
      await this.runStages()
    } catch (error) {
      await this.failPreparation(error)
    }
  }

  /** Probes the toolchain through the run's recording spawner, so a probe tree that outlives its timeout is named and signalled again at the stop; refuses Developer Mode off before any Cargo call, and returns the three programs the run starts with the versions the probe read of them. */
  private async checkToolchain(): Promise<{
    cargo: string
    rustc: string
    lldbDap: string
    versions: RustTestTargetFacts['toolchain']
  }> {
    const toolchain = await probeRustToolchain(
      this.deps.workspace,
      this.runAbort.signal,
      { ...this.deps.toolchainDeps, spawner: this.cargoSpawner },
    )
    if (toolchain.developerMode === 'disabled')
      throw new StudyError(
        'RUST_TEST_FAILED',
        'macOS Developer Mode is disabled (`DevToolsSecurity -status`). Run `sudo DevToolsSecurity -enable` or authorize Developer Tools so `lldb-dap` can pause Rust processes.',
        undefined,
        undefined,
        undefined,
        { reason: 'developer-mode-disabled' },
      )
    const { cargo, rustc, lldbDap } = toolchain.executables
    if (!toolchain.ready || !cargo || !rustc || !lldbDap)
      throw new StudyError('PREREQUISITE_MISSING', toolchain.missing.join(' '))
    const versions = {
      cargoVersion: toolchain.cargoVersion,
      rustcVersion: toolchain.rustcVersion,
      lldbDapVersion: toolchain.lldbDapVersion,
    }
    return { cargo, rustc, lldbDap, versions }
  }

  /** The stages in order: toolchain, plan, output terminal, build, formatters, binary identity, launch. */
  private async runStages(): Promise<void> {
    const toolchain = await this.checkToolchain()
    const cargoDependencies = {
      spawner: this.cargoSpawner,
      clock: this.deps.buildClock,
      env: this.deps.env,
    }
    const plan = await planRustTestExecution(
      this.deps.workspace,
      toolchain.cargo,
      this.deps.configuration,
      this.runAbort.signal,
      cargoDependencies,
    )
    // A stop may land after `cargo metadata` exited, while the plan still read the workspace's files.
    this.runAbort.signal.throwIfAborted()
    this.packageName = plan.packageName
    this.target = { kind: plan.target.kind, name: plan.target.name }
    if (this.state === 'preparing') this.transition('building')
    await this.terminalSlot.open({
      kind: 'Test',
      runId: this.id,
      editor: this.deps.editor,
      preparePlace: this.deps.prepareOutputTerminalPlace,
      signal: this.runAbort.signal,
      privateRoots: this.deps.privateRoots,
      record: this.deps.record ?? (() => undefined),
    })
    const built = await buildAndVerifyRustTestBinary(
      toolchain,
      plan,
      this.runAbort.signal,
      cargoDependencies,
    )
    const resolvePretty =
      this.deps.resolvePrettyPrinter ?? resolveWorkspaceRustPrettyPrinter
    // `rustc --print sysroot` runs in the workspace, where rustup may install a pinned toolchain: its tree is recorded like a Cargo tree.
    const pretty = await resolvePretty(
      toolchain.rustc,
      plan.workspace,
      this.runAbort.signal,
      { ...this.deps.toolchainDeps, spawner: this.cargoSpawner },
    )
    this.prettyPrintersLoaded = Boolean(pretty)
    // The identity the hash covered goes to the launch gate, which lets the test start only while the path still names that file.
    const executableIdentity = await verifyRustBinaryForLaunch(
      built.executable,
      built.executableSha256,
    )
    this.runAbort.signal.throwIfAborted()
    this.launchedAtMs = this.deps.runClock.now()
    this.tellHistory((history) =>
      history.target(this.elapsedSinceLaunchMs(), {
        packageName: plan.packageName,
        target: { kind: plan.target.kind, name: plan.target.name },
        toolchain: toolchain.versions,
        prettyPrintersLoaded: this.prettyPrintersLoaded,
      }),
    )
    this.runningLimit.start()
    // The bound wraps a function of the formatters, so it runs right after their commands and only when they load.
    const initCommands = pretty
      ? [...pretty.initCommands, rustSummaryBoundCommand()]
      : []
    await this.deps.debugger.launch(
      this.launchInput(
        plan,
        { ...built, executableIdentity },
        toolchain.lldbDap,
        initCommands,
      ),
      this.runAbort.signal,
    )
    // The test may have reached its first stop, or ended, before the launch call returned.
    if (this.state === 'building') this.transition('running')
  }

  /** What the debugger starts the test with: Cargo's recorded environment and folder for the test, the allowlist for `lldb-dap`, and the run's callbacks. */
  private launchInput(
    plan: RustTestExecutionPlan,
    built: BuiltRustTestBinary & { executableIdentity: FileIdentity },
    lldbDapExecutable: string,
    initCommands: string[],
  ): RustLldbLaunchInput {
    return {
      runId: this.id,
      workspace: plan.workspace,
      cwd: built.launch.cwd,
      environment: built.launch.environment,
      adapterEnvironment: buildRustEnvironment(this.deps.env ?? process.env),
      lldbDapExecutable,
      executable: built.executable,
      executableIdentity: built.executableIdentity,
      testName: plan.testName,
      stops: plan.stops,
      initCommands,
      citedSources: this.deps.citedSources,
      hideRoots: this.hideRoots,
      capturesReplay: this.deps.history !== undefined,
      onOutput: (text, channel): void => this.recordOutput(text, channel),
      onDeclaredStop: (identity, capture): void =>
        this.handleDeclaredStop(identity, capture),
      onLearnerPause: (identity, reason): void =>
        this.handleLearnerPause(identity, reason),
      onResumed: (): void => this.handleResumed(),
      onEnded: (exitCode): void => this.handleEnded(exitCode),
      onFailed: (error): void => this.handleFailure(error),
    }
  }

  /**
   * Ends a preparation that threw: a stop that arrived meanwhile is the run's end; anything else is its failure, rethrown once the debugger and the terminal are released, so the view then says whether cleanup was confirmed.
   * @throws The preparation's error as a {@link StudyError}.
   */
  private async failPreparation(error: unknown): Promise<void> {
    // The abort is the stop's own mark: what the preparation threw after it is the stop's cancellation, not a failure.
    if (this.runAbort.signal.aborted) return
    const studyError =
      error instanceof StudyError
        ? error
        : new StudyError(
            'RUST_TEST_FAILED',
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

  async continue(pause: PauseIdentity): Promise<void> {
    if (this.heldPause)
      throw new StudyError(
        'LEARNER_PAUSED',
        'The Rust test is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    // The pause is reserved before the first await, so a second continue of it never reaches the debugger.
    if (
      !this.isCurrentPause(pause) ||
      this.continuingGeneration === pause.generation
    )
      throw new StudyError(
        'STALE_PAUSE',
        'That is not the current pause of the Rust test; read the run resource for the current state.',
      )
    this.continuingGeneration = pause.generation
    try {
      await this.deps.debugger.continuePause(pause)
    } catch (error) {
      // A refused continue leaves the pause as it was, so the same pause can be continued again.
      if (this.continuingGeneration === pause.generation)
        this.continuingGeneration = undefined
      throw error
    }
  }

  /** Whether a pause identity names the current pause at a declared stop: its session, thread and generation. */
  private isCurrentPause(pause: PauseIdentity): boolean {
    const current = this.pause
    return (
      current !== undefined &&
      current.sessionId === pause.sessionId &&
      current.threadId === pause.threadId &&
      current.generation === pause.generation
    )
  }

  async stop(): Promise<void> {
    const attempt = (this.stopAttempt ??= this.performStop())
    try {
      await attempt
    } catch (error) {
      // A stop that could not confirm the cleanup can be asked again.
      if (this.stopAttempt === attempt) this.stopAttempt = undefined
      throw error
    }
  }

  /** Ends the debug session, the processes and the output terminal within one stop deadline. */
  private async performStop(): Promise<void> {
    const { runClock } = this.deps
    const deadlineAtMs = runClock.now() + NODE_SERVER_STOP_DEADLINE_MS
    this.runningLimit.stop()
    if (!this.isTerminal()) {
      this.pause = undefined
      this.heldPause = undefined
      this.finishOutput('run-interrupted')
      this.transition('stopped')
    }
    this.runAbort.abort(new Error('The Rust test run was stopped.'))
    // A Cargo call under way ends its own process tree on the abort, and a failure's release joins the debugger's one cleanup; both within this deadline.
    const isPreparationSettled = await this.settlesBefore(
      this.preparation,
      deadlineAtMs,
    )
    await this.settlesBefore(this.failureRelease, deadlineAtMs)
    const debuggerStop = await this.deps.debugger
      .stop(Math.max(0, deadlineAtMs - runClock.now()))
      .catch(() => UNREADABLE_DEBUGGER_STOP)
    await this.terminalSlot.close({
      clock: runClock,
      timeoutMs: Math.max(0, deadlineAtMs - runClock.now()),
    })
    const remainingCargoTrees = await this.endRemainingCargoTrees(deadlineAtMs)
    const remaining = [
      ...remainingCargoTrees.map(({ program, tree }) =>
        tree.pid === undefined
          ? `${program} may still be running`
          : `${program} (process group ${tree.pid}) may still be running`,
      ),
      ...(isPreparationSettled
        ? []
        : ['the preparation of the run did not end within the stop deadline']),
      ...debuggerStop.remainingProcesses,
    ]
    const isFinished = isStopFinished(debuggerStop, remaining)
    this.cleanupUnconfirmable = debuggerStop.unconfirmableProcesses ?? []
    this.cleanupConfirmed = isFinished && this.cleanupUnconfirmable.length === 0
    this.listeners.notify()
    if (!isFinished)
      throw new StudyError(
        'RUST_TEST_FAILED',
        `Codebook could not confirm that every process of the Rust test run ended: ${remaining.join('; ') || 'the debug session did not confirm its end'}. End the processes this message names, then stop the run again.`,
        undefined,
        undefined,
        undefined,
        { reason: 'cleanup-unconfirmed', remainingProcesses: remaining },
      )
  }

  /**
   * Signals again each Cargo process tree of the run that is not gone yet, and waits for it until the stop deadline.
   * Called by every {@link OwnedRustTestRun.stop}: a tree that outlived its command's own end is a group Codebook started itself, so it may signal it again, and a later stop finds the tree gone once it is.
   * It only asks each tree's owner ({@link createBuildSpawner}): a tree once seen gone reads gone without a probe and is never signalled again, so a group id the system handed to another group later is never touched.
   * @param deadlineAtMs - The stop deadline on {@link OwnedRustTestRunDependencies.runClock}.
   * @returns The trees still not gone at the deadline, with their program's name.
   */
  private async endRemainingCargoTrees(
    deadlineAtMs: number,
  ): Promise<Array<{ program: string; tree: BuildProcess }>> {
    const live = this.cargoTrees.filter(({ tree }) => !tree.isTreeGone())
    await Promise.all(
      live.map(({ tree }) => this.signalTreeAgain(tree, deadlineAtMs)),
    )
    return live.filter(({ tree }) => !tree.isTreeGone())
  }

  /**
   * Sends one Cargo process tree `SIGKILL` again and waits for it to be gone, at most until the stop deadline.
   * Called by {@link OwnedRustTestRun.endRemainingCargoTrees} for each tree not gone yet. With the deadline passed (the preparation or the debugger used the budget up) nothing is sent: the tree stays named as not confirmed gone, and a later stop signals it within its own deadline.
   * @param tree - A tree a Cargo command of the run started.
   * @param deadlineAtMs - The stop deadline on {@link OwnedRustTestRunDependencies.runClock}.
   */
  private async signalTreeAgain(
    tree: BuildProcess,
    deadlineAtMs: number,
  ): Promise<void> {
    // A signal after the deadline would act past the stop this call reports.
    if (this.deps.runClock.now() >= deadlineAtMs) return
    try {
      tree.signalTree('SIGKILL')
    } catch {
      // A signal that failed (the group ended in between, or the system refused) leaves the answer to the re-check.
    }
    await this.settlesBefore(tree.treeGone, deadlineAtMs)
  }

  private handleRunningTimeout(): void {
    this.handleFailure(
      new StudyError(
        'RUST_TEST_FAILED',
        `The Rust test ran for ${RUST_TEST_RUN_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds in all, outside its pauses, without ending.`,
        undefined,
        undefined,
        undefined,
        { reason: 'run-timeout' },
      ),
    )
  }

  /**
   * Says whether some work settles before the deadline, read on the run's clock.
   * @param work - Work that never rejects, or `undefined` for none.
   * @param deadlineAtMs - The deadline on {@link OwnedRustTestRunDependencies.runClock}.
   * @returns `true` when there is no work or it settled in time.
   */
  private settlesBefore(
    work: Promise<void> | undefined,
    deadlineAtMs: number,
  ): Promise<boolean> {
    if (!work) return Promise.resolve(true)
    const { runClock } = this.deps
    return new Promise((resolve) => {
      const cancelTimer = runClock.set(
        () => resolve(false),
        Math.max(0, deadlineAtMs - runClock.now()),
      )
      const settle = (): void => {
        cancelTimer()
        resolve(true)
      }
      void work.then(settle, settle)
    })
  }

  /** Ends the debug session and the output terminal of a run that failed, and records whether its process tree is known to be gone. */
  private async releaseAfterFailure(): Promise<void> {
    const debuggerStop = await this.deps.debugger
      .stop(NODE_SERVER_STOP_DEADLINE_MS)
      .catch(() => UNREADABLE_DEBUGGER_STOP)
    this.cleanupUnconfirmable = debuggerStop.unconfirmableProcesses ?? []
    this.cleanupConfirmed =
      debuggerStop.cleanupConfirmed &&
      this.cargoTrees.every(({ tree }) => tree.isTreeGone())
    await this.terminalSlot.close({
      clock: this.deps.runClock,
      timeoutMs: RUST_TEST_FAILED_RUN_TERMINAL_CLOSE_MS,
    })
    this.listeners.notify()
  }

  private isTerminal(): boolean {
    return (
      this.state === 'ended' ||
      this.state === 'stopped' ||
      this.state === 'failed'
    )
  }

  private transition(next: RustTestState): void {
    this.state = next
    this.listeners.notify()
  }

  /** Stops the running-time count while the test is paused; a second pause before a resume changes nothing. */
  private holdRunningLimit(): void {
    if (this.isLimitHeld) return
    this.isLimitHeld = true
    this.runningLimit.hold()
  }

  /**
   * Hands one chunk the test wrote to its two consumers: the verdict's input as written, and the channel's redactor, whose release goes on to the terminal and the tail; the redactor takes whole words only, so a word without whitespace after it shows once more text or the channel's end completes it.
   * Called by the debugger for each output event of the test ({@link RustLldbLaunchInput.onOutput}); a terminal run records no more output.
   * @param text - The chunk as the test wrote it.
   * @param channel - The channel it came from.
   */
  private recordOutput(text: string, channel: 'stdout' | 'stderr'): void {
    if (this.isTerminal() || !text) return
    this.keepVerdictInput(text, channel)
    this.showOutput(this.redactors[channel].write(text), channel)
  }

  /**
   * Hands masked output on to the tail, which tells the history each line it completes, then to the terminal: the history holds a line before the terminal shows it.
   * Called by {@link OwnedRustTestRun.recordOutput} with what a channel's redactor released, and by {@link OwnedRustTestRun.finishOutput} with what it still held.
   * @param masked - Text a channel's redactor released; nothing happens for an empty one.
   * @param channel - The channel it came from.
   */
  private showOutput(masked: string, channel: 'stdout' | 'stderr'): void {
    if (!masked) return
    this.outputTail.push(masked, channel)
    this.terminalSlot.writeText(masked)
  }

  /**
   * Gives the history's clock: milliseconds since the test was handed to the debugger, pauses included; 0 before that.
   * Called for every report to {@link OwnedRustTestRunDependencies.history}.
   * @returns The elapsed time, never negative.
   */
  private elapsedSinceLaunchMs(): number {
    return this.launchedAtMs === undefined
      ? 0
      : Math.max(0, this.deps.runClock.now() - this.launchedAtMs)
  }

  /**
   * Tells the run's history one thing, synchronously, when a history records the run; a history that throws changes nothing in the run.
   * Called at the target, each judged output line, each declared stop and the end.
   * @param report - The report to make.
   * @example this.tellHistory((history) => history.end(this.elapsedSinceLaunchMs(), end))
   */
  private tellHistory(report: (history: RustTestHistorySink) => void): void {
    const { history } = this.deps
    if (!history) return
    try {
      report(history)
    } catch {
      // A failing history is the history's own matter: the run goes on as it would without one.
    }
  }

  /**
   * Gives the declared stops an `end` names: those reached, in the order reached, and those not reached, in declared order.
   * Called by {@link OwnedRustTestRun.handleEnded} and {@link OwnedRustTestRun.handleFailure} for the history's end.
   * @returns The two lists.
   * @example this.endStops() // => { stopsReached: [0], stopsNotReached: [1] }
   */
  private endStops(): Pick<RustTestEnd, 'stopsReached' | 'stopsNotReached'> {
    return {
      stopsReached: [...this.stopsReached],
      stopsNotReached: this.stops
        .map((stop) => stop.index)
        .filter((index) => !this.stopsReached.includes(index)),
    }
  }

  /**
   * Releases what each channel's redactor still holds (a last word, a possible secret), masked, to the terminal and the tail, then ends each channel's unfinished tail line: shown when the test exited, the tail's unfinished-line marker when the run was stopped or failed first, since the rest of such a line never came.
   * Called once, as the run turns terminal: by {@link OwnedRustTestRun.handleEnded} (`test-exited`), by {@link OwnedRustTestRun.handleFailure} and by the stop of a live run (`run-interrupted`); a terminal run records no more output.
   * @param ending - How the test's output ended.
   */
  private finishOutput(ending: RustOutputEnding): void {
    for (const channel of ['stdout', 'stderr'] as const)
      this.showOutput(this.redactors[channel].end(), channel)
    this.outputTail.flush(ending)
  }

  /**
   * Keeps the test's stdout lines for libtest's verdict, as the test wrote them, up to {@link RUST_TEST_VERDICT_OUTPUT_MAX_BYTES} of all output counted before masking, so masking neither holds back nor shortens what the verdict reads.
   * Past the bound the input freezes and its unfinished line is dropped: a summary may be lost, so the verdict reads unverified, and no kept line joins text from after the gap.
   * Called by {@link OwnedRustTestRun.recordOutput} for each chunk, before the chunk is masked.
   * @param text - One output chunk as the test wrote it.
   * @param channel - Its channel; only stdout carries libtest's records.
   */
  private keepVerdictInput(text: string, channel: 'stdout' | 'stderr'): void {
    if (this.outputTruncated) return
    const bytes = Buffer.byteLength(text, 'utf8')
    if (this.outputBytes + bytes > RUST_TEST_VERDICT_OUTPUT_MAX_BYTES) {
      this.outputTruncated = true
      this.stdoutRemainder = ''
      return
    }
    this.outputBytes += bytes
    if (channel !== 'stdout') return
    const parts = (this.stdoutRemainder + text).split(/\r?\n/)
    this.stdoutRemainder = parts.pop() ?? ''
    // One line at a time: spread as arguments, an event of many short lines passes the engine's argument limit and throws.
    for (const line of parts) this.stdoutLines.push(line)
  }

  private handleDeclaredStop(
    identity: PauseIdentity,
    capture: RustTestCapture,
  ): void {
    if (this.isTerminal()) return
    this.holdRunningLimit()
    // The snapshot goes to the history alone; the view keeps the capture without it.
    const { replaySnapshot, ...kept } = capture
    this.tellHistory((history) =>
      history.stop(
        this.elapsedSinceLaunchMs(),
        identity.generation,
        kept,
        replaySnapshot,
      ),
    )
    // The capture's values arrive as the chat receives them: the debugger's inspector masked them, hid the folders with this run's hider and escaped them.
    this.captures.push(kept)
    this.stopsReached.push(kept.stopIndex)
    this.pauseGeneration = identity.generation
    this.heldPause = undefined
    this.pause = {
      ...identity,
      stopIndex: kept.stopIndex,
      captureIndex: this.captures.length - 1,
    }
    this.transition('paused')
  }

  private handleLearnerPause(identity: PauseIdentity, reason: string): void {
    if (this.isTerminal()) return
    this.holdRunningLimit()
    this.pauseGeneration = identity.generation
    this.pause = undefined
    this.heldPause = { reason }
    this.transition('learner-paused')
  }

  private handleResumed(): void {
    if (this.isTerminal()) return
    this.pause = undefined
    this.heldPause = undefined
    if (this.isLimitHeld) {
      this.isLimitHeld = false
      this.runningLimit.release()
    }
    this.transition('running')
  }

  private handleEnded(exitCode: number | null): void {
    if (this.isTerminal()) return
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    // What the redactors still hold (a last line without its break) reaches the terminal and the tail; the verdict reads its own unmasked input.
    this.finishOutput('test-exited')
    if (this.stdoutRemainder.length > 0) {
      this.stdoutLines.push(this.stdoutRemainder)
      this.stdoutRemainder = ''
    }
    const verdict = parseRustTestOutput({
      stdoutLines: this.stdoutLines,
      testName: this.deps.configuration.testName,
      exitCode,
      truncated: this.outputTruncated,
    })
    this.verdict = verdict
    this.tellHistory((history) =>
      history.end(this.elapsedSinceLaunchMs(), {
        kind: 'exited',
        verdict,
        ...this.endStops(),
      }),
    )
    // The output terminal stays open so the learner reads the result; `stop()` closes it.
    this.transition('ended')
  }

  private handleFailure(error: StudyError): void {
    if (this.isTerminal()) return
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    this.finishOutput('run-interrupted')
    this.runFailure = error
    // The history keeps the error's code and reason word only, never its message.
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
    this.transition('failed')
    this.failureRelease = this.releaseAfterFailure()
  }
}
