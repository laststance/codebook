import type { ApiRequestFact } from './configuredStudySchemas'
import type { StopIndex } from './domainTypes'
import type { LldbRunCapture } from './lldbRunTypes'
import type { PauseIdentity } from './runtimeSupport/pauseGate'
import type { CheckedRustStop } from './utils/planRustTestExecution'
import type { PhpInstallation } from './utils/readPhpInstallation'

/** What a run learned about a Laravel project before the learner is asked; nothing of the project has run. */
export type LaravelPlan = {
  workspace: string
  /** The real folder that holds `artisan`. */
  packageRoot: string
  packageRootRelative: string
  laravelVersion: string
  /** `<packageRoot>/server.php`, or the framework's own. */
  serverScript: string
  /** With a debugger when the run has a PHP stop, else PHP alone: a run with page stops needs no Xdebug. */
  php: PhpInstallation | PlainPhp
  /** The PHP stops, each on a line PHP says holds code; empty for a run with page stops only. `index` is the stop's place among all declared stops of the run, the page's among them ({@link declaredPhpStopsOf}), and every `stopIndex` below is that place. */
  stops: CheckedRustStop[]
  /** Where the scripts of the page come from. */
  scripts: LaravelScripts
  /** Other folders than Laravel's own that the settings files name for compiled views ({@link compiledViewFolders}). */
  compiledViews: readonly string[]
  /** What `public/hot` held before the run; `absent` too where the application takes no scripts by that file. */
  hotFile: HotFileState
  /** Sentences for the run's start notes. */
  notes: string[]
}

/**
 * Where the scripts of a page come from, and which stops lie in a file that PHP serves.
 *
 * Why it exists: Vite is a part of the run only where the application uses it. Decided once, by {@link chooseLaravelScripts}; the question to the learner, the servers, the seal of a stop and the texts follow it.
 */
export type LaravelScripts = {
  /**
   * - `dev-server`: the project's own Vite, which the run starts beside PHP
   * - `public`: files below `public/`, which PHP serves as it serves the page
   */
  from: 'dev-server' | 'public'
  /** The stops of the page that lie below `public/` themselves, relative to the application's folder: PHP serves them beside a Vite too. */
  publicStopFiles: readonly string[]
}

/** A PHP that serves without a debugger. */
type PlainPhp = { php: string; version: string }

/**
 * What stands in `public/hot`, the file by which Laravel finds the Vite dev server.
 * - `absent`: no such file
 * - `left`: its address does not answer; a server that was killed left it
 * - `in-use`: something accepts at its address, so a second Vite would take the file away from it
 */
export type HotFileState =
  | { kind: 'absent' }
  | { kind: 'left'; text: string }
  | { kind: 'in-use'; address: string }

/**
 * Why a hit of a declared stop did not pause.
 * - `before-operation`: the request was sent before the stop's operation, by the page or by Codebook itself, which asks for the entry page once
 * - `after-retired`: the stop was shown already, or was given up
 * - `unknown-request`: the page's browser told no request of this stamp, so nobody knows which operation it follows
 */
export type PhpPassReason =
  'before-operation' | 'after-retired' | 'unknown-request'

/** Whether PHP stands at a hit of a declared stop, and for which request, or runs on. */
export type PhpHitVerdict =
  | { action: 'pause'; request: ApiRequestFact }
  | { action: 'pass'; reason: PhpPassReason }

/** A stop's hits that ran on, by reason; for the sentence about a stop that was not reached. */
export type PhpPassedHits = Partial<Record<PhpPassReason, number>>

/** What the page's run answers to PHP's debugger. */
export interface PhpRequestJudge {
  /** Whether a stamp is one that this run gave to a request of its page. */
  isOfPage(stamp: string): boolean
  /**
   * Whose a hit is; asked while that request stands.
   * The verdict claims nothing: the debugger retires the stop in the same step in which it takes the answer, so two workers at one line give one pause.
   */
  judgeHit(hit: { stopIndex: StopIndex; stamp: string }): Promise<PhpHitVerdict>
  /** A hit that was judged to pause gives no pause after all: its request ended before the debugger could take the stop, which waits on for the next one. */
  onHitDropped(hit: { stopIndex: StopIndex; stamp: string }): void
}

/** One pause of a declared PHP stop, read and hidden. */
export type PhpRequestPause = {
  identity: PauseIdentity
  stopIndex: StopIndex
  /** The mark of the request that stands, as {@link PhpRequestJudge.judgeHit} got it: two workers can reach one stop, and only this says whose pause it is. */
  stamp: string
  request: ApiRequestFact
  capture: LldbRunCapture
}

/** The request whose PHP stands at the shown pause: the mark by which the page's run knows it, and what the learner reads of it. */
export type PausedPhpRequest = Pick<PhpRequestPause, 'stamp'> & {
  fact: ApiRequestFact
}

/** How PHP's web server ended when nobody had asked it to. */
export type LaravelServerEnd = { exitCode: number | null; outputTail: string }

/** What the entry page answered, to Codebook's own request, which has no session, or to the run's browser; a redirect's target is told by whose it is and its path alone. */
export type LaravelEntryAnswer = {
  status: number
  /** Where a redirect leads. `isOverHttps`: to the application's own address over https, which PHP's web server does not speak, so it is no page of it. */
  location?: { isOwn: boolean; path: string; isOverHttps?: true }
  /** The exception Laravel names for a status of 500 and above, hidden: `RuntimeException: No such table.`; absent when it names none. */
  exception?: string
}

/** Laravel's web server as the page's run sees it, with or without a debugger. */
export interface LaravelServer {
  /** The page's origin, `http://localhost:<port>`; Vite's modules have another one. */
  readonly origin: string
  /** Starts PHP and resolves when it accepts and the record of its process stands. */
  start(signal: AbortSignal): Promise<void>
  /** Asks the entry page once, whatever it answers; under the debugger it also proves that Xdebug reaches Codebook. What the status means is the caller's to judge ({@link laravelEntryRefusal}): only it knows whether the learner has a session. */
  answerOf(entryPath: string, signal: AbortSignal): Promise<LaravelEntryAnswer>
  continuePause(pause: PauseIdentity): Promise<void>
  /** Whether PHP stands at a line and it is not decided yet whether that is a pause. */
  readonly isJudgingBreak: boolean
  /** From now on a stop's hits run on. */
  retire(stopIndex: StopIndex): void
  passedHits(stopIndex: StopIndex): PhpPassedHits
  /** The last lines of PHP's output, hidden. */
  outputTail(): string
  /** Settles once, when PHP ended without being asked. */
  whenEnded(): Promise<LaravelServerEnd>
  /**
   * Ends PHP before anything it holds can go on.
   * @returns `left`: the process group whose end was not confirmed; the debugger's connections, the record and the folder stay with it.
   */
  stop(): Promise<{ left?: number }>
}

/** Whom a server under the debugger tells. */
export type LaravelServerEvents = PhpRequestJudge & {
  onPause(pause: PhpRequestPause): void
  /** What a request brought as a secret, or what its session keeps. PHP's side hides it already; the run can have recorded it before. */
  onSecrets(secrets: readonly string[]): void
  onOutput(text: string): void
  /** The learner stepped or resumed by the editor; the run ends as every page run does. */
  onForeignMove(): void
}
