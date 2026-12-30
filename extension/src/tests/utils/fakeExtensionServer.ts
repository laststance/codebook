import type {
  ExtensionServerParts,
  ExtensionServerProcess,
} from '../../extensionApiServer'
import type {
  NodeServerArmedStop,
  NodeServerDebugger,
  NodeServerDebuggerHandlers,
  NodeServerDebuggerInput,
  NodeServerDebuggerPause,
} from '../../nodeServerDebugger'
import type {
  OwnedApiServerExit,
  OwnedApiServerInput,
} from '../../ownedApiServer'
import { serverExitedError } from '../../utils/describeNodeServerRunFailure'

import { defer } from './defer'

/** What a test changes in a server that starts and ends well. */
export type FakeServerBehaviour = {
  /** What the check of the folder, the entry and the port throws, asked at each call: the first is the one before a build. */
  checkFailure?: () => Error | undefined
  /** Holds the launch, the setting of the stops, or the listener until it is released. */
  launchGate?: Promise<void>
  armGate?: Promise<void>
  listenGate?: Promise<void>
  /** Runs once the server's own code runs, before the port answers. */
  onEntryReleased?: () => void
  /** Where the debugger puts the stops as they are set. */
  armedStops?: NodeServerArmedStop[]
  /** What a continue that Codebook sends is refused with. */
  resumeFailure?: () => Error | undefined
  /** Holds the reading of a stop's values, or fails it. */
  captureGate?: Promise<void>
  captureFailure?: Error
  /** Holds the end of the process, as one that nobody can confirm gone. */
  killGate?: Promise<void>
  /** What ending the process throws, asked at each call. */
  killFailure?: () => Error | undefined
  /** Holds the reading of the time at which the process started. */
  processStartGate?: Promise<void>
  /** What the end of the debug session, and the store of the processes, fail with once the process is gone. */
  releaseFailure?: Error
  /** Holds the end of the debug session. */
  releaseGate?: Promise<void>
  forgetFailure?: Error
  /** Runs while the port that answers is still looked at. */
  onListenerFound?: () => void
  /** Whether the learner has a breakpoint of their own on a line. */
  hasLearnerBreakpointOn?: ExtensionServerParts['hasLearnerBreakpointOn']
  /** What the server's `.env` files hold. */
  environmentValues?: string[]
}

/** A stop that the fake debugger reports: a breakpoint of thread 1 unless the test says more. */
type ReportedStop = Partial<Omit<NodeServerDebuggerPause, 'token'>>

/**
 * Makes what an extension's own server is started with, over a process and a debugger that a test moves by hand.
 *
 * Why it exists: the rules of such a server are about moments (a stop that is still read, a process that ends at a pause), which a real one reaches by chance. Used by the tests of {@link ExtensionApiServer} and by the run harness ({@link createRunHarness}); a real process stands in `extensionApiServerProcess.test.ts`.
 * @param log - Where each call is noted in its order.
 * @param behaviour - What differs from a server that starts and ends well.
 * @returns The parts, and the moves: a stop that arrives, is reported and runs on, the session's end, the process's end.
 * @example
 * const fake = createFakeExtensionServer(log)
 * const stop = fake.arrive() // the thread stands, and nobody knows why yet
 * fake.report(stop, { declaredStopIndex: 0 })
 */
export function createFakeExtensionServer(
  log: string[],
  behaviour: FakeServerBehaviour = {},
) {
  let handlers: NodeServerDebuggerHandlers | undefined
  let checkInput: OwnedApiServerInput | undefined
  let debuggerInput: NodeServerDebuggerInput | undefined
  let nextToken = 0
  /** The stops at which a thread stands. */
  const standing = new Set<number>()
  const exited = defer<OwnedApiServerExit>()
  /** The processes that the next window would end. */
  const remembered: string[] = []

  const end = (exit: Partial<OwnedApiServerExit> = {}): OwnedApiServerExit => {
    const fact = { exitCode: null, signal: null, outputTail: '', ...exit }
    exited.resolve(fact)
    return fact
  }

  const runOn = (token: number): void => {
    if (standing.delete(token)) handlers?.onResume(token)
  }

  const serverProcess: ExtensionServerProcess = {
    pid: 4711,
    processGroup: 4711,
    packageRoot: '/repo/server',
    inspectorEndpoint: async () => 'ws://127.0.0.1:9229/fake',
    waitForListener: async () => {
      log.push('server.waitForListener')
      await Promise.race([
        behaviour.listenGate,
        exited.promise.then(async () => {
          throw await serverProcess.exitError()
        }),
      ])
      behaviour.onListenerFound?.()
      return { host: '127.0.0.1', port: 4100 }
    },
    whenExited: () => exited.promise,
    exitError: async () => {
      const fact = await exited.promise
      return serverExitedError(fact, fact.outputTail, '/repo')
    },
    outputTailNow: () => 'listening on 4100',
    killIfPaused: async () => {
      log.push('server.kill')
      await behaviour.killGate
      const failure = behaviour.killFailure?.()
      if (failure) throw failure
      return end({ signal: 'SIGKILL' })
    },
    close: async (detachDebugger) => {
      log.push('server.close')
      await detachDebugger?.()
      return end({ exitCode: 0 })
    },
  }

  const debug: NodeServerDebugger = {
    assertSourcesUnchanged: () => undefined,
    attach: async () => {
      log.push('serverDebugger.attach')
    },
    subscribe: (listener) => {
      handlers = listener
      return { dispose: () => undefined }
    },
    armStops: async (stops) => {
      log.push('serverDebugger.armStops')
      await behaviour.armGate
      return (
        behaviour.armedStops ??
        stops.map(({ declaredStopIndex, line }) => ({
          declaredStopIndex,
          boundLine: line,
        }))
      )
    },
    releaseEntry: async () => {
      log.push('serverDebugger.releaseEntry')
      behaviour.onEntryReleased?.()
    },
    setRequestWindow: () => undefined,
    capture: async (pause) => {
      log.push(`serverDebugger.capture ${pause.token}`)
      await behaviour.captureGate
      if (behaviour.captureFailure) throw behaviour.captureFailure
      return {
        path: 'server/routes.js',
        line: 4,
        sourceHash: 'cc',
        facts: [],
        unavailable: [],
        snapshot: { version: 1, frames: [], variables: [], limitations: [] },
      }
    },
    resume: async (pause, _signal, options) => {
      log.push(
        `serverDebugger.resume ${pause.token}${options?.alone ? ' alone' : ''}`,
      )
      const failure = behaviour.resumeFailure?.()
      if (failure) throw failure
      runOn(pause.token)
    },
    retireStop: async (declaredStopIndex) => {
      log.push(`serverDebugger.retireStop ${declaredStopIndex}`)
    },
    retireStops: async () => undefined,
    hasUnreportedPause: () => false,
    release: async () => {
      log.push('serverDebugger.release')
      await behaviour.releaseGate
      if (behaviour.releaseFailure) throw behaviour.releaseFailure
    },
  }

  const parts: ExtensionServerParts = {
    check: async (input) => {
      log.push('server.check')
      checkInput = input
      const failure = behaviour.checkFailure?.()
      if (failure) throw failure
      return {
        launch: async () => {
          log.push('server.launch')
          await behaviour.launchGate
          return serverProcess
        },
      }
    },
    createDebugger: (input) => {
      debuggerInput = input
      return debug
    },
    node: { executable: process.execPath, version: process.versions.node },
    readEnvironmentValues: async () => behaviour.environmentValues ?? [],
    rememberProcess: async ({ runId }) => {
      remembered.push(runId)
    },
    forgetProcess: async (runId) => {
      if (behaviour.forgetFailure) throw behaviour.forgetFailure
      const index = remembered.indexOf(runId)
      if (index >= 0) remembered.splice(index, 1)
    },
    readProcessStart: async () => {
      await behaviour.processStartGate
      return 'Wed Dec 30 10:00:00 2026'
    },
    hasLearnerBreakpointOn: behaviour.hasLearnerBreakpointOn ?? (() => false),
  }

  return {
    parts,
    remembered,
    /** What the check was given: the clock and the masks of the server. */
    checkInput: () => checkInput,
    debuggerInput: () => debuggerInput,
    /** The process ends by itself. */
    end,
    /** A thread stops; why is not known yet. @returns The stop's number. */
    arrive: (): number => {
      const token = ++nextToken
      standing.add(token)
      handlers?.onArrival?.(token)
      return token
    },
    /** The debugger has read a stop. */
    report: (token: number, stop: ReportedStop = {}): void =>
      handlers?.onPause({
        token,
        sessionId: 'server-session',
        threadId: 1,
        reason: 'breakpoint',
        ...stop,
      }),
    /** A thread runs on by the learner's own Continue. */
    runOn,
    /** Whether the thread of a stop still stands. */
    isStanding: (token: number): boolean => standing.has(token),
    /** The adapter tells where the stops stand by now. */
    placeStops: (stops: NodeServerArmedStop[]): void =>
      handlers?.onStopsPlaced?.(stops),
    /** The debug session ends. */
    endSession: (): void => handlers?.onEnd('the debug session was terminated'),
  }
}
