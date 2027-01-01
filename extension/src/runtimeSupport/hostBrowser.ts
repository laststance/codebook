import { constants as filesystemConstants } from 'node:fs'
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import * as vscode from 'vscode'

import {
  ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS,
  CHROME_BASIC_PASSWORD_STORE_ARGUMENT,
  MANAGED_PROFILE_OWNER_FILE,
  MANAGED_PROFILE_PREFIX,
  MANAGED_PROFILE_REMOVAL_RETRIES,
  MANAGED_PROFILE_REMOVAL_RETRY_DELAY_MS,
  PROCESS_LISTING_POLL_INTERVAL_MS_ON_WINDOWS,
  SECRET_FRAME_DRAIN_TIMEOUT_MS,
  SIGN_IN_PROFILE_DISK_CACHE_BYTES,
} from '../constants'
import type { RuntimeId } from '../domainTypes'
import { currentStorageOwner } from '../utils/currentStorageOwner'
import { currentUserName } from '../utils/currentUserName'
import type { EditorHost } from '../utils/editorHost'
import type { StorageOwnerIdentity } from '../utils/readRecordedOwner'
import { removeWithoutFollowing } from '../utils/removeWithoutFollowing'
import { retryWhileBusy } from '../utils/retryWhileBusy'

import type { BrowserViewport, BrowserViewportFactory } from './browserViewport'
import type { Cdp } from './cdp'
import {
  ACTIVE_TIMEOUT_MS,
  CAPTURE_TIMEOUT_MS,
  INTERFERENCE_DELAY_MS,
  POLL_INTERVAL_MS,
  type Scenario,
} from './constants'
import { CursorCdpBridge } from './cursorCdpBridge'
import type { SavedSessionRunLease } from './savedSessionTypes'
import type {
  SecretFrameGate,
  SecretFrameVerdict,
  SecretFrameWithholdReason,
} from './secretFrameGate'
import { awaitResponse } from './utils/awaitResponse'
import { errorWithPathHidden } from './utils/errorWithPathHidden'
import {
  hideSavedProfilePath,
  SAVED_PROFILE_PLACEHOLDER,
} from './utils/hideSavedProfilePath'
import type { ListedProcess } from './utils/listProcesses'
import { managedProfileRoot } from './utils/managedProfileRoot'
import type { PageSize } from './utils/pageMetricsOf'
import { profileProcesses } from './utils/profileProcesses'
import { removeAbandonedProfiles } from './utils/removeAbandonedProfiles'
import type { selectHost } from './utils/selectHost'
import { selectPageTarget } from './utils/selectPageTarget'
import { settleCleanup } from './utils/settleCleanup'
import { WaitTimeoutError } from './utils/waitTimeoutError'
import { waitUntil } from './utils/waitUntil'

export interface HostConfiguration {
  id: ReturnType<typeof selectHost>
  /** The editor the window runs in, which `codebook_status` shows the agent. `id` stays VS Code's for Devin Desktop and Antigravity, whose browser and layout paths are VS Code's; absent in a test's stand-in host. */
  editor?: EditorHost
  productVersion: string
  apiVersion: string
  commit: string
  endpointPath?: string
  browserBackend?: 'native' | 'managed'
  chrome?: { binary: string; version: string }
}
interface CursorCommandResult {
  success: boolean
  browserId?: string
  error?: string
}
interface CursorTabs {
  tabs: string[]
}
type RecordEvent = (type: string, detail?: unknown) => unknown
/** A managed run's own profile folder that its close could not remove, with the removal's error as text; the run shows it in its cleanup record. */
export type ProfileLeft = { profile: string; reason: string }

/**
 * Names the pause between two looks for a managed profile's processes ({@link profileProcesses}), each of which lists every process of the machine ({@link listProcesses}); called by {@link HostBrowser.attachViewport} for the owned Chrome's start and by {@link HostBrowser.close} for its exit.
 * @param platform - The system the editor runs on.
 * @returns
 * - On Windows, where each look starts a PowerShell scan of every process: {@link PROCESS_LISTING_POLL_INTERVAL_MS_ON_WINDOWS}, so the scans do not follow each other back to back
 * - On every other system, where `ps` answers in milliseconds: {@link POLL_INTERVAL_MS}
 * @example
 * profileProcessPollIntervalMs('win32') // => 500
 * profileProcessPollIntervalMs('linux') // => 50
 */
function profileProcessPollIntervalMs(platform: NodeJS.Platform): number {
  return platform === 'win32'
    ? PROCESS_LISTING_POLL_INTERVAL_MS_ON_WINDOWS
    : POLL_INTERVAL_MS
}

/** The sweep of abandoned profile folders that runs for each profile root in this editor's process, until it ends; every managed run of the root joins it ({@link sweepOfRoot}). */
const runningSweeps = new Map<string, Promise<string[]>>()

/**
 * Gives the sweep of abandoned profile folders for a root: the one that still runs, or a new one ({@link removeAbandonedProfiles}); called by {@link HostBrowser} once per managed launch.
 * Why per root: since a close waits for its sweep only {@link ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS}, a sweep can outlive its run, and the next run, a new {@link HostBrowser}, would start a second sweep of the same root beside it, which reads every marker's process start again (on Windows a query of up to 3 s each) and finds nothing the first does not remove.
 * @param root - The managed profile root.
 * @param owner - This process's owner identity, by which a new sweep judges the markers.
 * @returns The running sweep's promise, which gives the folders it removed and never rejects.
 * @example
 * await sweepOfRoot('/tmp', owner) // => ['/tmp/codebook-browser-a1b2c3']; a second call before it ended gives the same promise
 */
function sweepOfRoot(
  root: string,
  owner: StorageOwnerIdentity,
): Promise<string[]> {
  const running = runningSweeps.get(root)
  // A sweep of this root still runs: the launch joins it.
  if (running) return running
  const sweep = removeAbandonedProfiles(root, owner).finally(() => {
    runningSweeps.delete(root)
  })
  runningSweeps.set(root, sweep)
  return sweep
}

/**
 * Writes the owner marker into a managed run's profile folder, the proof by which a later run may remove the folder should this editor be killed before the run closes; called by {@link HostBrowser.launch} for its resolved folder and by {@link leaveUnresolvedProfileFolder} for a folder that could neither be resolved nor removed.
 * @param folder - The profile folder.
 * @param owner - The machine, the boot and the start of this process ({@link currentStorageOwner}).
 * @returns After the marker is written; it names this process, its owner identity, the operating-system user ({@link currentUserName}), whose sweep alone judges it, and the time.
 * @example
 * await writeOwnerMarker('/tmp/codebook-browser-a1b2c3', owner) // codebook-owner.json: { pid: 4242, hostname: 'workstation', user: 'learner', … }
 */
async function writeOwnerMarker(
  folder: string,
  owner: StorageOwnerIdentity,
): Promise<void> {
  const user = currentUserName()
  await writeFile(
    join(folder, MANAGED_PROFILE_OWNER_FILE),
    JSON.stringify({
      pid: process.pid,
      ...owner,
      ...(user !== undefined && { user }),
      createdAt: new Date().toISOString(),
    }),
  )
}

/**
 * Deals with a new profile folder whose real path cannot be read, and words the launch's failure by what happened to it; called by {@link madeProfileFolder}.
 * The folder is removed again at once, without following a link ({@link removeWithoutFollowing}). When the removal fails too (on Windows a file lock, `EPERM`), the folder gets its owner marker by the path it was made at, so a later sweep removes it once this editor has ended, also on a volume that resolves no path ({@link removeAbandonedProfiles} judges it by its listed path); when the marker cannot be written either, the sentence says that no later run will remove it.
 * @param made - The folder as `mkdtemp` made it.
 * @param owner - This process's owner identity, for the marker.
 * @param cause - The error of `realpath`.
 * @returns The sentence of the launch's failure.
 * @example
 * await leaveUnresolvedProfileFolder('R:\\codebook-browser-a1b2c3', owner, error)
 * // => "The managed browser's profile folder R:\\codebook-browser-a1b2c3 could not be resolved, so it was removed again and the browser was not started: Error: EISDIR: …"
 */
async function leaveUnresolvedProfileFolder(
  made: string,
  owner: StorageOwnerIdentity,
  cause: unknown,
): Promise<string> {
  const unresolved = `The managed browser's profile folder ${made} could not be resolved`
  const notStarted = `the browser was not started: ${String(cause)}`
  const removal = await removeWithoutFollowing(made).then(
    () => undefined,
    (error: unknown) => error,
  )
  if (removal === undefined)
    return `${unresolved}, so it was removed again and ${notStarted}`
  // A folder that stays gets its marker by the path it was made at, so a later sweep knows it.
  const marking = await writeOwnerMarker(made, owner).then(
    () => undefined,
    (error: unknown) => error,
  )
  if (marking === undefined)
    return `${unresolved} and could not be removed (${String(removal)}); it stays, marked as this editor's, so a later run removes it once this editor has ended, and ${notStarted}`
  return `${unresolved}, could not be removed (${String(removal)}) and could not be marked (${String(marking)}), so no later run removes it: remove it by hand. ${notStarted.charAt(0).toUpperCase()}${notStarted.slice(1)}`
}

/**
 * Makes a managed run's profile folder in its root and gives the folder's real path, by which Chrome and the debugger name it; called by {@link HostBrowser.launch} before it writes the folder's owner marker.
 * A folder whose real path cannot be read (on some Windows volumes, a RAM disk, a `subst` or a network drive, the system's own resolution fails) would have no marker and no path the run knows, so neither the close nor a later sweep would remove it: it is removed again, or marked when it cannot be removed ({@link leaveUnresolvedProfileFolder}), and the launch fails with a sentence that says which.
 * @param root - The managed profile root ({@link managedProfileRoot}).
 * @param owner - This process's owner identity, for the marker of a folder that stays.
 * @returns The real path of the new folder.
 * @throws When the folder cannot be made, or when its real path cannot be read: the error then says what became of the folder, and names it and the cause.
 * @example
 * await madeProfileFolder('/tmp', owner) // => '/private/tmp/codebook-browser-a1b2c3' on macOS
 */
async function madeProfileFolder(
  root: string,
  owner: StorageOwnerIdentity,
): Promise<string> {
  const made = await mkdtemp(join(root, MANAGED_PROFILE_PREFIX))
  try {
    return await realpath(made)
  } catch (error) {
    throw new Error(await leaveUnresolvedProfileFolder(made, owner, error), {
      cause: error,
    })
  }
}

/** Owns host-specific browser acquisition/reveal/cleanup for {@link ConfiguredBrowserRun}; correctness stays in the shared coordinator. @example await browser.launch(configuration, signal) */
export class HostBrowser {
  private tab?: vscode.Tab
  private readonly cursorIds = new Set<string>()
  private readonly ownerOptions: { ownerAgentId: string }
  private bridge?: CursorCdpBridge
  private readonly acquisitions = new Set<Promise<unknown>>()
  private closing = false
  private managedProfile?: string
  /** The hold on the learner's saved-session folder when this run opens it ({@link useSavedProfile}); the folder is then never made, marked or removed here, and no journal record names its path. */
  private savedLease?: SavedSessionRunLease
  /** The whole `--host-resolver-rules=…` switch of a declared `reverseProxy` host ({@link pinHost}); absent for every other run. */
  private hostResolverRule?: string
  /** The spellings of the saved folder (the lease's path and its real path), by which journal records and errors hide it. */
  private savedFolders: string[] = []
  /** The processes {@link proveOwnedChrome} found, kept so the proof is made and journaled once. */
  private ownedProof?: ListedProcess[]
  /** Set once this run's profile folder is gone, so that a repeated {@link close} neither looks for its processes nor removes it again. */
  private managedProfileRemoved = false
  private leftProfile?: ProfileLeft
  private viewport?: BrowserViewport
  private secretFrameGate?: SecretFrameGate
  /** The sweep of the profile folders a killed editor left, started by a managed {@link launch} without waiting for it ({@link startAbandonedProfileSweep}) and awaited by {@link close} for at most {@link ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS}; it never rejects, and none is started once the browser is closing. */
  private abandonedProfileSweep?: Promise<void>
  /** Set once {@link close} stopped waiting for a sweep that was still running: the run's journal is complete then, and the sweep's later result is not journaled. */
  private sweepOutlivedClose = false

  /**
   * @param profileRoot - The directory in which a managed run creates its profile folder and looks for folders a killed editor left; tests name a directory of their own. Left out, a managed run uses this user's directory ({@link managedProfileRoot}: the shared `/tmp` on macOS and Linux, the user's own local application data folder on Windows).
   */
  constructor(
    private readonly host: HostConfiguration,
    private readonly runId: RuntimeId,
    private readonly url: string,
    private readonly record: RecordEvent,
    private readonly scenario: Scenario,
    private readonly fail: (reason: string) => void = () => undefined,
    private readonly createViewport?: BrowserViewportFactory,
    private readonly profileRoot?: string,
  ) {
    this.ownerOptions = { ownerAgentId: `codebook-${runId}` }
  }

  /**
   * Names the directory of this run's managed profile folder and of the folders a killed editor left, the same for both; read by {@link launch} for the profile folder and by {@link startAbandonedProfileSweep} for the sweep, so both use the same directory; only a managed browser reads it.
   * @returns The directory a test named; else this user's directory of {@link managedProfileRoot} on this system.
   * @example this.managedRoot // => '/tmp' on Linux, 'C:\Users\learner\AppData\Local\Codebook\browser-profiles' on Windows
   */
  private get managedRoot(): string {
    return (
      this.profileRoot ??
      managedProfileRoot(process.platform, {
        environment: process.env,
        homeDirectory: homedir,
      })
    )
  }

  /**
   * Names the managed profile folder the last {@link close} could not remove, for the run's cleanup record; read by {@link ConfiguredBrowserRun} in its view.
   * A folder that stays is no failed release: the browser's processes are gone, or the listing failed and the close could not check them (`browser.managed-exit-unverified`); the folder keeps its owner marker, so a later run removes it once this editor has ended.
   * @returns
   * - `undefined` when the run has no managed profile, has not closed yet, or its folder was removed
   * - The folder and the removal's error when the folder is still there
   * @example
   * browser.profileLeft // => { profile: '/tmp/codebook-browser-a1b2c3', reason: 'Error: EACCES: permission denied, rmdir …' }
   */
  get profileLeft(): ProfileLeft | undefined {
    return this.leftProfile
  }

  /** Starts a real debugger using the selected host route, invoked once during run preparation; a managed launch that was not cancelled while its owner was read starts the removal of the profile folders a killed editor left ({@link startAbandonedProfileSweep}) without waiting for it, and marks its own folder as this process's. @example await browser.launch({ name: 'codebook run', type: 'editor-browser', request: 'launch' }, signal) */
  async launch(
    configuration: vscode.DebugConfiguration,
    signal: AbortSignal,
  ): Promise<void> {
    // Owned browser debugging must not open the Debug Console over the application and Study panes.
    let debugConfiguration: vscode.DebugConfiguration = {
      ...configuration,
      internalConsoleOptions: 'neverOpen',
    }
    if (this.host.browserBackend === 'managed') {
      const runtimeExecutable = await this.prepareManagedChrome(signal)
      signal.throwIfAborted()
      if (this.closing) throw new Error('Owned browser is closing')
      // The fresh listing and the removal of stale Chrome locks come right before the launch, after the viewport and the dev server took their time.
      await this.openSavedProfile(signal)
      debugConfiguration = {
        ...debugConfiguration,
        type: 'pwa-chrome',
        request: 'launch',
        runtimeExecutable,
        runtimeArgs: this.managedRuntimeArgs(),
        userDataDir: this.managedProfile,
        cleanUp: 'wholeBrowser',
        browserLaunchLocation: 'workspace',
      }
    } else if (this.host.id === 'cursor') {
      const bridgePort = await this.bridgeCursorPage(signal)
      debugConfiguration = {
        ...debugConfiguration,
        type: 'pwa-chrome',
        request: 'attach',
        address: '127.0.0.1',
        port: bridgePort,
        urlFilter: this.url,
        targetSelection: 'automatic',
      }
    }
    signal.throwIfAborted()
    await this.startOwnedDebugger(debugConfiguration, signal)
    if (
      (this.host.id === 'vscode' || this.host.browserBackend === 'managed') &&
      this.scenario === 'cancel-browser'
    ) {
      await this.reveal(signal)
      this.record('fault.browser-acquisition-held')
      await delay(INTERFERENCE_DELAY_MS, undefined, { signal })
    }
  }

  /**
   * Starts the debugger session of a prepared browser and waits until the editor accepted it; called last by {@link launch}.
   * @param debugConfiguration - The complete configuration of the selected host route.
   * @param signal - The run's cancellation; a launch that was issued is still drained ({@link drainAcquisitions}).
   * @throws When the editor refused the session.
   * @example await this.startOwnedDebugger({ name: 'codebook run', type: 'pwa-chrome', request: 'attach', port: 9222 }, signal)
   */
  private async startOwnedDebugger(
    debugConfiguration: vscode.DebugConfiguration,
    signal: AbortSignal,
  ): Promise<void> {
    // Owned fixed builds never require saving unrelated learner documents before launch.
    const launching = this.trackAcquisition(
      vscode.debug.startDebugging(
        undefined,
        {
          ...debugConfiguration,
          internalConsoleOptions: 'neverOpen',
        },
        {
          suppressSaveBeforeStart: true,
        },
      ),
    )
    if (this.scenario === 'cancel-attach') {
      this.record('fault.attach-acquisition-held')
      // Even a cancelled hold must drain the already-issued launch before releasing its sessions.
      await delay(INTERFERENCE_DELAY_MS, undefined, { signal }).catch(
        () => undefined,
      )
    }
    const launched = await awaitResponse(launching, 'owned debugger launch')
    signal.throwIfAborted()
    if (!launched)
      throw new Error(
        `${this.host.id} rejected the ${debugConfiguration.type} debugger`,
      )
    this.record('host.debugger-started', {
      host: this.host.id,
      type: debugConfiguration.type,
    })
  }

  /**
   * Prepares everything a managed Chrome needs before its debugger starts: checks the executable, starts the sweep of abandoned profile folders, makes this run's own folder and the App viewport; called by {@link launch}.
   * @param signal - The run's cancellation.
   * @returns The Chrome executable to launch.
   * @throws When Chrome is missing or cannot be run, or the browser is closing.
   * @example await this.prepareManagedChrome(signal) // => '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
   */
  private async prepareManagedChrome(signal: AbortSignal): Promise<string> {
    if (!this.host.chrome)
      throw new Error('Managed Chrome installation is missing')
    const runtimeExecutable =
      this.scenario === 'missing-browser'
        ? '/codebook-missing-chrome'
        : this.host.chrome.binary
    // js-debug opens a modal for missing executables; reject before an interactive launch is acquired.
    await access(runtimeExecutable, filesystemConstants.X_OK).catch((error) => {
      throw new Error(`Managed Chrome executable unavailable: ${String(error)}`)
    })
    signal.throwIfAborted()
    const owner = await currentStorageOwner()
    // A launch cancelled while its owner was read removes nothing and creates nothing.
    signal.throwIfAborted()
    if (this.closing) throw new Error('Owned browser is closing')
    this.startAbandonedProfileSweep(owner)
    await this.makeManagedProfile(owner)
    signal.throwIfAborted()
    await this.prepareViewport(signal)
    return runtimeExecutable
  }

  /**
   * Makes the App viewport a managed browser is shown in and adopts it; called by {@link prepareManagedChrome} once the profile folder is made.
   * @param signal - The run's cancellation: a viewport that finishes after it is closed at once.
   * @example await this.prepareViewport(signal)
   */
  private async prepareViewport(signal: AbortSignal): Promise<void> {
    const { BrowserViewport } = await import('./browserViewport.js')
    signal.throwIfAborted()
    // Keep the raw preparation tracked after request cancellation so a late native viewport cannot escape cleanup.
    const preparingViewport = this.trackAcquisition(
      Promise.resolve()
        .then(() => {
          signal.throwIfAborted()
          if (this.closing) throw new Error('Owned browser is closing')
          return this.createViewport
            ? this.createViewport(
                this.runId,
                this.record,
                this.fail,
                this.scenario,
                signal,
              )
            : new BrowserViewport(
                this.runId,
                this.record,
                this.fail,
                this.scenario,
              )
        })
        .then((viewport) => {
          this.viewport = viewport
          // The accepting request can be gone while the native resource still finishes creating.
          if (this.closing || signal.aborted) this.closeViewport()
        }),
    )
    await awaitResponse(
      preparingViewport,
      'owned App viewport preparation',
      signal,
    )
  }

  /**
   * Opens the app in a Cursor browser tab of this run and puts the bridge between that one target and the debugger; called by {@link launch} for Cursor's own browser.
   * @param signal - The run's cancellation.
   * @returns The bridge's port, which the debugger attaches to.
   * @throws When Cursor lacks a browser command or its debugging endpoint, or no single target shows the app.
   * @example await this.bridgeCursorPage(signal) // => 50312
   */
  private async bridgeCursorPage(signal: AbortSignal): Promise<number> {
    await this.requireCursorCommands(signal)
    const origin = `http://127.0.0.1:${await this.readCursorEndpointPort()}`
    signal.throwIfAborted()
    await awaitResponse(this.createCursorTab(), 'Cursor browser creation')
    signal.throwIfAborted()
    if (this.scenario === 'cancel-browser') {
      this.record('fault.browser-acquisition-held')
      await delay(INTERFERENCE_DELAY_MS, undefined, { signal })
    }
    if (this.scenario === 'ambiguous-target')
      await this.duplicateCursorTarget(origin, signal)
    const target = await this.uniqueCursorTarget(origin, signal)
    this.record('browser.target-discovered', target)
    this.bridge = new CursorCdpBridge(
      await this.readCursorDebuggerUrl(origin, signal),
      target.id,
      this.record,
    )
    return this.bridge.listen()
  }

  /** Requires every browser command of Cursor this browser uses, before a tab is opened; called by {@link bridgeCursorPage}. @throws The first missing command's name. @example await this.requireCursorCommands(signal) */
  private async requireCursorCommands(signal: AbortSignal): Promise<void> {
    const commands = await awaitResponse(
      vscode.commands.getCommands(true),
      'Cursor browser capabilities',
      signal,
    )
    const required = ['newTab', 'selectTab', 'closeTab', 'listTabs'].map(
      (operation) => `cursor.browserView.${operation}`,
    )
    if (this.scenario === 'missing-capability') {
      required.push('codebook.deliberately-missing-browser')
      this.record('fault.capability-missing')
    }
    for (const command of required)
      if (!commands.includes(command))
        throw new Error(`Missing Cursor browser capability: ${command}`)
  }

  /** Reads the port of Cursor's debugging endpoint from the descriptor the host configuration names; called by {@link bridgeCursorPage}. @throws When there is no descriptor or it names no port. @example await this.readCursorEndpointPort() // => 9222 */
  private async readCursorEndpointPort(): Promise<number> {
    if (this.scenario === 'missing-endpoint')
      this.record('fault.endpoint-missing')
    if (!this.host.endpointPath || this.scenario === 'missing-endpoint')
      throw new Error('Cursor debugging endpoint descriptor is missing')
    const endpoint: unknown = JSON.parse(
      await readFile(this.host.endpointPath, 'utf8'),
    )
    if (
      !endpoint ||
      typeof endpoint !== 'object' ||
      !('port' in endpoint) ||
      typeof endpoint.port !== 'number' ||
      !Number.isInteger(endpoint.port) ||
      endpoint.port <= 0
    )
      throw new Error('Invalid Cursor debugging endpoint descriptor')
    return endpoint.port
  }

  /** Asks Cursor's debugging endpoint for its targets or its version, each request bounded. @example await this.askCursorEndpoint(origin, 'version', signal) */
  private askCursorEndpoint(
    origin: string,
    question: 'list' | 'version',
    signal: AbortSignal,
  ): Promise<Response> {
    return fetch(`${origin}/json/${question}`, {
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(CAPTURE_TIMEOUT_MS),
      ]),
    })
  }

  /**
   * Opens the app in a second tab, for the `ambiguous-target` scenario: the search for the one target must then refuse. Called by {@link bridgeCursorPage}.
   * The native tab command returns before Chromium finishes navigation, so the actual duplicate targets are observed first.
   * @example await this.duplicateCursorTarget(origin, signal)
   */
  private async duplicateCursorTarget(
    origin: string,
    signal: AbortSignal,
  ): Promise<void> {
    const duplicate = await awaitResponse(
      this.createCursorTab(),
      'duplicate owned browser creation',
    )
    await waitUntil(
      async () => {
        const response = await this.askCursorEndpoint(origin, 'list', signal)
        const targets: unknown = await response.json()
        try {
          selectPageTarget(targets, this.url)
          return false
        } catch (error) {
          if (!String(error).includes('Ambiguous application browser targets'))
            throw error
          this.record('fault.duplicate-targets-observed', targets)
          return true
        }
      },
      'duplicate page navigation',
      ACTIVE_TIMEOUT_MS,
      signal,
    )
    this.record('fault.duplicate-target-created', { browserId: duplicate })
  }

  /** Waits until exactly one target of Cursor's browser shows the app, and journals each change of the target list; called by {@link bridgeCursorPage}. @throws When several targets show it, the endpoint refuses, or none shows it in time. @example (await this.uniqueCursorTarget(origin, signal)).id */
  private uniqueCursorTarget(origin: string, signal: AbortSignal) {
    let previousTargets = ''
    return waitUntil(
      async () => {
        const response = await this.askCursorEndpoint(origin, 'list', signal)
        if (!response.ok)
          throw new Error(
            `Cursor debugging endpoint returned ${response.status}`,
          )
        const targets: unknown = await response.json()
        const serialized = JSON.stringify(targets)
        if (serialized !== previousTargets) {
          this.record('browser.targets-observed', targets)
          previousTargets = serialized
        }
        return selectPageTarget(targets, this.url)
      },
      'unique Cursor page target',
      ACTIVE_TIMEOUT_MS,
      signal,
    )
  }

  /** Reads the browser-level debugger address of Cursor's endpoint, which must still be the endpoint the tab was found at; called by {@link bridgeCursorPage}. @throws When the endpoint names no address or another host. @example await this.readCursorDebuggerUrl('http://127.0.0.1:9222', signal) // => 'ws://127.0.0.1:9222/devtools/browser/3f9a' */
  private async readCursorDebuggerUrl(
    origin: string,
    signal: AbortSignal,
  ): Promise<string> {
    const response = await this.askCursorEndpoint(origin, 'version', signal)
    const version: { webSocketDebuggerUrl?: string } = await response.json()
    if (
      !version.webSocketDebuggerUrl ||
      `http://${new URL(version.webSocketDebuggerUrl).host}` !== origin
    )
      throw new Error('Cursor upstream debugging endpoint changed')
    return version.webSocketDebuggerUrl
  }

  /**
   * Starts the removal of the profile folders a killed editor left ({@link removeAbandonedProfiles}) beside a managed run's start, which does not wait for it; called by {@link prepareManagedChrome} once its owner is read and its signal is still not aborted.
   * This run's own folder is never removed by the sweep, because its marker names this running process. The sweep never fails the launch, and {@link close} waits for it at most {@link ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS} ({@link awaitSweepWithinBound}) before it removes this run's own folder.
   * A browser that is closing starts none: its close may already have passed the step that waits for a sweep, and a sweep started after it would outlive the run. A browser starts at most one sweep, and a launch whose root has a sweep running, one that outlived an earlier run's close, joins it instead of starting another ({@link sweepOfRoot}).
   * @param owner - The machine, the boot and the start of this process, by which a folder's marker is judged.
   * @example
   * this.startAbandonedProfileSweep(await currentStorageOwner()) // journal, once the sweep ended: browser.abandoned-profiles-removed { profiles: ['/tmp/codebook-browser-a1b2c3'] }
   */
  private startAbandonedProfileSweep(owner: StorageOwnerIdentity): void {
    if (this.closing || this.abandonedProfileSweep) return
    this.abandonedProfileSweep = sweepOfRoot(this.managedRoot, owner)
      .then((abandoned) => {
        // A sweep that outlived the run's close journals nothing into the run that already ended.
        if (abandoned.length && !this.sweepOutlivedClose)
          this.record('browser.abandoned-profiles-removed', {
            profiles: abandoned,
          })
      })
      .catch(() => undefined)
  }

  /** Binds the owned viewport only after {@link ConfiguredBrowserRun} identifies the exact child/page and gave it its size. @example await browser.attachViewport(cdp, signal, { width: 390, height: 844 }) */
  async attachViewport(
    cdp: Cdp,
    signal: AbortSignal,
    pageSize: PageSize,
  ): Promise<void> {
    if (!this.viewport || !this.managedProfile) return
    await this.proveOwnedChrome(signal)
    this.record(
      'browser.runtime-version',
      await cdp.request('Browser.getVersion', undefined),
    )
    if (this.secretFrameGate)
      this.viewport.setSecretFrameGate(this.secretFrameGate)
    await this.viewport.attach(cdp, signal, pageSize)
  }

  /**
   * Pins the declared `reverseProxy` host to the address Codebook checked, for every Chrome this browser launches (API 1.40): the managed arguments carry the rule next to the headless and pipe switches.
   * Called by {@link ConfiguredBrowserRun} once the gate resolved the host, before {@link launch}; {@link managedRuntimeArgs} appends it next to the headless and pipe switches. Only the declared host is mapped, never `localhost`, so the learner's own `::1`-only API stays reachable.
   * @param rule - The whole `--host-resolver-rules=MAP <host> <address>` switch from {@link hostResolverRuleOf}.
   * @throws When the browser is not a managed one or already launched.
   * @example browser.pinHost(hostResolverRuleOf('app.example.test', '127.0.0.1'))
   */
  pinHost(rule: string): void {
    if (this.host.browserBackend !== 'managed' || this.managedProfile)
      throw new Error('A host pin needs a managed browser before launch')
    this.hostResolverRule = rule
  }

  /**
   * Makes the next launch open the learner's saved-session folder instead of a fresh profile; called by {@link ConfiguredBrowserRun} once, before {@link launch}, for a run admitted with the saved session.
   * The folder is held by the lease: this browser never makes, marks or removes it, adds the disk-cache cap to Chrome's arguments, and journals it only as {@link SAVED_PROFILE_PLACEHOLDER}.
   * @param lease - The run's hold on the folder; `prepareForLaunch` runs right before the launch, and `release` stays with the caller until {@link close} confirmed Chrome's exit.
   * @throws When the browser is not a managed one or already launched.
   * @example browser.useSavedProfile(admission.lease)
   */
  useSavedProfile(lease: SavedSessionRunLease): void {
    if (this.host.browserBackend !== 'managed' || this.managedProfile)
      throw new Error('A saved profile needs a managed browser before launch')
    this.savedLease = lease
    // The lease's path is hidden from the first step on; the launch adds the real path before it touches the folder.
    this.savedFolders = [lease.profile]
  }

  /**
   * Records the launched Chrome's process in the saved session's marker, so a later window can stop an orphan this run leaves when the editor dies; called by {@link ConfiguredBrowserRun} right after {@link launch} of a saved profile.
   * Proves the main Chrome process first (its command line names the folder and the pipe), and does nothing for a fresh profile.
   * @param signal - Ends the wait when the run stops.
   * @throws When no main Chrome process of the folder shows up, or the proof fails.
   * @example await browser.recordSavedBrowser(signal)
   */
  async recordSavedBrowser(signal: AbortSignal): Promise<void> {
    const lease = this.savedLease
    if (!lease || !this.managedProfile) return
    const processes = await this.proveOwnedChrome(signal)
    // The browser process is the one without a --type switch; its helpers have one.
    const main = processes.find((owned) => !/\s--type=/.test(owned.command))
    if (!main || !this.host.chrome)
      throw new Error('The saved-session Chrome main process was not found')
    const marker = { executable: this.host.chrome.binary, pid: main.pid }
    // A failed marker write names the file inside the saved folder.
    await this.withSavedPathHidden(() => lease.recordBrowser(marker))
  }

  /**
   * Hides the saved folder's path in a text or a record's detail when this run opened one; a fresh profile's text passes unchanged.
   * @param text - A journal text or an error's words.
   * @example this.hidden('chrome --user-data-dir=/x/y') // => 'chrome --user-data-dir=<saved-session>' for a saved profile
   */
  private hidden(text: string): string {
    return this.savedLease
      ? hideSavedProfilePath(text, this.savedFolders)
      : text
  }

  /**
   * Runs a step whose failure can name the saved folder and rethrows that failure with the folder hidden ({@link errorWithPathHidden}), so no chat error or `run.failed` record names where the learner's session lives; a fresh profile's failure, and one that names no folder, passes unchanged.
   * Called by {@link openSavedProfile} for the lease's preparation, by {@link recordSavedBrowser} for the marker write and by {@link proveOwnedChrome} for the listing and the port file read.
   * @param step - The step.
   * @returns What the step returned.
   * @throws The step's failure, its words without the saved folder.
   * @example await this.withSavedPathHidden(() => lease.prepareForLaunch()) // EACCES on Default/Preferences => "EACCES: permission denied, open '<saved-session>/Default/Preferences'"
   */
  private async withSavedPathHidden<Value>(
    step: () => Promise<Value>,
  ): Promise<Value> {
    try {
      return await step()
    } catch (error) {
      throw errorWithPathHidden(error, (text) => this.hidden(text))
    }
  }

  /**
   * Starts the fresh listing and the clean-up of stale locks the lease owns, then names the folder for the run; called by {@link launch} right before the debugger starts.
   * @param signal - Ends the work when the run stops.
   */
  private async openSavedProfile(signal: AbortSignal): Promise<void> {
    const lease = this.savedLease
    // A fresh profile was made by makeManagedProfile; nothing to open.
    if (!lease) return
    // Both spellings are known before the folder is touched, so a failure of its preparation is hidden by either.
    const real = await realpath(lease.profile).catch(() => lease.profile)
    this.savedFolders = [lease.profile, real]
    await this.withSavedPathHidden(() => lease.prepareForLaunch())
    signal.throwIfAborted()
    this.managedProfile = lease.profile
    // No path: the record says only that the run opened its saved session.
    this.record('browser.saved-session-profile', { chrome: this.host.chrome })
  }

  /**
   * Waits for the owned Chrome's processes and proves the declared pipe and the absent debugging port; the proof is made once and journaled once.
   * Called by {@link attachViewport} and, for a saved profile, by {@link recordSavedBrowser} right after the launch.
   * @param signal - Ends the wait when the run stops.
   * @returns The processes that name the profile folder.
   * @throws When Chrome does not use the pipe, or exposes a port; a failed listing or port file read of a saved profile names its folder only as {@link SAVED_PROFILE_PLACEHOLDER}.
   */
  private async proveOwnedChrome(
    signal: AbortSignal,
  ): Promise<ListedProcess[]> {
    this.ownedProof ??= await this.withSavedPathHidden(() =>
      this.observeOwnedChrome(signal),
    )
    return this.ownedProof
  }

  /**
   * Makes the proof {@link proveOwnedChrome} keeps: lists the processes that name the profile folder until one shows up, checks the pipe and the absent port, and journals them.
   * @param signal - Ends the wait when the run stops.
   * @returns The processes that name the profile folder.
   * @throws When no process shows up in time, the listing or the port file read fails, Chrome does not use the pipe, or it exposes a port.
   * @example await this.observeOwnedChrome(signal) // => [{ pid: 4242, command: 'chrome --remote-debugging-pipe --user-data-dir=/tmp/codebook-browser-a1b2c3' }]
   */
  private async observeOwnedChrome(
    signal: AbortSignal,
  ): Promise<ListedProcess[]> {
    const profile = this.managedProfile!
    const processes = await waitUntil(
      async () => {
        const observed = await profileProcesses(profile)
        return observed.length ? observed : undefined
      },
      'owned Chrome process',
      ACTIVE_TIMEOUT_MS,
      signal,
      profileProcessPollIntervalMs(process.platform),
    )
    if (
      !processes.some((process) =>
        process.command.includes('--remote-debugging-pipe'),
      ) ||
      processes.some((process) =>
        process.command.includes('--remote-debugging-port'),
      )
    )
      throw new Error('Owned Chrome is not using the declared debugging pipe')
    const portFile = await readFile(
      join(profile, 'DevToolsActivePort'),
      'utf8',
    ).catch((error) => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (portFile !== undefined)
      throw new Error(
        'Owned Chrome unexpectedly exposed a browser debugging port',
      )
    this.record('browser.managed-processes', {
      // A saved profile's command lines name the folder; the journal keeps the placeholder.
      processes: processes.map((owned) => ({
        ...owned,
        command: this.hidden(owned.command),
      })),
      pipe: true,
      devToolsPortFileAbsent: true,
    })
    return processes
  }

  /**
   * Sets the gate the owned viewport's frames pass once a secret was sent; it takes effect when the viewport attaches.
   * Called by {@link ConfiguredBrowserRun} before it attaches the viewport.
   * @param gate - The run's {@link SecretFrameGate}.
   * @example browser.setSecretFrameGate(gate)
   */
  setSecretFrameGate(gate: SecretFrameGate): void {
    this.secretFrameGate = gate
  }

  /** Connects immutable captured pixels to an exact renderer acknowledgement in managed mode. @example await browser.presentCapture(png, 'paused-1') */
  async presentCapture(
    data: string,
    phase: string,
  ): Promise<{ epoch: string; id: number; hash: string } | undefined> {
    return this.viewport?.present(data, phase)
  }

  /** Gives the picture that the page drew last ({@link BrowserViewport.lastPicture}). Called by {@link ConfiguredBrowserRun} for a stop at which the page can draw no new one. @example browser.lastPicture()?.data */
  lastPicture(): ReturnType<BrowserViewport['lastPicture']> {
    return this.viewport?.lastPicture()
  }

  /**
   * Forwards actual phase response pixels to optional recording before reveal/storage can delay them, through the run's secret frame gate.
   * @param requestedAtMs - When the screenshot was requested.
   * @returns `pass`, or a withheld verdict (`drop`, `drop-cross-origin-frame`) when the gate withheld the image.
   * @example if ((await browser.recordCapture(data, 'before', startedAt)) !== 'pass') markWithheld()
   */
  async recordCapture(
    data: string,
    phase: string,
    requestedAtMs: number,
  ): Promise<SecretFrameVerdict> {
    if (this.viewport)
      return this.viewport.recordCapture(data, phase, requestedAtMs)
    // Without a viewport there is no recorder; the gate still decides whether the image may be kept.
    return (
      (await this.secretFrameGate?.admitCapture(requestedAtMs, Date.now())) ??
      'pass'
    )
  }

  /** Declares a time without pictures in the recording ({@link BrowserViewport.declareGap}). Called by {@link ConfiguredBrowserRun} when the page comes to another site. @example browser.declareGap('another-site') */
  declareGap(reason: SecretFrameWithholdReason): void {
    this.viewport?.declareGap(reason)
  }

  /** Lets Chrome draw a page that stands still once more, after a moment ({@link BrowserViewport.drawAgain}). Called by {@link ConfiguredBrowserRun} when the page is back from another site. @example browser.drawAgain(50) */
  drawAgain(afterMs: number): void {
    this.viewport?.drawAgain(afterMs)
  }

  /**
   * Ends the recording's history while the page is still alive: queued images get their secret check within {@link SECRET_FRAME_DRAIN_TIMEOUT_MS}, later stream frames are discarded.
   * Called by {@link ConfiguredBrowserRun} at the start of cleanup, before sessions and the viewport close.
   * @example await browser.endRecordingHistory()
   */
  async endRecordingHistory(): Promise<void> {
    await this.viewport?.endHistory(SECRET_FRAME_DRAIN_TIMEOUT_MS)
  }

  /** Retires only viewport pause presentation; debugger control remains in {@link ConfiguredBrowserRun}. @example browser.resumeViewport() */
  resumeViewport(): void {
    this.viewport?.resume()
  }

  /** Retains raw acquisitions beyond request deadlines so {@link drainAcquisitions} cannot certify an unknown resource state. @example this.trackAcquisition(startDebugging()) */
  private trackAcquisition<Value>(
    acquisition: PromiseLike<Value>,
  ): Promise<Value> {
    const pending = Promise.resolve(acquisition)
    this.acquisitions.add(pending)
    void pending.then(
      () => this.acquisitions.delete(pending),
      () => this.acquisitions.delete(pending),
    )
    return pending
  }

  /** Adopts native tab handles even after a timeout; {@link launch} owns the request while late teardown owns release. @example await this.createCursorTab() */
  private createCursorTab(): Promise<string> {
    return this.trackAcquisition(
      Promise.resolve(
        vscode.commands.executeCommand<CursorCommandResult>(
          'cursor.browserView.newTab',
          this.url,
          { agentId: this.ownerOptions.ownerAgentId },
        ),
      ).then(async (created) => {
        if (!created?.success || !created.browserId)
          throw new Error(`Cursor browser creation failed: ${created?.error}`)
        this.cursorIds.add(created.browserId)
        this.record('browser.created', {
          host: this.host.id,
          browserId: created.browserId,
          duringCleanup: this.closing,
        })
        // The original request may have timed out and its cleanup may already have failed closed.
        if (this.closing)
          await awaitResponse(
            vscode.commands.executeCommand(
              'cursor.browserView.closeTab',
              created.browserId,
              this.ownerOptions,
            ),
            'late owned Cursor browser close',
          )
        return created.browserId
      }),
    )
  }

  /** Prevents cleanup success while non-cancellable creation can still produce resources, called before stopping owned sessions. @example await browser.drainAcquisitions() */
  async drainAcquisitions(): Promise<void> {
    this.closing = true
    await awaitResponse(
      Promise.allSettled(this.acquisitions),
      'owned browser and debugger acquisitions',
    )
  }

  /** Reveals the exact owned app after preparation or continuation, without adopting focused tabs. @example await browser.reveal(signal) */
  async reveal(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted()
    if (this.viewport) {
      await this.viewport.reveal(signal)
      return
    }
    if (this.host.id === 'cursor') await this.revealCursorTab(signal)
    else await this.revealEditorTab(signal)
  }

  /** Selects this run's tab of Cursor's browser, for {@link reveal}. @throws When this run has no tab, or Cursor cannot select it. @example await this.revealCursorTab(signal) */
  private async revealCursorTab(signal: AbortSignal): Promise<void> {
    const browserId = [...this.cursorIds][0]
    if (!browserId) throw new Error('Owned Cursor browser is missing')
    await this.selectCursorTab(browserId, signal)
    this.record('browser.revealed', { browserId })
  }

  /** Brings one tab of Cursor's browser to the front. @throws With Cursor's own reason when it cannot. @example await this.selectCursorTab(browserId, signal) */
  private async selectCursorTab(
    browserId: string,
    signal: AbortSignal,
  ): Promise<void> {
    const selected = await awaitResponse(
      vscode.commands.executeCommand<CursorCommandResult>(
        'cursor.browserView.selectTab',
        browserId,
        this.ownerOptions,
      ),
      'owned Cursor browser reveal',
      signal,
    )
    if (!selected?.success)
      throw new Error(`Owned Cursor browser disappeared: ${selected?.error}`)
  }

  /** Finds the tab js-debug opened for this run's browser: the one a former reveal adopted, else the one that carries the run's name. Polled by {@link revealEditorTab}. @example this.findOwnedTab()?.tab.label // => 'codebook 3f9a1b2c' */
  private findOwnedTab():
    { group: vscode.TabGroup; tab: vscode.Tab } | undefined {
    for (const group of vscode.window.tabGroups.all) {
      const tab = group.tabs.find((candidate) =>
        this.tab
          ? candidate === this.tab
          : candidate.label === `codebook ${this.runId.slice(0, 8)}`,
      )
      if (tab) return { group, tab }
    }
    return undefined
  }

  /** Brings the editor's own browser tab of this run to the front of the first group, for {@link reveal}. @throws When no such tab shows up in time, or it stands in another group. @example await this.revealEditorTab(signal) */
  private async revealEditorTab(signal: AbortSignal): Promise<void> {
    const browser = await waitUntil(
      () => this.findOwnedTab(),
      'owned browser tab',
      ACTIVE_TIMEOUT_MS,
      signal,
    )
    this.tab = browser.tab
    if (browser.group.viewColumn !== vscode.ViewColumn.One)
      throw new Error(
        'Codebook expects its owned browser in the first editor group',
      )
    await awaitResponse(
      vscode.commands.executeCommand('workbench.action.focusFirstEditorGroup'),
      'browser group focus',
      signal,
    )
    const index = browser.group.tabs.indexOf(browser.tab)
    if (index < 0)
      throw new Error('Owned browser tab disappeared before reveal')
    await awaitResponse(
      vscode.commands.executeCommand(
        'workbench.action.openEditorAtIndex',
        index,
      ),
      'owned browser reveal',
      signal,
    )
    signal.throwIfAborted()
    this.record('browser.revealed', { title: browser.tab.label, index })
  }

  /** Releases known handles even if acquisition is unresolved, waits for the sweep of abandoned profile folders its launch started, then removes a managed run's own profile folder; {@link ConfiguredBrowserRun} can retry incomplete teardown, and a folder that stays is no failure of it ({@link profileLeft}). @example await browser.close() */
  async close(): Promise<void> {
    this.closing = true
    const failures = await settleCleanup([
      {
        description: 'owned viewport close',
        release: (): void => this.closeViewport(),
      },
      {
        description: 'owned CDP bridge close',
        release: async (): Promise<void> => {
          if (this.bridge)
            await awaitResponse(this.bridge.close(), 'owned CDP bridge close')
          this.bridge = undefined
        },
      },
      {
        description: 'known owned browser tabs',
        release: (): Promise<void> => this.closeTabs(),
      },
      {
        description: 'pending browser acquisitions',
        release: (): Promise<void> => this.drainAcquisitions(),
      },
      {
        description: 'late owned viewport close',
        release: (): void => this.closeViewport(),
      },
      // A launch may reveal its editor after the first sweep; check again after acquisition settles.
      {
        description: 'late owned browser tabs',
        release: (): Promise<void> => this.closeTabs(),
      },
      {
        description: 'owned Chrome process exit',
        release: async (): Promise<void> => {
          // A folder an earlier close removed has no processes to look for, and looking would fail on the missing path.
          if (!this.managedProfile || this.managedProfileRemoved) return
          const profile = this.managedProfile
          try {
            // Each look lists every process of the machine; on Windows the looks are spaced out (profileProcessPollIntervalMs).
            await waitUntil(
              async () => (await profileProcesses(profile)).length === 0,
              'owned Chrome profile processes exited',
              ACTIVE_TIMEOUT_MS,
              undefined,
              profileProcessPollIntervalMs(process.platform),
            )
          } catch (error) {
            // Processes still there at the bound are a failed release. A listing that cannot be made proves nothing either way: the close goes on, so the folder this run made is removed and never left behind, also on a machine where no listing ever succeeds.
            if (error instanceof WaitTimeoutError) throw error
            this.record('browser.managed-exit-unverified', {
              profile: this.journaledProfile(profile),
              reason: this.hidden(String(error)),
            })
            // A saved profile's lease is released only on a confirmed exit: an unverifiable listing is a cleanup failure, the lease is kept and Stop retries.
            if (this.savedLease)
              throw new Error(
                'The saved-session Chrome exit could not be confirmed',
              )
            return
          }
          this.record('browser.managed-exit-verified', {
            profile: this.journaledProfile(profile),
            remainingProcesses: 0,
          })
        },
      },
      // The sweep a managed launch started is waited for within its bound; it never rejects, so it adds no failure.
      {
        description: 'abandoned profile sweep',
        release: (): Promise<void> => this.awaitSweepWithinBound(),
      },
    ])
    if (failures.length)
      throw new Error(`Browser cleanup incomplete: ${failures.join('; ')}`)
    // Only here every acquisition has ended and the wait for the browser's exit is over: the exit was verified, or the listing failed and it could not be checked (AD22); the folder goes either way, its marker last, so a folder Chrome still holds stays marked for a later sweep.
    await this.removeManagedProfile()
    this.record('browser.cleanup-verified', {
      host: this.host.id,
      remainingOwnedTabs: 0,
    })
  }

  /**
   * Makes this run's own profile folder and marks it as this editor's, journaling it; does nothing for a saved profile, which the setup made and the lease holds, so nothing of it is made, marked or journaled by path here.
   * Called by {@link prepareManagedChrome} once its owner is read.
   * @param owner - This process's owner identity, for the marker.
   * @example await this.makeManagedProfile(owner) // journal: browser.managed-profile
   */
  private async makeManagedProfile(owner: StorageOwnerIdentity): Promise<void> {
    if (this.savedLease) return
    const root = this.managedRoot
    // The root of Windows (below the user's local application data folder) is made at the first run; /tmp is always there.
    await mkdir(root, { recursive: true })
    this.managedProfile = await madeProfileFolder(root, owner)
    // The marker is the proof by which a later run may remove this folder, should this editor be killed before the run closes.
    await writeOwnerMarker(this.managedProfile, owner)
    this.record('browser.managed-profile', {
      profile: this.managedProfile,
      chrome: this.host.chrome,
    })
  }

  /**
   * Names the switches of the managed Chrome launch: a headless browser on the debugging pipe, plus the disk-cache cap for the saved session's folder and the declared host's pin.
   * Called by {@link launch}.
   * @returns The `runtimeArgs` of the debugger configuration.
   * @example this.managedRuntimeArgs() // => ['--headless=new', '--remote-debugging-pipe', '--password-store=basic']
   */
  private managedRuntimeArgs(): string[] {
    return [
      '--headless=new',
      '--remote-debugging-pipe',
      // Chrome never waits on a locked Linux keyring for its cookie key, so the first page load reaches the app (Cycle 0139).
      CHROME_BASIC_PASSWORD_STORE_ARGUMENT,
      // The saved folder keeps the learner's session; its cache is capped so it does not grow with every run.
      ...(this.savedLease
        ? [`--disk-cache-size=${SIGN_IN_PROFILE_DISK_CACHE_BYTES}`]
        : []),
      // The pin maps only the declared host (never `localhost`, D19), so D78 stays true: no rule hides the learner's own `::1`-only API; the `[::1]` forwarder keeps the app's own port owned.
      ...(this.hostResolverRule === undefined ? [] : [this.hostResolverRule]),
    ]
  }

  /**
   * Names the profile in a journal record: its path for a made folder, the placeholder for the saved session's folder.
   * @param profile - The folder.
   */
  private journaledProfile(profile: string): string {
    return this.savedLease ? SAVED_PROFILE_PLACEHOLDER : profile
  }

  /**
   * Waits for the sweep of abandoned profile folders a managed launch started, for at most {@link ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS}; called by {@link close} after its wait for the browser's exit, whether that exit was verified or, with a failed listing, could not be checked.
   * Why bounded: on Windows each judgement of a folder can cost a PowerShell query of up to 3 s, so a root with many leftovers would hold the close for minutes. A sweep that is still running at the bound goes on in the background; the folders it has not judged stay for the next sweep, and its later result is not journaled into this run (`browser.abandoned-profile-sweep-left-running` says that it outlived the close).
   * @returns Once the sweep ended or the bound passed; at once without a sweep.
   * @example
   * await this.awaitSweepWithinBound() // after 2 s at most
   */
  private async awaitSweepWithinBound(): Promise<void> {
    const sweep = this.abandonedProfileSweep
    if (!sweep) return
    const bound = new AbortController()
    const ended = await Promise.race([
      sweep.then(() => true),
      delay(ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS, false, {
        signal: bound.signal,
      }),
    ])
    // The bound's timer goes with the wait, so no timer outlives a sweep that ended first.
    bound.abort()
    if (ended) return
    this.sweepOutlivedClose = true
    this.record('browser.abandoned-profile-sweep-left-running', {
      waitedMs: ABANDONED_PROFILE_SWEEP_CLOSE_WAIT_MS,
    })
  }

  /**
   * Retires the current viewport during {@link close} and after cancelled preparation in {@link launch}, retaining a failed close for retry.
   * @example this.closeViewport() // the same retired viewport is not closed again by the late cleanup sweep
   */
  private closeViewport(): void {
    const viewport = this.viewport
    viewport?.close()
    // A release callback must not clear a successor installed during the retired viewport's close.
    if (this.viewport === viewport) this.viewport = undefined
  }

  /**
   * Removes this run's own profile folder once the close's wait for the browser's exit is over, so that a run leaves nothing in the profile root; called by {@link close} after every release succeeded, outside the release list. The exit is verified then, or, when the process listing failed, could not be checked (AD22): the folder is removed all the same, so no folder is left that no later close or sweep (both need the listing) would remove.
   * A folder that cannot be removed is journaled as `browser.managed-profile-left` and kept for {@link profileLeft}; it is never a failed release, so the run's outcome and the next start are not affected. A removed folder is remembered, which makes a repeated close a no-op here.
   * The folder is removed by {@link removeWithoutFollowing} with its owner marker ({@link MANAGED_PROFILE_OWNER_FILE}) as the entry that goes last, as the sweep removes a folder: a removal that stops at a file Chrome still holds, or one this user may not remove, leaves a folder that keeps its marker, which a later sweep removes once the file is free. The recursive `rm` of Node.js would remove the marker beside the entry that refuses, and the folder would stay unknown to every sweep. A busy answer is tried again, after 100, 200 and 300 ms ({@link retryWhileBusy}), as `rm` did with its retries, for a file Windows still holds a moment after the browser ended.
   * @example
   * await this.removeManagedProfile() // journal: browser.managed-profile-removed { profile: '/tmp/codebook-browser-a1b2c3' }
   */
  private async removeManagedProfile(): Promise<void> {
    // The learner's saved session is never removed by a run, on any path: only the removal command, under the store's lock, deletes it.
    if (this.savedLease) return
    if (!this.managedProfile || this.managedProfileRemoved) return
    const profile = this.managedProfile
    try {
      // The marker goes last, so a folder that stays keeps it for a later sweep.
      await retryWhileBusy(
        () =>
          removeWithoutFollowing(profile, {
            lastEntry: MANAGED_PROFILE_OWNER_FILE,
          }),
        MANAGED_PROFILE_REMOVAL_RETRIES,
        MANAGED_PROFILE_REMOVAL_RETRY_DELAY_MS,
      )
      this.managedProfileRemoved = true
      this.leftProfile = undefined
      this.record('browser.managed-profile-removed', { profile })
    } catch (error) {
      this.leftProfile = { profile, reason: String(error) }
      this.record('browser.managed-profile-left', this.leftProfile)
    }
  }

  /** Closes and observes only recorded/uniquely named tabs before and after acquisition draining in {@link close}. @example await this.closeTabs() */
  private async closeTabs(): Promise<void> {
    if (this.host.browserBackend === 'managed') return
    if (this.host.id === 'cursor') {
      const failures = await settleCleanup(
        [...this.cursorIds].map((browserId) => ({
          description: 'owned Cursor browser close',
          release: () =>
            awaitResponse(
              vscode.commands.executeCommand(
                'cursor.browserView.closeTab',
                browserId,
                this.ownerOptions,
              ),
              'owned Cursor browser close',
            ),
        })),
      )
      const tabs = await awaitResponse(
        vscode.commands.executeCommand<CursorTabs>(
          'cursor.browserView.listTabs',
          this.ownerOptions,
        ),
        'Cursor browser cleanup inspection',
      )
      if (!tabs || !Array.isArray(tabs.tabs))
        throw new Error('Cursor browser cleanup could not be observed')
      for (const browserId of this.cursorIds)
        if (!tabs.tabs.includes(browserId)) this.cursorIds.delete(browserId)
      if (this.cursorIds.size)
        failures.push('Owned Cursor browser remains after cleanup')
      if (failures.length) throw new Error(failures.join('; '))
    } else {
      // A cancelled launch may have created a tab before the normal reveal adopted its handle.
      const tabs = vscode.window.tabGroups.all
        .flatMap((group) => group.tabs)
        .filter(
          (tab) =>
            tab === this.tab ||
            tab.label === `codebook ${this.runId.slice(0, 8)}`,
        )
      const failures = await settleCleanup(
        tabs.map((tab) => ({
          description: 'owned VS Code browser close',
          release: () =>
            awaitResponse(
              vscode.window.tabGroups.close(tab),
              'owned VS Code browser close',
            ),
        })),
      )
      if (
        vscode.window.tabGroups.all.some((group) =>
          group.tabs.some((tab) => tabs.includes(tab)),
        )
      )
        failures.push('Owned VS Code browser remains after cleanup')
      if (failures.length) throw new Error(failures.join('; '))
      this.tab = undefined
    }
  }
}
