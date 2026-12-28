import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  NODE_SERVER_STOP_DEADLINE_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
  PROGRAM_RUNNING_TIMEOUT_MS,
} from './constants'
import type { OutputChannel } from './domainTypes'
import { StudyError } from './errors'
import { OwnedLldbRunBase, type SharedLldbRunInput } from './ownedLldbRunBase'
import type {
  SwiftCommandConfiguration,
  SwiftPackageConfiguration,
  SwiftTestConfiguration,
} from './swiftTestConfigSchemas'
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
import { buildSwiftPackageTest } from './utils/buildSwiftPackageTest'
import {
  assertSourcesCompiled,
  buildSwiftTestProgram,
} from './utils/buildSwiftTestProgram'
import { checkProbedSwiftToolchain } from './utils/checkProbedSwiftToolchain'
import { compileSwiftCommandRecorder } from './utils/compileSwiftCommandRecorder'
import { createBuildSpawner } from './utils/createBuildSpawner'
import { createSwiftPackageTestReader } from './utils/createSwiftPackageTestReader'
import { createSwiftTestLineFinder } from './utils/createSwiftTestLineFinder'
import { isLldbErrorValue } from './utils/isLldbErrorValue'
import { OwnedProcessTrees } from './utils/ownedProcessTrees'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import { planSwiftPackageTest } from './utils/planSwiftPackageTest'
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
import { resolveDeclaredSwiftCommand } from './utils/resolveDeclaredSwiftCommand'
import type { ResolveSwiftToolchainDependencies } from './utils/resolveSwiftToolchain'
import { swiftBuildError } from './utils/swiftBuildError'
import { SwiftHitCounter } from './utils/swiftHitCounter'
import { swiftTestIdentityOf } from './utils/swiftTestIdentityOf'
import type { RustLldbLaunchInput } from './vscodeRustLldbDebugger'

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

/** What a checked declaration still needs before its test can start. */
type PlannedSwiftTest = {
  workspace: string
  stops: CheckedRustStop[]
  /** Builds the test; called once the learner confirmed. */
  build(): Promise<BuiltSwiftTest>
}

/** A built test: the program, how it is started, and what tells its stops from another test's. */
type BuiltSwiftTest = Pick<
  RustLldbLaunchInput,
  | 'cwd'
  | 'environment'
  | 'executable'
  | 'executableIdentity'
  | 'args'
  | 'testBundle'
  | 'testEntry'
> & {
  executableIdentity: NonNullable<RustLldbLaunchInput['executableIdentity']>
  sourceFileCount?: number
}

/**
 * One live `swift-test` run: the tools and the declaration are checked, the learner confirms, the test is built, and it runs under `codebook-lldb` with the declared stops.
 * - A package's test is built by SwiftPM and run by the runner that `swift test` starts, alone.
 * - A test of a program that holds its own tests is built after the project's command, read with a recorder in place of `swiftc`: such a command builds without debug information, and its program runs every test, so the declared stops are kept to the declared one.
 *
 * Why it exists: `swift test` and a project's script both start their program themselves, where no debugger can follow it.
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
  /** Reads what the program prints about the declared test. */
  private readonly testLines: {
    read(line: string): void
    lines(): string[]
    /** Whether a package's runner said that the test began. */
    hasStarted?(): boolean
  }
  private privateFolder?: string
  private history?: SwiftTestHistorySink
  private testFunction?: string
  private readonly unattributedHits = new SwiftHitCounter()
  private result?: SwiftTestResult

  constructor(private readonly deps: OwnedSwiftTestRunDependencies) {
    super(
      deps,
      { runProfile: 'swift-test', runTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS },
      'preparing',
    )
    const { adapter, testName } = deps.configuration
    this.testLines =
      adapter === 'swift-package'
        ? createSwiftPackageTestReader(testName)
        : createSwiftTestLineFinder(testName)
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
    return {
      ...this.commonViewFields(),
      ...swiftTestIdentityOf(this.deps.configuration),
      ...(this.testFunction ? { testFunction: this.testFunction } : {}),
      ...this.unattributedHits.fields(),
      ...(this.result ? { result: this.result } : {}),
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
    const { configuration } = this.deps
    const planned =
      configuration.adapter === 'swift-package'
        ? await this.planPackageTest(tools, configuration)
        : await this.planCommandTest(tools, configuration)
    await this.confirm()
    this.history = await this.deps.onConfirmed?.()
    signal.throwIfAborted()
    this.transition('building')
    await this.openOutputTerminal('Test')
    signal.throwIfAborted()
    const built = await planned.build()
    signal.throwIfAborted()
    await this.launch(tools, planned, built, versions)
  }

  /** SwiftPM, the project's command, the compiler and the debugger use one developer directory, whatever the editor's environment names. */
  private buildEnvironment(tools: SwiftTools): Record<string, string> {
    return {
      ...this.adapterEnvironment(),
      DEVELOPER_DIR: tools.developerDirectory,
    }
  }

  /** A package's test: SwiftPM builds the package, and its runner runs the declared test alone, so every stop is this test's. */
  private async planPackageTest(
    tools: SwiftTools,
    configuration: SwiftPackageConfiguration,
  ): Promise<PlannedSwiftTest> {
    const { signal } = this.runAbort
    const plan = await planSwiftPackageTest(
      this.deps.workspace,
      configuration,
      tools.developerDirectory,
      signal,
    )
    return {
      workspace: plan.workspace,
      stops: plan.stops,
      build: async () => {
        const environment = this.buildEnvironment(tools)
        const built = await buildSwiftPackageTest(
          {
            plan,
            tools,
            environment,
            signal,
            onLine: (line) =>
              this.terminalSlot.writeText(`${this.privateRootHider(line)}\n`),
          },
          { spawner: this.trees.spawner, clock: this.deps.buildClock },
        )
        return {
          ...built,
          cwd: plan.packageFolder,
          environment: { ...environment, ...built.environment },
        }
      },
    }
  }

  /** A test of a program that holds its own tests: the project's command is recorded, and its program is compiled again for the debugger. */
  private async planCommandTest(
    tools: SwiftTools,
    configuration: SwiftCommandConfiguration,
  ): Promise<PlannedSwiftTest> {
    const plan = await planSwiftTestExecution(
      this.deps.workspace,
      configuration,
      this.runAbort.signal,
    )
    return {
      workspace: plan.workspace,
      stops: plan.stops,
      build: () => this.buildCommandTest(tools, plan),
    }
  }

  /** Asks the learner once; nothing of the project has run before the answer. */
  private async confirm(): Promise<void> {
    const { signal } = this.runAbort
    signal.throwIfAborted()
    this.transition('confirming')
    const outcome = await awaitRunConfirmation(
      (closed) =>
        this.deps.confirmRun(
          { runId: this.id, ...swiftTestIdentityOf(this.deps.configuration) },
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
    const environment = this.buildEnvironment(tools)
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
        command: await resolveDeclaredSwiftCommand(plan),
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

  private async buildCommandTest(
    tools: SwiftTools,
    plan: SwiftTestPlan,
  ): Promise<BuiltSwiftTest> {
    const folder = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-swift-')),
    )
    this.privateFolder = folder
    const { compile, compileEnvironment, launch } = await this.record(
      tools,
      plan,
      folder,
    )
    const built = await buildSwiftTestProgram(
      {
        plan,
        compile,
        environment: compileEnvironment,
        folder,
        signal: this.runAbort.signal,
      },
      { spawner: this.trees.spawner, clock: this.deps.buildClock },
    )
    return {
      ...built,
      ...launch,
      testEntry: { ...plan.test, citedPath: plan.test.declaredPath },
      sourceFileCount: compile.sources.length,
    }
  }

  private async launch(
    tools: SwiftTools,
    planned: PlannedSwiftTest,
    { sourceFileCount, testBundle, testEntry, ...program }: BuiltSwiftTest,
    versions: SwiftTestTargetFacts['toolchain'],
  ): Promise<void> {
    this.launchedAtMs = this.deps.runClock.now()
    this.tellHistory((history) =>
      history.target(this.elapsedSinceLaunchMs(), {
        toolchain: versions,
        ...(sourceFileCount === undefined ? {} : { sourceFileCount }),
      }),
    )
    this.runningLimit.start()
    await this.deps.debugger.launch(
      this.buildLaunchInput({
        ...program,
        workspace: planned.workspace,
        environment: { ...program.environment, ...QUIET_SYSTEM_LOG },
        lldbDapExecutable: tools.lldbDap,
        stops: planned.stops,
        initCommands: [],
        language: {
          testBundle,
          testEntry,
          onTestEntered: (functionName) => {
            this.testFunction = this.hideRoots(functionName)
            this.listeners.notify()
          },
          onUnattributedHit: (stopIndex) => {
            this.unattributedHits.add(stopIndex)
            this.tellHistory((history) => history.unattributedHit(stopIndex))
            this.listeners.notify()
          },
          readableValue: readableSwiftValue,
          isUnreadableValue: isLldbErrorValue,
          opensLocalsForReplay: true,
        },
      }),
      this.runAbort.signal,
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
    const { debuggerStop, unsettled } =
      await this.endPreparationAndDebugger(deadlineAtMs)
    const trees = await this.trees.endRemaining(deadlineAtMs, runClock)
    const isFolderGone = await this.removePrivateFolder()
    this.settleStop({
      debuggerStop,
      remaining: [
        ...trees.remaining,
        ...unsettled,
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

  protected handleRawOutput(text: string, channel: OutputChannel): void {
    if (this.isTerminal() || !text) return
    this.showOutput(this.redactors[channel].write(text), channel)
  }

  protected handleEnded(exitCode: number | null): void {
    if (!this.beginNaturalEnd()) return
    // A package's runner runs the declared test alone, so a stop that paused was that test's.
    const isReached =
      this.deps.configuration.adapter === 'swift-package'
        ? this.testLines.hasStarted?.() === true || this.stopsReached.length > 0
        : this.testFunction !== undefined
    const result: SwiftTestResult = {
      testReached: isReached,
      ...(this.testFunction ? { testFunction: this.testFunction } : {}),
      exitCode,
      testLines: this.testLines.lines(),
    }
    this.result = result
    this.endWithResult((history, elapsedMs, stops) =>
      history.end(elapsedMs, { kind: 'exited', result, ...stops }),
    )
  }
}
