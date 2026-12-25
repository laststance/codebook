import {
  BashDebugServer,
  type BashDebugTarget,
  type BashRunEnd,
} from './bashDebugServer'
import type { BashScriptConfiguration } from './bashScriptConfigSchemas'
import type {
  BashDeclinedStop,
  BashScriptHistorySink,
  BashScriptResult,
  BashScriptRunAsker,
  BashScriptRuntime,
  BashScriptState,
  BashScriptStopper,
  BashScriptView,
} from './bashScriptRuntimeTypes'
import {
  BASH_DEBUG_TYPE,
  BASH_SCRIPT_RUN_TIMEOUT_MS,
  NODE_SERVER_STOP_DEADLINE_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import type { OwnDebugger } from './lldbDebugAdapter'
import type { LldbRunEndStops } from './lldbRunTypes'
import { OwnedLldbRunBase, type SharedLldbRunInput } from './ownedLldbRunBase'
import { awaitRunConfirmation } from './utils/awaitRunConfirmation'
import { buildNodeServerEnvironment } from './utils/buildNodeServerEnvironment'
import { describeBashLeftProgram } from './utils/describeBashLeftProgram'
import {
  createCliArgKnownValueMask,
  createRustBinArgSanitizer,
} from './utils/maskRustBinArgValues'
import {
  type BashScriptPlan,
  planBashScriptExecution,
} from './utils/planBashScriptExecution'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import { readBashStop } from './utils/readBashStop'
import { redactSecretText } from './utils/redactSecretText'
import { secretCliArguments } from './utils/secretCliArguments'
import type { LldbStopReading } from './vscodeRustLldbDebugger'

/** What {@link OwnedBashScriptRun} runs with; everything but the declaration has a stand-in in tests. */
export type OwnedBashScriptRunDependencies = Omit<
  SharedLldbRunInput,
  'configuration'
> & {
  configuration: BashScriptConfiguration
  confirmRun: BashScriptRunAsker
  /** Called once the learner confirmed; starts the run's history, so a declined run leaves none. */
  onConfirmed?: () => Promise<BashScriptHistorySink | undefined>
  confirmTimeoutMs?: number
}

/** What the Debug Console and hovers are told; the pause stays Codebook's. */
const NO_EVALUATION =
  "Codebook's Bash debugger runs no command at a pause. The Variables view lists what the script holds."

/**
 * One live `bash-script` run: the script and its stops are checked, the learner confirms, and the script runs once with its own Bash under Codebook's Bash debugger, in the editor's native debug session.
 *
 * Why it exists: a repository's commands are often Bash scripts, and no debugger pauses the Bash that macOS ships. {@link BashDebugServer} stands where `lldb-dap` stands in a compiled language's run, so the life cycle, the pauses and the cleanup are the shared ones.
 * Created by `StudyEnvironment.createBashScriptRun` and owned by `StudyService`.
 *
 * @example
 * ```ts
 * const run = new OwnedBashScriptRun(deps)
 * await run.prepare()
 * await run.stop()
 * ```
 */
export class OwnedBashScriptRun
  extends OwnedLldbRunBase<BashScriptState, BashScriptHistorySink>
  implements BashScriptRuntime
{
  private readonly environment: NodeJS.ProcessEnv
  private server?: BashDebugServer
  private history?: BashScriptHistorySink
  private bashVersion?: string
  private result?: BashScriptResult
  private exitTrap?: BashScriptView['exitTrap']
  private stoppedBy?: BashScriptStopper
  /** The declared stops of the started script, as they were checked. */
  private checkedStops: readonly CheckedRustStop[] = []
  /** From Codebook's stop until the script told its end. */
  private isStopping = false

  constructor(private readonly deps: OwnedBashScriptRunDependencies) {
    super(
      deps,
      {
        runProfile: 'bash-script',
        runTimeoutMs: BASH_SCRIPT_RUN_TIMEOUT_MS,
        sanitizeText: (hideRoots) =>
          createRustBinArgSanitizer(
            hideRoots,
            secretCliArguments(deps.configuration.args),
            deps.workspace,
          ),
      },
      'preparing',
    )
    this.environment = buildNodeServerEnvironment(deps.env ?? process.env)
  }

  protected currentHistory(): BashScriptHistorySink | undefined {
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

  view(): BashScriptView {
    const { script, cwd, args } = this.deps.configuration
    return {
      ...this.commonViewFields(),
      script,
      cwd,
      argCount: args.length,
      ...(this.bashVersion ? { bashVersion: this.bashVersion } : {}),
      ...(this.result ? { result: this.result } : {}),
      ...(this.stoppedBy ? { stoppedBy: this.stoppedBy } : {}),
      ...(this.exitTrap ? { exitTrap: this.exitTrap } : {}),
      stopsDeclined: this.declinedStops(),
    }
  }

  protected async runStages(): Promise<void> {
    const { signal } = this.runAbort
    const plan = await planBashScriptExecution({
      workspace: this.deps.workspace,
      configuration: this.deps.configuration,
      environment: this.environment,
      hideRoots: this.privateRootHider,
      signal,
    })
    await this.confirm(plan)
    this.history = await this.deps.onConfirmed?.()
    signal.throwIfAborted()
    await this.openOutputTerminal('Script')
    signal.throwIfAborted()
    await this.launch(plan)
  }

  /** Asks the learner once; nothing of the script has run before the answer. */
  private async confirm(plan: BashScriptPlan): Promise<void> {
    const { signal } = this.runAbort
    signal.throwIfAborted()
    this.transition('confirming')
    const { script, cwd } = this.deps.configuration
    const outcome = await awaitRunConfirmation(
      (closed) =>
        this.deps.confirmRun(
          { runId: this.id, script, cwd, argsPreview: plan.argsPreview },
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
      'BASH_SCRIPT_NOT_CONFIRMED',
      isLate
        ? 'The learner did not answer the Bash script confirmation dialog in time, so nothing was run.'
        : 'The learner declined running the Bash script, so nothing was run.',
      undefined,
      undefined,
      undefined,
      { reason: isLate ? 'timeout' : 'declined', sideEffects: 'none' },
    )
  }

  private async launch(plan: BashScriptPlan): Promise<void> {
    this.launchedAtMs = this.deps.runClock.now()
    this.runningLimit.start()
    this.checkedStops = plan.stops
    const environment = Object.fromEntries(
      Object.entries(this.environment).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value]],
      ),
    )
    await this.deps.debugger.launch(
      this.buildLaunchInput({
        workspace: plan.workspace,
        cwd: plan.cwd.realPath,
        cwdIdentity: plan.cwd.identity,
        environment,
        lldbDapExecutable: plan.bash,
        // The dialog lies between the check and the start: the gate compares the file behind this name once more right before it.
        executable: plan.script.path,
        executableIdentity: plan.script.identity,
        args: this.deps.configuration.args,
        stops: plan.stops,
        initCommands: [],
        sanitizeEditorOutput: (text) => redactSecretText(this.hideRoots(text)),
        language: {
          ownDebugger: this.ownDebugger(plan),
          readStop: (stop, stack) => this.readStop(plan, stop, stack),
        },
      }),
      this.runAbort.signal,
    )
    // A stop may have been reached before the launch answered.
    if (this.state === 'confirming') this.transition('running')
  }

  private ownDebugger(plan: BashScriptPlan): OwnDebugger {
    const target: BashDebugTarget = {
      bash: plan.bash,
      bashOptions: plan.bashOptions,
      script: plan.script.realPath,
      scriptName: plan.scriptName,
      shownName: this.deps.configuration.script,
      citedFiles: plan.stops.flatMap(({ citedPath, realPath }) => {
        const text = this.citedTextOf(citedPath)
        return text === undefined ? [] : [{ realPath, text }]
      }),
      knownOutput: createCliArgKnownValueMask(
        this.privateRootHider,
        secretCliArguments(this.deps.configuration.args),
        plan.workspace,
        () => undefined,
      )?.knownValues,
      sanitizeValue: (text) => redactSecretText(this.hideRoots(text)),
      onContact: (bashVersion) => {
        this.bashVersion = bashVersion
        this.tellHistory((history) =>
          history.target(this.elapsedSinceLaunchMs(), {
            bashVersion,
            firstLine: plan.firstLine,
          }),
        )
      },
      onNoContact: () => this.handleFailure(noContactError()),
      onEnd: (end) => this.settleScriptEnd(end),
    }
    return {
      debugType: BASH_DEBUG_TYPE,
      start: () => (this.server = new BashDebugServer(target)),
      refusalOf: (command) =>
        command === 'evaluate' ? NO_EVALUATION : undefined,
    }
  }

  private citedTextOf(path: string): string | undefined {
    return this.deps.citedSources.find((source) => source.path === path)?.text
  }

  /**
   * Takes the script's end as its process tells it, before the editor's session ends: whether anything is left, and who asked for the end.
   * Called by {@link BashDebugServer} once per run.
   */
  private settleScriptEnd(end: BashRunEnd): void {
    this.cleanupConfirmed = end.leftGroup === undefined
    if (end.leftGroup !== undefined)
      this.cleanupUnconfirmable = [describeBashLeftProgram(end.leftGroup)]
    const isCodebooksStop = this.isStopping
    this.isStopping = false
    if (!end.wasAskedToEnd) {
      // The script ended by itself while Codebook began to stop it, and the debugger tells nothing more.
      if (isCodebooksStop) this.handleEnded(end.exitCode ?? null)
      return
    }
    if (end.exitCode !== undefined)
      this.exitTrap = end.wasKilled ? 'unconfirmed' : 'ran'
    // Nobody but the learner asks for the end when Codebook did not.
    this.enterStopped(isCodebooksStop ? 'codebook' : 'learner')
  }

  /** Reads `stopped` from now on, and tells the history by whom. */
  private enterStopped(stoppedBy: BashScriptStopper): void {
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

  /** The declared stops that could not be shown for certain so far. Read from the debugger as it stands, because a time limit ends the run before the debugger tells the script's end. */
  private declinedStops(): BashDeclinedStop[] {
    const declined = this.server?.declinedSoFar ?? []
    return this.checkedStops.flatMap(({ index, realPath, line }) => {
      const decline = declined.find(
        (candidate) => candidate.path === realPath && candidate.line === line,
      )
      // A stop that paused once keeps what it showed, whatever ran under its line later.
      return decline && !this.stopsReached.includes(index)
        ? [{ stopIndex: index, doubt: decline.doubt }]
        : []
    })
  }

  /** The declared stops at the end, with those that could not be shown for certain. */
  protected override endStops(): LldbRunEndStops & {
    stopsDeclined?: BashDeclinedStop[]
  } {
    const stopsDeclined = this.declinedStops()
    return {
      ...super.endStops(),
      ...(stopsDeclined.length > 0 ? { stopsDeclined } : {}),
    }
  }

  private async readStop(
    plan: BashScriptPlan,
    stop: CheckedRustStop,
    stack: Pick<Parameters<typeof readBashStop>[0], 'frames' | 'moreFrames'>,
  ): Promise<LldbStopReading> {
    const values = this.server?.paused?.values
    if (!values) throw new Error('The script is not paused.')
    return readBashStop({
      values,
      ...stack,
      stop,
      sourceText: this.citedTextOf(stop.citedPath) ?? '',
      // The real folder, as the frames name their files; the editor can have opened it through a link.
      workspaceRoot: plan.workspace,
      hideRoots: this.hideRoots,
      hidePathRoots: this.privateRootHider,
      records: this.currentHistory() !== undefined,
    })
  }

  stop(): Promise<void> {
    this.runAbort.abort(new Error('The Bash script run was stopped.'))
    this.beginStop()
    return this.runDeduplicatedStop(() => this.performStop())
  }

  /** Before the script was started the run is over at once. Else the script still runs its `EXIT` trap, whose output belongs to the run: {@link settleScriptEnd} ends it. */
  private beginStop(): void {
    if (this.isTerminal()) return
    if (!this.server) {
      this.enterStopped('codebook')
      return
    }
    this.isStopping = true
    this.runningLimit.stop()
    this.pause = undefined
    this.heldPause = undefined
    this.transition('running')
  }

  /** While the run is being stopped, a late pause or failure counts as little as after its end; only the output and the script's end still do. */
  protected override isTerminal(): boolean {
    return this.isStopping || super.isTerminal()
  }

  private async performStop(): Promise<void> {
    const { debuggerStop, unsettled } = await this.endPreparationAndDebugger(
      this.deps.runClock.now() + NODE_SERVER_STOP_DEADLINE_MS,
    )
    // Nobody told the script's end: the debugger did not get to it in time.
    this.isStopping = false
    this.enterStopped('codebook')
    this.settleStop({
      debuggerStop,
      remaining: [...unsettled, ...debuggerStop.remainingProcesses],
      unconfirmable: debuggerStop.unconfirmableProcesses ?? [],
    })
  }

  protected handleRawOutput(text: string, channel: 'stdout' | 'stderr'): void {
    if (super.isTerminal() || !text) return
    this.showOutput(this.redactors[channel].write(text), channel)
  }

  /** The terminal shows a declared secret argument as little as the chat does. */
  protected override showOutput(
    masked: string,
    channel: 'stdout' | 'stderr',
  ): void {
    super.showOutput(this.hideRoots(masked), channel)
  }

  protected handleEnded(exitCode: number | null): void {
    if (!this.beginNaturalEnd()) return
    const result: BashScriptResult = {
      exitCode: exitCode ?? 1,
      expectedExitCode: this.deps.configuration.expectedExitCode,
    }
    this.result = result
    this.endWithResult((history, elapsedMs, stops) =>
      history.end(elapsedMs, { kind: 'exited', result, ...stops }),
    )
  }
}

/** The failure of a Bash that started without reaching Codebook's debugger. */
function noContactError(): StudyError {
  return new StudyError(
    'BASH_SCRIPT_FAILED',
    "Bash could not reach Codebook's debugger over 127.0.0.1, so nothing of the script ran. A security tool may block connections inside this machine, or this Bash was built without /dev/tcp. Allow the connection, or name another Bash in the script's first line, then start the run again.",
    undefined,
    undefined,
    undefined,
    { reason: 'debugger-not-reached', sideEffects: 'none' },
  )
}
