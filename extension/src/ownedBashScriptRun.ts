import { BashDebugServer, type BashDebugTarget } from './bashDebugServer'
import type { BashScriptConfiguration } from './bashScriptConfigSchemas'
import type {
  BashDeclinedStop,
  BashScriptHistorySink,
  BashScriptRunAsker,
  BashScriptRuntime,
  BashScriptState,
  BashScriptView,
} from './bashScriptRuntimeTypes'
import {
  BASH_DEBUG_TYPE,
  BASH_SCRIPT_RUN_TIMEOUT_MS,
  REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
} from './constants'
import { StudyError } from './errors'
import type { OwnDebugger } from './lldbDebugAdapter'
import type { LldbRunEndStops } from './lldbRunTypes'
import { OwnedDebuggedRunBase } from './ownedDebuggedRunBase'
import type { SharedLldbRunInput } from './ownedLldbRunBase'
import { buildNodeServerEnvironment } from './utils/buildNodeServerEnvironment'
import {
  createCliArgKnownValueMask,
  createCliArgSanitizer,
} from './utils/maskRustBinArgValues'
import {
  type BashScriptPlan,
  planBashScriptExecution,
} from './utils/planBashScriptExecution'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import { readBashStop } from './utils/readBashStop'
import { redactSecretText } from './utils/redactSecretText'
import { computeRustEndStops } from './utils/rustRunShared'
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

/** The declared stops at the end of a script, with those that could not be shown for certain. */
type BashScriptEndStops = LldbRunEndStops & {
  stopsDeclined?: BashDeclinedStop[]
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
  extends OwnedDebuggedRunBase<
    BashScriptState,
    BashScriptHistorySink,
    BashScriptEndStops
  >
  implements BashScriptRuntime
{
  private readonly environment: NodeJS.ProcessEnv
  private server?: BashDebugServer
  private bashVersion?: string
  private exitTrap?: BashScriptView['exitTrap']
  /** The declared stops of the started script, as they were checked. */
  private checkedStops: readonly CheckedRustStop[] = []

  constructor(private readonly deps: OwnedBashScriptRunDependencies) {
    super(
      deps,
      {
        runProfile: 'bash-script',
        runTimeoutMs: BASH_SCRIPT_RUN_TIMEOUT_MS,
        sanitizeText: (hideRoots) =>
          createCliArgSanitizer(hideRoots, deps.configuration.args),
      },
      'preparing',
    )
    this.environment = buildNodeServerEnvironment(deps.env ?? process.env)
  }

  protected get expectedExitCode(): number {
    return this.deps.configuration.expectedExitCode
  }

  protected hasDebugger(): boolean {
    return this.server !== undefined
  }

  view(): BashScriptView {
    const { script, cwd, args } = this.deps.configuration
    return {
      ...this.commonViewFields(),
      script,
      cwd,
      argCount: args.length,
      ...(this.bashVersion ? { bashVersion: this.bashVersion } : {}),
      ...this.endViewFields(),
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
    const { script, cwd } = this.deps.configuration
    await this.confirmOnce(
      (closed) =>
        this.deps.confirmRun(
          { runId: this.id, script, cwd, argsPreview: plan.argsPreview },
          closed,
        ),
      {
        code: 'BASH_SCRIPT_NOT_CONFIRMED',
        subject: 'Bash script',
        timeoutMs:
          this.deps.confirmTimeoutMs ?? REPOSITORY_PAUSE_HOLD_TIMEOUT_MS,
      },
    )
  }

  private async launch(plan: BashScriptPlan): Promise<void> {
    this.checkedStops = plan.stops
    const environment = Object.fromEntries(
      Object.entries(this.environment).flatMap(([name, value]) =>
        value === undefined ? [] : [[name, value]],
      ),
    )
    await this.launchDebugger({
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
    })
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
        this.deps.configuration.args,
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
      onEnd: (end) => {
        if (end.wasAskedToEnd && end.exitCode !== undefined)
          this.exitTrap = end.wasKilled ? 'unconfirmed' : 'ran'
        this.settleEnd(end)
      },
    }
    return {
      debugType: BASH_DEBUG_TYPE,
      start: () => (this.server = new BashDebugServer(target)),
      refusalOf: (command) =>
        command === 'evaluate' ? NO_EVALUATION : undefined,
    }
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
  protected override endStops(): BashScriptEndStops {
    const stopsDeclined = this.declinedStops()
    return {
      ...computeRustEndStops(this.stops, this.stopsReached),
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
