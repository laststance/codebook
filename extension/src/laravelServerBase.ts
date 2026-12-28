import {
  LARAVEL_READY_TIMEOUT_MS,
  LARAVEL_SERVER_SETTINGS,
  LARAVEL_START_POLL_MS,
} from './constants'
import type { StopIndex } from './domainTypes'
import { StudyError } from './errors'
import type {
  LaravelEntryAnswer,
  LaravelPlan,
  LaravelServer,
  LaravelServerEnd,
  PhpPassedHits,
} from './laravelRunTypes'
import { LaravelServerOutput } from './laravelServerOutput'
import { PhpRunFolder } from './phpRunFolder'
import type { PhpRunSecrets } from './phpRunSecrets'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import { askLaravelEntryPage } from './utils/askLaravelEntryPage'
import { laravelServerFailure } from './utils/laravelServerFailure'
import type { LaravelViteHandle } from './utils/laravelViteHandle'
import {
  beginReleaseOfOwnedDevelopmentPort,
  claimOwnedDevelopmentPort,
  type OwnedDevelopmentPortClaim,
  releaseOwnedDevelopmentPort,
} from './utils/ownedDevelopmentPorts'
import type { ProcessStartReader } from './utils/readProcessStart'
import { secondsText } from './utils/secondsText'

/** What every server of a Laravel page is made with. */
export type LaravelServerInput = {
  plan: LaravelPlan
  /** Where the page is opened, as the adapter chose it: `http://localhost:<port>`. */
  origin: string
  /** Gives PHP's variables ({@link buildLaravelEnvironment}); asked at the start, since the project's settings file is read for them. */
  readEnvironment(): Promise<Readonly<Record<string, string>>>
  secrets: PhpRunSecrets
  /** The launcher beside PHP, with or without a Vite in it. */
  vite: LaravelViteHandle
  /** Gets what the application writes, hidden, in whole lines. */
  onOutput(text: string): void
  /** How long the application may take until its entry page answered; {@link LARAVEL_READY_TIMEOUT_MS} unless a test names its own. */
  readyTimeoutMs?: number
  /** Reads when PHP was started; the system's own unless a test names its own. */
  readStart?: ProcessStartReader
}

/** How long after a broken request PHP's own end may still be told, which says more than the request. */
const END_AFTER_BROKEN_REQUEST_MS = 2_000

/** A promise with its two answers, for an end that is told from outside. */
function openPromise<Value>() {
  let resolve = (_value: Value): void => undefined
  let reject = (_error: Error): void => undefined
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  // Nobody has to listen: a server that is stopped tells no end.
  promise.catch(() => undefined)
  return { promise, resolve, reject }
}

/**
 * What both web servers of a Laravel page have: the port, PHP's record, its output, the first answer, and one end that leaves nothing behind.
 *
 * Why it exists: a page run with a stop in PHP starts PHP under the debugger, one without a stop and the server of a saved session start it alone. What the learner's machine is left with has to be the same. PHP serves nothing before the run's folder and the launcher know its process, because a server that nobody knows outlives a killed editor.
 * Extended by {@link DebuggedLaravelServer} and {@link PlainLaravelServer}; made by {@link createLaravelServer}.
 *
 * @example
 * await server.start(signal)
 * await server.answerOf('/orders', signal) // => { status: 302, location: { isOwn: true, path: '/login' } }
 * await server.stop() // => {}
 */
export abstract class LaravelServerBase implements LaravelServer {
  readonly origin: string
  protected readonly output: LaravelServerOutput
  /** Whether the run asked for the end; what PHP tells from then on is no news. */
  protected isStopping = false
  private readonly halt = new AbortController()
  private readonly ended = openPromise<LaravelServerEnd>()
  private claim?: OwnedDevelopmentPortClaim
  private folder?: PhpRunFolder
  private starting?: Promise<void>
  private stopping?: Promise<{ left?: number }>
  /** The time by which the entry page has to have answered. */
  private readyUntil = Number.POSITIVE_INFINITY
  /** Whether PHP's end was told; the debugger and the editor's session both tell it. */
  private isOver = false
  /** Set once PHP ended by itself. */
  private ownEnd?: { exitCode: number | null }

  constructor(protected readonly input: LaravelServerInput) {
    this.origin = input.origin
    this.output = new LaravelServerOutput(input.secrets.mask, input.onOutput)
  }

  /**
   * Starts PHP's web server as the leader of its own process group.
   * @param environment - PHP's variables.
   * @param folder - The run's folder, for the settings of a debugger.
   * @param signal - Ends the start.
   * @returns Its process id, once it runs.
   */
  protected abstract startPhp(
    environment: Readonly<Record<string, string>>,
    folder: PhpRunFolder,
    signal: AbortSignal,
  ): Promise<number>
  /** Ends PHP with everything in its group, before anything it holds can go on. @returns The group in which something is left. */
  protected abstract endPhp(): Promise<number | undefined>
  /** The headers of one request for the entry page. */
  protected abstract entryHeaders(): Record<string, string>
  /** Checks what the entry page's answer has to prove beside itself. @throws What failed. */
  protected abstract checkEntryRequest(): void
  abstract continuePause(pause: PauseIdentity): Promise<void>
  abstract readonly isJudgingBreak: boolean
  abstract retire(stopIndex: StopIndex): void
  abstract passedHits(stopIndex: StopIndex): PhpPassedHits

  protected get port(): number {
    return Number(new URL(this.origin).port)
  }

  /** PHP's arguments: the very command `php artisan serve` starts, without the second PHP that command is itself. */
  protected get serverArguments(): string[] {
    return ['-S', `127.0.0.1:${this.port}`, this.input.plan.serverScript]
  }

  start(signal: AbortSignal): Promise<void> {
    this.starting ??= this.begin(AbortSignal.any([signal, this.halt.signal]))
    return this.starting
  }

  async answerOf(
    entryPath: string,
    signal: AbortSignal,
  ): Promise<LaravelEntryAnswer> {
    const limit = AbortSignal.timeout(this.timeLeft())
    try {
      const answer = await askLaravelEntryPage({
        origin: this.origin,
        entryPath,
        headers: () => this.entryHeaders(),
        signal: AbortSignal.any([signal, this.halt.signal, limit]),
        hide: this.input.secrets.mask.hide,
      })
      this.checkEntryRequest()
      return answer
    } catch (error) {
      if (error instanceof StudyError) throw error
      signal.throwIfAborted()
      this.halt.signal.throwIfAborted()
      throw limit.aborted
        ? this.notAnswered(this.tooLongSentence())
        : await this.brokenRequest()
    }
  }

  outputTail(): string {
    return this.output.tail()
  }

  whenEnded(): Promise<LaravelServerEnd> {
    return this.ended.promise
  }

  stop(): Promise<{ left?: number }> {
    const attempt = (this.stopping ??= this.finish())
    const forget = (): void => {
      if (this.stopping === attempt) this.stopping = undefined
    }
    return attempt.then(
      (end) => {
        // What outlived every signal is tried again by the next stop.
        if (end.left !== undefined) forget()
        return end
      },
      (error: unknown) => {
        forget()
        throw error
      },
    )
  }

  /**
   * PHP is over. An end nobody asked for settles {@link LaravelServerBase.whenEnded}.
   * @param end - PHP's own exit code, `null` for a signal; or why the run ended PHP, which the run is told in place of an end.
   * @param leftGroup - The process group while something is left in it.
   */
  protected phpEnded(
    end: { exitCode: number | null } | { failure: StudyError },
    leftGroup?: number,
  ): void {
    if (this.isOver) return
    this.isOver = true
    this.output.end()
    // The number of a group that is gone can be anybody's from now on.
    if (leftGroup === undefined) this.input.vite.releaseGroup()
    if ('failure' in end) this.phpFailed(end.failure)
    else if (!this.isStopping) {
      this.ownEnd = end
      this.ended.resolve({ ...end, outputTail: this.output.tail() })
    }
  }

  /** PHP can no longer be followed: {@link LaravelServerBase.whenEnded} rejects with the reason, unless the run is ending. */
  protected phpFailed(error: StudyError): void {
    if (!this.isStopping) this.ended.reject(error)
  }

  /** The failure of a PHP that ended before it served. */
  protected notStarted(): StudyError {
    return laravelServerFailure(
      'server-not-started',
      `PHP's web server did not start on 127.0.0.1:${this.port}: ${this.output.tail() || 'it wrote nothing'}`,
    )
  }

  private async begin(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    this.claim = claimOwnedDevelopmentPort(this.port)
    const { plan } = this.input
    this.folder = await PhpRunFolder.create(
      'xdebug' in plan.php ? plan.php : undefined,
      {
        settings: LARAVEL_SERVER_SETTINGS,
        port: this.port,
        readStart: this.input.readStart,
      },
    )
    const environment = await this.input.readEnvironment()
    signal.throwIfAborted()
    this.readyUntil =
      performance.now() +
      (this.input.readyTimeoutMs ?? LARAVEL_READY_TIMEOUT_MS)
    await this.writeDown(
      this.folder,
      await this.startPhp(environment, this.folder, signal),
      signal,
    )
    await this.listens(signal)
  }

  /** Tells whoever would have to end PHP after a killed editor which process it is. */
  private async writeDown(
    folder: PhpRunFolder,
    processId: number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const leader = await folder.noteStarted(processId, signal)
      await this.input.vite.keepGroup(leader)
    } catch (error) {
      if (this.ownEnd) throw this.notStarted()
      signal.throwIfAborted()
      const why = error instanceof Error ? error.message : String(error)
      throw laravelServerFailure(
        'server-not-started',
        `PHP's web server was started, and Codebook could not write down which process it is (${this.input.secrets.mask.hide(why)}). A server that nobody knows would outlive a closed editor, so this one is not used. Start the run again.`,
      )
    }
  }

  /** Waits for PHP's own word that it listens; whoever else has the port by now does not say it. */
  private async listens(signal: AbortSignal): Promise<void> {
    await waitUntil(
      () => {
        if (this.ownEnd) throw this.notStarted()
        return this.output.hasServerStarted
      },
      "PHP's web server",
      this.timeLeft(),
      signal,
      LARAVEL_START_POLL_MS,
    ).catch((error: unknown) => {
      throw error instanceof WaitTimeoutError
        ? this.notAnswered(this.tooLongSentence())
        : error
    })
  }

  /** Whole milliseconds, as a timer takes them. */
  private timeLeft(): number {
    const { readyTimeoutMs = LARAVEL_READY_TIMEOUT_MS } = this.input
    const left = this.readyUntil - performance.now()
    return Math.ceil(Math.min(Math.max(left, 0), readyTimeoutMs))
  }

  private tooLongSentence(): string {
    const { readyTimeoutMs = LARAVEL_READY_TIMEOUT_MS } = this.input
    return `Laravel did not answer within ${secondsText(readyTimeoutMs)}.`
  }

  /** A request broke off. When PHP ended at it, that is told; the news of it can come a moment later. */
  private async brokenRequest(): Promise<StudyError> {
    await waitUntil(
      () => this.ownEnd,
      "the end of PHP's web server",
      END_AFTER_BROKEN_REQUEST_MS,
    ).catch(() => undefined)
    if (!this.ownEnd)
      return this.notAnswered(
        'Laravel ended the connection without an answer to the entry page.',
      )
    return laravelServerFailure(
      'server-exited',
      `PHP's web server ended at the first request (exit code ${this.ownEnd.exitCode ?? 'unknown'}): ${this.output.tail() || 'it wrote nothing'}`,
    )
  }

  private notAnswered(what: string): StudyError {
    const quoted = (text: string): string => text.trim() || 'nothing'
    const { plan, secrets, vite } = this.input
    const ofVite =
      plan.scripts.from === 'dev-server'
        ? ` Vite wrote: ${quoted(secrets.mask.hide(vite.outputTail()))}.`
        : ''
    return laravelServerFailure(
      'not-answered',
      `${what} PHP wrote: ${quoted(this.output.tail())}.${ofVite}`,
    )
  }

  /** The one end: PHP first, and what tells of it last. */
  private async finish(): Promise<{ left?: number }> {
    this.isStopping = true
    this.halt.abort(new Error('The web server of the page was stopped.'))
    if (this.claim) beginReleaseOfOwnedDevelopmentPort(this.claim)
    await this.starting?.catch(() => undefined)
    const left = await this.endPhp()
    // The next run finds what is left by the folder, and the launcher ends it with a killed editor.
    if (left !== undefined) return { left }
    this.input.vite.releaseGroup()
    await this.folder?.remove()
    if (this.claim) releaseOwnedDevelopmentPort(this.claim)
    return {}
  }
}
