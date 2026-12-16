import { basename } from 'node:path'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  NODE_SERVER_STOP_DEADLINE_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  RUST_BIN_RUN_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import type {
  OutputTerminalEditor,
  OutputTerminalPlacement,
} from './nodeTestOutputTerminal'
import { OwnedRustRunBase } from './ownedRustRunBase'
import type { RustBinConfiguration } from './rustBinConfigSchemas'
import type {
  RustBinHistorySink,
  RustBinOutcome,
  RustBinRunAsker,
  RustBinRuntime,
  RustBinState,
  RustBinView,
} from './rustBinRuntimeTypes'
import type {
  BuildClock,
  BuildProcess,
  BuildSpawner,
} from './utils/buildProcessTypes'
import { buildAndVerifyRustBinBinary } from './utils/buildRustBinBinary'
import { createBuildSpawner } from './utils/createBuildSpawner'
import { createRustBinArgSanitizer } from './utils/maskRustBinArgValues'
import {
  planRustBinExecution,
  type RustBinExecutionPlan,
} from './utils/planRustBinExecution'
import { redactSecretText } from './utils/redactSecretText'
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
import { assertRustBinCwdUnchanged } from './utils/verifyRustBinCwd'
import type {
  RustDebuggerStop,
  RustTestDebugger,
} from './vscodeRustLldbDebugger'

/** Tracked Cargo/probe process tree with synchronous leader-exit observation so PGID reuse never receives a late `SIGKILL`. */
type TrackedCargoTree = {
  readonly program: string
  readonly tree: BuildProcess
  leaderExited: boolean
  readonly isLeaderExited: () => boolean
}

/** Dependencies injectable into {@link OwnedRustBinRun} for full offline unit testing. */
export type OwnedRustBinRunDependencies = {
  runId: string
  workspace: string
  configuration: RustBinConfiguration
  citedSources: ConfiguredDescriptor['sources']
  debugger: RustTestDebugger
  confirmRun: RustBinRunAsker
  onConfirmed?: () =>
    Promise<RustBinHistorySink | undefined> | RustBinHistorySink | undefined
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
  homeDirectory?: string
  platform?: NodeJS.Platform
  resolvePrettyPrinter?: typeof resolveWorkspaceRustPrettyPrinter
  confirmTimeoutMs?: number
}

function describeRemainingTree(entry: TrackedCargoTree): string {
  return entry.tree.pid === undefined
    ? `${entry.program} may still be running`
    : `${entry.program} (process group ${entry.tree.pid}) may still be running`
}

function describeExitedUnconfirmedTree(entry: TrackedCargoTree): string {
  return entry.tree.pid === undefined
    ? `${entry.program} exited but its child processes could not be confirmed gone`
    : `${entry.program} (process group ${entry.tree.pid}) exited before its child processes were confirmed gone; no further signal was sent to avoid process-group reuse`
}

/**
 * One live `rust-bin` run: Cargo metadata and config safety checks, learner confirmation modal, lazy `rust-bins.v1/` history start, `cargo build --bin`, environment capture, verified `cwd` + binary identity, `codebook-lldb` launch with 3-level summary bound, left-column `Binary` output terminal, natural DAP exit, and PGID-safe bounded teardown.
 * Created by `StudyEnvironment.createRustBinRun` and owned by `StudyService`.
 *
 * @example
 * ```ts
 * const run = new OwnedRustBinRun(deps)
 * await run.prepare()
 * await run.stop()
 * ```
 */
export class OwnedRustBinRun
  extends OwnedRustRunBase<RustBinState, RustBinHistorySink>
  implements RustBinRuntime
{
  private readonly confirmAbort = new AbortController()
  private readonly cargoTrees: TrackedCargoTree[] = []
  private readonly captureFolderCleanups: Array<() => Promise<boolean>> = []
  private readonly cargoSpawner: BuildSpawner
  private stopAdmitted = false
  private packageName?: string
  private binName?: string
  private outcome?: RustBinOutcome
  private history?: RustBinHistorySink

  constructor(private readonly deps: OwnedRustBinRunDependencies) {
    super(
      deps,
      {
        runTimeoutMs: RUST_BIN_RUN_TIMEOUT_MS,
        subjectNoun: 'binary',
        failureCode: 'RUST_BIN_FAILED',
        sanitizeText: (hideRoots) =>
          createRustBinArgSanitizer(
            hideRoots,
            deps.configuration.args,
            deps.workspace,
          ),
      },
      'preparing',
    )
    const spawn = deps.spawner ?? createBuildSpawner
    this.cargoSpawner = (request) => {
      // Refuse any late spawn once stop has been admitted so preparation cannot acquire new OS processes.
      this.assertMayAcquireResources()
      const tree = spawn(request)
      const isLeaderExited = (): boolean =>
        entry.leaderExited || tree.hasLeaderExited?.() === true
      const guardedTree: BuildProcess = {
        ...tree,
        hasLeaderExited: isLeaderExited,
        signalTree(signal) {
          // Enforce no process-group signal after synchronous OS leader exit, even while stdout/stderr pipes are still draining into `tree.exited`.
          if (isLeaderExited()) return
          tree.signalTree(signal)
        },
      }
      const entry: TrackedCargoTree = {
        program: basename(request.executable),
        tree: guardedTree,
        leaderExited: false,
        isLeaderExited,
      }
      this.cargoTrees.push(entry)
      void tree.exited.then(() => {
        entry.leaderExited = true
      })
      return guardedTree
    }
  }

  protected currentHistory(): RustBinHistorySink | undefined {
    return this.history
  }

  protected isPreparationAborted(): boolean {
    return this.stopAdmitted || this.runAbort.signal.aborted
  }

  protected async checkExtraFailureCleanup(): Promise<{
    allTreesGone: boolean
    extraUnconfirmable: string[]
  }> {
    const unremovedFolders = await this.retryCaptureFolderCleanups()
    return {
      allTreesGone: this.cargoTrees.every(({ tree }) => tree.isTreeGone()),
      extraUnconfirmable:
        unremovedFolders > 0
          ? [
              'Codebook could not remove its private environment capture folder inside Cargo target_directory.',
            ]
          : [],
    }
  }

  view(): RustBinView {
    return {
      ...this.commonViewFields(),
      ...(this.packageName ? { packageName: this.packageName } : {}),
      ...(this.binName ? { binName: this.binName } : {}),
      cwd: this.deps.configuration.cwd,
      argCount: this.deps.configuration.args.length,
      ...(this.outcome ? { outcome: this.outcome } : {}),
    }
  }

  private assertMayAcquireResources(): void {
    if (this.stopAdmitted || this.runAbort.signal.aborted)
      throw new Error('The Rust binary run was stopped.')
  }

  protected async runStages(): Promise<void> {
    this.assertMayAcquireResources()
    const toolchain = await checkProbedRustToolchain({
      workspace: this.deps.workspace,
      signal: this.runAbort.signal,
      spawner: this.cargoSpawner,
      toolchainDeps: this.deps.toolchainDeps,
      developerModeCode: 'RUST_BIN_FAILED',
    })
    const cargoDependencies = {
      spawner: this.cargoSpawner,
      clock: this.deps.buildClock,
      env: this.deps.env,
      homeDirectory: this.deps.homeDirectory,
      platform: this.deps.platform,
    }
    const plan = await planRustBinExecution(
      this.deps.workspace,
      toolchain,
      this.deps.configuration,
      this.runAbort.signal,
      { ...cargoDependencies, hideRoots: this.privateRootHider },
    )
    this.assertMayAcquireResources()
    this.packageName = plan.packageName
    this.binName = plan.bin.name
    await this.confirmExecution(plan)
    await this.buildAndLaunch(toolchain, plan, cargoDependencies)
  }

  private async confirmExecution(plan: RustBinExecutionPlan): Promise<void> {
    this.assertMayAcquireResources()
    if (this.state === 'preparing') this.transition('confirming')
    const question = {
      runId: this.id,
      packageName: plan.packageName,
      binName: plan.bin.name,
      cwd: plan.cwd.declaredPath,
      argsPreview: plan.argsPreview,
    }
    const outcome = await this.awaitConfirmationAnswer(question)
    this.confirmAbort.abort()
    this.assertMayAcquireResources()
    if (outcome === 'confirmed') return
    const reason = outcome === 'timeout' ? 'timeout' : 'declined'
    throw new StudyError(
      'RUST_BIN_NOT_CONFIRMED',
      reason === 'timeout'
        ? 'The learner did not answer the Rust binary confirmation dialog in time, so nothing was built or run.'
        : 'The learner declined running the Rust binary, so nothing was built or run.',
      undefined,
      undefined,
      undefined,
      { reason, sideEffects: 'none' },
    )
  }

  private async awaitConfirmationAnswer(question: {
    runId: string
    packageName: string
    binName: string
    cwd: string
    argsPreview: string
  }): Promise<'confirmed' | 'declined' | 'timeout' | 'aborted'> {
    const answered = new Promise<'confirmed' | 'declined'>((resolve) => {
      this.deps.confirmRun(question, this.confirmAbort.signal).then(
        (ok) => resolve(ok ? 'confirmed' : 'declined'),
        () => resolve('declined'),
      )
    })
    let cancelTimer = (): void => undefined
    const timeoutMs =
      this.deps.confirmTimeoutMs ?? REPOSITORY_PAUSE_HOLD_TIMEOUT_MS
    const timedOut = new Promise<'timeout'>((resolve) => {
      cancelTimer = this.deps.runClock.set(() => resolve('timeout'), timeoutMs)
    })
    const aborted = new Promise<'aborted'>((resolve) => {
      const { signal } = this.confirmAbort
      if (signal.aborted) resolve('aborted')
      else
        signal.addEventListener('abort', () => resolve('aborted'), {
          once: true,
        })
    })
    const result = await Promise.race([answered, timedOut, aborted])
    cancelTimer()
    return result
  }

  private async buildAndLaunch(
    toolchain: {
      cargo: string
      rustc: string
      lldbDap: string
      versions: {
        cargoVersion?: string
        rustcVersion?: string
        lldbDapVersion?: string
      }
    },
    plan: RustBinExecutionPlan,
    cargoDependencies: {
      spawner: BuildSpawner
      clock?: BuildClock
      env?: NodeJS.ProcessEnv
      homeDirectory?: string
      platform?: NodeJS.Platform
    },
  ): Promise<void> {
    this.assertMayAcquireResources()
    await assertRustBinCwdUnchanged(plan.workspace, plan.cwd, 'pre-build')
    if (this.deps.onConfirmed) {
      const sink = await this.deps.onConfirmed()
      this.assertMayAcquireResources()
      this.history = sink
    }
    if (this.state === 'confirming') this.transition('building')
    await this.openOutputTerminal('Binary')
    this.assertMayAcquireResources()
    const built = await buildAndVerifyRustBinBinary(
      toolchain,
      plan,
      this.runAbort.signal,
      {
        ...cargoDependencies,
        onCaptureFolderCreated: (cleanup) => {
          this.captureFolderCleanups.push(cleanup)
        },
      },
    )
    this.assertMayAcquireResources()
    const initCommands = await this.resolveInitCommands(
      toolchain.rustc,
      plan.workspace,
      this.cargoSpawner,
    )
    const executableIdentity = await verifyRustBinaryForLaunch(
      built.executable,
      built.executableSha256,
      'rust-bin',
    )
    await assertRustBinCwdUnchanged(plan.workspace, plan.cwd, 'post-build')
    this.assertMayAcquireResources()
    this.launchedAtMs = this.deps.runClock.now()
    this.tellHistory((history) =>
      history.target(this.elapsedSinceLaunchMs(), {
        packageName: plan.packageName,
        binName: plan.bin.name,
        cwd: plan.cwd.declaredPath,
        toolchain: toolchain.versions,
        prettyPrintersLoaded: this.prettyPrintersLoaded,
      }),
    )
    this.runningLimit.start()
    await this.deps.debugger.launch(
      this.buildLaunchInput({
        runProfile: 'rust-bin',
        workspace: plan.workspace,
        cwd: plan.cwd.realPath,
        cwdIdentity: plan.cwd.identity,
        environment: built.captured.environment,
        lldbDapExecutable: toolchain.lldbDap,
        executable: built.executable,
        executableIdentity,
        args: plan.args,
        stops: plan.stops,
        initCommands,
        sanitizeEditorOutput: (text) => redactSecretText(this.hideRoots(text)),
      }),
      this.runAbort.signal,
    )
    if (this.state === 'building') this.transition('running')
  }

  stop(): Promise<void> {
    this.stopAdmitted = true
    this.confirmAbort.abort()
    this.runAbort.abort(new Error('The Rust binary run was stopped.'))
    return this.runDeduplicatedStop(() => this.performStop())
  }

  private async performStop(): Promise<void> {
    const { runClock } = this.deps
    const startedAtMs = runClock.now()
    const deadlineAtMs = startedAtMs + NODE_SERVER_STOP_DEADLINE_MS
    const prepDeadlineAtMs =
      startedAtMs + Math.floor(NODE_SERVER_STOP_DEADLINE_MS / 2)
    this.enterStoppedState()
    const isPreparationSettled = await settlesBeforeOnClock(
      this.preparation,
      prepDeadlineAtMs,
      runClock,
    )
    const isFailureReleaseSettled = await settlesBeforeOnClock(
      this.failureRelease,
      deadlineAtMs,
      runClock,
    )
    const debuggerStop = await this.stopDebuggerAndTerminal(deadlineAtMs)
    const { remainingLiveTrees, unconfirmableExitedTrees } =
      await this.endRemainingCargoTrees(deadlineAtMs)
    const remainingCaptureFolders = await this.retryCaptureFolderCleanups()
    this.publishStopOutcome({
      debuggerStop,
      isPreparationSettled,
      isFailureReleaseSettled,
      remainingLiveTrees,
      unconfirmableExitedTrees,
      remainingCaptureFolders,
    })
  }

  private publishStopOutcome(input: {
    debuggerStop: RustDebuggerStop
    isPreparationSettled: boolean
    isFailureReleaseSettled: boolean
    remainingLiveTrees: readonly TrackedCargoTree[]
    unconfirmableExitedTrees: readonly TrackedCargoTree[]
    remainingCaptureFolders: number
  }): void {
    const remaining = [
      ...input.remainingLiveTrees.map(describeRemainingTree),
      ...(input.isPreparationSettled
        ? []
        : ['the preparation of the run did not end within the stop deadline']),
      ...(input.isFailureReleaseSettled
        ? []
        : ['failure cleanup did not end within the stop deadline']),
      ...input.debuggerStop.remainingProcesses,
      ...(input.remainingCaptureFolders > 0
        ? [
            'the private environment capture folder inside Cargo target_directory could not be removed',
          ]
        : []),
    ]
    const unconfirmable = [
      ...(input.debuggerStop.unconfirmableProcesses ?? []),
      ...input.unconfirmableExitedTrees.map(describeExitedUnconfirmedTree),
      ...(input.remainingCaptureFolders > 0
        ? [
            'Codebook could not remove its private environment capture folder inside Cargo target_directory.',
          ]
        : []),
    ]
    const isFinished = isRustStopFinished(input.debuggerStop, remaining)
    this.cleanupUnconfirmable = unconfirmable
    this.cleanupConfirmed = isFinished && unconfirmable.length === 0
    this.listeners.notify()
    if (!isFinished)
      throw new StudyError(
        'RUST_BIN_FAILED',
        `Codebook could not confirm that every process of the Rust binary run ended: ${remaining.join('; ') || 'the debug session did not confirm its end'}. End the processes this message names, then stop the run again.`,
        undefined,
        undefined,
        undefined,
        { reason: 'cleanup-unconfirmed', remainingProcesses: remaining },
      )
  }

  private async endRemainingCargoTrees(deadlineAtMs: number): Promise<{
    remainingLiveTrees: TrackedCargoTree[]
    unconfirmableExitedTrees: TrackedCargoTree[]
  }> {
    const notGone = this.cargoTrees.filter((entry) => !entry.tree.isTreeGone())
    const liveLeaders = notGone.filter((entry) => !entry.isLeaderExited())
    await Promise.all(
      liveLeaders.map((entry) => this.signalLiveTreeAgain(entry, deadlineAtMs)),
    )
    const stillNotGone = notGone.filter((entry) => !entry.tree.isTreeGone())
    return {
      remainingLiveTrees: stillNotGone.filter(
        (entry) => !entry.isLeaderExited(),
      ),
      unconfirmableExitedTrees: stillNotGone.filter((entry) =>
        entry.isLeaderExited(),
      ),
    }
  }

  private async signalLiveTreeAgain(
    entry: TrackedCargoTree,
    deadlineAtMs: number,
  ): Promise<void> {
    if (entry.isLeaderExited() || entry.tree.isTreeGone()) return
    await this.signalTreeBeforeDeadline(entry.tree, deadlineAtMs)
  }

  private async retryCaptureFolderCleanups(): Promise<number> {
    let unremoved = 0
    for (const retry of this.captureFolderCleanups) {
      const gone = await retry().catch(() => false)
      if (!gone) unremoved += 1
    }
    return unremoved
  }

  protected handleRawOutput(text: string, channel: 'stdout' | 'stderr'): void {
    if (this.isTerminal() || !text) return
    const redacted = this.redactors[channel].write(text)
    if (redacted) this.showOutput(this.hideRoots(redacted), channel)
  }

  protected override finishOutput(
    ending: 'test-exited' | 'run-interrupted',
  ): void {
    for (const channel of ['stdout', 'stderr'] as const) {
      const remaining = this.redactors[channel].end()
      if (remaining) this.showOutput(this.hideRoots(remaining), channel)
    }
    this.outputTail.flush(ending)
  }

  protected handleEnded(exitCode: number | null): void {
    if (!this.beginNaturalEnd()) return
    this.outcome = { exitCode }
    this.tellHistory((history) =>
      history.end(this.elapsedSinceLaunchMs(), {
        kind: 'exited',
        exitCode,
        ...this.endStops(),
      }),
    )
    this.transition('ended')
  }
}
