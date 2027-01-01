import { spawn } from 'node:child_process'
import { mkdtemp, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { z } from 'zod'

import type {
  ExtensionPhaseReporter,
  ExtensionSeedCall,
  ExtensionStorageSessionLease,
  ExtensionToolbarButton,
  FlatCdpConnection,
  OwnedExtensionBrowser,
  ResolvedExtensionRun,
  WorkerStart,
} from '../chromeExtensionContracts'
import {
  CHROME_EXTENSION_MIN_VERSION,
  EXTENSION_BRIDGE_PAYLOAD_LIMIT_BYTES,
  EXTENSION_BROWSER_POLL_MS,
  EXTENSION_BROWSER_START_BOUND_MS,
  EXTENSION_CDP_COMMAND_TIMEOUT_MS,
  EXTENSION_HOST_PAGE_CLOSE_BOUND_MS,
  EXTENSION_OPEN_BOUND_MS,
  EXTENSION_POPUP_PRESS_LIMIT,
  EXTENSION_POLL_COMMAND_MIN_TIMEOUT_MS,
  EXTENSION_SEED_BOUND_MS,
  EXTENSION_SEED_REFUSAL_LIMIT_CHARS,
  EXTENSION_STOP_COMMAND_TIMEOUT_MS,
  EXTENSION_STOP_WORKERS_BOUND_MS,
  EXTENSION_WAKE_BOUND_MS,
  EXTENSION_WORKER_IDLE_BOUND_MS,
  EXTENSION_WORKER_IDLE_QUIET_MS,
  EXTENSION_WORKER_INSTALL_BOUND_MS,
  EXTENSION_WORKER_START_RESEND_MS,
  EXTENSION_WORKER_QUIET_MS,
  MANAGED_PROFILE_OWNER_FILE,
  MANAGED_PROFILE_PREFIX,
  MANAGED_PROFILE_REMOVAL_RETRIES,
  MANAGED_PROFILE_REMOVAL_RETRY_DELAY_MS,
} from '../constants'
import type { CdpSessionId } from '../domainTypes'
import { StudyError, type ErrorCode } from '../errors'
import type { StorageOwnerIdentity } from '../utils/readRecordedOwner'
import { redactSecretText } from '../utils/redactSecretText'
import { removeWithoutFollowing } from '../utils/removeWithoutFollowing'
import { retryWhileBusy } from '../utils/retryWhileBusy'
import { shownSurfaceOf } from '../utils/shownSurfaceOf'
import { withoutFragment } from '../utils/withoutFragment'

import type { ViewportSurface } from './browserViewport'
import { CdpBridge } from './cdpBridge'
import {
  connectFlatCdp,
  FlatCdpCommandError,
  isMethodNotFound,
} from './flatCdpConnection'
import {
  actionPopupsSchema,
  replaceActionPopupsInExtension,
  restoreActionPopupsInExtension,
} from './utils/actionPopups'
import { assertSupportedChromeVersion } from './utils/assertSupportedChromeVersion'
import { browserProcessOf } from './utils/browserProcessOf'
import {
  readCdpString,
  readCdpTargets,
  readCdpWorkerVersions,
  type CdpTargetInfo,
} from './utils/cdpFieldReaders'
import { createPhaseReporter } from './utils/createPhaseReporter'
import { describeWorkerInstallTimeout } from './utils/describeWorkerInstallTimeout'
import { maskLaunchDetail } from './utils/maskLaunchDetail'
import { writeOwnedBrowserMarker } from './utils/ownedBrowserMarker'
import { ownedChromeArguments } from './utils/ownedChromeArguments'
import { pageMetricsOf } from './utils/pageMetricsOf'
import { PollBudget } from './utils/pollBudget'
import { readChromeExecutableVersion } from './utils/readChromeExecutableVersion'
import { readDevToolsActivePort } from './utils/readDevToolsActivePort'
import { removeAbandonedProfiles } from './utils/removeAbandonedProfiles'
import { runSeedCalls, type SeedCallsAnswer } from './utils/runSeedCalls'
import {
  REAL_PROCESS_STOPPER,
  stopListedProcesses,
  type ProcessStopper,
} from './utils/stopListedProcesses'
import {
  readToolbarStateInExtension,
  toolbarStateSchema,
} from './utils/toolbarState'
import { writeOwnedProfileMarkers } from './utils/writeOwnedProfileMarkers'
import { WorkerStartRules } from './workerStartRules'

/** The browser process of an owned run as the launch sees it. */
export interface BrowserProcess {
  pid: number | undefined
  /** `true` once the process ended or could not be started. */
  hasExited(): boolean
  /** Calls the listener once when the process ends or could not be started; at once when it already has. */
  onExit(listener: () => void): void
}

/** What the launch acts through; each is the real one unless a test names its own. */
export interface OwnedBrowserDependencies {
  /** Reads what the executable prints for `--version`, without a browser session; an empty string when unreadable. */
  readExecutableVersion(executable: string): Promise<string>
  spawnBrowser(executable: string, args: string[]): BrowserProcess
  connect(url: string, timeoutMs: number): Promise<FlatCdpConnection>
  sleep(ms: number): Promise<void>
  stopper: ProcessStopper
  /** Starts the sweep of abandoned profile folders beside the launch; never rejects. */
  startSweep(root: string, owner: StorageOwnerIdentity): void
  /** The monotonic clock in milliseconds that {@link OwnedExtensionBrowser.startWorker}'s deadline is read on; defaults to `performance.now`. A test names a virtual clock that its `sleep` advances. */
  now?: () => number
  /** Records the spawned browser's pid in the profile's owned marker; defaults to {@link writeOwnedBrowserMarker}. A test injects failures. */
  writeBrowserMarker?: typeof writeOwnedBrowserMarker
}

/** Everything one owned launch needs from the pre-launch checks and the environment. */
export interface OwnedBrowserLaunchOptions {
  /** The resolved Chrome executable ({@link resolveChromeExecutable}). */
  chromeExecutable: string
  run: Pick<
    ResolvedExtensionRun,
    | 'root'
    | 'extensionId'
    | 'surface'
    | 'surfaceUrl'
    | 'tab'
    | 'viewport'
    | 'seed'
    | 'workerPath'
  > & {
    /** True on a `content-script` surface when `service-worker` stops are also declared and require a persistent extension-origin `manifest.json` helper target. */
    needsWorkerHost?: boolean
  }
  /** The values that the learner typed, by their keys in the extension's storage. */
  typedValues?: ReadonlyMap<string, string>
  /** The directory that holds the profile folder ({@link managedProfileRoot}); a test names its own. */
  profileRoot: string
  owner: StorageOwnerIdentity
  /** Set once a stop, the deadline or a debug-session end was accepted: no further step starts. */
  signal?: AbortSignal
  /** Told when `launching`, `installing` and `opening` start, with the monotonic milliseconds since the launch began; a throwing callback is ignored. */
  onPhase?: ExtensionPhaseReporter
}

/**
 * The real process, socket, timer, signals and sweep: what {@link launchOwnedExtensionBrowser} acts through unless a caller names its own.
 * Exported so the real-Chrome tests launch the browser learners get and override only what they observe (the connection, Chrome's own log).
 * @example
 * await launchOwnedExtensionBrowser(options, { ...REAL_OWNED_BROWSER_DEPENDENCIES, connect: observedConnect })
 */
export const REAL_OWNED_BROWSER_DEPENDENCIES: OwnedBrowserDependencies = {
  readExecutableVersion: readChromeExecutableVersion,
  spawnBrowser: (executable, args) => {
    // On POSIX the browser leads its own process group, so one signal ends its helpers too; Windows ends the tree with `taskkill /T`.
    const child = spawn(executable, args, {
      stdio: 'ignore',
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    return browserProcessOf(child)
  },
  connect: connectFlatCdp,
  sleep: (ms) => delay(ms),
  stopper: REAL_PROCESS_STOPPER,
  startSweep: (root, owner) => {
    void removeAbandonedProfiles(root, owner).catch(() => undefined)
  },
}

/**
 * Lists the command-line switches of the owned browser: a random debugging port, headless, no first-run pages, the owned profile and a blank page.
 * Never `--enable-unsafe-extension-debugging`, `--load-extension` or `--disable-extensions-except`.
 * @param profile - The owned profile folder.
 * @returns The arguments after the executable.
 * @example
 * browserArguments('/tmp/codebook-browser-a1b2c3') // => ['--remote-debugging-port=0', '--headless=new', …, 'about:blank']
 */
function browserArguments(profile: string): string[] {
  return ownedChromeArguments({
    profile,
    debugging: 'port',
    headless: true,
    startUrl: 'about:blank',
  })
}

/** Shortens a path to its last two segments, so a message never carries the private part of an extension root. */
function rootWithoutPrivatePart(root: string): string {
  return `…/${basename(dirname(root))}/${basename(root)}`
}

/** Fails with the stop sentence when the signal says a stop was accepted; called before each step. */
function assertNotStopped(signal: AbortSignal | undefined): void {
  if (signal?.aborted)
    throw new StudyError(
      'RUNTIME_FAILED',
      'The start was stopped before the extension browser was ready.',
    )
}

/**
 * Makes the owned profile folder with its markers.
 * @param options - The launch options.
 * @returns The folder's real path.
 * @throws {@link StudyError} `RUNTIME_FAILED` when anything could not be written; the folder is removed first.
 */
async function prepareProfile(
  options: OwnedBrowserLaunchOptions,
): Promise<string> {
  let made: string | undefined
  try {
    made = await mkdtemp(join(options.profileRoot, MANAGED_PROFILE_PREFIX))
    const profile = await realpath(made)
    made = profile
    await writeOwnedProfileMarkers(
      profile,
      options.owner,
      options.chromeExecutable,
    )
    return profile
  } catch (error) {
    if (made !== undefined)
      await removeWithoutFollowing(made, {
        lastEntry: MANAGED_PROFILE_OWNER_FILE,
      }).catch(() => undefined)
    // The sentence is fixed; the system's detail (private paths) stays masked in the cause.
    throw new StudyError(
      'RUNTIME_FAILED',
      "The run's test profile could not be prepared.",
      await maskLaunchDetail(String(error), {
        runRoot: options.run.root,
        storage: [options.profileRoot, ...(made === undefined ? [] : [made])],
      }),
    )
  }
}

/** Waits for the spawned browser's `DevToolsActivePort` and gives its WebSocket address. */
async function waitForEndpoint(
  profile: string,
  browser: BrowserProcess,
  dependencies: OwnedBrowserDependencies,
  signal: AbortSignal | undefined,
): Promise<string> {
  const file = join(profile, 'DevToolsActivePort')
  const budget = new PollBudget(EXTENSION_BROWSER_START_BOUND_MS)
  // Poll until the file is complete, the browser ended or the bound passed; the last look comes after the last pause.
  for (;;) {
    assertNotStopped(signal)
    if (browser.hasExited())
      throw new StudyError(
        'RUNTIME_FAILED',
        'Chrome ended before it was ready.',
      )
    const endpoint = readDevToolsActivePort(
      await budget.measure(() => readFile(file, 'utf8').catch(() => '')),
    )
    if (endpoint) return `ws://127.0.0.1:${endpoint.port}${endpoint.path}`
    if (budget.isSpent()) break
    await budget.pause(dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
  throw new StudyError('RUNTIME_FAILED', 'Chrome did not become ready in time.')
}

/** Sends an `Extensions.*` or `ServiceWorker.*` command; a missing method becomes `CHROME_COMMAND_UNAVAILABLE`. */
async function extensionCommand(
  cdp: FlatCdpConnection,
  chromeVersion: string,
  method: string,
  params: Record<string, unknown>,
  sessionId?: CdpSessionId,
  timeoutMs?: number,
): Promise<Record<string, unknown>> {
  try {
    return await cdp.request(method, params, sessionId, timeoutMs)
  } catch (error) {
    if (isMethodNotFound(error))
      throw new StudyError(
        'CHROME_COMMAND_UNAVAILABLE',
        `This Chrome (${chromeVersion}) does not offer the extension commands Codebook uses; set codebook.chromeExecutable to Google Chrome or Chrome for Testing ${CHROME_EXTENSION_MIN_VERSION} or later.`,
      )
    throw error
  }
}

/**
 * Sends one command inside a poll loop: its time counts against the budget and its own timeout never exceeds what is left of it, nor falls below {@link EXTENSION_POLL_COMMAND_MIN_TIMEOUT_MS}.
 * @param cdp - The connection.
 * @param budget - The loop's budget.
 * @param method - The command.
 * @param params - Its parameters.
 * @param sessionId - The target session, when the command goes to one.
 * @returns The command's answer.
 */
function requestWithin(
  cdp: FlatCdpConnection,
  budget: PollBudget,
  method: string,
  params: Record<string, unknown>,
  sessionId?: CdpSessionId,
): Promise<Record<string, unknown>> {
  return budget.measure(() =>
    cdp.request(
      method,
      params,
      sessionId,
      // The last look comes after the last pause, when the budget is spent: it still gets time to be answered, so the loop's own verdict (POPUP_NOT_OPENED, the still-listed worker) is what fails the launch.
      Math.max(
        EXTENSION_POLL_COMMAND_MIN_TIMEOUT_MS,
        Math.min(EXTENSION_CDP_COMMAND_TIMEOUT_MS, budget.remainingMs()),
      ),
    ),
  )
}

/** The service-worker targets of one extension. */
async function workerTargets(
  cdp: FlatCdpConnection,
  extensionId: string,
  budget?: PollBudget,
): Promise<CdpTargetInfo[]> {
  const targets = readCdpTargets(
    budget
      ? await requestWithin(cdp, budget, 'Target.getTargets', {})
      : await cdp.request('Target.getTargets', {}),
  )
  return targets.filter(
    (target) =>
      target.type === 'service_worker' &&
      target.url.startsWith(`chrome-extension://${extensionId}/`),
  )
}

/**
 * Settles with `pending` unless `signal` aborts first, in which case it rejects with the signal's reason at once.
 * Why: {@link startWorkerUntil} checks its signal only between commands, so a command or pause that never answers would hold a Stop until the wake bound. Called by {@link startWorkerUntil} around each command and pause; the abandoned promise's later outcome is ignored.
 * @param pending - The command or pause to wait for.
 * @param signal - The run's abort signal; without one `pending` is returned as is.
 * @returns The value of `pending`.
 * @throws The signal's reason when it aborts before `pending` settles.
 * @example
 * await rejectOnAbort(sleep(500), controller.signal)
 */
function rejectOnAbort<Value>(
  pending: Promise<Value>,
  signal: AbortSignal | undefined,
): Promise<Value> {
  if (signal === undefined) return pending
  return new Promise<Value>((resolve, reject) => {
    // Already stopped: reject now; the abandoned `pending` is swallowed below.
    if (signal.aborted) {
      pending.catch(() => undefined)
      reject(signal.reason)
      return
    }
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(resolve, reject).finally(() => {
      signal.removeEventListener('abort', onAbort)
    })
  })
}

/**
 * Starts the extension's worker and waits for its target, sending the start again every {@link EXTENSION_WORKER_START_RESEND_MS} (the body of {@link OwnedExtensionBrowser.startWorker}).
 * Why: `ServiceWorker.startWorker` answers success at once and discards whether the worker started; it silently does nothing when the registration has no active version yet, so one send and a wait can wait for ever. A start of a running worker changes nothing, so the re-send is safe.
 * Called through {@link OwnedExtensionBrowser.startWorker} by the debugger's wake of the worker, once per wake. Every request and pause is bounded by the time left, so the call ends at `deadlineAt` (plus one scheduling tick); a request that times out is counted as no answer, not as a failure.
 * @param session - The launch session of the browser.
 * @param deadlineAt - The clock reading at which the wait ends.
 * @param signal - Ends the wait with its reason when aborted.
 * @returns Whether the worker target was listed and how many starts were sent; `{ listed: false, sends: 0 }` at once for an extension without a declared worker.
 * @throws {@link StudyError} `BROWSER_LOST` when the connection ended; `CHROME_COMMAND_UNAVAILABLE` when Chrome lacks the command; the signal's reason when aborted.
 * @example
 * await startWorkerUntil(session, performance.now() + 5_000) // => { listed: true, sends: 2 }
 */
async function startWorkerUntil(
  session: Session,
  deadlineAt: number,
  signal: AbortSignal | undefined,
): Promise<WorkerStart> {
  // A popup-only extension has no worker: nothing to start, and the command would fail.
  if (!session.hasWorker) return { listed: false, sends: 0 }
  const now = session.dependencies.now ?? (() => performance.now())
  let sends = 0
  let nextSendAt = now()
  // One command bounded by the time left; a timeout is no answer, a lost connection is the run's loss.
  const within = async (
    method: string,
    params: Record<string, unknown>,
    sessionId?: CdpSessionId,
  ): Promise<Record<string, unknown> | undefined> => {
    try {
      // A Stop ends a command that never answers at once, not at the wake bound.
      return await rejectOnAbort(
        extensionCommand(
          session.cdp,
          session.chromeVersion,
          method,
          params,
          sessionId,
          Math.max(1, deadlineAt - now()),
        ),
        signal,
      )
    } catch (error) {
      if (isConnectionLost(error))
        throw new StudyError(
          'BROWSER_LOST',
          'Chrome was lost while the extension worker was starting.',
        )
      if (error instanceof FlatCdpCommandError && error.detail === 'timed out')
        return undefined
      throw error
    }
  }
  // One bounded look at the targets (the time left, floored at 1 ms by `within`); true when the extension's worker is listed.
  const workerListed = async (): Promise<boolean> => {
    const answer = await within('Target.getTargets', {})
    return (
      answer !== undefined &&
      readCdpTargets(answer).some(
        (target) =>
          target.type === 'service_worker' &&
          target.url.startsWith(`chrome-extension://${session.extensionId}/`),
      )
    )
  }
  // Send (when due), look at the targets, pause; the last pause is followed by one more look after the loop.
  while (deadlineAt - now() > 0) {
    signal?.throwIfAborted()
    if (now() >= nextSendAt) {
      nextSendAt = now() + EXTENSION_WORKER_START_RESEND_MS
      sends += 1
      await within(
        'ServiceWorker.startWorker',
        { scopeURL: `chrome-extension://${session.extensionId}/` },
        session.controlSessionId,
      )
    }
    signal?.throwIfAborted()
    // A send that used the time left leaves no time for a look, not even the final one.
    if (deadlineAt - now() <= 0) return { listed: false, sends }
    if (await workerListed()) return { listed: true, sends }
    // Pause no longer than the next send or the deadline.
    const pauseMs = Math.min(
      EXTENSION_BROWSER_POLL_MS,
      Math.max(0, nextSendAt - now()),
      Math.max(0, deadlineAt - now()),
    )
    if (pauseMs > 0)
      await rejectOnAbort(session.dependencies.sleep(pauseMs), signal)
  }
  // The last pause (or an unanswered look) may end at the deadline without a look after it; one bounded final look decides `listed`.
  signal?.throwIfAborted()
  return { listed: await workerListed(), sends }
}

/** Everything the steps after the connection share. */
type Session = {
  cdp: FlatCdpConnection
  chromeVersion: string
  extensionId: string
  /** Codebook's own blank tab, which carries the control session. */
  controlTargetId: string
  controlSessionId: CdpSessionId
  /** Whether the extension declares a service worker (`background.service_worker`); a popup-only extension has none to start or wait for. */
  hasWorker: boolean
  /** Counts how many times `stopExtensionWorkers` ran during this launch so the run discloses `stop-all-workers` truthfully. */
  stoppedWorkersCount: number
  dependencies: OwnedBrowserDependencies
  signal: AbortSignal | undefined
}

/** The latest status Chrome reported for each version of the extension's service worker, by version id, and the end of the watch that keeps it current. */
type WorkerVersionWatch = {
  statuses: ReadonlyMap<string, string>
  stopWatching: () => void
}

/**
 * Keeps the latest status Chrome reports for each version of the extension's service worker, from this call on.
 * Why: Chrome tells a version's status only to a listener that is there when it sends the report, and once the ServiceWorker domain is enabled it reports the versions it already knows, before or after its answer to `ServiceWorker.enable`. {@link enableWorkerDomainAndAwaitInstall} therefore attaches the watch before it enables the domain, so those reports are seen in either order and a version that settled before {@link waitForWorkerInstall} began still counts.
 * @param session - The launch's connection and the extension's id; only versions whose script lies under `chrome-extension://<extensionId>/` are kept.
 * @returns The statuses by version id, updated by each report, and the function that removes the listener.
 * @example
 * const watch = watchWorkerVersions(session)
 * // … Chrome reports the version installing, then activated …
 * watch.statuses // => Map { '0' => 'activated' }
 * watch.stopWatching()
 */
function watchWorkerVersions(session: Session): WorkerVersionWatch {
  const statuses = new Map<string, string>()
  const scriptPrefix = `chrome-extension://${session.extensionId}/`
  const stopWatching = session.cdp.on(
    'ServiceWorker.workerVersionUpdated',
    (params) => {
      // Only the extension's own worker counts; a version of another origin is skipped.
      for (const version of readCdpWorkerVersions(params))
        if (version.scriptURL.startsWith(scriptPrefix))
          statuses.set(version.versionId, version.status)
    },
  )
  return { statuses, stopWatching }
}

/**
 * Says whether the install of the extension's service worker has settled: Chrome reported at least one version of it, and every reported version is `activated`, or `redundant` (a worker that cannot install, such as one with a syntax error).
 * Called by {@link waitForWorkerInstall} at each look.
 * @param statuses - The statuses by version id ({@link watchWorkerVersions}).
 * @returns `false` while no version was reported, or while one is still `new`, `installing`, `installed` or `activating`.
 * @example
 * hasWorkerInstallSettled(new Map([['0', 'installing']])) // => false
 * hasWorkerInstallSettled(new Map([['0', 'redundant']])) // => true
 */
function hasWorkerInstallSettled(
  statuses: ReadonlyMap<string, string>,
): boolean {
  return (
    statuses.size > 0 &&
    [...statuses.values()].every(
      (status) => status === 'activated' || status === 'redundant',
    )
  )
}

/** How {@link waitForWorkerInstall} ended: the install settled, the extension declares no worker to wait for, the connection to Chrome ended, or the bound passed before the install settled. */
type WorkerInstallWaitEnd =
  'settled' | 'no-worker' | 'connection-ended' | 'timed-out'

/**
 * Waits until the install of the extension's freshly loaded service worker has settled ({@link hasWorkerInstallSettled}), before the launch's first stop of the worker.
 * Why: Chrome installs the worker a moment after `Extensions.loadUnpacked` answers, and a `ServiceWorker.stopAllWorkers` that lands while the version is `installing` fails the install for good: the version turns `redundant`, Chrome never tries again, and the run has no worker to start. The stop after the wait still comes before the seed.
 * Called by {@link enableWorkerDomainAndAwaitInstall}. An extension without a declared worker does not wait. When `boundMs` passes before the install settled, the wait ends as timed out and the caller ends the launch, since a stop then could land on an install still under way. A connection that ends meanwhile (a crashed Chrome) ends the wait at once, also in the middle of a pause, so the launch's next command fails as `BROWSER_LOST` as fast as it did before the wait existed.
 * @param session - The launch's connection, sleep, abort signal and whether the extension declares a worker.
 * @param statuses - The statuses by version id ({@link watchWorkerVersions}).
 * @param boundMs - The longest wait.
 * @returns
 * - `'settled'`: every reported version is `activated` or `redundant`
 * - `'no-worker'`: the extension declares no worker, so nothing was awaited
 * - `'connection-ended'`: the connection to Chrome ended first
 * - `'timed-out'`: `boundMs` passed while Chrome had reported no version, or one that had not settled
 * @throws {@link StudyError} `RUNTIME_FAILED` when the launch's signal says a stop was accepted.
 * @example
 * await waitForWorkerInstall(session, watch.statuses, EXTENSION_WORKER_INSTALL_BOUND_MS) // => 'settled' once the version is activated or redundant, 'connection-ended' at once when the connection ends, else 'timed-out' after 10 s
 */
async function waitForWorkerInstall(
  session: Session,
  statuses: ReadonlyMap<string, string>,
  boundMs: number,
): Promise<WorkerInstallWaitEnd> {
  // A popup-only extension has no worker to install, and Chrome reports no version of one.
  if (!session.hasWorker) return 'no-worker'
  let stopWatchingClose: () => void = () => undefined
  // Settles when the connection ends, and at once when it has already ended: the connection tells a late listener at once.
  const connectionEnded = new Promise<'connection-ended'>((resolve) => {
    stopWatchingClose = session.cdp.onClose(() => resolve('connection-ended'))
  })
  const budget = new PollBudget(boundMs)
  try {
    // Look at the reported statuses, pause; the last look comes after the last pause.
    for (;;) {
      assertNotStopped(session.signal)
      if (hasWorkerInstallSettled(statuses)) return 'settled'
      // A spent bound is no settled install: a stop now could still land on the install.
      if (budget.isSpent()) return 'timed-out'
      const pauseEnd = await Promise.race([
        budget
          .pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
          .then((): 'paused' => 'paused'),
        connectionEnded,
      ])
      // A crashed Chrome is not waited for: the next command meets the closed connection and fails the launch as BROWSER_LOST.
      if (pauseEnd === 'connection-ended') return 'connection-ended'
    }
  } finally {
    stopWatchingClose()
  }
}

/**
 * Enables the ServiceWorker domain on the control session and waits until the freshly installed extension's worker has settled ({@link waitForWorkerInstall}), so the launch's first stop does not land while Chrome installs the worker; a wait whose bound passes first ends the launch instead of that stop.
 * Called by {@link launchOwnedExtensionBrowser} right after the install. The watch ({@link watchWorkerVersions}) is attached before the domain is enabled: Chrome reports the versions it already knows once it enables the domain, before or after its answer, and a watch attached first sees either order. The watch ends with the wait.
 * @param session - The launch's connection, ids, sleep and abort signal.
 * @throws {@link StudyError} `CHROME_COMMAND_UNAVAILABLE` when Chrome lacks `ServiceWorker.enable`; `RUNTIME_FAILED` when a stop was accepted during the wait, or when the wait's bound passed before the install settled, naming the last status Chrome reported for each version ({@link describeWorkerInstallTimeout}).
 * @example
 * await enableWorkerDomainAndAwaitInstall(session) // resolves once the worker's version is activated or redundant, at once when the connection ends; rejects with RUNTIME_FAILED after 10 s
 */
async function enableWorkerDomainAndAwaitInstall(
  session: Session,
): Promise<void> {
  const watch = watchWorkerVersions(session)
  try {
    await extensionCommand(
      session.cdp,
      session.chromeVersion,
      'ServiceWorker.enable',
      {},
      session.controlSessionId,
    )
    const waitEnd = await waitForWorkerInstall(
      session,
      watch.statuses,
      EXTENSION_WORKER_INSTALL_BOUND_MS,
    )
    // An install that did not settle in time is never stopped: that stop would fail it for good, so the launch ends before any stop or seed.
    if (waitEnd === 'timed-out')
      throw new StudyError(
        'RUNTIME_FAILED',
        describeWorkerInstallTimeout(
          watch.statuses,
          EXTENSION_WORKER_INSTALL_BOUND_MS,
        ),
      )
  } finally {
    watch.stopWatching()
  }
}

/**
 * Stops every service worker of the extension and waits until none has run for a quiet period.
 * A worker that runs when the debugger attaches leaves the surface blocked, so the launch ends with this and the debugger attaches only after it. Chrome starts the worker of a freshly installed extension a moment after `loadUnpacked` answers, so one stop can come before the worker exists: the stop is sent again whenever a worker is listed, and the wait ends only after {@link EXTENSION_WORKER_QUIET_MS} without one.
 * @param session - The launch's connection and ids.
 * @param boundMs - The longest wait.
 * @throws {@link StudyError} `RUNTIME_FAILED` when a worker is still listed after the bound.
 */
async function stopExtensionWorkers(
  session: Session,
  boundMs: number,
): Promise<void> {
  session.stoppedWorkersCount += 1
  const budget = new PollBudget(boundMs)
  // Chrome may leave a stop unanswered while a worker that cannot start is being registered; the target list below decides, so a stop that times out is not an error.
  const stop = () =>
    budget
      .measure(() =>
        extensionCommand(
          session.cdp,
          session.chromeVersion,
          'ServiceWorker.stopAllWorkers',
          {},
          session.controlSessionId,
          Math.max(
            1,
            Math.min(EXTENSION_STOP_COMMAND_TIMEOUT_MS, budget.remainingMs()),
          ),
        ),
      )
      .catch((error: unknown) => {
        const isTimeout =
          error instanceof FlatCdpCommandError && error.detail === 'timed out'
        if (!isTimeout) throw error
        return {}
      })
  assertNotStopped(session.signal)
  await stop()
  let quietMs = 0
  // Poll the target list until the extension has had no worker for the quiet period; the last look comes after the last pause.
  for (;;) {
    assertNotStopped(session.signal)
    const running = await workerTargets(
      session.cdp,
      session.extensionId,
      budget,
    )
    if (running.length === 0) {
      quietMs += EXTENSION_BROWSER_POLL_MS
      if (quietMs >= EXTENSION_WORKER_QUIET_MS) return
    } else {
      // A worker started after the stop: stop it again and restart the quiet period.
      quietMs = 0
      await stop()
    }
    if (budget.isSpent()) break
    await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
  const remaining = await workerTargets(session.cdp, session.extensionId)
  throw new StudyError(
    'RUNTIME_FAILED',
    'The extension’s service worker did not stop in time.',
    `still listed: ${remaining.map(({ url }) => url).join(', ')}`,
  )
}

/** Reads how much of the worker's heap is in use, the one figure that changes with every step its code takes; `undefined` when Chrome gives none. */
async function readWorkerHeap(
  session: Session,
  workerSessionId: CdpSessionId,
  budget: PollBudget,
): Promise<unknown> {
  const answer = await requestWithin(
    session.cdp,
    budget,
    'Runtime.getHeapUsage',
    {},
    workerSessionId,
  )
  return answer.usedSize
}

/**
 * Counts the network requests of one target that were sent and not yet answered.
 * @returns How many are open now, and the function that removes the listeners.
 */
function watchOpenRequests(
  cdp: FlatCdpConnection,
  targetSessionId: CdpSessionId,
): { openCount: () => number; stopWatching: () => void } {
  const open = new Set<unknown>()
  const listen = (method: string, note: (id: unknown) => void): (() => void) =>
    cdp.on(method, (params, sessionId) => {
      if (sessionId === targetSessionId) note(params.requestId)
    })
  const stops = [
    listen('Network.requestWillBeSent', (id) => open.add(id)),
    listen('Network.loadingFinished', (id) => open.delete(id)),
    listen('Network.loadingFailed', (id) => open.delete(id)),
  ]
  return {
    openCount: () => open.size,
    stopWatching: (): void => stops.forEach((stop) => stop()),
  }
}

/** Looks at an attached worker until its heap stood still with no request open for {@link EXTENSION_WORKER_IDLE_QUIET_MS}, or the budget is spent; every change starts the quiet period anew. */
async function watchUntilIdle(
  session: Session,
  workerSessionId: CdpSessionId,
  budget: PollBudget,
): Promise<void> {
  const requests = watchOpenRequests(session.cdp, workerSessionId)
  try {
    await requestWithin(
      session.cdp,
      budget,
      'Network.enable',
      {},
      workerSessionId,
    )
    let heap = await readWorkerHeap(session, workerSessionId, budget)
    let quietMs = 0
    // Pause, then look again.
    while (quietMs < EXTENSION_WORKER_IDLE_QUIET_MS && !budget.isSpent()) {
      assertNotStopped(session.signal)
      await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
      const now = await readWorkerHeap(session, workerSessionId, budget)
      const isQuiet = now === heap && requests.openCount() === 0
      quietMs = isQuiet ? quietMs + EXTENSION_BROWSER_POLL_MS : 0
      heap = now
    }
  } finally {
    requests.stopWatching()
  }
}

/**
 * Waits until the extension's running service worker is idle: its heap has not changed and none of its requests has been open for {@link EXTENSION_WORKER_IDLE_QUIET_MS}, or {@link EXTENSION_WORKER_IDLE_BOUND_MS} has passed.
 * Why: a worker applies the extension's own state in steps of unknown length (its install handler writes defaults, its start sets the action's popup), Chrome tells nobody when they are done, and a stop or a popup in between meets half of it. Chrome runs an install handler once, so defaults cut off there never come.
 * Called by {@link launchOwnedExtensionBrowser} after the install and after the seed, and by {@link openWaitingPopup} before the action. A worker that is not running, or ends meanwhile, is idle. The session is detached at the end, so the debugger meets the worker alone.
 * @param session - The launch's connection, ids, sleep and abort signal.
 * @throws {@link StudyError} `RUNTIME_FAILED` when the launch's signal says a stop was accepted.
 * @example await waitForIdleWorker(session) // resolves about 500 ms after the worker's last step
 */
async function waitForIdleWorker(session: Session): Promise<void> {
  const { cdp } = session
  const budget = new PollBudget(EXTENSION_WORKER_IDLE_BOUND_MS)
  const [worker] = session.hasWorker
    ? await workerTargets(cdp, session.extensionId, budget)
    : []
  if (worker === undefined) return
  let workerSessionId: string | undefined
  try {
    workerSessionId = readCdpString(
      await requestWithin(cdp, budget, 'Target.attachToTarget', {
        targetId: worker.targetId,
        flatten: true,
      }),
      'sessionId',
    )
    await watchUntilIdle(session, workerSessionId, budget)
  } catch (error) {
    if (error instanceof StudyError || isConnectionLost(error)) throw error
    // The worker ended while it was watched: nothing of it runs any more.
  } finally {
    if (workerSessionId !== undefined)
      await cdp
        .request('Target.detachFromTarget', { sessionId: workerSessionId })
        .catch(() => undefined)
  }
}

/** Reads by which name Chrome keeps the object of a `Runtime.evaluate` answer; `undefined` when it holds none. */
function evaluatedObjectId(
  evaluated: Record<string, unknown>,
): string | undefined {
  return z
    .object({ result: z.object({ objectId: z.string() }) })
    .safeParse(evaluated).data?.result.objectId
}

/** Reads the value of a `Runtime.evaluate` answer; `undefined` when it holds none. */
function evaluatedValue(evaluated: Record<string, unknown>): unknown {
  const { result } = evaluated
  return typeof result === 'object' && result !== null && 'value' in result
    ? result.value
    : undefined
}

/** The address of the page at which a surface waits for the debugger: the extension's manifest, a page of its own origin that runs none of its code. @example waitingUrlOf(session) // => 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/manifest.json' */
function waitingUrlOf({ extensionId }: Pick<Session, 'extensionId'>): string {
  return `chrome-extension://${extensionId}/manifest.json`
}

/** Opens a page of the extension's own that runs none of its code ({@link waitingUrlOf}), and attaches to it. */
async function openExtensionHostPage(
  session: Session,
  isInBackground = false,
): Promise<{ targetId: string; sessionId: CdpSessionId }> {
  const created = await session.cdp.request('Target.createTarget', {
    url: waitingUrlOf(session),
    // The tab that a popup is opened over has to stay the active one.
    ...(isInBackground ? { background: true } : {}),
  })
  const targetId = readCdpString(created, 'targetId')
  const attached = await session.cdp.request('Target.attachToTarget', {
    targetId,
    flatten: true,
  })
  return { targetId, sessionId: readCdpString(attached, 'sessionId') }
}

/**
 * Waits until the host page is the extension's own document. Chrome answers `Target.createTarget` while the tab still holds its first empty document, which has none of the extension's `chrome.*` functions.
 * @param failure - The refusal's code and its sentence up to the time, by what the page was opened for.
 * @throws {@link StudyError} with that code when it does not open within the open bound.
 */
async function waitForHostPage(
  session: Session,
  hostSessionId: CdpSessionId,
  failure: { code: ErrorCode; sentence: string },
): Promise<void> {
  const budget = new PollBudget(EXTENSION_OPEN_BOUND_MS)
  // Look at the address, pause; the last look comes after the last pause.
  for (;;) {
    assertNotStopped(session.signal)
    const evaluated = await requestWithin(
      session.cdp,
      budget,
      'Runtime.evaluate',
      { expression: 'location.protocol', returnByValue: true },
      hostSessionId,
    ).catch((error: unknown) => {
      // The document the look ran in was replaced meanwhile: the next look meets the new one.
      if (error instanceof FlatCdpCommandError && !isConnectionLost(error))
        return {}
      throw error
    })
    if (evaluatedValue(evaluated) === 'chrome-extension:') return
    if (budget.isSpent())
      throw new StudyError(
        failure.code,
        `${failure.sentence} within ${EXTENSION_OPEN_BOUND_MS / 1_000} s.`,
      )
    await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
}

/** What the page may answer to {@link runSeedCalls}; an answer of another shape counts as a page that never finished. */
const seedCallsAnswerSchema: z.ZodType<SeedCallsAnswer> = z.union([
  z.object({ done: z.literal(true) }),
  z.object({
    done: z.literal(false),
    index: z.number(),
    reason: z.string().optional(),
  }),
])

/** Words the refusal of a seed: the declared field and the call that failed, or the bound when the calls did not end in time. */
function seedNotApplied(
  calls: readonly ExtensionSeedCall[],
  answer: Extract<SeedCallsAnswer, { done: false }> | undefined,
): StudyError {
  const call = answer === undefined ? undefined : calls[answer.index]
  if (answer === undefined || call === undefined)
    return new StudyError(
      'SEED_NOT_APPLIED',
      `The seed calls did not end within ${EXTENSION_SEED_BOUND_MS / 1_000} s.`,
    )
  const named = `${call.from} (${call.method})`
  if (answer.reason === undefined)
    return new StudyError(
      'SEED_NOT_APPLIED',
      `The seed was not applied: ${named} is not there in the extension's page. The manifest's permissions do not include its API, or this Chrome has no such function.`,
    )
  return new StudyError(
    'SEED_NOT_APPLIED',
    `The seed was not applied: Chrome refused ${named}: ${redactSecretText(answer.reason).slice(0, EXTENSION_SEED_REFUSAL_LIMIT_CHARS)}`,
  )
}

/**
 * Stores the values that the learner typed, as data and never as a part of a script, so that no script text holds them.
 * Called by {@link seedExtension} in the extension's own page, after the seed's calls.
 * @throws {@link StudyError} `SEED_NOT_APPLIED` naming the keys alone; Chrome's own words could quote a value.
 */
async function storeTypedValues(
  { cdp }: Session,
  sessionId: CdpSessionId,
  typedValues: ReadonlyMap<string, string>,
): Promise<void> {
  const refusal = new StudyError(
    'SEED_NOT_APPLIED',
    `The typed values were not stored (seed.secrets: ${[...typedValues.keys()].join(', ')}). The manifest needs the permission storage, and chrome.storage.local has to take them.`,
  )
  const page = evaluatedObjectId(
    await cdp.request(
      'Runtime.evaluate',
      { expression: 'globalThis' },
      sessionId,
    ),
  )
  if (page === undefined) throw refusal
  const stored = await cdp
    .request(
      'Runtime.callFunctionOn',
      {
        objectId: page,
        functionDeclaration:
          'async function (values) { await chrome.storage.local.set(values); return true }',
        arguments: [{ value: Object.fromEntries(typedValues) }],
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId,
      EXTENSION_SEED_BOUND_MS,
    )
    .catch(() => ({}))
  if (evaluatedValue(stored) !== true) throw refusal
}

/**
 * Makes the seed's `chrome.*` calls in the extension's own page, one after another, so the extension finds the declared state when its surface opens.
 * Why: the page has exactly the APIs the manifest permits, so any state the extension could have made itself can be declared, and nothing else.
 * Called by {@link launchOwnedExtensionBrowser} while the worker is stopped. A call that wakes the worker (its own listener for a new tab or bookmark) lets it run to idle, and the worker is stopped again, so its next start reads the whole seed.
 * @param session - The launch's connection and ids.
 * @param calls - The calls in order ({@link extensionSeedCalls}); nothing is done for an empty seed.
 * @param typedValues - The values that the learner typed, stored last ({@link storeTypedValues}).
 * @throws {@link StudyError} `SEED_NOT_APPLIED` naming the call Chrome refused or does not have.
 * @example await seedExtension(session, [{ method: 'chrome.storage.local.set', arguments: [{ theme: 'dark' }], from: 'seed.storage' }])
 */
async function seedExtension(
  session: Session,
  calls: readonly ExtensionSeedCall[],
  typedValues: ReadonlyMap<string, string> = new Map(),
): Promise<void> {
  if (calls.length === 0 && typedValues.size === 0) return
  const host = await openExtensionHostPage(session)
  // The calls travel as text the page parses, so a key such as `__proto__` stays a key.
  const declared = JSON.stringify(
    JSON.stringify(
      calls.map((call) => ({
        method: call.method,
        arguments: call.arguments,
      })),
    ),
  )
  try {
    await waitForHostPage(session, host.sessionId, {
      code: 'SEED_NOT_APPLIED',
      sentence: "The extension's own page, which takes the seed, did not open",
    })
    const evaluated = await session.cdp
      .request(
        'Runtime.evaluate',
        {
          expression: `(${runSeedCalls.toString()})(JSON.parse(${declared}))`,
          awaitPromise: true,
          returnByValue: true,
        },
        host.sessionId,
        EXTENSION_SEED_BOUND_MS,
      )
      .catch((error: unknown) => {
        if (
          error instanceof FlatCdpCommandError &&
          error.detail === 'timed out'
        )
          return {}
        throw error
      })
    const answer = seedCallsAnswerSchema.safeParse(
      evaluatedValue(evaluated),
    ).data
    if (answer?.done !== true) throw seedNotApplied(calls, answer)
    // After every call, so none of them can read a typed value or write over it.
    if (typedValues.size > 0)
      await storeTypedValues(session, host.sessionId, typedValues)
  } finally {
    await closeExtensionHostPage(session, host.targetId)
  }
  if (!session.hasWorker) return
  await waitForIdleWorker(session)
  await stopExtensionWorkers(session, EXTENSION_STOP_WORKERS_BOUND_MS)
}

/**
 * Closes the extension's host page and waits until Chrome no longer lists it, so the popup the launch opens next is not opened while the page is still closing.
 * Chrome 157 dismisses a popup that opens during that close (the popup vanished about 100 ms after it appeared), so {@link openWaitingPopup} triggers the action only after the page is gone. A close or a look that fails ends the wait: the bound and the later steps judge the launch, not this cleanup.
 * @param session - The launch's connection and ids.
 * @param targetId - The host page opened by {@link openExtensionHostPage}.
 * @example await closeExtensionHostPage(session, 'T7') // => resolves once Target.getTargets no longer lists T7, or after 3 s
 */
async function closeExtensionHostPage(
  session: Session,
  targetId: string,
): Promise<boolean> {
  const closed = await session.cdp
    .request('Target.closeTarget', { targetId })
    .then(
      ({ success }) => success !== false,
      () => false,
    )
  if (!closed) return false
  const budget = new PollBudget(EXTENSION_HOST_PAGE_CLOSE_BOUND_MS)
  // Look at the target list, pause; the last look comes after the last pause.
  for (;;) {
    const isListed = await requestWithin(
      session.cdp,
      budget,
      'Target.getTargets',
      {},
    ).then(
      (answer) =>
        readCdpTargets(answer).some((target) => target.targetId === targetId),
      () => false,
    )
    if (!isListed || budget.isSpent()) return true
    await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
}

/** What the first tab shows, over which a popup opens. */
const BLANK_PAGE_URL = 'about:blank'

/** The refusal when the page of the extension that runs none of its code does not come. */
const WAITING_PAGE_MISSING = {
  code: 'POPUP_NOT_OPENED',
  sentence: "The extension's own page, which opens the popup, did not open",
} as const

/** Asks an attached page or worker for a value; `undefined` when its script fails. Called by {@link openWaitingPopup} for its `chrome.action` calls. */
async function askTarget(
  session: Session,
  targetSessionId: CdpSessionId,
  expression: string,
): Promise<unknown> {
  return evaluatedValue(
    await session.cdp.request(
      'Runtime.evaluate',
      { expression, returnByValue: true, awaitPromise: true },
      targetSessionId,
      EXTENSION_OPEN_BOUND_MS,
    ),
  )
}

/** Whether Chrome refused the action because the tab it was given shows in no window: a hidden page of Chrome's own lists as `about:blank` for a moment while it starts. */
function isWindowlessTab(error: unknown): boolean {
  return (
    error instanceof FlatCdpCommandError &&
    error.detail.includes('not attached to a browser window')
  )
}

/**
 * Chooses the tabs on which the action can be pressed, the best one first.
 *
 * Why it exists: pressing brings a tab forward, and the one that the seed left in front has to stay there. Called by {@link triggerAction} at each look.
 * @param tabTargetId - The page that Codebook opened for the popup, if any.
 * @returns The tab of that page; without one the tabs in front of their windows, and then the empty ones, for a Chrome that does not say which is in front.
 * @example tabsToPress([{ targetId: 'a', type: 'tab', url: 'about:blank' }], undefined) // => that tab
 */
function tabsToPress(
  targets: readonly CdpTargetInfo[],
  tabTargetId: string | undefined,
): CdpTargetInfo[] {
  const tabs = targets.filter(({ type }) => type === 'tab')
  if (tabTargetId !== undefined) {
    // A page can have changed its own address since it loaded, so its present one is read.
    const page = targets.find(({ targetId }) => targetId === tabTargetId)
    const showing = tabs.filter(({ url }) => url === page?.url)
    if (showing.length <= 1) return showing
    // Chrome names no tab of a page. Codebook's page was brought to the front, so of several with its address it is the one there; two in front cannot be told apart, and no press is better than one on the wrong page.
    const inFront = showing.filter(({ isInFront }) => isInFront)
    return inFront.length === 1 ? inFront : []
  }
  const inFront = tabs.filter(({ isInFront }) => isInFront)
  return inFront.length > 0
    ? inFront
    : tabs.filter(({ url }) => url === BLANK_PAGE_URL)
}

/** Has a page before the learner who presses; Chrome 154 loses fewer popups then. The command takes the page, not its tab, and nothing happens without one. */
async function bringForward(
  { cdp }: Session,
  targetId: string | undefined,
): Promise<void> {
  if (targetId === undefined) return
  await cdp
    .request('Target.activateTarget', { targetId })
    .catch(() => undefined)
}

/** Finds the page of a tab by its address. @returns `undefined` when two pages show it: they cannot be told apart, and the tab to press is in front already. */
function solePageAt(
  targets: readonly CdpTargetInfo[],
  url: string,
): string | undefined {
  const pages = targets.filter(
    (target) => target.type === 'page' && target.url === url,
  )
  return pages.length === 1 ? pages[0]?.targetId : undefined
}

/** Presses the extension's icon on one tab. @returns `false` for a tab that shows in no window. */
function pressTab(session: Session, targetId: string): Promise<boolean> {
  return extensionCommand(
    session.cdp,
    session.chromeVersion,
    'Extensions.triggerAction',
    { id: session.extensionId, targetId },
  ).then(
    () => true,
    (error: unknown) => {
      if (isWindowlessTab(error)) return false
      throw error
    },
  )
}

/**
 * Triggers the extension's toolbar action on a tab, which opens the popup set for it. Called by {@link openWaitingPopup}.
 * @param tabTargetId - The page that Codebook opened for the popup; when left out, the tab in front, as a learner would press it.
 * @throws {@link StudyError} `POPUP_NOT_OPENED` when no such tab takes the action within the open bound.
 */
async function triggerAction(
  session: Session,
  tabTargetId: string | undefined,
): Promise<void> {
  const budget = new PollBudget(EXTENSION_OPEN_BOUND_MS)
  // Try every tab with that page; the lists are read again after a pause, the last time when the bound has passed.
  for (;;) {
    // Codebook's own page first: which tab is in front then tells its tab from another one of the same address.
    await bringForward(session, tabTargetId)
    const targets = readCdpTargets(
      await requestWithin(session.cdp, budget, 'Target.getTargets', {
        filter: [{ type: 'tab' }, { type: 'page' }],
      }),
    )
    for (const { targetId, url } of tabsToPress(targets, tabTargetId)) {
      // Codebook's page stands there already.
      if (tabTargetId === undefined)
        await bringForward(session, solePageAt(targets, url))
      const isTriggered = await pressTab(session, targetId)
      if (isTriggered) return
    }
    if (budget.isSpent()) break
    await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
  throw new StudyError('POPUP_NOT_OPENED', popupNotOpenedSentence())
}

/**
 * Opens the page that a popup opens over in a tab, and waits until it has loaded. Called by {@link openWaitingPopup}.
 * @returns The page's target.
 * @throws `RUNTIME_FAILED` when no page opens there within the open bound; one that keeps loading is taken as it stands then.
 */
async function openTab(session: Session, url: string): Promise<string> {
  const { cdp } = session
  const targetId = readCdpString(
    await cdp.request('Target.createTarget', { url }),
    'targetId',
  )
  const budget = new PollBudget(EXTENSION_OPEN_BOUND_MS)
  /** What the page is at now: nothing while Chrome has not opened it, then how far it has loaded. */
  const readState = async (): Promise<unknown> => {
    const { targetInfo } = await cdp.request('Target.getTargetInfo', {
      targetId,
    })
    const [page] = readCdpTargets({ targetInfos: [targetInfo] })
    // Attached to before it has opened, a page never opens in Chrome 154.
    if (!page?.url.startsWith('http')) return undefined
    return withTargetSession(session, targetId, (pageSessionId) =>
      askTarget(session, pageSessionId, 'document.readyState'),
    )
  }
  // Look whether the page is there, pause; the last look comes after the last pause.
  for (;;) {
    assertNotStopped(session.signal)
    const state = await readState()
    if (state === 'complete' || (state && budget.isSpent())) return targetId
    if (budget.isSpent())
      throw new StudyError(
        'RUNTIME_FAILED',
        'The page that the popup opens over did not load.',
      )
    await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
}

/**
 * Runs some work where the extension's own functions are: in its service worker, or, for an extension without one, in a page of its own that is closed afterwards.
 *
 * Why it exists: an extension hears of every tab that opens and closes. A page of Codebook's beside a running worker would stand in what the extension keeps of its tabs.
 * Called by {@link replaceActionPopups} and {@link inStartedWorker}.
 * @throws `POPUP_NOT_OPENED` when the page does not open.
 */
async function inExtension<Result>(
  session: Session,
  work: (sessionId: CdpSessionId) => Promise<Result>,
): Promise<Result> {
  const [worker] = session.hasWorker
    ? await workerTargets(
        session.cdp,
        session.extensionId,
        new PollBudget(EXTENSION_OPEN_BOUND_MS),
      )
    : []
  return worker
    ? withTargetSession(session, worker.targetId, work)
    : inExtensionPage(session, work)
}

/** Runs some work in the extension's worker, which it starts where it has ended: the press that follows would start it too, and no page of Codebook's opens then. Called by {@link toolbarButtonOf}. */
async function inStartedWorker<Result>(
  session: Session,
  work: (sessionId: CdpSessionId) => Promise<Result>,
): Promise<Result> {
  const now = session.dependencies.now ?? (() => performance.now())
  await startWorkerUntil(
    session,
    now() + EXTENSION_OPEN_BOUND_MS,
    session.signal,
  )
  return inExtension(session, work)
}

/** Runs some work in a page of the extension that is opened for it and closed afterwards. Called by {@link inExtension}, and by {@link toolbarButtonOf} when the worker does not answer. @throws `POPUP_NOT_OPENED` when the page does not open. */
async function inExtensionPage<Result>(
  session: Session,
  work: (sessionId: CdpSessionId) => Promise<Result>,
): Promise<Result> {
  const host = await openExtensionHostPage(session, true)
  try {
    await waitForHostPage(session, host.sessionId, WAITING_PAGE_MISSING)
    return await work(host.sessionId)
  } finally {
    await closeExtensionHostPage(session, host.targetId)
  }
}

/**
 * Has the action open the extension's manifest instead of its popup, and tells what it opened before.
 *
 * Why it exists: Chrome opens a popup only through the action, and the popup's code would run before the debugger can attach.
 * Called by {@link openWaitingPopup}, which sets the popups back once one is open.
 * @throws `POPUP_NOT_OPENED` when the extension does not answer.
 */
async function replaceActionPopups(
  session: Session,
): Promise<z.infer<typeof actionPopupsSchema>> {
  const popups = actionPopupsSchema.safeParse(
    await inExtension(session, (sessionId) =>
      askTarget(
        session,
        sessionId,
        `(${replaceActionPopupsInExtension.toString()})(${JSON.stringify(waitingUrlOf(session))})`,
      ),
    ),
  ).data
  if (popups === undefined)
    throw new StudyError('POPUP_NOT_OPENED', popupNotOpenedSentence())
  return popups
}

/** Whether two addresses open one page: a popup whose router writes a route behind `#` is still that popup. @example isSamePage('popup.html#/home', 'popup.html') // => true */
function isSamePage(left: string, right: string): boolean {
  return withoutFragment(left) === withoutFragment(right)
}

/** Takes what a waiting page shows away, so no picture holds the text of the manifest. Called for a popup and for a page before the debugger attaches. */
async function emptyWaitingPage(
  session: Session,
  pageSessionId: CdpSessionId,
): Promise<void> {
  await askTarget(
    session,
    pageSessionId,
    'document.documentElement.replaceChildren()',
  )
}

/** Waits for the page target that stands at the waiting address, which the action opened. @returns `undefined` when none comes within the open bound */
async function waitingPageOf(session: Session): Promise<string | undefined> {
  const budget = new PollBudget(EXTENSION_OPEN_BOUND_MS)
  // Look for the page, pause; the last look comes after the last pause.
  for (;;) {
    assertNotStopped(session.signal)
    const [page] = await pagesAtUrl(session.cdp, waitingUrlOf(session))
    if (page) return page.targetId
    if (budget.isSpent()) return undefined
    await budget.pause(session.dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
}

/**
 * Finds the tab that holds a page: the browser lists tabs and pages apart and names neither's other, and two tabs can show one address, so each tab is asked for its page.
 * Called by {@link toolbarButtonOf}, since a press of the button names a tab.
 * @returns The tab's target; `undefined` when no tab holds the page.
 */
async function tabTargetOf(
  session: Session,
  pageTargetId: string,
): Promise<string | undefined> {
  const { cdp } = session
  const tabs = readCdpTargets(
    await cdp.request('Target.getTargets', { filter: [{ type: 'tab' }] }),
  )
  // Ask one tab after the other; the page belongs to one of them alone.
  for (const { targetId } of tabs) {
    const pages: unknown[] = []
    const asked = withTargetSession(session, targetId, async (tabSessionId) => {
      const stopListening = cdp.on(
        'Target.attachedToTarget',
        ({ targetInfo }, parentSessionId) => {
          if (parentSessionId === tabSessionId) pages.push(targetInfo)
        },
      )
      // The answer comes after the browser has told every page of the tab.
      await cdp
        .request(
          'Target.setAutoAttach',
          { autoAttach: true, waitForDebuggerOnStart: false, flatten: true },
          tabSessionId,
        )
        .finally(stopListening)
    })
    // Chrome lists a hidden page of its own as a tab for a moment while it starts, and that one can be gone by now; it is never the run's.
    await asked.catch(() => undefined)
    if (
      readCdpTargets({ targetInfos: pages }).some(
        (page) => page.targetId === pageTargetId,
      )
    )
      return targetId
  }
  return undefined
}

/** Whether a page is the one in front of its window; a page behind another tab reads as hidden. */
async function isPageInFront(
  session: Session,
  pageTargetId: string,
): Promise<boolean> {
  return withTargetSession(
    session,
    pageTargetId,
    async (pageSessionId) =>
      (await askTarget(session, pageSessionId, 'document.visibilityState')) ===
      'visible',
  )
}

/**
 * Finds the extension's button over the run's page, for one press; the body of {@link OwnedExtensionBrowser.toolbarButton}.
 *
 * Why it exists: the press that opens a popup is tried until the popup stands; a press that tells the extension something may come once only, and on the run's own tab alone.
 * @param surfaceTargetId - The run's page.
 * @param extensionTargetId - A page of the extension that is open anyway and answers for the button; without one the extension's worker does, or a page that is closed again.
 * @returns The button; `undefined` when the page's tab is not found.
 */
async function toolbarButtonOf(
  session: Session,
  surfaceTargetId: string,
  extensionTargetId: string | undefined,
): Promise<ExtensionToolbarButton | undefined> {
  const { cdp } = session
  const tabTargetId = await tabTargetOf(session, surfaceTargetId)
  if (tabTargetId === undefined) return undefined
  return {
    isInFront: () => isPageInFront(session, surfaceTargetId),
    bringForward: (): Promise<void> => bringForward(session, surfaceTargetId),
    async readState() {
      const { windowId } = await cdp.request('Browser.getWindowForTarget', {
        targetId: surfaceTargetId,
      })
      const ask = (sessionId: CdpSessionId): Promise<unknown> =>
        askTarget(
          session,
          sessionId,
          `(${readToolbarStateInExtension.toString()})(${JSON.stringify(windowId)})`,
        )
      const answerOf = async (asked: Promise<unknown>) =>
        toolbarStateSchema.safeParse(await asked.catch(() => undefined)).data
      if (extensionTargetId !== undefined)
        return answerOf(withTargetSession(session, extensionTargetId, ask))
      return (
        (await answerOf(inStartedWorker(session, ask))) ??
        // A worker that is just ending can stay listed and answer nothing: a page of the extension answers for it.
        (await answerOf(inExtensionPage(session, ask)))
      )
    },
    async press(): Promise<void> {
      // No second try, whatever it answers: the first may have reached the extension.
      if (!(await pressTab(session, tabTargetId)))
        throw new Error('The tab stands in no window.')
    },
  }
}

/** Attaches to a page or a worker for the time of some work. */
async function withTargetSession<Result>(
  { cdp }: Session,
  targetId: string,
  work: (targetSessionId: CdpSessionId) => Promise<Result>,
): Promise<Result> {
  const sessionId = readCdpString(
    await cdp.request('Target.attachToTarget', { targetId, flatten: true }),
    'sessionId',
  )
  try {
    return await work(sessionId)
  } finally {
    await cdp
      .request('Target.detachFromTarget', { sessionId })
      .catch(() => undefined)
  }
}

/** A surface that waits for the debugger: its page target, and the address it goes to once the stops are set. */
type WaitingSurface = { targetId: string; address: string }

/** A {@link WaitingSurface} beside pages that are held until the opening begins. */
type HeldSurface = WaitingSurface & { releasePages: () => Promise<void> }

/**
 * Opens the extension's popup through its action, on a page that runs none of its code.
 *
 * Why it exists: the popup's own code then runs once, under the debugger, from its first statement on.
 * Called by {@link openRunSurfaceTargets}. The popup stays the popup when its page changes: `chrome.extension.getViews({ type: 'popup' })` and `chrome.action.getPopup` answer as they do for a person (measured on Chrome 159).
 * @param surfaceUrl - The popup's own address, as the manifest names it.
 * @param tabUrl - The page in the tab that the popup opens over; the empty first tab when left out.
 * @throws `POPUP_NOT_OPENED` when the action opens no popup with the seeded state.
 * @example await openWaitingPopup(session, 'chrome-extension://…/popup.html') // => { targetId, address: 'chrome-extension://…/popup.html#/home' }
 */
async function openWaitingPopup(
  session: Session,
  surfaceUrl: string,
  tabUrl: string | undefined,
): Promise<HeldSurface> {
  // The learner is on a page first: the extension hears of its tab, and may set the popup by it.
  const tabTargetId = tabUrl && (await openTab(session, tabUrl))
  // The worker applies the extension's own state first: the popup may read it, or be set by it. A popup-only extension has none to wait for.
  const now = session.dependencies.now ?? (() => performance.now())
  await startWorkerUntil(
    session,
    now() + EXTENSION_WAKE_BOUND_MS,
    session.signal,
  )
  await waitForIdleWorker(session)
  const popups = await replaceActionPopups(session)
  const addresses = [popups.common, ...popups.tabs.map((tab) => tab.address)]
  if (!addresses.some((address) => isSamePage(address, surfaceUrl)))
    throw anotherPopup(session, addresses, surfaceUrl)
  return pressUntilOpen(session, { surfaceUrl, tabTargetId, popups })
}

/**
 * Presses the extension's action until the run's popup stands open and stays, with every worker ended.
 * Called by {@link openWaitingPopup} once the waiting page is set.
 * @param pressed - The popup of the run, the page it opens over, and what the action opened before the waiting page.
 * @throws `POPUP_NOT_OPENED` when it is another popup, or none stays after {@link EXTENSION_POPUP_PRESS_LIMIT} presses.
 */
async function pressUntilOpen(
  session: Session,
  {
    surfaceUrl,
    tabTargetId,
    popups,
  }: {
    surfaceUrl: string
    tabTargetId: string | undefined
    popups: z.infer<typeof actionPopupsSchema>
  },
): Promise<HeldSurface> {
  // Press until the popup stays, the last time at the limit.
  for (let press = 1; press <= EXTENSION_POPUP_PRESS_LIMIT; press += 1) {
    // A popup that closed may have set its own page back already.
    if (press > 1) await replaceActionPopups(session)
    await triggerAction(session, tabTargetId)
    const popup = await takeOpenedPopup(session, popups)
    if (popup === undefined) continue
    if (!isSamePage(popup.address, surfaceUrl))
      throw anotherPopup(session, [popup.address], surfaceUrl)
    const releasePages = await holdOtherPages(session, popup.targetId)
    await stopWokenWorkers(session)
    // It can still close while the workers end; nobody would tell the run.
    if (await isOpenPage(session, popup.targetId))
      return { ...popup, releasePages }
    await releasePages()
  }
  throw new StudyError('POPUP_NOT_OPENED', popupNotOpenedSentence())
}

/** Words the refusal when the action opens other popups than the one the run is about, as an extension sets one by the page in front. @example anotherPopup(session, ['chrome-extension://…/on.html'], 'chrome-extension://…/off.html').message // => 'The extension opens on.html here, and this run is about off.html.' */
function anotherPopup(
  { extensionId }: Session,
  opened: readonly string[],
  declared: string,
): StudyError {
  const nameOf = (address: string): string =>
    address.replace(`chrome-extension://${extensionId}/`, '')
  const names = [...new Set(opened.filter(Boolean).map(nameOf))]
  return new StudyError(
    'POPUP_NOT_OPENED',
    names.length === 0
      ? 'The extension has set no popup for its action here.'
      : `The extension opens ${names.join(' or ')} here, and this run is about ${nameOf(declared)}.`,
  )
}

/** Ends the workers that the opening of a tab or a popup woke: the debugger stops only in one that starts after it attached. The waiting page wakes none. */
async function stopWokenWorkers(session: Session): Promise<void> {
  await stopExtensionWorkers(session, EXTENSION_STOP_WORKERS_BOUND_MS)
}

/**
 * Holds the scripts of every open page but the surface and Codebook's own, until they are let go.
 *
 * Why it exists: a script that an extension put into a page often keeps a line to the service worker and connects again as soon as it breaks. It would wake the worker each time Codebook ends it, and the debugger stops only in a worker that starts after it attached.
 * Called by {@link pressUntilOpen} and {@link openWaitingPage} right before the workers end; the run lets the pages go as the opening begins.
 * @returns What lets the pages go; a page that has closed meanwhile is passed over.
 * @example const releasePages = await holdOtherPages(session, popup.targetId)
 */
async function holdOtherPages(
  { cdp, controlTargetId }: Session,
  surfaceTargetId: string | undefined,
): Promise<() => Promise<void>> {
  const pages = readCdpTargets(
    await cdp.request('Target.getTargets', {}),
  ).filter(
    ({ targetId, type, url }) =>
      (type === 'page' || type === 'iframe') &&
      ![surfaceTargetId, controlTargetId, '', 'about:blank'].some(
        (own) => own === targetId || own === url,
      ),
  )
  const attempts = await Promise.allSettled(
    pages.map(({ targetId }) => holdPage(cdp, targetId)),
  )
  const held = attempts.flatMap((attempt) =>
    attempt.status === 'fulfilled' ? [attempt.value] : [],
  )
  return async (): Promise<void> => {
    await Promise.all(held.map((sessionId) => releasePage(cdp, sessionId)))
  }
}

/** Lets a held page run on. A debugger that attached meanwhile hears of it as well; a page that never came to a statement is not paused, and the end of the session takes the hold away. */
async function releasePage(
  cdp: FlatCdpConnection,
  sessionId: CdpSessionId,
): Promise<void> {
  await cdp.request('Debugger.resume', {}, sessionId).catch(() => undefined)
  await cdp
    .request('Target.detachFromTarget', { sessionId })
    .catch(() => undefined)
}

/** Has a page stop before its next statement. @returns The session that holds it. */
async function holdPage(
  cdp: FlatCdpConnection,
  targetId: string,
): Promise<CdpSessionId> {
  const sessionId = readCdpString(
    await cdp.request('Target.attachToTarget', { targetId, flatten: true }),
    'sessionId',
  )
  try {
    await cdp.request('Debugger.enable', {}, sessionId)
    await cdp.request('Debugger.pause', {}, sessionId)
    return sessionId
  } catch (error) {
    // Chrome may have taken the command all the same.
    await releasePage(cdp, sessionId)
    throw error
  }
}

/** Whether Chrome still lists a page. */
async function isOpenPage(
  { cdp }: Session,
  targetId: string,
): Promise<boolean> {
  return readCdpTargets(await cdp.request('Target.getTargets', {})).some(
    (target) => target.targetId === targetId,
  )
}

/**
 * Takes the popup that a press opened: empties its waiting page and sets the extension's own popups back.
 * Called by {@link openWaitingPopup} after each press.
 * @param popups - What the action opened before Codebook put the waiting page there.
 * @returns The popup with the address it goes to; `undefined` when none came or it closed again.
 * @throws What ends the launch: a lost connection or an accepted stop.
 */
async function takeOpenedPopup(
  session: Session,
  popups: z.infer<typeof actionPopupsSchema>,
): Promise<WaitingSurface | undefined> {
  const targetId = await waitingPageOf(session)
  if (targetId === undefined) return undefined
  try {
    const address = await withTargetSession(
      session,
      targetId,
      async (popupSessionId) => {
        // Chrome lists the popup at its address a moment before the page is there.
        await waitForHostPage(session, popupSessionId, WAITING_PAGE_MISSING)
        await emptyWaitingPage(session, popupSessionId)
        // The popup's own window tells over which tab it stands.
        return askTarget(
          session,
          popupSessionId,
          `(${restoreActionPopupsInExtension.toString()})(${JSON.stringify(popups)})`,
        )
      },
    )
    return { targetId, address: String(address) }
  } catch (error) {
    assertNotStopped(session.signal)
    if (isConnectionLost(error)) throw error
    await session.cdp
      .request('Target.closeTarget', { targetId })
      .catch(() => undefined)
    return undefined
  }
}

/** Opens a tab for a page of the extension, on a page that runs none of its code. Called by {@link openRunSurfaceTargets}; see {@link openWaitingPopup}. */
async function openWaitingPage(
  session: Session,
  surfaceUrl: string,
): Promise<HeldSurface> {
  const targetId = readCdpString(
    await session.cdp.request('Target.createTarget', {
      url: waitingUrlOf(session),
    }),
    'targetId',
  )
  await withTargetSession(session, targetId, async (pageSessionId) => {
    await waitForHostPage(session, pageSessionId, {
      code: 'RUNTIME_FAILED',
      sentence: "The extension's page did not open",
    })
    await emptyWaitingPage(session, pageSessionId)
  })
  const releasePages = await holdOtherPages(session, targetId)
  await stopWokenWorkers(session)
  return { targetId, address: surfaceUrl, releasePages }
}

/**
 * Lists the page targets open at a url, compared without the fragment; read by {@link waitingPageOf} and by {@link closeDuplicateSurfacePages}.
 * @param cdp - The browser connection.
 * @param url - The surface url.
 * @returns The page targets at that url, in Chrome's order.
 * @example await pagesAtUrl(cdp, 'chrome-extension://abc/page.html') // => [{ targetId: 'T1', type: 'page', url: 'chrome-extension://abc/page.html' }]
 */
async function pagesAtUrl(
  cdp: FlatCdpConnection,
  url: string,
  timeoutMs?: number,
): Promise<CdpTargetInfo[]> {
  return readCdpTargets(
    await cdp.request('Target.getTargets', {}, undefined, timeoutMs),
  ).filter(
    (target) =>
      target.type === 'page' &&
      withoutFragment(target.url) === withoutFragment(url),
  )
}

/**
 * Closes the pages at the surface url other than the surface the launch opened, so the debugger's surface tie finds one page there; called by the launch right after it opens the surface and before it stops the workers for the attach.
 * An extension can open its own copy of the surface page, as an install handler opens a welcome or full page tab in each fresh test profile; that copy loaded before the seed, so the run keeps its own surface and the run lists the close as an intervention.
 * A copy that stands in Codebook's own tab goes away by {@link clearControlPage}: closing that tab would end the control session.
 * @param session - The launch's connection and its own tab.
 * @param surfaceUrl - The surface url.
 * @param surfaceTargetId - The surface the launch opened, which stays.
 * @returns How many copies went away; a close that failed (the copy closed by itself meanwhile) is not counted.
 * @example await closeDuplicateSurfacePages(session, 'chrome-extension://abc/page.html', 'T2') // => 1 after the extension's own tab T1 closed
 */
async function closeDuplicateSurfacePages(
  session: Session,
  surfaceUrl: string,
  surfaceTargetId?: string,
): Promise<number> {
  const duplicates = (await pagesAtUrl(session.cdp, surfaceUrl)).filter(
    (page) => page.targetId !== surfaceTargetId,
  )
  let closed = 0
  // A copy that closed by itself meanwhile, or that Chrome refuses to close, ends nothing here: the debugger's surface tie still refuses a second page it finds.
  for (const page of duplicates) {
    const isClosed =
      page.targetId === session.controlTargetId
        ? await clearControlPage(session).then(
            () => true,
            () => false,
          )
        : await closeExtensionHostPage(session, page.targetId)
    if (isClosed) closed += 1
  }
  return closed
}

/** Whether Codebook's own tab still shows no page: a popup's action needs a blank tab. */
async function isControlPageBlank(session: Session): Promise<boolean> {
  const targets = readCdpTargets(
    await session.cdp.request('Target.getTargets', {}),
  )
  return targets.some(
    ({ targetId, url }) =>
      targetId === session.controlTargetId && url === 'about:blank',
  )
}

/**
 * Makes Codebook's own tab blank again.
 * Why: an extension that opens a page of its own when it is installed gets the blank tab Chrome finds, and that is the tab of the control session, which starts and stops the workers. Called by {@link closeDuplicateSurfacePages} for a copy in that tab, and by {@link openRunSurfaceTargets} before a popup, whose action needs a blank tab.
 * @param session - The launch's connection and its own tab.
 * @returns Chrome's answer.
 * @example await clearControlPage(session) // the extension's settings page is gone, and the control session still answers
 */
function clearControlPage(session: Session): Promise<Record<string, unknown>> {
  return session.cdp.request(
    'Page.navigate',
    { url: 'about:blank' },
    session.controlSessionId,
  )
}

/** The fixed sentence of `POPUP_NOT_OPENED`. */
function popupNotOpenedSentence(): string {
  return "The extension's action opened no popup with the seeded state."
}

/** Installs the unpacked extension and checks the id Chrome answers. */
async function installExtension(
  cdp: FlatCdpConnection,
  chromeVersion: string,
  run: OwnedBrowserLaunchOptions['run'],
  profile: string,
): Promise<void> {
  let returnedId: string
  try {
    const loaded = await extensionCommand(
      cdp,
      chromeVersion,
      'Extensions.loadUnpacked',
      { path: run.root },
    )
    returnedId = readCdpString(loaded, 'id')
  } catch (error) {
    if (error instanceof StudyError) throw error
    // The sentence is fixed; Chrome's text is masked and bounded in the cause, so no path spelling or secret reaches the message.
    throw new StudyError(
      'EXTENSION_LOAD_FAILED',
      'Chrome did not load the extension.',
      await maskLaunchDetail(
        error instanceof FlatCdpCommandError ? error.detail : String(error),
        { runRoot: run.root, storage: [profile] },
      ),
    )
  }
  if (returnedId !== run.extensionId)
    throw new StudyError(
      'EXTENSION_ID_MISMATCH',
      'Chrome loaded the extension under another id than expected.',
      `expected ${run.extensionId}, returned ${returnedId}, root ${rootWithoutPrivatePart(run.root)}, Chrome ${chromeVersion}`,
    )
}

/** Attaches a flat session to the initial about:blank page, for the `ServiceWorker.*` commands. */
async function attachControlSession(
  cdp: FlatCdpConnection,
  dependencies: OwnedBrowserDependencies,
  signal: AbortSignal | undefined,
): Promise<{ targetId: string; sessionId: CdpSessionId }> {
  const budget = new PollBudget(EXTENSION_BROWSER_START_BOUND_MS)
  // The initial page may need a moment to appear after the endpoint is published; the last look comes after the last pause.
  for (;;) {
    assertNotStopped(signal)
    const page = readCdpTargets(
      await requestWithin(cdp, budget, 'Target.getTargets', {}),
    ).find((target) => target.type === 'page' && target.url === 'about:blank')
    if (page) {
      const attached = await requestWithin(
        cdp,
        budget,
        'Target.attachToTarget',
        {
          targetId: page.targetId,
          flatten: true,
        },
      )
      return {
        targetId: page.targetId,
        sessionId: readCdpString(attached, 'sessionId'),
      }
    }
    if (budget.isSpent()) break
    await budget.pause(dependencies.sleep, EXTENSION_BROWSER_POLL_MS)
  }
  throw new StudyError('RUNTIME_FAILED', 'Chrome opened no blank page.')
}

/**
 * Says whether a failed command means the connection itself is gone; called by {@link asLaunchFailure} and {@link attachSurface}.
 * @param error - What a command threw.
 * @returns `true` for a closed connection or a failed send.
 * @example
 * isConnectionLost(new FlatCdpCommandError('Target.getTargets', undefined, 'CDP disconnected')) // => true
 */
function isConnectionLost(error: unknown): boolean {
  return (
    error instanceof FlatCdpCommandError &&
    error.code === undefined &&
    (error.detail === 'CDP disconnected' || error.detail === 'send failed')
  )
}

/** Bounded cleanup timeout for closing a temporary storage target even after the read deadline expired. */
const TEMP_STORAGE_TARGET_CLOSE_TIMEOUT_MS = 1_000

/** Races a shared promise against a caller-specific remaining timeout (ms), cancelling the timer once settled. */
function waitWithinDeadline<T>(
  promise: Promise<T>,
  leftMs: number,
  timeoutMessage: string,
): Promise<T> {
  if (leftMs <= 0) return Promise.reject(new Error(timeoutMessage))
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(timeoutMessage)), leftMs)
    promise.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

/**
 * Creates a bounded extension-origin CDP session lease for storage reads: reuses the persistent worker helper target when open (invalidating if it closes or detaches), or opens and closes a temporary `chrome-extension://<id>/manifest.json` target by its own target id within one overall deadline.
 */
function createExtensionStorageLeaseFactory(
  cdp: FlatCdpConnection,
  extensionId: string,
  workerHostTargetId: string | undefined,
): (timeoutMs: number) => Promise<ExtensionStorageSessionLease> {
  let persistentSession: Promise<string> | undefined
  let persistentSessionId: string | undefined
  let helperClosed = false
  const manifestUrl = `chrome-extension://${extensionId}/manifest.json`
  const remaining = (deadlineAt: number): number =>
    Math.ceil(deadlineAt - performance.now())
  const closeTempTarget = (
    targetId: string,
    timeoutMs: number,
  ): Promise<void> =>
    cdp
      .request(
        'Target.closeTarget',
        { targetId },
        undefined,
        Math.min(timeoutMs, TEMP_STORAGE_TARGET_CLOSE_TIMEOUT_MS),
      )
      .then(() => undefined)
      .catch(() => undefined)
  if (workerHostTargetId !== undefined) {
    const offDestroyed = cdp.on('Target.targetDestroyed', (params) => {
      if (Reflect.get(params, 'targetId') !== workerHostTargetId) return
      helperClosed = true
      persistentSession = undefined
      persistentSessionId = undefined
    })
    const offDetached = cdp.on('Target.detachedFromTarget', (params) => {
      if (
        persistentSessionId !== undefined &&
        Reflect.get(params, 'sessionId') === persistentSessionId
      ) {
        persistentSession = undefined
        persistentSessionId = undefined
      }
    })
    cdp.onClose(() => {
      offDestroyed()
      offDetached()
    })
  }
  const attachPersistent = (deadlineAt: number): Promise<string> => {
    // Already-cached session returns immediately even with a 0 ms budget.
    if (persistentSessionId !== undefined && !helperClosed)
      return Promise.resolve(persistentSessionId)
    const left = remaining(deadlineAt)
    if (persistentSession !== undefined)
      return waitWithinDeadline(
        persistentSession,
        left,
        'storage read timed out',
      )
    if (left <= 0) return Promise.reject(new Error('storage read timed out'))
    const pending = cdp
      .request(
        'Target.attachToTarget',
        { targetId: workerHostTargetId, flatten: true },
        undefined,
        left,
      )
      .then((attached) => {
        // Guard against Target.targetDestroyed arriving before the attach response settles.
        if (helperClosed) throw new Error('storage helper closed')
        const sid = readCdpString(attached, 'sessionId')
        persistentSessionId = sid
        return sid
      })
    const tracked = pending.catch((error: unknown) => {
      if (persistentSession === tracked) persistentSession = undefined
      persistentSessionId = undefined
      throw error
    })
    persistentSession = tracked
    return tracked
  }
  const openTemporaryLease = async (
    deadlineAt: number,
    timeoutMs: number,
  ): Promise<ExtensionStorageSessionLease> => {
    const listLeft = remaining(deadlineAt)
    if (listLeft <= 0) throw new Error('storage read timed out')
    // Snapshot existing manifest.json targets before createTarget; if listing fails, leave undefined so error recovery never closes unrelated or persistent helper targets.
    const existingIds = await pagesAtUrl(cdp, manifestUrl, listLeft).then(
      (pages) => new Set(pages.map((page) => page.targetId)),
      () => undefined,
    )
    const createLeft = remaining(deadlineAt)
    if (createLeft <= 0) throw new Error('storage read timed out')
    let created: Record<string, unknown>
    try {
      created = await cdp.request(
        'Target.createTarget',
        { url: manifestUrl, background: true },
        undefined,
        createLeft,
      )
    } catch (error) {
      if (existingIds !== undefined) {
        void pagesAtUrl(
          cdp,
          manifestUrl,
          Math.min(timeoutMs, TEMP_STORAGE_TARGET_CLOSE_TIMEOUT_MS),
        )
          .then(async (pages) => {
            for (const page of pages) {
              if (
                !existingIds.has(page.targetId) &&
                page.targetId !== workerHostTargetId
              )
                await closeTempTarget(page.targetId, timeoutMs)
            }
          })
          .catch(() => undefined)
      }
      throw error
    }
    const targetId = readCdpString(created, 'targetId')
    try {
      const attachLeft = remaining(deadlineAt)
      if (attachLeft <= 0) throw new Error('storage read timed out')
      const attached = await cdp.request(
        'Target.attachToTarget',
        { targetId, flatten: true },
        undefined,
        attachLeft,
      )
      const sessionId = readCdpString(attached, 'sessionId')
      return {
        sessionId,
        close: (): Promise<void> => closeTempTarget(targetId, timeoutMs),
      }
    } catch (error) {
      await closeTempTarget(targetId, timeoutMs)
      throw error
    }
  }
  return async (timeoutMs: number): Promise<ExtensionStorageSessionLease> => {
    const deadlineAt = performance.now() + timeoutMs
    if (workerHostTargetId !== undefined && !helperClosed) {
      try {
        const sessionId = await attachPersistent(deadlineAt)
        return { sessionId, close: async () => undefined }
      } catch {
        // Persistent helper may have closed or timed out; fall through only while time remains.
      }
    }
    return openTemporaryLease(deadlineAt, timeoutMs)
  }
}

/**
 * Attaches a flat session to the surface target, enables `Page` and `Runtime` on it and gives a page its size, which lasts as long as the session; the body of {@link OwnedExtensionBrowser.attachSurface}.
 * @param cdp - The connection.
 * @param surfaceTargetId - The surface's target id.
 * @param surface - What the run shows ({@link shownSurfaceOf}).
 * @returns The session id.
 * @throws {@link StudyError} `BROWSER_LOST` when the connection is gone.
 */
async function attachSurface(
  cdp: FlatCdpConnection,
  surfaceTargetId: string,
  surface: ViewportSurface,
): Promise<string> {
  try {
    const attached = await cdp.request('Target.attachToTarget', {
      targetId: surfaceTargetId,
      flatten: true,
    })
    const sessionId = readCdpString(attached, 'sessionId')
    await cdp.request('Page.enable', {}, sessionId)
    await cdp.request('Runtime.enable', {}, sessionId)
    // A popup is as large as its own content makes it.
    if (surface !== 'popup')
      await cdp.request(
        'Emulation.setDeviceMetricsOverride',
        { ...pageMetricsOf(surface) },
        sessionId,
      )
    return sessionId
  } catch (error) {
    if (isConnectionLost(error))
      throw new StudyError(
        'BROWSER_LOST',
        'Chrome was lost before the surface could be attached.',
      )
    throw error
  }
}

/**
 * Builds the one-shot loss notification of a launched browser: it fires once when the CDP socket closes or the process exits, unless the run's own close began.
 * Called by {@link launchOwnedExtensionBrowser} when the launch succeeded; its result is {@link OwnedExtensionBrowser.onLost}.
 * @param cdp - The connection.
 * @param browser - The browser process.
 * @param hasCloseBegan - Says whether the run's close began.
 * @returns The `onLost` registration; a listener added after the loss is called at once.
 */
function watchForLoss(
  cdp: FlatCdpConnection,
  browser: BrowserProcess,
  hasCloseBegan: () => boolean,
): OwnedExtensionBrowser['onLost'] {
  const listeners = new Set<() => void>()
  let wasLost = false
  const announce = (): void => {
    // A close the run asked for is no loss, and a loss is told once.
    if (wasLost || hasCloseBegan()) return
    wasLost = true
    for (const listener of [...listeners]) {
      listeners.delete(listener)
      try {
        listener()
      } catch {
        // A faulty observer is the observer's defect.
      }
    }
  }
  cdp.onClose(announce)
  browser.onExit(announce)
  return (listener) => {
    if (wasLost) {
      listener()
      return () => undefined
    }
    listeners.add(listener)
    return (): void => {
      listeners.delete(listener)
    }
  }
}

/** Reads the browser's version text from `Browser.getVersion`, for example `Chrome/156.0.8078.74`. */
async function readChromeVersion(cdp: FlatCdpConnection): Promise<string> {
  return readCdpString(await cdp.request('Browser.getVersion', {}), 'product')
}

/**
 * Ends the owned browser and removes its profile; never throws.
 * @param started - What the launch had started so far.
 * @returns What could not be confirmed.
 */
async function closeOwnedBrowser(
  started: {
    cdp?: FlatCdpConnection
    browser?: BrowserProcess
    profile?: string
  },
  dependencies: OwnedBrowserDependencies,
): Promise<{ profileLeft: boolean; exitConfirmed: boolean }> {
  started.cdp?.close()
  let exitConfirmed = true
  const pid = started.browser?.pid
  if (pid !== undefined && !started.browser?.hasExited())
    // The browser leads its own group on POSIX, so its helpers end with it.
    exitConfirmed = await stopListedProcesses([pid], dependencies.stopper, {
      groupLeaders: [pid],
    })
  let profileLeft = false
  if (started.profile !== undefined) {
    const profile = started.profile
    // The marker goes last, so a folder that stays is still known to the sweep.
    profileLeft = await retryWhileBusy(
      () =>
        removeWithoutFollowing(profile, {
          lastEntry: MANAGED_PROFILE_OWNER_FILE,
        }),
      MANAGED_PROFILE_REMOVAL_RETRIES,
      MANAGED_PROFILE_REMOVAL_RETRY_DELAY_MS,
    ).then(
      () => false,
      () => true,
    )
  }
  return { profileLeft, exitConfirmed }
}

/**
 * Gives any failure of the launch the {@link StudyError} contract: a {@link StudyError} passes unchanged; a lost connection or a browser that ended is `BROWSER_LOST`; anything else is `RUNTIME_FAILED`.
 * Called by {@link launchOwnedExtensionBrowser}'s outer catch, after the browser was closed. The raw CDP detail stays as the cause, with secrets masked and the extension root, the profile folder and the home directory hidden.
 * @param error - What the launch threw.
 * @param browserHadExited - Whether the browser process had ended before the close.
 * @param extensionRoot - The extension's root, hidden in the cause.
 * @param profile - The profile folder, when one was made; hidden in the cause.
 * @returns The error to throw.
 * @example
 * (await asLaunchFailure(new FlatCdpCommandError('Browser.getVersion', undefined, 'CDP disconnected'), false, '/work/ext', undefined)).code // => 'BROWSER_LOST'
 */
async function asLaunchFailure(
  error: unknown,
  browserHadExited: boolean,
  extensionRoot: string,
  profile: string | undefined,
): Promise<StudyError> {
  if (error instanceof StudyError) return error
  const detail =
    error instanceof FlatCdpCommandError ? error.detail : String(error)
  const cause = await maskLaunchDetail(detail, {
    runRoot: extensionRoot,
    storage: profile === undefined ? [] : [profile],
  })
  if (browserHadExited || isConnectionLost(error))
    return new StudyError(
      'BROWSER_LOST',
      'Chrome ended during the start.',
      cause,
    )
  return new StudyError(
    'RUNTIME_FAILED',
    'The extension browser could not be started.',
    cause,
  )
}

/**
 * Writes the spawned browser's pid into the profile's owned marker, retrying once.
 * Called by {@link launchOwnedExtensionBrowser} right after the spawn, because the orphan sweep stops the main browser only by this recorded pid.
 * @param write - The marker writer.
 * @param profile - The profile folder.
 * @param executable - The spawned executable.
 * @param pid - The spawned browser's pid.
 * @throws {@link StudyError} `RUNTIME_FAILED` when both writes fail; the write failure is the masked cause.
 * @example
 * await recordBrowserPid(writeOwnedBrowserMarker, '/tmp/codebook-browser-a', '/opt/chrome/chrome', 4242)
 */
async function recordBrowserPid(
  write: typeof writeOwnedBrowserMarker,
  profile: string,
  executable: string,
  pid: number,
): Promise<void> {
  const marker = { executable, pid }
  try {
    await write(profile, marker)
    return
  } catch {
    // One retry: a transient file error should not fail the launch.
  }
  try {
    await write(profile, marker)
  } catch (error) {
    const cause = await maskLaunchDetail(String(error), {
      runRoot: '',
      storage: [profile],
    })
    throw new StudyError(
      'RUNTIME_FAILED',
      "The run's test profile could not be prepared.",
      cause,
    )
  }
}

/**
 * Opens the run's surface target (and background `manifest.json` worker helper when needed) and ensures service workers are stopped before host-page injection so `content-script` startup messages are not killed mid-flight and the host page stays foreground-visible for screencast frames.
 */
async function openRunSurfaceTargets(
  session: Session,
  run: OwnedBrowserLaunchOptions['run'],
): Promise<{
  surfaceTargetId: string
  workerHostTargetId: string | undefined
  closedDuplicateSurfacePages: number
  waitingSurfaceUrl?: string
  surfaceAddress?: string
  releasePages?: () => Promise<void>
}> {
  const { cdp, extensionId } = session
  if (run.surface.kind === 'content-script') {
    let workerHostTargetId: string | undefined
    let closedDuplicateSurfacePages = 0
    if (run.needsWorkerHost === true) {
      const manifestUrl = `chrome-extension://${extensionId}/manifest.json`
      workerHostTargetId = readCdpString(
        await cdp.request('Target.createTarget', {
          url: manifestUrl,
          background: true,
        }),
        'targetId',
      )
      closedDuplicateSurfacePages += await closeDuplicateSurfacePages(
        session,
        manifestUrl,
        workerHostTargetId,
      )
    }
    // The run sends it to its address once it has its size ({@link attachSurface}).
    const surfaceTargetId = readCdpString(
      await cdp.request('Target.createTarget', { url: BLANK_PAGE_URL }),
      'targetId',
    )
    closedDuplicateSurfacePages += await closeDuplicateSurfacePages(
      session,
      run.surfaceUrl,
      surfaceTargetId,
    )
    return { surfaceTargetId, workerHostTargetId, closedDuplicateSurfacePages }
  }
  let closedDuplicateSurfacePages = 0
  // A popup opens from a blank tab, and a page the extension opened at its install may stand in the only one.
  if (run.surface.kind === 'popup' && !(await isControlPageBlank(session))) {
    await clearControlPage(session)
    closedDuplicateSurfacePages += 1
  }
  // The run keeps one surface: a copy that the extension opened itself, before the seed, goes away. It goes before the popup opens, which Chrome would close with it.
  closedDuplicateSurfacePages += await closeDuplicateSurfacePages(
    session,
    run.surfaceUrl,
  )
  const surface =
    run.surface.kind === 'popup'
      ? await openWaitingPopup(session, run.surfaceUrl, run.tab?.url)
      : await openWaitingPage(session, run.surfaceUrl)
  return {
    surfaceTargetId: surface.targetId,
    workerHostTargetId: undefined,
    closedDuplicateSurfacePages,
    waitingSurfaceUrl: waitingUrlOf(session),
    surfaceAddress: surface.address,
    releasePages: surface.releasePages,
  }
}

/**
 * Launches the browser a chrome-extension run owns, installs the extension, applies the seed and opens the surface, leaving every worker stopped for the debugger's attach.
 * Called when a chrome-extension run passes its pre-launch checks, in the phases `launching` to `attaching`; any failure closes what was started and removes the profile before it is thrown, and a stop accepted through `options.signal` ends the sequence before the next step.
 * @param options - The resolved run, the Chrome path, the profile root, the owner identity and an optional abort signal.
 * @param dependencies - The process, socket, timer, signals and sweep; the real ones in the product.
 * @returns The {@link OwnedExtensionBrowser} contract.
 * @throws {@link StudyError} with `CHROME_VERSION_UNSUPPORTED`, `CHROME_COMMAND_UNAVAILABLE`, `EXTENSION_LOAD_FAILED`, `EXTENSION_ID_MISMATCH`, `SEED_NOT_APPLIED`, `POPUP_NOT_OPENED` or `RUNTIME_FAILED`.
 * @example
 * const browser = await launchOwnedExtensionBrowser({ chromeExecutable, run, profileRoot: '/tmp', owner })
 * await browser.startWorker()
 * await browser.close() // => { profileLeft: false, exitConfirmed: true }
 */
export async function launchOwnedExtensionBrowser(
  options: OwnedBrowserLaunchOptions,
  dependencies: OwnedBrowserDependencies = REAL_OWNED_BROWSER_DEPENDENCIES,
): Promise<OwnedExtensionBrowser> {
  const started: {
    cdp?: FlatCdpConnection
    browser?: BrowserProcess
    profile?: string
    bridge?: CdpBridge
  } = {}
  let closing:
    Promise<{ profileLeft: boolean; exitConfirmed: boolean }> | undefined
  // Set before anything is ended, so a close the run asked for is never reported as a loss.
  let closeBegan = false
  const close = () => {
    closeBegan = true
    // js-debug's connection ends with the browser it leads to.
    void started.bridge?.close()
    return (closing ??= closeOwnedBrowser(started, dependencies))
  }
  const reportPhase = createPhaseReporter(options.onPhase)
  try {
    reportPhase('launching')
    assertNotStopped(options.signal)
    // Refuse an unsupported Chrome before anything is created or spawned.
    assertSupportedChromeVersion(
      await dependencies.readExecutableVersion(options.chromeExecutable),
    )
    assertNotStopped(options.signal)
    dependencies.startSweep(options.profileRoot, options.owner)
    started.profile = await prepareProfile(options)
    const profile = started.profile
    assertNotStopped(options.signal)
    started.browser = dependencies.spawnBrowser(
      options.chromeExecutable,
      browserArguments(profile),
    )
    // Record the pid beside the executable: the orphan sweep proves the main browser only by this pid, so a write that fails twice fails the launch.
    if (started.browser.pid !== undefined)
      await recordBrowserPid(
        dependencies.writeBrowserMarker ?? writeOwnedBrowserMarker,
        profile,
        options.chromeExecutable,
        started.browser.pid,
      )
    const endpoint = await waitForEndpoint(
      profile,
      started.browser,
      dependencies,
      options.signal,
    )
    const cdp = await dependencies.connect(
      endpoint,
      EXTENSION_CDP_COMMAND_TIMEOUT_MS,
    )
    started.cdp = cdp
    const chromeVersion = await readChromeVersion(cdp)
    // Defence: judge the browser that actually started, not only the executable's `--version`.
    assertSupportedChromeVersion(chromeVersion)
    const control = await attachControlSession(
      cdp,
      dependencies,
      options.signal,
    )
    const { extensionId } = options.run
    const session: Session = {
      cdp,
      chromeVersion,
      extensionId,
      controlTargetId: control.targetId,
      controlSessionId: control.sessionId,
      hasWorker: options.run.workerPath !== undefined,
      stoppedWorkersCount: 0,
      dependencies,
      signal: options.signal,
    }
    assertNotStopped(options.signal)
    reportPhase('installing')
    await installExtension(cdp, chromeVersion, options.run, profile)
    // A stop that lands while Chrome installs the worker fails the install for good, so the first stop waits for it, and a wait that runs out ends the launch before any stop.
    await enableWorkerDomainAndAwaitInstall(session)
    // What the extension does once at its install (defaults it stores) ends before its worker is stopped; the seed then comes after it, with no worker holding an older state.
    await waitForIdleWorker(session)
    assertNotStopped(options.signal)
    await stopExtensionWorkers(session, EXTENSION_STOP_WORKERS_BOUND_MS)
    await seedExtension(session, options.run.seed, options.typedValues)
    assertNotStopped(options.signal)
    reportPhase('opening')
    const opened = await openRunSurfaceTargets(session, options.run)
    const { surfaceTargetId, workerHostTargetId, closedDuplicateSurfacePages } =
      opened
    /** What lets the pages go that are held until the debugger is there. */
    const releases = opened.releasePages ? [opened.releasePages] : []
    assertNotStopped(options.signal)
    const lost = watchForLoss(cdp, started.browser, () => closeBegan)
    started.bridge = new CdpBridge(
      endpoint,
      (toBrowser) => new WorkerStartRules(extensionId, toBrowser),
      EXTENSION_BRIDGE_PAYLOAD_LIMIT_BYTES,
    )
    return {
      port: await started.bridge.listen(),
      extensionId,
      cdp,
      surfaceTargetId,
      ...(workerHostTargetId === undefined ? {} : { workerHostTargetId }),
      ...(opened.waitingSurfaceUrl === undefined
        ? {}
        : { waitingSurfaceUrl: opened.waitingSurfaceUrl }),
      surfaceAddress: opened.surfaceAddress ?? options.run.surfaceUrl,
      releasePages: async (): Promise<void> => {
        await Promise.all(releases.splice(0).map((release) => release()))
      },
      closedDuplicateSurfacePages,
      stoppedWorkersCount: session.stoppedWorkersCount,
      controlSessionId: control.sessionId,
      profile,
      startWorker: (deadlineAt, signal) =>
        startWorkerUntil(session, deadlineAt, signal),
      stopWorkers: async (boundMs): Promise<void> => {
        // The surface holds the script that would wake the worker, so it is held as well.
        releases.push(await holdOtherPages(session, workerHostTargetId))
        await stopExtensionWorkers(session, boundMs)
      },
      attachSurface: () =>
        attachSurface(cdp, surfaceTargetId, shownSurfaceOf(options.run)),
      acquireExtensionStorageSession: createExtensionStorageLeaseFactory(
        cdp,
        extensionId,
        workerHostTargetId,
      ),
      toolbarButton: () =>
        toolbarButtonOf(
          session,
          surfaceTargetId,
          options.run.surface.kind === 'content-script'
            ? workerHostTargetId
            : surfaceTargetId,
        ),
      onLost: lost,
      close,
    }
  } catch (error) {
    // Judge whether the browser was already gone before the close below ends it.
    const hadExited = Boolean(started.browser?.hasExited())
    const { profile } = started
    await close()
    throw await asLaunchFailure(error, hadExited, options.run.root, profile)
  }
}
