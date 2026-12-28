import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  NODE_SERVER_STOP_DEADLINE_MS,
  PAGE_REQUEST_STAMP_HEADER,
  PHP_DEBUG_TYPE,
  RUST_TEST_LAUNCH_TIMEOUT_MS,
} from './constants'
import type { RuntimeId, StopIndex } from './domainTypes'
import type { StudyError } from './errors'
import type {
  LaravelServerEvents,
  PausedPhpRequest,
  PhpPassedHits,
} from './laravelRunTypes'
import { LaravelServerBase, type LaravelServerInput } from './laravelServerBase'
import { LivewireClassCopies } from './livewireClassCopies'
import type { PhpTestDebugger, PhpTestRunParts } from './ownedPhpTestRun'
import type { PhpRequestDebugTarget, PhpServerOutcome } from './phpDebugTypes'
import type { PhpRunFolder } from './phpRunFolder'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { hiddenRunError } from './utils/hiddenRunError'
import { laravelServerFailure } from './utils/laravelServerFailure'
import { phpStopTargetOf } from './utils/phpStopTargetOf'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import type { PhpInstallation } from './utils/readPhpInstallation'
import type {
  LldbStopReading,
  RustLldbLaunchInput,
  RustTestDebugger,
} from './vscodeRustLldbDebugger'

/** PHP's debugger for the requests of a page, as this server drives it. */
export type PhpRequestDebugger = PhpTestDebugger & {
  /** The request of the pause the editor shows. */
  readonly pausedRequest: PausedPhpRequest | undefined
  readonly isJudgingBreak: boolean
  retire(stopIndex: StopIndex): void
  passedHits(stopIndex: StopIndex): PhpPassedHits
}

/** What the debugger brings to {@link DebuggedLaravelServer}; each has a stand-in in tests. */
export type PhpRequestDebuggerParts = Pick<
  PhpTestRunParts,
  'createReader' | 'readStop'
> & {
  debugger: RustTestDebugger
  createDebugger(target: PhpRequestDebugTarget): PhpRequestDebugger
}

/** What {@link DebuggedLaravelServer} is made with beside what every server needs. */
type DebuggedLaravelServerInput = LaravelServerInput &
  PhpRequestDebuggerParts & {
    runId: RuntimeId
    installation: PhpInstallation
    events: Omit<LaravelServerEvents, 'onOutput'>
    citedSources: ConfiguredDescriptor['sources']
  }

/** What the Debug Console and hovers are told; the pause stays Codebook's. */
const NO_EVALUATION =
  "Codebook's PHP debugger runs no expression at a pause. The Variables view lists what the program holds."

/** What the editor calls the program of the session. */
const SHOWN_NAME = 'Laravel'

/** The failure of a run whose paused request lost its debugger. */
const connectionLost = (): StudyError =>
  laravelServerFailure(
    'connection-lost',
    "The connection to PHP's Xdebug broke while a request stood at a stop, so Codebook ended the run. What was recorded until then is kept.",
  )

/**
 * Laravel's web server under Codebook's PHP debugger, in a debug session of the editor: what a page run with a stop in PHP starts.
 *
 * Why it exists: the page's run knows its requests and its order of stops, and the debugger knows PHP. This class is the one place between them: it starts the session, turns its pauses into {@link PhpRequestPause}, and tells a move the learner made in the editor from one the run asked for.
 * Made by {@link createLaravelServer} for a plan with a PHP stop.
 *
 * @example
 * const server = new DebuggedLaravelServer(input)
 * await server.start(signal)
 * await server.answerOf('/orders', signal) // proves that Xdebug reaches Codebook, too
 */
export class DebuggedLaravelServer extends LaravelServerBase {
  /** The stamps of the server's own requests for the entry page; they only prove that Xdebug reaches Codebook. */
  private readonly entryStamps = new Set<string>()
  private isEntryFollowed = false
  private php?: PhpRequestDebugger
  private processId?: number
  /** Whether the run itself lets a pause go on. */
  private isContinuing = false

  constructor(protected override readonly input: DebuggedLaravelServerInput) {
    super(input)
  }

  async continuePause(pause: PauseIdentity): Promise<void> {
    this.isContinuing = true
    try {
      await this.input.debugger.continuePause(pause)
    } finally {
      this.isContinuing = false
    }
  }

  get isJudgingBreak(): boolean {
    return this.php?.isJudgingBreak ?? false
  }

  retire(stopIndex: StopIndex): void {
    this.php?.retire(stopIndex)
  }

  passedHits(stopIndex: StopIndex): PhpPassedHits {
    return this.php?.passedHits(stopIndex) ?? {}
  }

  protected async startPhp(
    environment: Readonly<Record<string, string>>,
    folder: PhpRunFolder,
    signal: AbortSignal,
  ): Promise<number> {
    let onStarted = (_processId: number): void => undefined
    const started = new Promise<number>((resolve) => {
      onStarted = (processId): void => {
        this.processId = processId
        resolve(processId)
      }
    })
    const over = this.whenEnded().then(() => {
      throw this.notStarted()
    })
    // A launch that fails first leaves nobody who hears of it.
    over.catch(() => undefined)
    try {
      await this.input.debugger.launch(
        this.launchInput(environment, folder, onStarted),
        signal,
      )
      // The session is let go a moment before PHP runs.
      return await awaitResponse(
        Promise.race([started, over]),
        "PHP's web server",
        signal,
        RUST_TEST_LAUNCH_TIMEOUT_MS,
      )
    } catch (error) {
      signal.throwIfAborted()
      throw this.hidden(error)
    }
  }

  protected async endPhp(): Promise<number | undefined> {
    const { remainingProcesses } = await this.input.debugger.stop(
      NODE_SERVER_STOP_DEADLINE_MS,
    )
    return remainingProcesses.length > 0 ? this.processId : undefined
  }

  protected entryHeaders(): Record<string, string> {
    const stamp = `codebook-request-${randomUUID()}`
    this.entryStamps.add(stamp)
    return { [PAGE_REQUEST_STAMP_HEADER]: stamp }
  }

  protected checkEntryRequest(): void {
    if (this.isEntryFollowed) return
    throw laravelServerFailure(
      'debugger-not-reached',
      'Laravel answered, but its Xdebug did not reach Codebook over 127.0.0.1, so no PHP stop could pause. A security tool may block connections inside this machine.',
    )
  }

  /** The one launch of the session: PHP's web server, in the application's web root. */
  private launchInput(
    environment: Readonly<Record<string, string>>,
    folder: PhpRunFolder,
    onStarted: (processId: number) => void,
  ): RustLldbLaunchInput {
    const { runId, installation, plan, citedSources } = this.input
    const { mask } = this.input.secrets
    return {
      runProfile: 'laravel-dev',
      runId,
      workspace: plan.workspace,
      cwd: join(plan.packageRoot, 'public'),
      environment,
      adapterEnvironment: {},
      lldbDapExecutable: installation.php,
      executable: plan.serverScript,
      args: this.serverArguments,
      stops: plan.stops,
      initCommands: [],
      citedSources,
      hideRoots: mask.hide,
      hidePathRoots: mask.hidePath,
      sanitizeEditorOutput: mask.hide,
      capturesReplay: true,
      ownDebugger: {
        debugType: PHP_DEBUG_TYPE,
        start: () =>
          (this.php = this.input.createDebugger(
            this.debugTarget(folder, onStarted),
          )),
        refusalOf: (command) =>
          command === 'evaluate' ? NO_EVALUATION : undefined,
        keepsStopLines: true,
      },
      readStop: (stop) => this.readStop(stop),
      onOutput: (text, channel): void => this.output.write(channel, text),
      onDeclaredStop: (identity, capture): void => {
        const paused = this.php?.pausedRequest
        // The request is gone although its pause is shown: its connection broke in this moment.
        if (!paused) this.phpFailed(connectionLost())
        else
          this.input.events.onPause({
            identity,
            stopIndex: capture.stopIndex,
            stamp: paused.stamp,
            request: paused.fact,
            capture,
          })
      },
      onLearnerPause: (): void => this.foreignMove(),
      onResumed: (): void => {
        if (!this.isContinuing) this.foreignMove()
      },
      onEnded: (exitCode): void => this.phpEnded({ exitCode }),
      onFailed: (error): void => this.phpFailed(this.hidden(error)),
    }
  }

  private debugTarget(
    folder: PhpRunFolder,
    onStarted: (processId: number) => void,
  ): PhpRequestDebugTarget {
    const { installation, plan, secrets, events } = this.input
    const { mask } = secrets
    return {
      php: installation.php,
      connectionToken: secrets.connectionToken,
      writeSettings: folder.writeSettings,
      onStarted,
      shownName: SHOWN_NAME,
      projectRoot: plan.workspace,
      ...phpStopTargetOf(plan.stops),
      copies: new LivewireClassCopies(plan.packageRoot, plan.compiledViews),
      createReader: (evaluator) => this.input.createReader(evaluator, { mask }),
      mask,
      // The server's own request for the entry page is not among them, so it is let go once the debugger saw it.
      isOfPage: (stamp) => events.isOfPage(stamp),
      judgeHit: (hit) => events.judgeHit(hit),
      onHitDropped: (hit): void => events.onHitDropped(hit),
      onSecrets: (values): void => {
        secrets.add(values)
        events.onSecrets(values)
      },
      onFollowed: (stamp): void => {
        if (this.entryStamps.has(stamp)) this.isEntryFollowed = true
      },
      onOutcome: (outcome, leftGroup): void => this.take(outcome, leftGroup),
    }
  }

  /** Takes the debugger's one word about PHP's end. */
  private take(outcome: PhpServerOutcome, leftGroup?: number): void {
    // Stop in the editor's own toolbar.
    if (outcome.kind === 'stopped') this.foreignMove()
    if (outcome.kind === 'not-started')
      this.output.write('stderr', `${outcome.reason}\n`)
    this.phpEnded(
      outcome.kind === 'connection-lost'
        ? { failure: connectionLost() }
        : { exitCode: outcome.kind === 'ended' ? outcome.exitCode : null },
      leftGroup,
    )
  }

  /** The learner moved PHP by the editor's own means. */
  private foreignMove(): void {
    if (!this.isStopping) this.input.events.onForeignMove()
  }

  private async readStop(stop: CheckedRustStop): Promise<LldbStopReading> {
    const paused = this.php?.paused
    if (!paused) throw new Error('PHP is not paused.')
    const { plan, secrets, citedSources } = this.input
    return this.input.readStop({
      paused,
      stop,
      sourceText:
        citedSources.find(({ path }) => path === stop.citedPath)?.text ?? '',
      workspaceRoot: plan.workspace,
      mask: secrets.mask,
      records: true,
    })
  }

  private hidden(error: unknown): StudyError {
    return hiddenRunError(
      error,
      this.input.secrets.mask.hide,
      'LARAVEL_SERVER_FAILED',
    )
  }
}
