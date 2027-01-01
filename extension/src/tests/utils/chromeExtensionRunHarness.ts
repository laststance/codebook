import type {
  ChromeExtensionActionExecutor,
  ExtensionClickReceipt,
  ExtensionExecutorInput,
} from '../../chromeExtensionActionExecutor'
import type {
  ChromeExtensionViewport,
  ExtensionHitOutside,
  ExtensionRecordingState,
  OwnedExtensionBrowser,
  ResolvedExtensionDeclaration,
  ResolvedExtensionRun,
} from '../../chromeExtensionContracts'
import type {
  ChromeExtensionDebugger,
  ExtensionContinueArguments,
  ExtensionDebuggerHandlers,
  ExtensionDebuggerInput,
  ExtensionPauseStatus,
} from '../../chromeExtensionDebugger'
import { ExtensionPauseSet, viewOfPause } from '../../chromeExtensionPauseSet'
import type { StudyError } from '../../errors'
import {
  createOwnedChromeExtensionRun,
  type ChromeExtensionRunDependencies,
  type ChromeExtensionRunTimings,
} from '../../ownedChromeExtensionRun'
import type {
  ChromeExtensionRunInput,
  ChromeExtensionRuntime,
} from '../../runtime'
import type { ViewportRecordingObserver } from '../../runtimeSupport/browserViewport'
import type { RunClock } from '../../utils/runningTimeLimit'
import { REAL_DEADLINE_TIMERS } from '../../utils/slotDeadline'

import {
  fakeExtensionSurface,
  type SurfaceAnswers,
} from './fakeExtensionSurface'

/** The configuration every harness run declares: two clicks, one page stop, one worker stop, text observation. */
export const HARNESS_CONFIGURATION = {
  adapter: 'chrome-mv3-unpacked',
  extensionRoot: 'extension',
  surface: { kind: 'popup' },
  clicks: [
    { title: 'Open dialog', selector: '#open' },
    { title: 'Confirm', selector: '#confirm' },
  ],
  stops: [],
  seed: {},
  observe: { kind: 'text', selector: '#result' },
  acknowledgedPermissions: [],
} as never

/** Builds the resolved run of the harness. */
export function resolvedHarnessRun(
  overrides: Partial<ResolvedExtensionRun> = {},
): ResolvedExtensionRun {
  return {
    root: '/repo/extension',
    extensionId: 'abcdefghijklmnopabcdefghijklmnop',
    manifestName: 'Harness extension',
    manifestVersion: '1.0.0',
    permissions: ['storage'],
    hostPermissions: [],
    surface: { kind: 'popup', path: 'popup.html' },
    surfaceUrl:
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
    workerPath: 'worker.js',
    stops: [
      {
        index: 1,
        path: 'popup.js',
        absolutePath: '/repo/extension/popup.js',
        line: 3,
        context: 'page',
        sha256: 'aa',
        text: '',
      },
      {
        index: 2,
        path: 'worker.js',
        absolutePath: '/repo/extension/worker.js',
        line: 5,
        context: 'service-worker',
        sha256: 'bb',
        text: '',
      },
    ],
    clicks: [
      {
        index: 1,
        title: 'Open dialog',
        selector: '#open',
        kind: 'click',
        inputs: [],
      },
      {
        index: 2,
        title: 'Confirm',
        selector: '#confirm',
        kind: 'click',
        inputs: [],
      },
    ],
    seed: [],
    observe: { kind: 'text', selector: '#result' },
    pinnedHashes: {},
    ...overrides,
  }
}

/** The page at which a popup or an extension page waits until the debugger knows the stops. */
const WAITING_URL =
  'chrome-extension://abcdefghijklmnopabcdefghijklmnop/manifest.json'

/** An answer of the text observation. */
export type TextRead = { text: string } | { missing: true }

/** Behaviour a test changes in the fake parts. */
export type HarnessBehaviour = {
  resolved?: ResolvedExtensionDeclaration
  /** Answers the box in which the learner types the values of `seed.secrets`. */
  askStoredValues?: ChromeExtensionRunInput['askStoredValues']
  resolveFailure?: StudyError
  launchFailure?: StudyError
  /** Holds the launch until released, to stop the run during a phase step. */
  launchGate?: Promise<void>
  /** Holds browser.close() until released, to verify host server cleanup runs independently. */
  browserCloseGate?: Promise<void>
  /** Optional host page server starter for content-script runs. */
  startHostPageServer?: ChromeExtensionRunDependencies['startHostPageServer']
  /** Optional workerHostTargetId exposed on the fake browser. */
  workerHostTargetId?: string
  /** How many times the fake browser reports stopping extension workers during launch. */
  stoppedWorkersCount?: number
  /** Holds the debugger's attach until released, and ignores the run's abort meanwhile (a preparation step that never settles). */
  attachGate?: Promise<void>
  /** Holds the viewport factory until released, and ignores the run's abort meanwhile (the first preparation step never settles). */
  viewportGate?: Promise<void>
  /** Holds the debugger's release until released (a debugger that stops answering at the cleanup). */
  releaseGate?: Promise<void>
  /** Replaces the real clock the run's timers use, so a test fires a bound by hand. */
  clock?: RunClock
  /** Which debugger step throws. */
  debuggerFailure?: {
    step: 'attach' | 'waitForWorker' | 'armStops'
    error: StudyError
  }
  ensureWorkerReadyFailure?: StudyError
  /** Runs when the run waits for the extension's worker to start, for example to open a pause of its first statement. */
  onWorkerWait?: () => void
  /** On which side of its operation the line of a stop ran, by the stop's number. */
  hitsOutside?: Record<number, ExtensionHitOutside>
  sourceCheckFailure?: StudyError
  closeResult?: { profileLeft: boolean; exitConfirmed: boolean }
  /** How many of the extension's own copies of the surface page the launch closed; default none. */
  closedDuplicateSurfacePages?: number
  /** The receipt a click returns, by 1-based index; default a settled one. */
  receipts?: Record<number, () => Promise<ExtensionClickReceipt>>
  /** What the surface's document reports, called per look; `complete` unless a test keeps it loading. */
  readyState?: () => 'loading' | 'interactive' | 'complete'
  /** What the text observation reads, called per read; a promise holds the read until the test lets it answer. */
  readText?: () => TextRead | Promise<TextRead>
  timings?: ChromeExtensionRunTimings
  /** Runs while the pages behind the popup are let go. */
  onPagesReleased?: () => Promise<void> | void
  /** Answers of the surface connection beyond the text read. */
  surfaceAnswers?: SurfaceAnswers
  /** Replaces the harness configuration, for a run that declares the `wxt-build` adapter. */
  configuration?: ChromeExtensionRunInput['configuration']
  /** The build step of a `wxt-build` run; absent → the dependency is not offered. */
  prepareSource?: ChromeExtensionRunDependencies['prepareSource']
  /** Starts with no viewport factory. */
  withoutViewport?: boolean
  /** The viewport factory throws this, as the editor's layout guard does when the pane cannot be placed. */
  viewportFailure?: Error
  /** Starts the run's history once its declaration resolved; absent → the run does not record. */
  beginHistory?: ChromeExtensionRunInput['beginHistory']
  historyUnavailable?: ChromeExtensionRunInput['historyUnavailable']
  /** The opened repository; a run with a server finds its files there. `/repo` unless a test makes one. */
  workspace?: string
  /** What the extension's own server is started with, for a configuration that declares one. */
  createServerParts?: ChromeExtensionRunDependencies['createServerParts']
  /** Performs the actions with an executor of the test's own, for a test of what the real one tells the run. */
  createExecutor?: ChromeExtensionRunDependencies['createExecutor']
  /** Starts a browser of the test's own; the fake one otherwise. */
  launchBrowser?: ChromeExtensionRunDependencies['launchBrowser']
  /** The created viewport cannot show the surface, as when a learner's tab opened in its group makes the editor's lease refuse the reveal. */
  viewportAttachFailure?: Error
}

/** A receipt that settled with no stop. */
export function settledReceipt(
  clickIndex: number,
  completed: Promise<void> = Promise.resolve(),
  outcome: ExtensionClickReceipt['outcome'] = 'settled',
): ExtensionClickReceipt {
  return {
    clickIndex,
    outcome,
    progress: () => ({
      inputsApplied: 0,
      clickDispatched: true,
      inputEffects: [],
      clickEffect: 'confirmed',
      valueNotes: [],
    }),
    completed,
  }
}

/**
 * Builds a chrome-extension run over fake parts and the log of everything they were asked, in order.
 * @param behaviour - What differs from a healthy run.
 * @returns The run, the shared log, the journal and handles to every fake.
 * @example
 * const harness = createRunHarness({})
 * await harness.run.prepare()
 */
export function createRunHarness(behaviour: HarnessBehaviour = {}) {
  const log: string[] = []
  const journal: { type: string; detail: unknown }[] = []
  const viewportCalls: [string, ...unknown[]][] = []
  /** The recording states the run told the view, in order; kept apart from {@link viewportCalls} so the sequence tests of the view's other calls stay as they are. */
  const recordingStates: ExtensionRecordingState[] = []
  const resolved = behaviour.resolved ?? resolvedHarnessRun()
  const surface = fakeExtensionSurface({
    'Runtime.evaluate': async (params) => {
      if (
        params.expression ===
        '({ readyState: document.readyState, href: location.href })'
      )
        return {
          result: {
            value: {
              readyState: behaviour.readyState?.() ?? 'complete',
              href: resolved.surfaceUrl,
            },
          },
        }
      // An element that the real executor looks for, known by its selector.
      if (params.returnByValue === false)
        return {
          result: {
            subtype: 'node',
            objectId: /"(#[\w-]+)"/.exec(String(params.expression))?.[1],
          },
        }
      // The turn a new document gets before its first read is no read.
      if (String(params.expression).includes('requestIdleCallback'))
        return { result: { value: true } }
      return {
        result: {
          value: (await behaviour.readText?.()) ?? { text: 'value' },
        },
      }
    },
    ...behaviour.surfaceAnswers,
  })
  const resolveInputs: unknown[] = []
  // The run's own set once the debugger is made, as the product's debugger takes it.
  let pauses = new ExtensionPauseSet()
  const debuggerState: {
    handlers?: ExtensionDebuggerHandlers
    input?: ExtensionDebuggerInput
    notReached: number[]
    released: number
  } = { notReached: [1, 2], released: 0 }
  let loseBrowser: () => void = () => undefined
  let endDebugSession: () => void = () => undefined
  const sourceCheckCalls = { count: 0 }
  /** The frame observer the run gave its Application view. */
  const viewportObserver: { current?: ViewportRecordingObserver } = {}
  /** The latest executor input constructed by the run, so tests can trigger reload lifecycle callbacks. */
  const executorInput: { current?: ExtensionExecutorInput } = {}

  const browser: OwnedExtensionBrowser = {
    port: 9222,
    extensionId: resolved.extensionId,
    cdp: surface.connection,
    surfaceTargetId: 'surface-target',
    ...(behaviour.workerHostTargetId === undefined
      ? {}
      : { workerHostTargetId: behaviour.workerHostTargetId }),
    surfaceAddress: resolved.surfaceUrl ?? '',
    closedDuplicateSurfacePages: behaviour.closedDuplicateSurfacePages ?? 0,
    // A content script's host page is open already; a popup and an extension page wait for the debugger.
    ...(resolved.surface.kind === 'content-script'
      ? {}
      : { waitingSurfaceUrl: WAITING_URL }),
    releasePages: async (): Promise<void> => {
      log.push('browser.releasePages')
      await behaviour.onPagesReleased?.()
    },
    ...(behaviour.stoppedWorkersCount === undefined
      ? {}
      : { stoppedWorkersCount: behaviour.stoppedWorkersCount }),
    controlSessionId: 'control-session',
    profile: '/tmp/codebook-browser-fake',
    startWorker: async () => ({ listed: true, sends: 1 }),
    stopWorkers: async () => {
      log.push('browser.stopWorkers')
    },
    attachSurface: async () => {
      log.push('browser.attachSurface')
      return 'surface-session'
    },
    onLost: (listener) => {
      loseBrowser = listener
      return () => undefined
    },
    close: async () => {
      log.push('browser.close')
      await behaviour.browserCloseGate
      return (
        behaviour.closeResult ?? { profileLeft: false, exitConfirmed: true }
      )
    },
  }

  const debuggerFake = (
    input: ExtensionDebuggerInput,
    pausesOfRun: ExtensionPauseSet,
  ): ChromeExtensionDebugger => {
    debuggerState.input = input
    pauses = pausesOfRun
    // Setting the stops is told once, whichever of the two steps does it.
    let hasRegistered = false
    const fail = (step: 'attach' | 'waitForWorker' | 'armStops'): void => {
      if (behaviour.debuggerFailure?.step === step)
        throw behaviour.debuggerFailure.error
    }
    return {
      subscribe: (handlers) => {
        debuggerState.handlers = handlers
        const stop = pauses.onChange(() => handlers.onChange())
        return { dispose: stop }
      },
      attach: async (): Promise<void> => {
        input.onPhase?.('attaching', 10)
        log.push('debugger.attach')
        await behaviour.attachGate
        fail('attach')
      },
      waitForWorker: async (): Promise<void> => {
        input.onPhase?.('waking', 20)
        log.push('debugger.waitForWorker')
        fail('waitForWorker')
        behaviour.onWorkerWait?.()
      },
      registerStops: async (): Promise<void> => {
        hasRegistered = true
        input.onPhase?.('arming', 20)
        log.push('debugger.registerStops')
      },
      armStops: async (): Promise<void> => {
        if (!hasRegistered) input.onPhase?.('arming', 30)
        log.push('debugger.armStops')
        fail('armStops')
      },
      markReady: () => log.push('debugger.markReady'),
      noteOperation: (index) => log.push(`debugger.noteOperation ${index}`),
      hitOutsideOf: (stopIndex) => behaviour.hitsOutside?.[stopIndex],
      ensureWorkerReady: async (): Promise<void> => {
        log.push('debugger.ensureWorkerReady')
        if (behaviour.ensureWorkerReadyFailure)
          throw behaviour.ensureWorkerReadyFailure
      },
      beginAction: () => ({
        assertCurrent: () => undefined,
        end: () => undefined,
      }),
      pauseState: pauses,
      pauses: () => pauses.list().map(viewOfPause),
      resume: async (args: ExtensionContinueArguments): Promise<void> => {
        log.push('debugger.resume')
        const pause = pauses.find(args)
        if (pause) pauses.close(pause.sessionId, pause.threadId)
      },
      stopsNotReached: () => debuggerState.notReached,
      workerGeneration: () => 1,
      interventions: () => [],
      recordIntervention: (kind) => log.push(`intervention:${kind}`),
      browserClosing: () => log.push('debugger.browserClosing'),
      release: async (): Promise<void> => {
        debuggerState.released += 1
        log.push('debugger.release')
        await behaviour.releaseGate
      },
    }
  }

  const executorFake = (
    input: ExtensionExecutorInput,
  ): ChromeExtensionActionExecutor => {
    executorInput.current = input
    return {
      run: async (click) => {
        log.push(`executor.run:${click.index}`)
        input.onFirstEffect?.(click.index)
        const scripted = behaviour.receipts?.[click.index]
        const tellEnd = (failure?: unknown): void =>
          input.onStepsEnded?.(click.index, failure)
        try {
          const receipt = scripted
            ? await scripted()
            : settledReceipt(click.index)
          void receipt.completed.then(() => tellEnd(), tellEnd)
          return receipt
        } catch (error) {
          tellEnd(error)
          throw error
        }
      },
      lateDialogRefusal: () => undefined,
      dispose: () => log.push('executor.dispose'),
    }
  }

  const viewport: ChromeExtensionViewport = {
    setIdentity: (identity) => viewportCalls.push(['setIdentity', identity]),
    setRecording: (state) => recordingStates.push(state),
    showPreparing: (step, steps, sentence) =>
      viewportCalls.push(['showPreparing', step, steps, sentence]),
    attachSurface: async (_cdp, _sessionId, surface) => {
      viewportCalls.push(['attachSurface', surface])
      if (behaviour.viewportAttachFailure) throw behaviour.viewportAttachFailure
    },
    setPhase: (text) => viewportCalls.push(['setPhase', text]),
    setAccessibleDetail: (detail) =>
      viewportCalls.push(['setAccessibleDetail', detail]),
    pinPause: async (_png, text) => {
      viewportCalls.push(['pinPause', text])
    },
    resumeLive: () => viewportCalls.push(['resumeLive']),
    showFailure: (sentence, nextStep) =>
      viewportCalls.push(['showFailure', sentence, nextStep]),
    surfaceLost: () => viewportCalls.push(['surfaceLost']),
    end: (line) => {
      log.push('viewport.end')
      viewportCalls.push(['end', line])
    },
    close: () => {
      log.push('viewport.close')
      viewportCalls.push(['close'])
    },
  }

  const dependencies: ChromeExtensionRunDependencies = {
    clock: behaviour.clock ?? {
      now: () => performance.now(),
      set: REAL_DEADLINE_TIMERS.set,
    },
    resolveRun: async (options) => {
      resolveInputs.push(options)
      log.push('resolve')
      if (behaviour.resolveFailure) throw behaviour.resolveFailure
      return options.server ? { ...resolved, server: options.server } : resolved
    },
    ...(behaviour.prepareSource
      ? { prepareSource: behaviour.prepareSource }
      : {}),
    ...(behaviour.startHostPageServer
      ? { startHostPageServer: behaviour.startHostPageServer }
      : {}),
    ...(behaviour.createServerParts
      ? { createServerParts: behaviour.createServerParts }
      : {}),
    launchBrowser: async (options) => {
      if (behaviour.launchBrowser) return behaviour.launchBrowser(options)
      log.push('launch')
      options.onPhase?.('launching', 1)
      options.onPhase?.('installing', 2)
      await (behaviour.launchGate ?? Promise.resolve())
      if (behaviour.launchFailure) throw behaviour.launchFailure
      options.onPhase?.('opening', 3)
      // A content script's page has an address only once its server has a port.
      browser.surfaceAddress = options.run.surfaceUrl
      return browser
    },
    createDebugger: debuggerFake,
    createExecutor: behaviour.createExecutor ?? executorFake,
    createSourceCheck: () => async (): Promise<void> => {
      sourceCheckCalls.count += 1
      if (behaviour.sourceCheckFailure && sourceCheckCalls.count > 1)
        throw behaviour.sourceCheckFailure
    },
    watchDebugSessionEnd: (_runId, listener) => {
      endDebugSession = listener
      return { dispose: () => undefined }
    },
    chromeExecutable: '/fake/chrome',
    profileRoot: '/tmp',
    readOwner: async () => ({ hostname: 'harness' }),
    timings: {
      settleMs: 20,
      pollMs: 10,
      boundMs: 2_000,
      readTimeoutMs: 500,
      runMs: 20_000,
      setupMs: 20_000,
      ...behaviour.timings,
    },
  }
  const run: ChromeExtensionRuntime = createOwnedChromeExtensionRun({
    runId: 'run-1',
    configuration: behaviour.configuration ?? HARNESS_CONFIGURATION,
    acknowledgedPermissions: ['storage'],
    record: (type, detail) => journal.push({ type, detail }),
    workspace: behaviour.workspace ?? '/repo',
    dependencies,
    chromeVersion: 'Google Chrome 156.0.8078.74',
    ...(behaviour.beginHistory ? { beginHistory: behaviour.beginHistory } : {}),
    askStoredValues: behaviour.askStoredValues,
    ...(behaviour.historyUnavailable
      ? { historyUnavailable: behaviour.historyUnavailable }
      : {}),
    ...(behaviour.withoutViewport
      ? {}
      : {
          createViewport: async (_runId, _signal, observer) => {
            viewportObserver.current = observer
            await behaviour.viewportGate
            if (behaviour.viewportFailure) throw behaviour.viewportFailure
            return viewport
          },
        }),
  })
  return {
    run,
    log,
    journal,
    resolveInputs,
    viewportCalls,
    recordingStates,
    viewportObserver,
    executorInput,
    surface,
    get pauses(): ExtensionPauseSet {
      return pauses
    },
    browser,
    debuggerState,
    loseBrowser: (): void => loseBrowser(),
    endDebugSession: (): void => endDebugSession(),
    /** Opens a declared pause as the debugger would. */
    openDeclaredPause: (
      stopIndex: number,
      context: 'page' | 'service-worker' | 'content-script',
      status: ExtensionPauseStatus = 'captured',
    ) =>
      pauses.open({
        sessionId: `session-${context}`,
        threadId: 1,
        context,
        reason: 'breakpoint',
        kind: 'declared',
        stopIndex,
        status,
        pausedAtMs: 0,
      }),
  }
}

/**
 * A clock whose timers fire only when a test says so, to cross a production bound (10 s) without waiting.
 * @returns The {@link RunClock}, the delays of the timers still pending, and `fire` that runs and removes every pending timer of one delay.
 * @example
 * const timers = manualClock()
 * timers.fire(10_000)
 */
export function manualClock() {
  const timers = new Set<{ callback: () => void; delayMs: number }>()
  const clock: RunClock = {
    now: () => performance.now(),
    set: (callback, delayMs) => {
      const timer = { callback, delayMs }
      timers.add(timer)
      return (): void => void timers.delete(timer)
    },
  }
  return {
    clock,
    pendingDelays: (): number[] => [...timers].map((timer) => timer.delayMs),
    fire: (delayMs: number): void => {
      for (const timer of [...timers])
        if (timer.delayMs === delayMs) {
          timers.delete(timer)
          timer.callback()
        }
    },
  }
}
