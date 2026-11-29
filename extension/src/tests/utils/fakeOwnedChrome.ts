import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import type { FlatCdpConnection } from '../../chromeExtensionContracts'
import { FlatCdpCommandError } from '../../runtimeSupport/flatCdpConnection'
import type {
  BrowserProcess,
  OwnedBrowserDependencies,
} from '../../runtimeSupport/ownedExtensionBrowser'

/** One command the fake browser received. */
export type RecordedCommand = {
  method: string
  params: Record<string, unknown>
  sessionId?: string
}

/** What a test changes about the fake browser's behaviour. */
export type FakeOwnedChromeBehaviour = {
  /** The id `Extensions.loadUnpacked` answers. */
  loadedId: string
  /** A method that answers with CDP's method-not-found error. */
  missingMethod?: string
  /** `Extensions.loadUnpacked` rejects with this message. */
  loadRejection?: string
  /** What `Extensions.getStorageItems` answers instead of the stored data. */
  storedData?: Record<string, unknown>
  /** Whether `Extensions.triggerAction` opens the popup. */
  popupOpens: boolean
  /** Runs when a command arrives, before it is answered. */
  onCommand?: (command: RecordedCommand) => void
  /** A method that rejects with this error every time it is sent (an unmapped command's failure, a lost connection). */
  rejectMethod?: { method: string; error: Error }
  /** The first `ServiceWorker.stopAllWorkers` answers nothing in time, as Chrome may while a worker registers. */
  stopTimesOutOnce?: boolean
  /** `ServiceWorker.stopAllWorkers` answers but the worker keeps running. */
  stopLeavesWorker?: boolean
  /** The worker starts again when the action opens the popup (the extension's own startup work). */
  workerStartsWithPopup?: boolean
  /** The spawned browser ends at once and never publishes `DevToolsActivePort`. */
  exitsAtSpawn?: boolean
  /** What `<chrome> --version` prints; defaults to a supported Chrome. */
  executableVersionText?: string
  /** What `Browser.getVersion` answers as `product`; defaults to a supported Chrome. */
  browserProduct?: string
  /** Pages the extension opens itself once it is installed (an install handler's tab), by url; `Target.closeTarget` closes them. */
  extensionOwnPages?: string[]
  /** A page opened with `Target.createTarget` stays listed for this many `Target.getTargets` looks after `Target.closeTarget`, and a popup that `Extensions.triggerAction` opens meanwhile is dismissed, as Chrome 157 does. */
  closingPageListedForLooks?: number
  /** How long the fake takes to answer a command: one sent with a shorter timeout fails as `timed out`, as a real Chrome's answer arrives too late for it. Unset, every timeout is met. */
  answerLatencyMs?: number
  /** The first this many `ServiceWorker.startWorker` commands answer success and start nothing, as Chrome does when the registration has no active version yet. */
  ignoredStarts?: number
  /** A command for which this answers `true` is never answered: it fails as `timed out` after its own timeout. */
  neverAnswers?: (command: RecordedCommand) => boolean
  /** A virtual clock: the dependencies' `now` reads it and every `sleep` and every unanswered command advances it, so a bounded wait runs in no real time. */
  clock?: { now(): number; advance(ms: number): void }
  /**
   * The statuses the fake reports for the extension's worker version as `ServiceWorker.workerVersionUpdated` on the session that enabled the ServiceWorker domain, each once the virtual clock has run `afterMs` past `ServiceWorker.enable`.
   * The fake looks for due reports while it answers the enable (before its answer, as Chrome reports the versions it already knows) and each time the clock advances, so a report after 0 ms needs `clock`. Unset, the version is reported `activated` during the enable, as a worker Chrome installed at once; an empty list reports no version.
   */
  workerVersionReports?: { afterMs: number; status: string }[]
}

/** One `ServiceWorker.stopAllWorkers` as the fake saw it arrive. */
export type FakeWorkerStop = {
  /** How long after `ServiceWorker.enable` it arrived on the virtual clock: 0 without a clock, `NaN` before the enable. */
  afterEnableMs: number
  /** The worker version status the fake had reported last, `none` while it had reported none. */
  versionStatus: string
}

/** The fake browser as a test sees it. */
export type FakeOwnedChrome = {
  dependencies: OwnedBrowserDependencies
  commands: RecordedCommand[]
  spawned: { executable: string; args: string[] }[]
  /** The executables whose `--version` was read, in order. */
  versionReads: string[]
  /** The signals sent to the browser process, in order. */
  signals: (NodeJS.Signals | 0)[]
  closed: () => boolean
  /** The pids and group ids (negative) the browser was signalled through, in order. */
  signalledIds: number[]
  /** Ends the CDP connection from the browser's side, as a crashed or killed Chrome does. */
  dropConnection: () => void
  /** Ends the browser process without a signal from the launch, as a crash does. */
  crashProcess: () => void
  /** Every `ServiceWorker.stopAllWorkers` that arrived, in order, with the time since the enable and the worker version status reported by then. */
  workerStops: FakeWorkerStop[]
}

/**
 * Builds a virtual clock for {@link FakeOwnedChromeBehaviour.clock}: the fake's sleeps and unanswered commands advance it, so a bounded wait of seconds takes no real time.
 * @returns The clock, reading 1000 ms at first.
 * @example
 * const clock = virtualClock()
 * clock.advance(500)
 * clock.now() // => 1500
 */
export function virtualClock(): NonNullable<FakeOwnedChromeBehaviour['clock']> {
  let nowMs = 1_000
  return {
    now: (): number => nowMs,
    advance: (ms: number): void => {
      nowMs += ms
    },
  }
}

/** Copies a JSON value with the keys of every object in sorted order, as Chrome returns storage. */
function sortedKeys(value: unknown): Record<string, unknown> {
  const sort = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(sort)
    if (typeof node !== 'object' || node === null) return node
    return Object.fromEntries(
      Object.entries(node)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, child]) => [key, sort(child)]),
    )
  }
  const sorted = sort(value)
  return typeof sorted === 'object' && sorted !== null && !Array.isArray(sorted)
    ? Object.fromEntries(Object.entries(sorted))
    : {}
}

/**
 * Builds a stand-in for Chrome's process and its browser-level CDP endpoint, enough for the owned launch: targets, flat sessions, extension install, workers and the reports of their version, storage and the popup.
 * @param behaviour - What differs from a healthy Chrome.
 * @returns The dependencies to hand the launch and what the fake saw.
 * @example
 * const chrome = fakeOwnedChrome({ loadedId: 'abc', popupOpens: true })
 * await launchOwnedExtensionBrowser(options, chrome.dependencies)
 */
export function fakeOwnedChrome(
  behaviour: FakeOwnedChromeBehaviour,
): FakeOwnedChrome {
  const commands: RecordedCommand[] = []
  const spawned: FakeOwnedChrome['spawned'] = []
  const versionReads: string[] = []
  const signals: (NodeJS.Signals | 0)[] = []
  const signalledIds: number[] = []
  let stopTimeoutsLeft = behaviour.stopTimesOutOnce ? 1 : 0
  let workerRunning = true
  let startsLeftToIgnore = behaviour.ignoredStarts ?? 0
  let popupOpen = false
  let connectionClosed = false
  let alive = true
  const storage: Record<string, unknown> = {}
  const sessions = new Map<string, string>()
  let targetCount = 0
  let installed = false
  const closedTargets = new Set<string>()
  // Pages made by `Target.createTarget`: the looks left before a closed one leaves the list (Infinity while open).
  const createdPages = new Map<string, { url: string; looksLeft: number }>()
  const eventListeners = new Map<
    string,
    Set<(params: Record<string, unknown>, sessionId?: string) => void>
  >()
  // The worker version reports still to come, oldest first, and the status reported last.
  const versionReportsLeft = [
    ...(behaviour.workerVersionReports ?? [
      { afterMs: 0, status: 'activated' },
    ]),
  ]
  let reportedVersionStatus = 'none'
  // Set by the first `ServiceWorker.enable`: the session the reports go to and the clock reading they count from.
  let serviceWorkerDomain:
    { sessionId: string | undefined; enabledAt: number } | undefined
  const workerStops: FakeWorkerStop[] = []

  /** How long the ServiceWorker domain has been enabled on the virtual clock: 0 without a clock, `NaN` before the enable. */
  const msSinceEnable = (): number =>
    serviceWorkerDomain === undefined
      ? Number.NaN
      : (behaviour.clock?.now() ?? 0) - serviceWorkerDomain.enabledAt

  /** Sends each worker version report whose time has come since the enable, oldest first, as Chrome reports a version's change on the session that enabled the domain. */
  const reportDueVersionStatuses = (): void => {
    if (serviceWorkerDomain === undefined) return
    let next = versionReportsLeft[0]
    // Every due report goes out once and in order; a later one waits for the clock.
    while (next !== undefined && next.afterMs <= msSinceEnable()) {
      versionReportsLeft.shift()
      reportedVersionStatus = next.status
      const report = {
        versions: [
          {
            versionId: '0',
            registrationId: '0',
            scriptURL: `chrome-extension://${behaviour.loadedId}/worker.js`,
            status: next.status,
            runningStatus: next.status === 'redundant' ? 'stopped' : 'running',
          },
        ],
      }
      for (const listener of [
        ...(eventListeners.get('ServiceWorker.workerVersionUpdated') ?? []),
      ])
        listener(report, serviceWorkerDomain.sessionId)
      next = versionReportsLeft[0]
    }
  }

  /** Lets time pass on the virtual clock, when there is one, and sends the worker version reports that came due. */
  const passTime = (ms: number): void => {
    behaviour.clock?.advance(ms)
    reportDueVersionStatuses()
  }

  const answer = (command: RecordedCommand): Record<string, unknown> => {
    const { method, params, sessionId } = command
    if (method === behaviour.rejectMethod?.method)
      throw behaviour.rejectMethod.error
    if (method === behaviour.missingMethod)
      throw new FlatCdpCommandError(method, -32601, `'${method}' wasn't found`)
    switch (method) {
      case 'Browser.getVersion':
        return { product: behaviour.browserProduct ?? 'Chrome/156.0.0.1' }
      case 'Target.getTargets':
        return { targetInfos: listTargets(params) }
      case 'Target.attachToTarget': {
        const targetId = String(params.targetId)
        const session = `session-${targetId}`
        sessions.set(session, targetId)
        return { sessionId: session }
      }
      case 'Target.createTarget': {
        const targetId = `created-${++targetCount}-${String(params.url)}`
        createdPages.set(targetId, {
          url: String(params.url),
          looksLeft: Number.POSITIVE_INFINITY,
        })
        return { targetId }
      }
      case 'Target.closeTarget': {
        closedTargets.add(String(params.targetId))
        const page = createdPages.get(String(params.targetId))
        if (page) page.looksLeft = behaviour.closingPageListedForLooks ?? 0
        return { success: true }
      }
      case 'Extensions.loadUnpacked':
        if (behaviour.loadRejection !== undefined)
          throw new FlatCdpCommandError(
            method,
            -32600,
            behaviour.loadRejection.replace('<root>', String(params.path)),
          )
        installed = true
        return { id: behaviour.loadedId }
      case 'ServiceWorker.enable':
        // Chrome reports the versions it already knows while it enables the domain, before its answer.
        serviceWorkerDomain ??= {
          sessionId,
          enabledAt: behaviour.clock?.now() ?? 0,
        }
        reportDueVersionStatuses()
        return {}
      case 'ServiceWorker.stopAllWorkers':
        workerStops.push({
          afterEnableMs: msSinceEnable(),
          versionStatus: reportedVersionStatus,
        })
        if (stopTimeoutsLeft > 0) {
          stopTimeoutsLeft -= 1
          throw new FlatCdpCommandError(method, undefined, 'timed out')
        }
        workerRunning = Boolean(behaviour.stopLeavesWorker)
        return {}
      case 'ServiceWorker.startWorker':
        if (startsLeftToIgnore > 0) startsLeftToIgnore -= 1
        else workerRunning = true
        return {}
      case 'Extensions.setStorageItems':
        assertExtensionPage(sessionId)
        Object.assign(storage, params.values)
        return {}
      case 'Extensions.getStorageItems':
        assertExtensionPage(sessionId)
        // Chrome answers the keys of every object sorted.
        return { data: sortedKeys(behaviour.storedData ?? storage) }
      case 'Extensions.triggerAction':
        // Chrome 157 dismisses a popup that opens while a closed page is still listed.
        popupOpen =
          behaviour.popupOpens &&
          ![...createdPages.values()].some(({ looksLeft }) => looksLeft > 0)
        if (behaviour.workerStartsWithPopup) workerRunning = true
        return {}
      default:
        return {}
    }
  }

  /** The storage commands answer only on a session of an extension-origin page (TZ2). */
  const assertExtensionPage = (sessionId: string | undefined): void => {
    const target = sessionId === undefined ? undefined : sessions.get(sessionId)
    if (target === undefined || !target.includes('chrome-extension://'))
      throw new FlatCdpCommandError(
        'Extensions.storage',
        -32000,
        'Extension not found.',
      )
  }

  const listTargets = (params: Record<string, unknown>) => {
    if (Array.isArray(params.filter))
      return [{ targetId: 'tab-1', type: 'tab', url: 'about:blank' }]
    const closingPages = [...createdPages.entries()]
      .filter(([, { looksLeft }]) => looksLeft > 0)
      .map(([targetId, { url }]) => ({ targetId, type: 'page', url }))
    // Each look moves a closing page one step toward leaving the list.
    for (const page of createdPages.values())
      if (Number.isFinite(page.looksLeft) && page.looksLeft > 0)
        page.looksLeft -= 1
    const targets = [
      { targetId: 'page-1', type: 'page', url: 'about:blank' },
      ...closingPages,
      // The extension's own pages are listed before a popup, as tabs opened earlier are.
      ...(installed
        ? (behaviour.extensionOwnPages ?? [])
            .map((url, index) => ({
              targetId: `own-${index + 1}`,
              type: 'page',
              url,
            }))
            .filter((page) => !closedTargets.has(page.targetId))
        : []),
      ...(workerRunning
        ? [
            {
              targetId: 'worker-1',
              type: 'service_worker',
              url: `chrome-extension://${behaviour.loadedId}/worker.js`,
            },
          ]
        : []),
      ...(popupOpen
        ? [
            {
              targetId: 'popup-1',
              type: 'page',
              url: `chrome-extension://${behaviour.loadedId}/popup.html`,
            },
          ]
        : []),
    ]
    return targets
  }

  const closeListeners = new Set<() => void>()
  const exitListeners = new Set<() => void>()
  const endConnection = (): void => {
    connectionClosed = true
    for (const listener of [...closeListeners]) listener()
    closeListeners.clear()
  }
  const endProcess = (): void => {
    alive = false
    for (const listener of [...exitListeners]) listener()
    exitListeners.clear()
  }
  const connection: FlatCdpConnection = {
    request: async (method, params, sessionId, timeoutMs) => {
      const command: RecordedCommand = {
        method,
        params,
        ...(sessionId !== undefined && { sessionId }),
      }
      commands.push(command)
      behaviour.onCommand?.(command)
      if (behaviour.neverAnswers?.(command)) {
        passTime(timeoutMs ?? 10_000)
        throw new FlatCdpCommandError(method, undefined, 'timed out')
      }
      // A command whose timeout is shorter than the fake's answer time is lost, as the connection's own timer would drop it.
      if (
        behaviour.answerLatencyMs !== undefined &&
        timeoutMs !== undefined &&
        timeoutMs < behaviour.answerLatencyMs
      )
        throw new FlatCdpCommandError(method, undefined, 'timed out')
      return answer(command)
    },
    on: (method, listener) => {
      const listeners = eventListeners.get(method) ?? new Set()
      listeners.add(listener)
      eventListeners.set(method, listeners)
      return () => listeners.delete(listener)
    },
    onClose: (listener) => {
      closeListeners.add(listener)
      return () => closeListeners.delete(listener)
    },
    close: endConnection,
  }

  const browser: BrowserProcess = {
    pid: 987_654,
    hasExited: () => !alive,
    onExit: (listener) => {
      exitListeners.add(listener)
    },
  }

  return {
    commands,
    spawned,
    versionReads,
    signals,
    signalledIds,
    closed: () => connectionClosed,
    dropConnection: endConnection,
    crashProcess: endProcess,
    workerStops,
    dependencies: {
      readExecutableVersion: async (executable) => {
        versionReads.push(executable)
        return behaviour.executableVersionText ?? 'Google Chrome 156.0.8078.74'
      },
      spawnBrowser: (executable, args) => {
        spawned.push({ executable, args })
        if (behaviour.exitsAtSpawn) {
          alive = false
          return browser
        }
        const profileSwitch = args.find((arg) =>
          arg.startsWith('--user-data-dir='),
        )
        const profile = profileSwitch?.slice('--user-data-dir='.length) ?? ''
        // Chrome publishes its endpoint as the profile's DevToolsActivePort.
        writeFileSync(
          join(profile, 'DevToolsActivePort'),
          '45678\n/devtools/browser/fake\n',
        )
        return browser
      },
      connect: async () => connection,
      ...(behaviour.clock !== undefined && { now: behaviour.clock.now }),
      sleep: async (ms): Promise<void> => passTime(ms),
      stopper: {
        platform: 'linux',
        signal: (pid, signal): void => {
          signals.push(signal)
          if (signal !== 0) signalledIds.push(pid)
          if (signal === 'SIGTERM' || signal === 'SIGKILL') alive = false
          // The null signal throws once the process is gone, as the system does.
          if (signal === 0 && !alive) throw new Error('ESRCH')
        },
        taskkill: async () => undefined,
        sleep: async () => undefined,
      },
      startSweep: () => undefined,
    },
  }
}
