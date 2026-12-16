import { basename } from 'node:path'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  NODE_SERVER_STOP_DEADLINE_MS,
  RUST_TEST_RUN_TIMEOUT_MS,
  RUST_TEST_VERDICT_OUTPUT_MAX_BYTES,
} from './constants'
import { StudyError } from './errors'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import { OwnedRustRunBase } from './ownedRustRunBase'
import type { RustTestConfiguration } from './rustTestConfigSchemas'
import type { RustTestTargetFacts } from './rustTestHistorySchemas'
import type { RustTestHistorySink } from './rustTestHistorySink'
import type {
  RustTestRuntime,
  RustTestState,
  RustTestView,
} from './rustTestRuntimeTypes'
import type {
  BuildClock,
  BuildProcess,
  BuildSpawner,
} from './utils/buildProcessTypes'
import { buildAndVerifyRustTestBinary } from './utils/buildRustTestBinary'
import { createBuildSpawner } from './utils/createBuildSpawner'
import {
  parseRustTestOutput,
  type RustLibtestVerdict,
} from './utils/parseRustTestOutput'
import { planRustTestExecution } from './utils/planRustTestExecution'
import type {
  resolveWorkspaceRustPrettyPrinter,
  ResolveRustToolchainDependencies,
} from './utils/resolveRustToolchain'
import type { RunClock } from './utils/runningTimeLimit'
import {
  checkProbedRustToolchain,
  isRustStopFinished,
  settlesBeforeOnClock,
} from './utils/rustRunShared'
import type { CauseRoots } from './utils/sanitizeCause'
import { verifyRustBinaryForLaunch } from './utils/verifyRustBinaryForLaunch'
import type { RustTestDebugger } from './vscodeRustLldbDebugger'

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
  runClock: RunClock
  env?: NodeJS.ProcessEnv
  resolvePrettyPrinter?: typeof resolveWorkspaceRustPrettyPrinter
  history?: RustTestHistorySink
}

/**
 * One live `rust-test` run: Cargo metadata and compilation, the test under Codebook's `codebook-lldb` debugger with every declared stop bound, the output terminal, the libtest verdict and one bounded teardown.
 * Created by `StudyEnvironment.createRustTestRun` and owned by `StudyService`.
 */
export class OwnedRustTestRun
  extends OwnedRustRunBase<RustTestState, RustTestHistorySink>
  implements RustTestRuntime
{
  private packageName?: string
  private target?: { kind: 'lib' | 'bin' | 'test'; name: string }
  private verdict?: RustLibtestVerdict
  private stdoutRemainder = ''
  private readonly stdoutLines: string[] = []
  private outputBytes = 0
  private readonly cargoTrees: Array<{ program: string; tree: BuildProcess }> =
    []
  private readonly cargoSpawner: BuildSpawner

  constructor(private readonly deps: OwnedRustTestRunDependencies) {
    super(
      deps,
      {
        runTimeoutMs: RUST_TEST_RUN_TIMEOUT_MS,
        subjectNoun: 'test',
        failureCode: 'RUST_TEST_FAILED',
      },
      'preparing',
    )
    const spawn = deps.spawner ?? createBuildSpawner
    this.cargoSpawner = (request) => {
      const tree = spawn(request)
      this.cargoTrees.push({ program: basename(request.executable), tree })
      return tree
    }
  }

  protected currentHistory(): RustTestHistorySink | undefined {
    return this.deps.history
  }

  protected isPreparationAborted(): boolean {
    return this.runAbort.signal.aborted
  }

  protected checkExtraFailureCleanup(): Promise<{
    allTreesGone: boolean
    extraUnconfirmable: string[]
  }> {
    return Promise.resolve({
      allTreesGone: this.cargoTrees.every(({ tree }) => tree.isTreeGone()),
      extraUnconfirmable: [],
    })
  }

  view(): RustTestView {
    return {
      ...this.commonViewFields(),
      ...(this.packageName ? { packageName: this.packageName } : {}),
      ...(this.target ? { target: this.target } : {}),
      testFile: this.deps.configuration.testFile,
      testName: this.deps.configuration.testName,
      ...(this.verdict ? { verdict: this.verdict } : {}),
    }
  }

  private checkToolchain(): Promise<{
    cargo: string
    rustc: string
    lldbDap: string
    versions: RustTestTargetFacts['toolchain']
  }> {
    return checkProbedRustToolchain({
      workspace: this.deps.workspace,
      signal: this.runAbort.signal,
      spawner: this.cargoSpawner,
      toolchainDeps: this.deps.toolchainDeps,
      developerModeCode: 'RUST_TEST_FAILED',
    })
  }

  protected async runStages(): Promise<void> {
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
    this.runAbort.signal.throwIfAborted()
    this.packageName = plan.packageName
    this.target = { kind: plan.target.kind, name: plan.target.name }
    if (this.state === 'preparing') this.transition('building')
    await this.openOutputTerminal('Test')
    const built = await buildAndVerifyRustTestBinary(
      toolchain,
      plan,
      this.runAbort.signal,
      cargoDependencies,
    )
    const initCommands = await this.resolveInitCommands(
      toolchain.rustc,
      plan.workspace,
      this.cargoSpawner,
    )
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
    await this.deps.debugger.launch(
      this.buildLaunchInput({
        workspace: plan.workspace,
        cwd: built.launch.cwd,
        environment: built.launch.environment,
        lldbDapExecutable: toolchain.lldbDap,
        executable: built.executable,
        executableIdentity,
        testName: plan.testName,
        stops: plan.stops,
        initCommands,
      }),
      this.runAbort.signal,
    )
    if (this.state === 'building') this.transition('running')
  }

  stop(): Promise<void> {
    return this.runDeduplicatedStop(() => this.performStop())
  }

  private async performStop(): Promise<void> {
    const { runClock } = this.deps
    const deadlineAtMs = runClock.now() + NODE_SERVER_STOP_DEADLINE_MS
    this.enterStoppedState()
    this.runAbort.abort(new Error('The Rust test run was stopped.'))
    const isPreparationSettled = await settlesBeforeOnClock(
      this.preparation,
      deadlineAtMs,
      runClock,
    )
    await settlesBeforeOnClock(this.failureRelease, deadlineAtMs, runClock)
    const debuggerStop = await this.stopDebuggerAndTerminal(deadlineAtMs)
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
    const isFinished = isRustStopFinished(debuggerStop, remaining)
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

  private async endRemainingCargoTrees(
    deadlineAtMs: number,
  ): Promise<Array<{ program: string; tree: BuildProcess }>> {
    const live = this.cargoTrees.filter(({ tree }) => !tree.isTreeGone())
    await Promise.all(
      live.map(({ tree }) => this.signalTreeBeforeDeadline(tree, deadlineAtMs)),
    )
    return live.filter(({ tree }) => !tree.isTreeGone())
  }

  protected handleRawOutput(text: string, channel: 'stdout' | 'stderr'): void {
    if (this.isTerminal() || !text) return
    this.keepVerdictInput(text, channel)
    this.showOutput(this.redactors[channel].write(text), channel)
  }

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
    for (const line of parts) this.stdoutLines.push(line)
  }

  protected handleEnded(exitCode: number | null): void {
    if (!this.beginNaturalEnd()) return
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
    this.transition('ended')
  }
}
