import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  NODE_SERVER_STOP_DEADLINE_MS,
  RUST_TEST_RUN_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { RustTestConfiguration } from './rustTestConfigSchemas'
import type {
  RustTestCapture,
  RustTestHeldPause,
  RustTestPause,
  RustTestRuntime,
  RustTestState,
  RustTestStop,
  RustTestView,
} from './rustTestRuntimeTypes'
import type { BuildClock, BuildSpawner } from './utils/buildProcessTypes'
import {
  buildAndVerifyRustTestBinary,
  verifyRustBinaryIdentity,
} from './utils/buildRustTestBinary'
import { ProcessOutputTerminalSlot } from './utils/openRunOutputTerminal'
import {
  parseRustTestOutput,
  type RustLibtestVerdict,
} from './utils/parseRustTestOutput'
import { planRustTestExecution } from './utils/planRustTestExecution'
import { redactSecretText } from './utils/redactSecretText'
import {
  probeRustToolchain,
  resolveWorkspaceRustPrettyPrinter,
  type ResolveRustToolchainDependencies,
} from './utils/resolveRustToolchain'
import { RunChangeListeners } from './utils/RunChangeListeners'
import { RunningTimeLimit, type RunClock } from './utils/runningTimeLimit'
import type { CauseRoots } from './utils/sanitizeCause'
import type { RustTestDebugger } from './vscodeRustLldbDebugger'

/** Maximum captured stdout/stderr bytes buffered in memory for libtest verdict & tail reporting. */
const MAX_OUTPUT_BYTES = 256 * 1024
/** Maximum masked output tail lines returned in the run resource view. */
const MAX_OUTPUT_TAIL_LINES = 80
/** How long a failed run waits for its output terminal to close before it reports the failure's cleanup. */
const FAILED_RUN_TERMINAL_CLOSE_MS = 2_000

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
  private stdoutRemainder = ''
  private readonly stdoutLines: string[] = []
  private readonly tailLines: string[] = []
  private outputBytes = 0
  private outputTruncated = false
  private stopAttempt?: Promise<void>
  /** The release a failure started; a stop waits for it so the two never end the debugger twice at once. */
  private failureRelease?: Promise<void>

  constructor(private readonly deps: OwnedRustTestRunDependencies) {
    this.id = deps.runId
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
      outputTail: [...this.tailLines],
      outputTruncated: this.outputTruncated,
      ...(this.cleanupConfirmed !== undefined
        ? { cleanupConfirmed: this.cleanupConfirmed }
        : {}),
    }
  }

  async prepare(): Promise<void> {
    try {
      const toolchain = await probeRustToolchain(
        this.deps.workspace,
        this.runAbort.signal,
        this.deps.toolchainDeps,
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
      if (
        !toolchain.ready ||
        !toolchain.executables.cargo ||
        !toolchain.executables.rustc ||
        !toolchain.executables.lldbDap
      )
        throw new StudyError(
          'PREREQUISITE_MISSING',
          toolchain.missing.join(' '),
        )
      const plan = await planRustTestExecution(
        this.deps.workspace,
        toolchain.executables.cargo,
        this.deps.configuration,
        this.runAbort.signal,
        {
          spawner: this.deps.spawner,
          clock: this.deps.buildClock,
          env: this.deps.env,
        },
      )
      this.packageName = plan.packageName
      this.target = { kind: plan.target.kind, name: plan.target.name }
      this.transition('building')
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
        toolchain.executables.cargo,
        plan,
        this.runAbort.signal,
        {
          spawner: this.deps.spawner,
          clock: this.deps.buildClock,
          env: this.deps.env,
        },
      )
      const resolvePretty =
        this.deps.resolvePrettyPrinter ?? resolveWorkspaceRustPrettyPrinter
      const pretty = await resolvePretty(
        toolchain.executables.rustc,
        plan.workspace,
        this.runAbort.signal,
        this.deps.toolchainDeps,
      )
      this.prettyPrintersLoaded = Boolean(pretty)
      await verifyRustBinaryIdentity(built.executable, built.executableSha256)
      this.runAbort.signal.throwIfAborted()
      this.runningLimit.start()
      await this.deps.debugger.launch(
        {
          runId: this.id,
          workspace: plan.workspace,
          packageRoot: plan.packageRoot,
          lldbDapExecutable: toolchain.executables.lldbDap,
          executable: built.executable,
          testName: plan.testName,
          stops: plan.stops,
          initCommands: pretty ? [pretty.initCommand] : [],
          citedSources: this.deps.citedSources,
          onOutput: (text, channel) => this.recordOutput(text, channel),
          onDeclaredStop: (identity, capture) =>
            this.handleDeclaredStop(identity, capture),
          onLearnerPause: (identity, reason) =>
            this.handleLearnerPause(identity, reason),
          onResumed: () => this.handleResumed(),
          onEnded: (exitCode) => this.handleEnded(exitCode),
          onFailed: (error) => this.handleFailure(error),
        },
        this.runAbort.signal,
      )
      // The test may have reached its first stop, or ended, before the launch call returned.
      if (this.state === 'building') this.transition('running')
    } catch (error) {
      // A stop that arrived during preparation is the run's end, not its failure.
      if (this.state === 'stopped') return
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
      throw studyError
    }
  }

  async continue(pause: PauseIdentity): Promise<void> {
    if (this.heldPause)
      throw new StudyError(
        'LEARNER_PAUSED',
        'The Rust test is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    const current = this.pause
    if (
      !current ||
      current.sessionId !== pause.sessionId ||
      current.threadId !== pause.threadId ||
      current.generation !== pause.generation
    )
      throw new StudyError(
        'STALE_PAUSE',
        'That is not the current pause of the Rust test; read the run resource for the current state.',
      )
    await this.deps.debugger.continuePause(pause)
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
      this.transition('stopped')
    }
    this.runAbort.abort(new Error('The Rust test run was stopped.'))
    await this.failureRelease
    const { cleanupConfirmed } = await this.deps.debugger.stop(
      Math.max(0, deadlineAtMs - runClock.now()),
    )
    await this.terminalSlot.close({
      clock: runClock,
      timeoutMs: Math.max(0, deadlineAtMs - runClock.now()),
    })
    this.cleanupConfirmed = cleanupConfirmed
    this.listeners.notify()
    if (!cleanupConfirmed)
      throw new StudyError(
        'RUST_TEST_FAILED',
        'A process of the Rust test run may still be alive after the stop deadline. Stop the run again.',
        undefined,
        undefined,
        undefined,
        { reason: 'cleanup-unconfirmed' },
      )
  }

  private handleRunningTimeout(): void {
    this.handleFailure(
      new StudyError(
        'RUST_TEST_FAILED',
        `The Rust test ran for more than ${RUST_TEST_RUN_TIMEOUT_MS / 1000} s without pausing or ending.`,
        undefined,
        undefined,
        undefined,
        { reason: 'run-timeout' },
      ),
    )
  }

  /** Ends the debug session and the output terminal of a run that failed, and records whether its process tree is known to be gone. */
  private async releaseAfterFailure(): Promise<void> {
    const { cleanupConfirmed } = await this.deps.debugger
      .stop(NODE_SERVER_STOP_DEADLINE_MS)
      .catch(() => ({ cleanupConfirmed: false }))
    this.cleanupConfirmed = cleanupConfirmed
    await this.terminalSlot.close({
      clock: this.deps.runClock,
      timeoutMs: FAILED_RUN_TERMINAL_CLOSE_MS,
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

  private recordOutput(text: string, channel: 'stdout' | 'stderr'): void {
    if (this.isTerminal() || !text) return
    const masked = redactSecretText(text)
    this.terminalSlot.writeText(masked)
    const bytes = Buffer.byteLength(masked, 'utf8')
    if (this.outputBytes + bytes > MAX_OUTPUT_BYTES) {
      this.outputTruncated = true
      return
    }
    this.outputBytes += bytes
    if (channel === 'stdout') {
      const combined = this.stdoutRemainder + masked
      const parts = combined.split(/\r?\n/)
      this.stdoutRemainder = parts.pop() ?? ''
      for (const line of parts) {
        this.stdoutLines.push(line)
        this.pushTailLine(line)
      }
      return
    }
    for (const line of masked.split(/\r?\n/))
      if (line.length > 0) this.pushTailLine(`[stderr] ${line}`)
  }

  private pushTailLine(line: string): void {
    this.tailLines.push(line)
    if (this.tailLines.length > MAX_OUTPUT_TAIL_LINES) this.tailLines.shift()
  }

  private handleDeclaredStop(
    identity: PauseIdentity,
    capture: RustTestCapture,
  ): void {
    if (this.isTerminal()) return
    this.holdRunningLimit()
    this.captures.push(capture)
    this.stopsReached.push(capture.stopIndex)
    this.pauseGeneration = identity.generation
    this.heldPause = undefined
    this.pause = {
      ...identity,
      stopIndex: capture.stopIndex,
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
    if (this.stdoutRemainder.length > 0) {
      this.stdoutLines.push(this.stdoutRemainder)
      this.pushTailLine(this.stdoutRemainder)
      this.stdoutRemainder = ''
    }
    this.verdict = parseRustTestOutput({
      stdoutLines: this.stdoutLines,
      testName: this.deps.configuration.testName,
      exitCode,
      truncated: this.outputTruncated,
    })
    // The output terminal stays open so the learner reads the result; `stop()` closes it.
    this.transition('ended')
  }

  private handleFailure(error: StudyError): void {
    if (this.isTerminal()) return
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    this.runFailure = error
    this.transition('failed')
    this.failureRelease = this.releaseAfterFailure()
  }
}
