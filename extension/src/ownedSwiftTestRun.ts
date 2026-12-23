import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  NODE_SERVER_STOP_DEADLINE_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  SWIFT_TEST_RUN_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import { OwnedLldbRunBase, type SharedLldbRunInput } from './ownedLldbRunBase'
import type { SwiftTestConfiguration } from './swiftTestConfigSchemas'
import type {
  SwiftTestHistorySink,
  SwiftTestResult,
  SwiftTestRunAsker,
  SwiftTestRuntime,
  SwiftTestState,
  SwiftTestTargetFacts,
  SwiftTestView,
  SwiftTools,
} from './swiftTestRuntimeTypes'
import { awaitRunConfirmation } from './utils/awaitRunConfirmation'
import type { BuildClock, BuildSpawner } from './utils/buildProcessTypes'
import { buildSwiftEnvironment } from './utils/buildSwiftEnvironment'
import {
  assertSourcesCompiled,
  buildSwiftTestProgram,
} from './utils/buildSwiftTestProgram'
import { checkProbedSwiftToolchain } from './utils/checkProbedSwiftToolchain'
import { compileSwiftCommandRecorder } from './utils/compileSwiftCommandRecorder'
import { createBuildSpawner } from './utils/createBuildSpawner'
import { createSwiftTestLineFinder } from './utils/createSwiftTestLineFinder'
import { isLldbErrorValue } from './utils/isLldbErrorValue'
import { OwnedProcessTrees } from './utils/ownedProcessTrees'
import {
  planSwiftTestExecution,
  type SwiftTestPlan,
} from './utils/planSwiftTestExecution'
import { readableSwiftValue } from './utils/readableSwiftValue'
import { readSwiftcArguments } from './utils/readSwiftcArguments'
import {
  type RecordedSwiftCommand,
  recordSwiftCommand,
} from './utils/recordSwiftCommand'
import type { ResolveSwiftToolchainDependencies } from './utils/resolveSwiftToolchain'
import { settlesBeforeOnClock } from './utils/rustRunShared'
import { swiftBuildError } from './utils/swiftBuildError'

/** What {@link OwnedSwiftTestRun} runs with; everything but the declaration has a stand-in in tests. */
export type OwnedSwiftTestRunDependencies = Omit<
  SharedLldbRunInput,
  'configuration'
> & {
  configuration: SwiftTestConfiguration
  confirmRun: SwiftTestRunAsker
  /** Called once the learner confirmed; starts the run's history, so a declined run leaves none. */
  onConfirmed?: () => Promise<SwiftTestHistorySink | undefined>
  toolchainDeps?: ResolveSwiftToolchainDependencies
  spawner?: BuildSpawner
  buildClock?: BuildClock
  confirmTimeoutMs?: number
}

/** The variable that keeps the system frameworks from copying their log lines into the output of a debugged program. */
const QUIET_SYSTEM_LOG = { IDE_DISABLED_OS_ACTIVITY_DT_MODE: '1' }

/** What a stop says when the run's private folder stays. */
const PRIVATE_FOLDER_LEFT =
  'Codebook could not remove its private build folder in the temporary directory.'

/**
 * One live `swift-test` run: the tools and the declaration are checked, the learner confirms, the project's command is read with a recorder in place of `swiftc`, the program is compiled once for the debugger and runs under `codebook-lldb` with the declared stops kept to the declared test.
 *
 * Why it exists: Swift programs that hold their own tests are built by scripts of the project, without debug information and with no way to choose one test.
 * Created by `StudyEnvironment.createSwiftTestRun` and owned by `StudyService`.
 *
 * @example
 * ```ts
 * const run = new OwnedSwiftTestRun(deps)
 * await run.prepare()
 * await run.stop()
 * ```
 */
export class OwnedSwiftTestRun
  extends OwnedLldbRunBase<SwiftTestState, SwiftTestHistorySink>
  implements SwiftTestRuntime
{
  private readonly trees: OwnedProcessTrees
  private readonly testLines: ReturnType<typeof createSwiftTestLineFinder>
  private privateFolder?: string
  private history?: SwiftTestHistorySink
  private testFunction?: string
  /** Hits by stop index, in the order of their first hit. */
  private readonly unattributedHits = new Map<number, number>()
  private result?: SwiftTestResult

  constructor(private readonly deps: OwnedSwiftTestRunDependencies) {
    super(
      deps,
      { runProfile: 'swift-test', runTimeoutMs: SWIFT_TEST_RUN_TIMEOUT_MS },
      'preparing',
    )
    this.testLines = createSwiftTestLineFinder(deps.configuration.testName)
    this.trees = new OwnedProcessTrees(deps.spawner ?? createBuildSpawner, () =>
      this.runAbort.signal.throwIfAborted(),
    )
  }

  protected currentHistory(): SwiftTestHistorySink | undefined {
    return this.history
  }

  protected isPreparationAborted(): boolean {
    return this.runAbort.signal.aborted
  }

  protected adapterEnvironment(): Record<string, string> {
    return buildSwiftEnvironment(this.deps.env ?? process.env)
  }

  protected override noteOutputLine(line: string): void {
    this.testLines.read(line)
  }

  protected async checkExtraFailureCleanup(): Promise<{
    allTreesGone: boolean
    extraUnconfirmable: string[]
  }> {
    const isFolderGone = await this.removePrivateFolder()
    return {
      allTreesGone: this.trees.areAllGone(),
      extraUnconfirmable: isFolderGone ? [] : [PRIVATE_FOLDER_LEFT],
    }
  }

  view(): SwiftTestView {
    const { command, testFile, testName, testLine } = this.deps.configuration
    return {
      ...this.commonViewFields(),
      command,
      testFile,
      testName,
      testLine,
      ...(this.testFunction ? { testFunction: this.testFunction } : {}),
      ...this.unattributedHitFields(),
      ...(this.result ? { result: this.result } : {}),
    }
  }

  /** What the run and its result say about hits nobody can call the test's. */
  private unattributedHitFields(): Pick<SwiftTestView, 'unattributedHits'> {
    if (this.unattributedHits.size === 0) return {}
    return {
      unattributedHits: [...this.unattributedHits].map(([stopIndex, hits]) => ({
        stopIndex,
        hits,
      })),
    }
  }

  protected async runStages(): Promise<void> {
    const { signal } = this.runAbort
    const { tools, versions } = await checkProbedSwiftToolchain({
      workspace: this.deps.workspace,
      signal,
      spawner: this.trees.spawner,
      toolchainDeps: this.deps.toolchainDeps,
    })
    const plan = await planSwiftTestExecution(
      this.deps.workspace,
      this.deps.configuration,
      signal,
    )
    await this.confirm()
    this.history = await this.deps.onConfirmed?.()
    signal.throwIfAborted()
    this.transition('building')
    await this.openOutputTerminal('Test')
    signal.throwIfAborted()
    await this.buildAndLaunch(tools, plan, versions)
  }

  /** Asks the learner once; nothing of the project has run before the answer. */
  private async confirm(): Promise<void> {
    const { signal } = this.runAbort
    signal.throwIfAborted()
    this.transition('confirming')
    const { command, testName, testFile } = this.deps.configuration
    const outcome = await awaitRunConfirmation(
      (closed) =>
        this.deps.confirmRun(
          { runId: this.id, command, testName, testFile },
          closed,
        ),
      signal,
      this.deps.confirmTimeoutMs ?? REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      this.deps.runClock,
    )
    signal.throwIfAborted()
    if (outcome === 'confirmed') return
    const isLate = outcome === 'timeout'
    throw new StudyError(
      'SWIFT_TEST_NOT_CONFIRMED',
      isLate
        ? 'The learner did not answer the Swift test confirmation dialog in time, so nothing was built or run.'
        : 'The learner declined running the Swift test, so nothing was built or run.',
      undefined,
      undefined,
      undefined,
      { reason: isLate ? 'timeout' : 'declined', sideEffects: 'none' },
    )
  }

  /** Reads how the project's command builds and starts its program, with the recorder in place of `swiftc`. */
  private async record(
    tools: SwiftTools,
    plan: SwiftTestPlan,
    folder: string,
  ): Promise<RecordedSwiftCommand> {
    const { signal } = this.runAbort
    const { spawner } = this.trees
    const processes = { spawner, clock: this.deps.buildClock }
    // The command, the compiler and the debugger use one developer directory, whatever the editor's environment names.
    const environment = {
      ...this.adapterEnvironment(),
      DEVELOPER_DIR: tools.developerDirectory,
    }
    const compiled = await compileSwiftCommandRecorder(
      { folder, workspace: plan.workspace, environment, signal },
      processes,
    )
    signal.throwIfAborted()
    if (compiled.status === 'failed')
      throw swiftBuildError(
        'recorder-failed',
        `Codebook could not build its command recorder with \`clang\`${compiled.end.stderrTail.length > 0 ? `: ${this.privateRootHider(compiled.end.stderrTail.at(-1) ?? '')}` : '.'} The command was not started.`,
        { sideEffects: 'none' },
      )
    return recordSwiftCommand(
      {
        command: plan.command.realPath,
        workspace: plan.workspace,
        recorder: compiled.recorder,
        environment,
        signal,
        async readCompile(call) {
          const compile = await readSwiftcArguments(call, plan.workspace)
          assertSourcesCompiled(plan, compile)
          return compile
        },
      },
      processes,
    )
  }

  private async buildAndLaunch(
    tools: SwiftTools,
    plan: SwiftTestPlan,
    versions: SwiftTestTargetFacts['toolchain'],
  ): Promise<void> {
    const { signal } = this.runAbort
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-swift-')),
    )
    this.privateFolder = folder
    const recorded = await this.record(tools, plan, folder)
    const built = await buildSwiftTestProgram(
      {
        plan,
        compile: recorded.compile,
        environment: recorded.compileEnvironment,
        folder,
        signal,
      },
      { spawner: this.trees.spawner, clock: this.deps.buildClock },
    )
    signal.throwIfAborted()
    this.launchedAtMs = this.deps.runClock.now()
    this.tellHistory((history) =>
      history.target(this.elapsedSinceLaunchMs(), {
        toolchain: versions,
        sourceFileCount: recorded.compile.sources.length,
      }),
    )
    this.runningLimit.start()
    await this.deps.debugger.launch(
      this.buildLaunchInput({
        workspace: plan.workspace,
        cwd: recorded.launch.cwd,
        environment: { ...recorded.launch.environment, ...QUIET_SYSTEM_LOG },
        lldbDapExecutable: tools.lldbDap,
        executable: built.executable,
        executableIdentity: built.executableIdentity,
        args: recorded.launch.args,
        stops: plan.stops,
        initCommands: [],
        language: {
          testEntry: { ...plan.test, citedPath: plan.test.declaredPath },
          onTestEntered: (functionName) => {
            this.testFunction = this.hideRoots(functionName)
            this.listeners.notify()
          },
          onUnattributedHit: (stopIndex) => {
            this.unattributedHits.set(
              stopIndex,
              (this.unattributedHits.get(stopIndex) ?? 0) + 1,
            )
            this.listeners.notify()
          },
          readableValue: readableSwiftValue,
          isUnreadableValue: isLldbErrorValue,
          opensLocalsForReplay: true,
        },
      }),
      signal,
    )
    if (this.state === 'building') this.transition('running')
  }

  stop(): Promise<void> {
    this.runAbort.abort(new Error('The Swift test run was stopped.'))
    return this.runDeduplicatedStop(() => this.performStop())
  }

  private async performStop(): Promise<void> {
    const { runClock } = this.deps
    const deadlineAtMs = runClock.now() + NODE_SERVER_STOP_DEADLINE_MS
    this.enterStoppedState()
    const isPreparationSettled = await settlesBeforeOnClock(
      this.preparation,
      deadlineAtMs,
      runClock,
    )
    await settlesBeforeOnClock(this.failureRelease, deadlineAtMs, runClock)
    const debuggerStop = await this.stopDebuggerAndTerminal(deadlineAtMs)
    const trees = await this.trees.endRemaining(deadlineAtMs, runClock)
    const isFolderGone = await this.removePrivateFolder()
    this.settleStop({
      debuggerStop,
      remaining: [
        ...trees.remaining,
        ...(isPreparationSettled
          ? []
          : [
              'the preparation of the run did not end within the stop deadline',
            ]),
        ...debuggerStop.remainingProcesses,
      ],
      unconfirmable: [
        ...(debuggerStop.unconfirmableProcesses ?? []),
        ...trees.unconfirmable,
        ...(isFolderGone ? [] : [PRIVATE_FOLDER_LEFT]),
      ],
    })
  }

  /** Removes the recorder, the program and its debug information; the folder is Codebook's own, made for this run. */
  private async removePrivateFolder(): Promise<boolean> {
    const folder = this.privateFolder
    if (folder === undefined) return true
    return rm(folder, { recursive: true, force: true }).then(
      () => {
        this.privateFolder = undefined
        return true
      },
      () => false,
    )
  }

  protected handleRawOutput(text: string, channel: 'stdout' | 'stderr'): void {
    if (this.isTerminal() || !text) return
    this.showOutput(this.redactors[channel].write(text), channel)
  }

  protected handleEnded(exitCode: number | null): void {
    if (!this.beginNaturalEnd()) return
    const result: SwiftTestResult = {
      testReached: this.testFunction !== undefined,
      ...(this.testFunction ? { testFunction: this.testFunction } : {}),
      exitCode,
      testLines: this.testLines.lines(),
      ...this.unattributedHitFields(),
    }
    this.result = result
    this.tellHistory((history) =>
      history.end(this.elapsedSinceLaunchMs(), {
        kind: 'exited',
        result,
        ...this.endStops(),
      }),
    )
    this.transition('ended')
  }
}
