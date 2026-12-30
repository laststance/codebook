import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'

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

/** When the fake sends the worker version reports that are due as the ServiceWorker domain is enabled: before its answer to `ServiceWorker.enable`, or after it. */
export type WorkerVersionReportOrder = 'before-answer' | 'after-answer'

/** What a test changes about the fake browser's behaviour. */
export type FakeOwnedChromeBehaviour = {
  /** The id `Extensions.loadUnpacked` answers. */
  loadedId: string
  /** A method that answers with CDP's method-not-found error. */
  missingMethod?: string
  /** `Extensions.loadUnpacked` rejects with this message. */
  loadRejection?: string
  /** The `chrome` an extension's own page has, which the seed's calls are made on; a permitted storage and bookmarks when left out. */
  chromeApi?: Record<string, unknown>
  /** The first this many looks at a page opened with `Target.createTarget` meet its first empty document, which has no `chrome.*` functions. */
  emptyDocumentLooks?: number
  /** The worker's heap at each `Runtime.getHeapUsage`, in order; the last figure repeats. A worker that does nothing when left out. */
  workerHeap?: number[]
  /** The first this many `Extensions.triggerAction` commands are refused because their tab shows in no window. */
  windowlessTabs?: number
  /** The first this many popups close as soon as somebody attaches to them, as Chrome 154 does while another browser starts. */
  vanishingPopups?: number
  /** Whether `Extensions.triggerAction` opens the popup. */
  popupOpens: boolean
  /** What stands behind the address of the popup that the manifest names, such as `#/home`. */
  popupRoute?: string
  /** How far a page of a site opened with `Target.createTarget` gets; empty for one that never opens, as a file that Chrome loads down. Loaded when left out. */
  siteState?: 'interactive' | ''
  /** The address that a page of a site gives itself as soon as it has loaded, as a router does. */
  siteMovesTo?: string
  /** The popup that the extension set itself, when it is not the manifest's; empty for none. */
  popupAddress?: string
  /** The popups that the extension set for one tab alone, by the tab's id. */
  tabPopups?: Record<number, string>
  /** The address of a tab that the seed left in front of the empty first one. */
  tabInFront?: string
  /** Another tab that shows the page opened for the popup, listed before that page's own one: in another window's front, behind, or in front of the same window until Codebook's page is brought forward. */
  twinTab?: 'in-front' | 'behind' | 'in-front-at-first'
  /** The tabs of all windows; the popup stands over the last one. One tab, 11, when left out. */
  tabIds?: number[]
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
   * The statuses the fake reports for worker versions as `ServiceWorker.workerVersionUpdated` on the session that enabled the ServiceWorker domain, each once the virtual clock has run `afterMs` past `ServiceWorker.enable`. A report names the extension's own `worker.js` as version `0` unless it gives its own `versionId` (a second version) or `scriptURL` (another origin's worker).
   * The reports due at the enable go out as {@link FakeOwnedChromeBehaviour.enableReportOrder} says, later ones as time passes, so a report after 0 ms needs `clock`. Unset, the version is reported `activated` at the enable, as a worker Chrome installed at once; an empty list reports no version.
   */
  workerVersionReports?: {
    afterMs: number
    status: string
    /** The version's id; `0` when left out. */
    versionId?: string
    /** The version's script; the extension's own `worker.js` when left out. */
    scriptURL?: string
  }[]
  /**
   * When the reports due at `ServiceWorker.enable` go out. `after-answer`, the default, holds them until time next passes (the next `sleep`, or a command never answered), which is after the fake answered the enable: Chromium most likely sends them only once it has read its stored registrations. `before-answer` sends them while the fake answers the enable, before its answer.
   */
  enableReportOrder?: WorkerVersionReportOrder
}

/** One `ServiceWorker.stopAllWorkers` as the fake saw it arrive. */
export type FakeWorkerStop = {
  /** How long after `ServiceWorker.enable` it arrived on the virtual clock: 0 without a clock, `NaN` before the enable. */
  afterEnableMs: number
  /** The status the fake had reported last for each worker version, by version id, another origin's included; empty while it had reported none. */
  versionStatuses: Record<string, string>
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
  /** Every `chrome.*` call made in the extension's own page while {@link FakeOwnedChromeBehaviour.chromeApi} is left out, in order. */
  seedCalls: { method: string; arguments: unknown[] }[]
  /** Every popup set, in order; one for a single tab stands behind the tab's id. */
  popupsSet: string[]
  /** Every `ServiceWorker.stopAllWorkers` that arrived, in order, with the time since the enable and the worker version statuses reported by then. */
  workerStops: FakeWorkerStop[]
  /** How many listeners of an event method the connection holds now. */
  eventListenerCount: (method: string) => number
  /** How many close listeners the connection holds now. */
  closeListenerCount: () => number
  /** Emits a CDP event to every registered listener of `method`. */
  emitEvent: (
    method: string,
    params: Record<string, unknown>,
    sessionId?: string,
  ) => void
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

/**
 * Builds a stand-in for Chrome's process and its browser-level CDP endpoint, enough for the owned launch: targets, flat sessions, extension install, workers and the reports of their version, the extension's own page and the popup.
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
  /** The page that the open popup shows; `undefined` while none is open. */
  let popupPage: string | undefined
  let connectionClosed = false
  let alive = true
  const seedCalls: FakeOwnedChrome['seedCalls'] = []
  const popupsSet: string[] = []
  /** A `chrome` function that notes its call and answers an id, as `create` functions do. */
  const noted =
    (method: string) =>
    async (...values: unknown[]): Promise<{ id: string }> => {
      // The page's values belong to another realm: a copy compares equal to a test's own.
      seedCalls.push({
        method,
        arguments: JSON.parse(JSON.stringify(values)),
      })
      return { id: `id-${seedCalls.length}` }
    }
  /** What the action opens, as the extension set it and as Codebook sets it for the time of the opening. */
  let popupAddress =
    behaviour.popupAddress ??
    `chrome-extension://${behaviour.loadedId}/popup.html${behaviour.popupRoute ?? ''}`
  const tabPopups = new Map(
    Object.entries(behaviour.tabPopups ?? {}).map(([id, address]) => [
      Number(id),
      address,
    ]),
  )
  const tabIds = behaviour.tabIds ?? [11]
  /** The tab in front of the window in which the action is pressed. */
  const pressedTabId = tabIds.at(-1)
  const popupOf = (tabId = pressedTabId): string =>
    (tabId === undefined ? undefined : tabPopups.get(tabId)) ?? popupAddress
  const actionApi = {
    tabs: {
      query: async ({ active }: { active?: boolean }) =>
        (active ? tabIds.slice(-1) : tabIds).map((id) => ({ id })),
    },
    action: {
      getPopup: async ({ tabId }: { tabId?: number }) =>
        tabId === undefined ? popupAddress : popupOf(tabId),
      setPopup: async (details: {
        tabId?: number
        popup: string
      }): Promise<void> => {
        const { tabId, popup } = details
        popupsSet.push(tabId === undefined ? popup : `${tabId} ${popup}`)
        if (tabId === undefined) popupAddress = popup
        else tabPopups.set(tabId, popup)
      },
    },
  }
  const chromeApi = behaviour.chromeApi ?? {
    bookmarks: { create: noted('chrome.bookmarks.create') },
    storage: { local: { set: noted('chrome.storage.local.set') } },
  }
  const heapFigures = [...(behaviour.workerHeap ?? [])]
  let windowlessTabsLeft = behaviour.windowlessTabs ?? 0
  let vanishingPopupsLeft = behaviour.vanishingPopups ?? 0
  let emptyDocumentLooksLeft = behaviour.emptyDocumentLooks ?? 0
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
  // The worker version reports still to come, oldest first, and the status reported last for each version id.
  const versionReportsLeft = [
    ...(behaviour.workerVersionReports ?? [
      { afterMs: 0, status: 'activated' },
    ]),
  ]
  const reportedVersionStatuses = new Map<string, string>()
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
      const versionId = next.versionId ?? '0'
      reportedVersionStatuses.set(versionId, next.status)
      const report = {
        versions: [
          {
            versionId,
            registrationId: '0',
            scriptURL:
              next.scriptURL ??
              `chrome-extension://${behaviour.loadedId}/worker.js`,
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

  const answer = async (
    command: RecordedCommand,
  ): Promise<Record<string, unknown>> => {
    const { method, params, sessionId } = command
    if (method === behaviour.rejectMethod?.method)
      throw behaviour.rejectMethod.error
    if (method === behaviour.missingMethod)
      throw new FlatCdpCommandError(method, -32601, `'${method}' wasn't found`)
    switch (method) {
      case 'Target.activateTarget':
        hasBroughtForward = true
        return {}
      case 'Browser.getVersion':
        return { product: behaviour.browserProduct ?? 'Chrome/156.0.0.1' }
      case 'Target.getTargets':
        return { targetInfos: listTargets(params) }
      case 'Target.getTargetInfo': {
        const targetId = String(params.targetId)
        const page = createdPages.get(targetId)
        if (page) page.url = behaviour.siteMovesTo ?? page.url
        return {
          targetInfo: {
            targetId,
            type: 'page',
            url: behaviour.siteState === '' ? 'about:blank' : page?.url,
          },
        }
      }
      case 'Target.attachToTarget': {
        const targetId = String(params.targetId)
        if (targetId === 'popup-1' && vanishingPopupsLeft > 0) {
          vanishingPopupsLeft -= 1
          popupPage = undefined
          throw new FlatCdpCommandError(
            method,
            -32602,
            'No target with given id found',
          )
        }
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
        serviceWorkerDomain ??= {
          sessionId,
          enabledAt: behaviour.clock?.now() ?? 0,
        }
        // Chrome reports the versions it already knows once the domain is on, before or after its answer; after it, the next passing of time sends them.
        if (behaviour.enableReportOrder === 'before-answer')
          reportDueVersionStatuses()
        return {}
      case 'ServiceWorker.stopAllWorkers':
        workerStops.push({
          afterEnableMs: msSinceEnable(),
          versionStatuses: Object.fromEntries(reportedVersionStatuses),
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
      case 'Runtime.evaluate': {
        // A page of a site answers for its document alone.
        if (sitePageOf(sessionId))
          return { result: { value: behaviour.siteState ?? 'complete' } }
        assertExtensionPage(sessionId)
        if (params.expression === 'globalThis')
          return { result: { objectId: 'the-page' } }
        const isEmptyDocument = emptyDocumentLooksLeft > 0
        if (isEmptyDocument) emptyDocumentLooksLeft -= 1
        // The page runs the very text it was sent, with nothing of Codebook's beside it.
        const value: unknown = await runInNewContext(
          String(params.expression),
          isEmptyDocument
            ? { location: { protocol: 'about:' }, chrome: {} }
            : {
                location: { protocol: 'chrome-extension:' },
                chrome: { ...actionApi, ...chromeApi },
                document: { documentElement: { replaceChildren: () => null } },
              },
        )
        return { result: { value: JSON.parse(JSON.stringify(value ?? null)) } }
      }
      case 'Runtime.callFunctionOn': {
        assertExtensionPage(sessionId)
        const call: unknown = runInNewContext(
          `(${String(params.functionDeclaration)})`,
          { chrome: chromeApi },
        )
        if (typeof call !== 'function' || !Array.isArray(params.arguments))
          throw new Error('The fake calls a function with its arguments only.')
        const answer: unknown = await call(
          ...params.arguments.map(({ value }) => value),
        )
        return { result: { value: answer } }
      }
      case 'Runtime.getHeapUsage':
        return {
          usedSize:
            heapFigures.length > 1 ? heapFigures.shift() : heapFigures[0],
        }
      case 'Extensions.triggerAction':
        if (windowlessTabsLeft > 0) {
          windowlessTabsLeft -= 1
          throw new FlatCdpCommandError(
            method,
            -32000,
            'Tab target is not attached to a browser window.',
          )
        }
        // Chrome 157 dismisses a popup that opens while a closed page of the extension is still listed.
        if (
          behaviour.popupOpens &&
          ![...createdPages.values()].some(
            ({ url, looksLeft }) =>
              looksLeft > 0 && url.startsWith('chrome-extension:'),
          )
        )
          popupPage = popupOf()
        if (behaviour.workerStartsWithPopup) workerRunning = true
        return {}
      default:
        return {}
    }
  }

  /** The page on this computer's own address that a session is attached to. */
  const sitePageOf = (sessionId = '') => {
    const page = createdPages.get(sessions.get(sessionId) ?? '')
    return page?.url.startsWith('http:') ? page : undefined
  }

  /** The extension's own pages and its worker are the only ones with its `chrome.*` functions. */
  const assertExtensionPage = (sessionId: string | undefined): void => {
    const target = sessionId === undefined ? undefined : sessions.get(sessionId)
    if (
      target === undefined ||
      (target !== 'popup-1' &&
        target !== 'worker-1' &&
        !target.includes('chrome-extension://'))
    )
      throw new FlatCdpCommandError(
        'Runtime.evaluate',
        -32000,
        'This page is not the extension’s.',
      )
  }

  let hasBroughtForward = false
  const listTargets = (params: Record<string, unknown>) => {
    if (Array.isArray(params.filter))
      return [
        { targetId: 'tab-1', type: 'tab', url: 'about:blank' },
        ...(behaviour.tabInFront === undefined
          ? []
          : [
              {
                targetId: 'tab-in-front',
                type: 'tab',
                url: behaviour.tabInFront,
                embedderData: { tabActive: true },
              },
              {
                targetId: 'page-in-front',
                type: 'page',
                url: behaviour.tabInFront,
              },
            ]),
        { targetId: 'page-1', type: 'page', url: 'about:blank' },
        ...(behaviour.twinTab === undefined
          ? []
          : [...createdPages.values()].map(({ url }) => ({
              targetId: 'twin-tab',
              type: 'tab',
              url,
              embedderData: {
                tabActive:
                  behaviour.twinTab === 'in-front' ||
                  (behaviour.twinTab === 'in-front-at-first' &&
                    !hasBroughtForward),
              },
            }))),
        ...[...createdPages.entries()].map(([targetId, { url }]) => ({
          targetId: `tab-of-${targetId}`,
          type: 'tab',
          url,
          embedderData: {
            tabActive:
              behaviour.twinTab !== 'in-front-at-first' || hasBroughtForward,
          },
        })),
        ...[...createdPages.entries()].map(([targetId, { url }]) => ({
          targetId,
          type: 'page',
          url,
        })),
      ]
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
      ...(popupPage === undefined
        ? []
        : [{ targetId: 'popup-1', type: 'page', url: popupPage }]),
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
      // A connection that ended refuses every command at once, as the real one does; the browser never receives it.
      if (connectionClosed)
        throw new FlatCdpCommandError(method, undefined, 'CDP disconnected')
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
      // A listener added after the end is told at once, as the real connection tells it.
      if (connectionClosed) {
        listener()
        return () => undefined
      }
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
    seedCalls,
    popupsSet,
    workerStops,
    eventListenerCount: (method) => eventListeners.get(method)?.size ?? 0,
    closeListenerCount: () => closeListeners.size,
    emitEvent: (method, params, sessionId): void => {
      for (const listener of [...(eventListeners.get(method) ?? [])])
        listener(params, sessionId)
    },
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
