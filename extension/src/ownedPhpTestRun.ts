import { randomBytes } from 'node:crypto'

import {
  PHP_CONTACT_TIMEOUT_MS,
  PHP_DEBUG_TYPE,
  PROGRAM_RUNNING_TIMEOUT_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
} from './constants'
import type { OperationSideEffects } from './domainTypes'
import { StudyError } from './errors'
import type { OwnDebugger, SpawnedLldbProcess } from './lldbDebugAdapter'
import type { LldbRunEndStops } from './lldbRunTypes'
import { OwnedDebuggedRunBase } from './ownedDebuggedRunBase'
import type { SharedLldbRunInput } from './ownedLldbRunBase'
import type {
  PausedPhp,
  PhpDebugTarget,
  PhpEvaluator,
  PhpRunOutcome,
  PhpStopReader,
  ReadPhpCodeLines,
} from './phpDebugTypes'
import { PhpRunFolder } from './phpRunFolder'
import { PhpRunSecrets } from './phpRunSecrets'
import type {
  PhpPassedStop,
  PhpRunMask,
  PhpTestHistorySink,
  PhpTestRunAsker,
  PhpTestRunInput,
  PhpTestRuntime,
  PhpTestState,
  PhpTestTargetFacts,
  PhpTestView,
} from './phpTestRuntimeTypes'
import { buildPhpEnvironment } from './utils/buildPhpEnvironment'
import { buildPhpunitArguments } from './utils/buildPhpunitArguments'
import { describeBashLeftProgram } from './utils/describeBashLeftProgram'
import { isFileWithHash } from './utils/isFileWithHash'
import {
  type PhpTestPlan,
  planPhpTestExecution,
  readPhpProjectSettings,
  readPhpTestStops,
} from './utils/planPhpTestExecution'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import { removeLeftPhpRuns } from './utils/removeLeftPhpRuns'
import { computeRustEndStops } from './utils/rustRunShared'
import { createRootHider } from './utils/sanitizeCause'
import { secondsText } from './utils/secondsText'
import { verifyPhpForLaunch } from './utils/verifyPhpForLaunch'
import type { LldbStopReading } from './vscodeRustLldbDebugger'

/** The PHP debugger as the run drives it: it stands where `lldb-dap` stands in a compiled language's run. */
export type PhpTestDebugger = SpawnedLldbProcess & {
  /** The pause the editor shows. */
  readonly paused: PausedPhp | undefined
}

/** Reads what a declared stop shows and what its replay keeps. */
type ReadPhpStop = (input: {
  paused: PausedPhp
  stop: Pick<CheckedRustStop, 'citedPath' | 'hash' | 'inspections'>
  sourceText: string
  workspaceRoot: string
  mask: PhpRunMask
  records: boolean
}) => Promise<LldbStopReading>

/** What the debugger and the reader of values bring to a run. */
export type PhpTestRunParts = {
  readCodeLines: ReadPhpCodeLines
  createDebugger: (target: PhpDebugTarget) => PhpTestDebugger
  createReader: (
    evaluator: PhpEvaluator,
    options: { mask: PhpRunMask; chosenTest: string },
  ) => PhpStopReader
  readStop: ReadPhpStop
}

/** What {@link OwnedPhpTestRun} runs with; everything but the declaration has a stand-in in tests. */
type OwnedPhpTestRunDependencies = Omit<SharedLldbRunInput, 'configuration'> &
  PhpTestRunInput &
  PhpTestRunParts & {
    confirmRun: PhpTestRunAsker
    confirmTimeoutMs?: number
    /** Hears one line about what an earlier window left behind. */
    logLine?: (line: string) => void
  }

/** The declared stops at the end of a test, with those that were run over outside of it. */
type PhpTestEndStops = LldbRunEndStops & {
  stopsPassed?: PhpPassedStop[]
  isEndUnseen?: true
}

/** What the Debug Console and hovers are told; the pause stays Codebook's. */
const NO_EVALUATION =
  "Codebook's PHP debugger runs no expression at a pause. The Variables view lists what the program holds."
/** Random bytes by which the run's own PHP processes are known. */
const CONNECTION_TOKEN_BYTES = 16

/**
 * One live `php-test` run: PHP, Xdebug, PHPUnit, the test and its stops are checked, the learner confirms, and PHPUnit runs the one test once under Codebook's PHP debugger, in the editor's native debug session.
 *
 * Why it exists: what PHP code does shows best while a test of the project runs it. Codebook brings the debugger and a private folder of settings; it installs nothing, and changes no `php.ini` and no file of the project.
 * Created by `StudyEnvironment.createPhpTestRun` and owned by `StudyService`.
 *
 * @example
 * ```ts
 * const run = new OwnedPhpTestRun(deps)
 * await run.prepare()
 * await run.stop()
 * ```
 */
export class OwnedPhpTestRun
  extends OwnedDebuggedRunBase<
    PhpTestState,
    PhpTestHistorySink,
    PhpTestEndStops
  >
  implements PhpTestRuntime
{
  private readonly environment: Record<string, string>
  private readonly connectionToken: string
  private readonly secrets: PhpRunSecrets
  private readonly passedCounts = new Map<number, number>()
  private target?: PhpTestTargetFacts
  private folder?: PhpRunFolder
  private phpDebugger?: PhpTestDebugger
  /** From the start of PHP until the debugger told the run's one outcome; a launch that fails before has none. */
  private isPhpRunning = false
  private leftGroup?: number
  private isEndUnseen = false

  constructor(private readonly deps: OwnedPhpTestRunDependencies) {
    const connectionToken = randomBytes(CONNECTION_TOKEN_BYTES).toString('hex')
    // Made before anything is said about the run, so no sentence comes before the mask.
    const secrets = new PhpRunSecrets(
      deps.privateRoots
        ? createRootHider(deps.privateRoots)
        : (text): string => text,
      connectionToken,
    )
    super(
      deps,
      {
        runProfile: 'php-test',
        runTimeoutMs: PROGRAM_RUNNING_TIMEOUT_MS,
        sanitizeText: () => secrets.mask.hide,
      },
      'preparing',
    )
    this.connectionToken = connectionToken
    this.secrets = secrets
    this.environment = buildPhpEnvironment(deps.env ?? process.env)
  }

  protected get expectedExitCode(): number {
    return this.deps.configuration.expectedExitCode
  }

  protected hasDebugger(): boolean {
    return this.phpDebugger !== undefined
  }

  view(): PhpTestView {
    const { testFile, testName, packageRoot } = this.deps.configuration
    return {
      ...this.commonViewFields(),
      testFile,
      testName,
      packageRoot,
      ...(this.target ? { target: this.target } : {}),
      ...this.endViewFields(),
      stopsPassed: this.stopsPassed(),
      ...(this.isEndUnseen ? { isEndUnseen: true } : {}),
    }
  }

  protected async runStages(): Promise<void> {
    try {
      await this.runTest()
    } catch (error) {
      throw this.hidden(error)
    }
  }

  private async runTest(): Promise<void> {
    const { signal } = this.runAbort
    await removeLeftPhpRuns({ log: this.deps.logLine })
    const plan = await planPhpTestExecution({
      workspace: this.deps.workspace,
      configuration: this.deps.configuration,
      environment: this.environment,
      secrets: this.secrets,
      readCodeLines: this.deps.readCodeLines,
      signal,
    })
    this.target = plan.target
    await this.confirm(plan)
    this.history = await this.deps.onConfirmed?.(this.secrets.mask)
    signal.throwIfAborted()
    await this.openOutputTerminal('Test')
    signal.throwIfAborted()
    await this.start(plan)
  }

  /** Asks the learner once; nothing of the project has run before the answer. */
  private async confirm(plan: PhpTestPlan): Promise<void> {
    const { testFile, packageRoot } = this.deps.configuration
    const { installation, test } = plan
    await this.confirmOnce(
      (closed) =>
        this.deps.confirmRun(
          {
            runId: this.id,
            phpVersion: installation.version,
            phpPath: this.secrets.mask.hide(installation.php),
            xdebugVersion: installation.xdebug.version,
            ...(test.testClass === undefined
              ? {}
              : { testClass: test.testClass }),
            testName: test.reportedName,
            testFile,
            packageRoot,
          },
          closed,
        ),
      {
        code: 'PHP_TEST_NOT_CONFIRMED',
        subject: 'PHP test',
        timeoutMs:
          this.deps.confirmTimeoutMs ?? REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      },
    )
  }

  /** Checks PHP, the project's settings and the stops' files once more, makes the run's folder and starts the test. */
  private async start(checked: PhpTestPlan): Promise<void> {
    const { installation, test, cwd } = checked
    const checker = {
      php: installation.php,
      environment: this.environment,
      folder: cwd.realPath,
      signal: this.runAbort.signal,
    }
    await verifyPhpForLaunch(installation, checker)
    const plan = {
      ...checked,
      stops: await readPhpTestStops(
        checked.workspace,
        this.deps.configuration,
        this.runAbort.signal,
      ),
    }
    const phpunit = await readPhpProjectSettings(
      checker,
      { ...plan, configuration: this.deps.configuration },
      this.secrets,
    )
    this.target = {
      ...plan.target,
      phpunitVersion: phpunit.version,
      ...(phpunit.pest ? { pestVersion: phpunit.pest.version } : {}),
      runner: phpunit.runner,
    }
    const folder = await PhpRunFolder.create(installation)
    this.folder = folder
    this.runAbort.signal.throwIfAborted()
    await this.launchDebugger({
      workspace: plan.workspace,
      cwd: cwd.realPath,
      cwdIdentity: cwd.identity,
      environment: this.environment,
      lldbDapExecutable: installation.php,
      // The dialog lies between the check and the start: the gate compares the test's file once more right before it.
      executable: test.file.path,
      executableIdentity: test.file.identity,
      args: buildPhpunitArguments({
        phpunit,
        cacheFolder: folder.cacheFolder,
        ...test,
        testFile: test.relativePath,
      }),
      stops: plan.stops,
      initCommands: [],
      sanitizeEditorOutput: this.secrets.mask.hide,
      language: {
        ownDebugger: this.ownDebugger(plan, folder),
        readStop: (stop) => this.readStop(plan, stop),
      },
    })
  }

  private ownDebugger(plan: PhpTestPlan, folder: PhpRunFolder): OwnDebugger {
    const { testClass, methodName, reportedName } = plan.test
    const { mask } = this.secrets
    const target: PhpDebugTarget = {
      php: plan.installation.php,
      connectionToken: this.connectionToken,
      writeSettings: folder.writeSettings,
      onStarted: (processId) => {
        this.isPhpRunning = true
        // Only the run after a killed editor needs the note, to find the test; this run goes on without it.
        folder.noteStarted(processId).catch(() => undefined)
      },
      shownName:
        testClass === undefined
          ? reportedName
          : `${testClass.split('\\').at(-1)}::${reportedName}`,
      projectRoot: plan.workspace,
      stops: plan.stops.map(({ index, realPath, line }) => ({
        index,
        realPath,
        line,
      })),
      hasChanged: (loaded) =>
        plan.stops.some(
          ({ realPath, hash }) =>
            realPath === loaded && !isFileWithHash(realPath, hash),
        ),
      test: {
        ...(testClass === undefined ? {} : { testClass }),
        testName: methodName,
      },
      createReader: (evaluator) =>
        this.deps.createReader(evaluator, { mask, chosenTest: methodName }),
      mask,
      onContact: () => {
        const { target: facts } = this
        if (facts)
          this.tellHistory((history) =>
            history.target(this.elapsedSinceLaunchMs(), facts),
          )
      },
      onPassed: ({ stopIndex, count }) => {
        this.passedCounts.set(stopIndex, count)
        this.listeners.notify()
      },
      onOutcome: (outcome) => this.settleOutcome(outcome),
    }
    return {
      debugType: PHP_DEBUG_TYPE,
      start: () => (this.phpDebugger = this.deps.createDebugger(target)),
      refusalOf: (command) =>
        command === 'evaluate' ? NO_EVALUATION : undefined,
    }
  }

  /** Turns the debugger's one outcome into the run's one end; what else ends the run at the same time comes too late and is dropped. */
  private settleOutcome(outcome: PhpRunOutcome): void {
    this.isPhpRunning = false
    this.leftGroup = outcome.leftGroup
    if (outcome.kind === 'ended') {
      this.isEndUnseen = outcome.isEndUnseen === true
      this.settleEnd({ ...outcome, wasAskedToEnd: false })
    } else if (outcome.kind === 'stopped')
      this.settleEnd({ ...outcome, wasAskedToEnd: true })
    else this.handleFailure(failureOf(outcome))
    void this.releaseFolder()
  }

  /** The stops run over outside the chosen test, in declared order. */
  private stopsPassed(): PhpPassedStop[] {
    return [...this.passedCounts]
      .map(([stopIndex, count]) => ({ stopIndex, count }))
      .sort((left, right) => left.stopIndex - right.stopIndex)
  }

  protected override endStops(): PhpTestEndStops {
    const stopsPassed = this.stopsPassed()
    return {
      ...computeRustEndStops(this.stops, this.stopsReached),
      ...(stopsPassed.length > 0 ? { stopsPassed } : {}),
      ...(this.isEndUnseen ? { isEndUnseen: true } : {}),
    }
  }

  private async readStop(
    plan: PhpTestPlan,
    stop: CheckedRustStop,
  ): Promise<LldbStopReading> {
    const paused = this.phpDebugger?.paused
    if (!paused) throw new Error('PHP is not paused.')
    return this.deps.readStop({
      paused,
      stop,
      sourceText: this.citedTextOf(stop.citedPath) ?? '',
      // The real folder, as the frames name their files; the editor can have opened it through a link.
      workspaceRoot: plan.workspace,
      mask: this.secrets.mask,
      records: this.currentHistory() !== undefined,
    })
  }

  /** Hides the run's secrets in an error; PHP's own sentences and lines are quoted in some. */
  private hidden(error: unknown): StudyError {
    const { hide } = this.secrets.mask
    if (!(error instanceof StudyError))
      return new StudyError(
        'PHP_TEST_FAILED',
        hide(error instanceof Error ? error.message : String(error)),
        undefined,
        undefined,
        undefined,
        { reason: 'launch-failed' },
      )
    return new StudyError(
      error.code,
      hide(error.message),
      hide(error.causeDetail),
      error.recoveryOverride,
      undefined,
      error.details,
    )
  }

  protected override handleFailure(error: StudyError): void {
    super.handleFailure(this.hidden(error))
  }

  protected override async checkExtraFailureCleanup(): Promise<{
    allTreesGone: boolean
    extraUnconfirmable: string[]
  }> {
    await this.releaseFolder()
    return {
      allTreesGone: true,
      extraUnconfirmable:
        this.leftGroup === undefined
          ? []
          : [describeBashLeftProgram(this.leftGroup, this.words.subject)],
    }
  }

  override async stop(): Promise<void> {
    await super.stop()
    await this.releaseFolder()
  }

  /** Removes the run's folder once nothing of the test can need it: PHP never started, or the debugger told how it ended. What is left otherwise is a later run's to judge. */
  private async releaseFolder(): Promise<void> {
    if (this.leftGroup !== undefined || this.isPhpRunning) return
    await this.folder?.remove()
  }
}

/** Words the outcome of a run that PHP did not come to the end of under its debugger. */
function failureOf(
  outcome: Exclude<PhpRunOutcome, { kind: 'ended' | 'stopped' }>,
): StudyError {
  if (outcome.kind === 'not-started')
    return phpRunFailure(
      `Codebook could not start PHP: ${outcome.reason.replace(/\.$/, '')}. Nothing of the test ran. When PHP was updated or removed since Codebook checked it, start the run again.`,
      { reason: 'launch-failed', sideEffects: 'none' },
    )
  if (outcome.kind === 'no-contact')
    return phpRunFailure(noContactSentence(outcome), {
      reason: 'debugger-not-reached',
      sideEffects: 'unknown',
    })
  return phpRunFailure(
    "The connection to PHP's Xdebug broke while the test ran, so Codebook ended it. What was recorded until then is kept.",
    { reason: 'connection-lost', sideEffects: 'unknown' },
  )
}

function phpRunFailure(
  sentence: string,
  details: Readonly<{ reason: string; sideEffects: OperationSideEffects }>,
): StudyError {
  return new StudyError(
    'PHP_TEST_FAILED',
    sentence,
    undefined,
    undefined,
    undefined,
    details,
  )
}

/** Says that Xdebug never connected; the test may have run without a pause. The debugger gives PHP's first lines, a few of them. */
function noContactSentence({
  firstLines,
  exitCode,
}: Extract<PhpRunOutcome, { kind: 'no-contact' }>): string {
  const quoted = firstLines.trim()
  const what =
    exitCode === undefined
      ? `PHP started, but its Xdebug did not reach Codebook over 127.0.0.1 within ${secondsText(PHP_CONTACT_TIMEOUT_MS)}`
      : `PHP ended with exit code ${exitCode} before its Xdebug reached Codebook over 127.0.0.1`
  return `${what}, so the test was not paused; it may have run. A security tool may block connections inside this machine. ${quoted ? `PHP wrote: ${quoted}` : 'PHP wrote nothing.'}`
}
