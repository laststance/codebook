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
  RustTestContinueResult,
  RustTestPause,
  RustTestRuntime,
  RustTestState,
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
  /** The clock the running-time limit and the terminal close bounds read: the real one in the product, a hand-moved one in tests. */
  runClock: RunClock
  env?: NodeJS.ProcessEnv
  /** Allows tests to override `resolveWorkspaceRustPrettyPrinter`. */
  resolvePrettyPrinter?: typeof resolveWorkspaceRustPrettyPrinter
}

/**
 * Orchestrates one live `rust-test` run from Cargo metadata and compilation through native `codebook-lldb` pausing, left-column `Codebook · Test output`, coherent `libtest` verdict reporting, and shared-deadline teardown.
 *
 * Why it exists: keeps the `rust-test` lifecycle self-contained, monotonic, and free of `vscode` UI imports so `StudyService` drives it identically in production and unit tests.
 * Created by `StudyEnvironment.createRustTestRun` and owned by `StudyService`.
 *
 * @example
 * ```ts
 * const run = new OwnedRustTestRun(deps)
 * await run.prepare()
 * ```
 */
export class OwnedRustTestRun implements RustTestRuntime {
  readonly id: string
  private readonly listeners = new RunChangeListeners()
  private readonly terminalSlot = new ProcessOutputTerminalSlot()
  private readonly runAbort = new AbortController()
  private readonly runningLimit: RunningTimeLimit
  private state: RustTestState = 'preparing'
  private packageName?: string
  private target?: { kind: 'lib' | 'bin' | 'test'; name: string }
  private prettyPrintersLoaded = false
  private readonly captures: RustTestCapture[] = []
  private activePause?: RustTestPause
  private verdict?: RustLibtestVerdict
  private error?: StudyError
  private cleanupConfirmed?: boolean
  private stdoutRemainder = ''
  private readonly stdoutLines: string[] = []
  private readonly tailLines: string[] = []
  private outputBytes = 0
  private outputTruncated = false
  private stopPromise?: Promise<{ cleanupConfirmed: boolean }>
  private waiter?: {
    resolve(result: RustTestContinueResult): void
  }

  constructor(private readonly deps: OwnedRustTestRunDependencies) {
    this.id = deps.runId
    this.runningLimit = new RunningTimeLimit(
      RUST_TEST_RUN_TIMEOUT_MS,
      deps.runClock,
      () => {
        void this.handleRunningTimeout()
      },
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
      captures: [...this.captures],
      ...(this.activePause ? { pause: this.activePause } : {}),
      ...(this.verdict ? { verdict: this.verdict } : {}),
      outputTail: [...this.tailLines],
      outputTruncated: this.outputTruncated,
      ...(this.cleanupConfirmed !== undefined
        ? { cleanupConfirmed: this.cleanupConfirmed }
        : {}),
      ...(this.error ? { error: this.error } : {}),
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
      const initCommands = pretty ? [pretty.initCommand] : []
      this.prettyPrintersLoaded = Boolean(pretty)
      await verifyRustBinaryIdentity(built.executable, built.executableSha256)
      this.runAbort.signal.throwIfAborted()
      this.transition('running')
      this.runningLimit.start()
      const firstStop = this.awaitNextSettlement()
      await this.deps.debugger.launch(
        {
          runId: this.id,
          workspace: plan.workspace,
          packageRoot: plan.packageRoot,
          lldbDapExecutable: toolchain.executables.lldbDap,
          executable: built.executable,
          testName: plan.testName,
          stops: plan.stops,
          initCommands,
          citedSources: this.deps.citedSources,
          onOutput: (text, channel) => this.recordOutput(text, channel),
          onPause: (pause, capture) => this.handlePause(pause, capture),
          onResumed: () => this.handleResumed(),
          onEnded: (exitCode) => this.handleEnded(exitCode),
          onFailed: (error) => this.handleFailure(error),
        },
        this.runAbort.signal,
      )
      const settled = await firstStop
      if (settled.outcome === 'failure') throw settled.error
    } catch (error) {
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

  async continuePause(input: PauseIdentity): Promise<RustTestContinueResult> {
    if (this.state === 'learner-paused')
      throw new StudyError(
        'LEARNER_PAUSED',
        'The Rust test is paused by the learner in the native debugger, which Codebook never resumes. Ask the learner to continue it there, then read the run.',
      )
    if (this.state !== 'paused')
      throw new StudyError(
        'STALE_PAUSE',
        'The Rust test run is not paused right now.',
      )
    const settled = this.awaitNextSettlement()
    try {
      await this.deps.debugger.continuePause(input)
    } catch (error) {
      this.waiter = undefined
      throw error
    }
    return settled
  }

  async stop(): Promise<{ cleanupConfirmed: boolean }> {
    if (this.stopPromise) return this.stopPromise
    const running = this.performStop()
    this.stopPromise = running
    const result = await running
    // Allow a retry if process-tree teardown could not be confirmed within the stop deadline.
    if (!result.cleanupConfirmed) this.stopPromise = undefined
    return result
  }

  private async performStop(): Promise<{ cleanupConfirmed: boolean }> {
    const startedAt = Date.now()
    const deadlineAt = startedAt + NODE_SERVER_STOP_DEADLINE_MS
    this.runningLimit.stop()
    if (!this.isTerminal()) {
      this.activePause = undefined
      this.transition('stopped')
      this.settleWaiter({ outcome: 'stopped' })
    }
    this.runAbort.abort(new Error('Stopped by codebook_stop'))
    const remainingForDebugger = Math.max(0, deadlineAt - Date.now())
    const { cleanupConfirmed } =
      await this.deps.debugger.stop(remainingForDebugger)
    const remainingForTerminal = Math.max(0, deadlineAt - Date.now())
    await this.terminalSlot.close({
      clock: this.deps.runClock,
      timeoutMs: remainingForTerminal,
    })
    this.cleanupConfirmed = cleanupConfirmed
    this.listeners.notify()
    return { cleanupConfirmed }
  }

  private async handleRunningTimeout(): Promise<void> {
    if (this.isTerminal()) return
    const timeoutError = new StudyError(
      'RUST_TEST_FAILED',
      `Rust test exceeded ${RUST_TEST_RUN_TIMEOUT_MS / 1000} s of active running time.`,
      undefined,
      undefined,
      undefined,
      { reason: 'launch-timeout' },
    )
    this.handleFailure(timeoutError)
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

  private awaitNextSettlement(): Promise<RustTestContinueResult> {
    return new Promise<RustTestContinueResult>((resolve) => {
      this.waiter = { resolve }
    })
  }

  private settleWaiter(result: RustTestContinueResult): void {
    const active = this.waiter
    if (!active) return
    this.waiter = undefined
    active.resolve(result)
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

  private handlePause(pause: RustTestPause, capture?: RustTestCapture): void {
    if (this.isTerminal()) return
    this.runningLimit.hold()
    this.activePause = pause
    if (capture) this.captures.push(capture)
    this.transition(
      pause.kind === 'declared-stop' ? 'paused' : 'learner-paused',
    )
    this.settleWaiter(
      pause.kind === 'declared-stop'
        ? { outcome: 'paused', pause }
        : { outcome: 'learner-paused', pause },
    )
  }

  private handleResumed(): void {
    if (this.isTerminal()) return
    this.activePause = undefined
    this.runningLimit.release()
    this.transition('running')
  }

  private handleEnded(exitCode: number | null): void {
    if (this.isTerminal()) return
    this.runningLimit.stop()
    this.activePause = undefined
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
    this.settleWaiter({ outcome: 'ended', verdict: this.verdict })
  }

  private handleFailure(error: StudyError): void {
    if (this.isTerminal()) return
    this.runningLimit.stop()
    this.activePause = undefined
    this.error = error
    this.transition('failed')
    this.settleWaiter({ outcome: 'failure', error })
    void this.releaseAfterFailure()
  }
}
