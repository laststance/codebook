import { pathToFileURL } from 'node:url'

import type { Protocol } from 'devtools-protocol'

import { NODE_SERVER_REQUEST_CONTEXT_EXPRESSION } from '../../constants'
import type {
  NodeServerArmedStop,
  NodeServerDebugger,
  NodeServerDebuggerHandlers,
  NodeServerDebuggerInput,
  NodeServerDebuggerPause,
  NodeServerRequestContext,
  NodeServerStopCapture,
  NodeServerStopTarget,
} from '../../nodeServerDebugger'
import { Cdp } from '../../runtimeSupport/cdp'
import { waitUntil } from '../../runtimeSupport/utils/waitUntil'
import { requestContextAnswerOf } from '../../utils/requestContextAnswerOf'
import { verifyNodeTestInspectorOwnership } from '../../utils/verifyNodeTestInspectorOwnership'

import { defer } from './defer'
import { generatedPositionOfOriginal } from './generatedPositionOfOriginal'

/**
 * A test stand-in for the editor's debugger: it drives the server's inspector directly over CDP, as the Part A spike did, behind the same {@link NodeServerDebugger} seam.
 * Real-process tests use it to run the product's run, launcher and request path against a real child process (evidence ladder level 3); `no_claim`: the DAP binding and `pwa-node` attach.
 * A run that asks an expression at its stops (`expressionAtStop`, the server of a Chrome extension) hears of each stop at its arrival and gets the answer with a declared one, as from the editor's debugger.
 * Like the editor's debugger ({@link createVscodeNodeServerDebugger}), it reports every pause of a server run with the request window as the run's last {@link NodeServerDebugger.setRequestWindow} left it when the pause arrived, and reads a declared hit's request context only when that window was open, so the run classifies the stop by the branch it takes in the editor; it has no Pause of the learner, so the window is the run's alone.
 * @param input - The run's debugger input (stops, journal).
 * @returns The stand-in debugger.
 * @example const debug = createCdpNodeServerDebugger(input)
 */
export function createCdpNodeServerDebugger(
  input: NodeServerDebuggerInput,
): NodeServerDebugger {
  let cdp: Cdp | undefined
  let handlers: NodeServerDebuggerHandlers | undefined
  let nextToken = 0
  const entry = defer<void>()
  let entryPaused = false
  /** The context in which the program runs. */
  let mainContext: number | undefined
  let released = false
  const breakpoints = new Map<number, string>()
  /** The 0-based generated line each armed stop's breakpoint sits on (the raw line for JavaScript, the mapped line for TypeScript). */
  const breakpointLines = new Map<number, number>()
  /** TypeScript stops waiting for their script: bound when it is parsed or about to run, through its inline source map. */
  const unboundTypeScriptStops: NodeServerStopTarget[] = []
  const livePauses = new Map<
    number,
    { callFrames: Protocol.Debugger.CallFrame[]; target?: NodeServerStopTarget }
  >()
  /** The declared hits whose request context is still being read, so the run has not heard of them yet. */
  const pendingReports = new Set<Promise<void>>()
  /** Whether the run's last {@link NodeServerDebugger.setRequestWindow} left the request window open, as the editor's stop ledger judges a stop that arrives now. */
  let requestWindowOpen = false
  /** Whether the open window is the sign-in request's. */
  let requestWindowIsSignIn = false
  /** Reads the request window at a pause's arrival, before any read on its frame; a run that does not judge its stops by the arrival window (a script run) gets no arrival evidence, as from the editor's debugger. */
  const windowAtArrival = (): Pick<
    NodeServerDebuggerPause,
    'inRequestWindowAtStop' | 'inSignInAtStop'
  > =>
    input.stopsJudgedByArrivalWindow
      ? {
          inRequestWindowAtStop: requestWindowOpen,
          inSignInAtStop: requestWindowOpen && requestWindowIsSignIn,
        }
      : {}
  /** Reads the connection or fails the way a run needs. */
  const connection = (): Cdp => {
    if (!cdp) throw new Error('The stand-in debugger is not attached.')
    return cdp
  }
  /** Reads the request context on a paused frame with the product's expression, as the editor's debugger does with a DAP evaluate; a refused read is no answer. */
  const requestContextAt = async (
    frame: Protocol.Debugger.CallFrame,
  ): Promise<NodeServerRequestContext | undefined> => {
    const evaluated = await connection()
      .request('Debugger.evaluateOnCallFrame', {
        callFrameId: frame.callFrameId,
        expression: NODE_SERVER_REQUEST_CONTEXT_EXPRESSION,
        returnByValue: true,
      })
      .catch(() => undefined)
    return requestContextAnswerOf(evaluated?.result.value)
  }
  /** Reports a declared hit of a server run once its request context is read; a hit that ran on meanwhile is no pause any more. */
  const reportWithRequestContext = (
    pause: NodeServerDebuggerPause,
    frame: Protocol.Debugger.CallFrame,
  ): void => {
    const report = requestContextAt(frame).then((requestContext) => {
      pendingReports.delete(report)
      if (!livePauses.has(pause.token)) return
      handlers?.onPause(requestContext ? { ...pause, requestContext } : pause)
    })
    pendingReports.add(report)
  }
  /** Reports a declared hit once its frame answered the run's expression ({@link NodeServerDebuggerInput.expressionAtStop}); a refused read is no answer. */
  const reportWithAnswer = (
    pause: NodeServerDebuggerPause,
    frame: Protocol.Debugger.CallFrame,
    expression: string,
  ): void => {
    const report = connection()
      .request('Debugger.evaluateOnCallFrame', {
        callFrameId: frame.callFrameId,
        expression,
        returnByValue: true,
      })
      .then(
        ({ result }) => result.value as unknown,
        () => undefined,
      )
      .then((answer) => {
        pendingReports.delete(report)
        if (!livePauses.has(pause.token)) return
        handlers?.onPause({
          ...pause,
          ...(typeof answer === 'string' ? { answerAtStop: answer } : {}),
        })
      })
    pendingReports.add(report)
  }
  /** Tells which armed stop a pause is: its breakpoint id was hit and the top frame is on its line. */
  const stopOf = (event: Protocol.Debugger.PausedEvent) => {
    const line = event.callFrames[0]?.location.lineNumber
    return input.stops.find(
      (stop) =>
        event.hitBreakpoints?.includes(
          breakpoints.get(stop.declaredStopIndex) ?? '',
        ) && line === breakpointLines.get(stop.declaredStopIndex),
    )
  }
  /** Binds the waiting TypeScript stops of a script through its source map; a script that is not theirs is left alone. */
  const bindTypeScriptStops = async (script: {
    scriptId: string
    url?: string
    sourceMapURL?: string
  }): Promise<void> => {
    for (const stop of [...unboundTypeScriptStops]) {
      if (
        script.url !== pathToFileURL(stop.file).href &&
        script.url !== stop.file
      )
        continue
      // Stop columns are 1-based; the map's are 0-based.
      const generated = generatedPositionOfOriginal(
        script.sourceMapURL,
        stop.line - 1,
        stop.column - 1,
      )
      if (!generated) continue
      unboundTypeScriptStops.splice(unboundTypeScriptStops.indexOf(stop), 1)
      const result = await connection().request('Debugger.setBreakpoint', {
        location: {
          scriptId: script.scriptId,
          lineNumber: generated.line,
          columnNumber: generated.column,
        },
      })
      breakpoints.set(stop.declaredStopIndex, result.breakpointId)
      breakpointLines.set(
        stop.declaredStopIndex,
        result.actualLocation.lineNumber,
      )
    }
  }
  const onPaused = (event: Protocol.Debugger.PausedEvent): void => {
    // V8 pauses before a source-mapped script runs: bind its stops now, then go on (CommonJS scripts bind when parsed instead).
    if (event.reason === 'instrumentation') {
      void bindTypeScriptStops({ ...event.data })
        .then(() => connection().request('Debugger.resume', {}))
        .catch(() => undefined)
      return
    }
    // The first pause is the entry pause (`--inspect-brk`); the run never sees it.
    if (!entryPaused) {
      entryPaused = true
      livePauses.set(0, { callFrames: event.callFrames })
      entry.resolve()
      return
    }
    const target = stopOf(event)
    const token = ++nextToken
    livePauses.set(token, { callFrames: event.callFrames, target })
    const frame = event.callFrames[0]
    const pause: NodeServerDebuggerPause = {
      token,
      sessionId: 'cdp',
      threadId: 1,
      reason: event.reason,
      declaredStopIndex: target?.declaredStopIndex,
      location: frame && {
        path: target?.path ?? 'other',
        line: target?.line ?? frame.location.lineNumber + 1,
      },
      // The window as it stood when the pause arrived: the run judges the stop by it, however long the context read below takes.
      ...windowAtArrival(),
    }
    if (input.expressionAtStop !== undefined) {
      handlers?.onArrival?.(token)
      if (target && frame)
        return reportWithAnswer(pause, frame, input.expressionAtStop)
    }
    // Only a declared hit that arrived inside the request window is reported with what its request context answered on the paused frame, as the editor's debugger reports it; any other pause is reported at once.
    if (target && frame && pause.inRequestWindowAtStop === true) {
      reportWithRequestContext(pause, frame)
      return
    }
    handlers?.onPause(pause)
  }
  return {
    assertSourcesUnchanged(): void {},
    async attach(attach): Promise<void> {
      cdp = await Cdp.connect(attach.endpoint, () => undefined)
      cdp.onClose = (): void => {
        if (!released) handlers?.onEnd('the inspector connection closed')
      }
      cdp.on('Debugger.paused', onPaused)
      cdp.on('Debugger.scriptParsed', (script) => {
        void bindTypeScriptStops(script).catch(() => undefined)
      })
      cdp.on('Debugger.resumed', () => {
        for (const token of [...livePauses.keys()].filter((key) => key > 0)) {
          livePauses.delete(token)
          handlers?.onResume(token)
        }
      })
      // js-debug lets a process go whose main context is gone: Node waits for that before it exits.
      cdp.on('Runtime.executionContextCreated', ({ context }) => {
        if (context.auxData?.isDefault === true) mainContext = context.id
      })
      cdp.on('Runtime.executionContextDestroyed', (destroyed) => {
        if (destroyed.executionContextId === mainContext) cdp?.close()
      })
      await cdp.request('Debugger.enable', undefined)
      await cdp.request('Runtime.enable', undefined)
      await cdp.request('Debugger.setInstrumentationBreakpoint', {
        instrumentation: 'beforeScriptWithSourceMapExecution',
      })
      await cdp.request('Runtime.runIfWaitingForDebugger', undefined)
      await entry.promise
      // The entry pause: the inspector must belong to the launched process.
      await verifyNodeTestInspectorOwnership(
        cdp,
        attach.packageRoot,
        attach.processGroup,
        attach.signal,
        () => undefined,
      )
    },
    subscribe(listener) {
      handlers = listener
      return { dispose: () => (handlers = undefined) }
    },
    async armStops(stops): Promise<NodeServerArmedStop[]> {
      const armed: NodeServerArmedStop[] = []
      for (const stop of stops) {
        // A TypeScript stop binds through the script's source map once the loader has compiled the file.
        if (stop.file.endsWith('.ts')) {
          unboundTypeScriptStops.push(stop)
          armed.push({
            declaredStopIndex: stop.declaredStopIndex,
            boundLine: stop.line,
          })
          continue
        }
        const result = await connection().request(
          'Debugger.setBreakpointByUrl',
          {
            lineNumber: stop.line - 1,
            url: pathToFileURL(stop.file).href,
          },
        )
        breakpoints.set(stop.declaredStopIndex, result.breakpointId)
        breakpointLines.set(stop.declaredStopIndex, stop.line - 1)
        armed.push({
          declaredStopIndex: stop.declaredStopIndex,
          boundLine: (result.locations[0]?.lineNumber ?? stop.line - 1) + 1,
        })
      }
      return armed
    },
    async releaseEntry(): Promise<void> {
      await connection().request('Debugger.resume', {})
    },
    setRequestWindow(open, options): void {
      requestWindowOpen = open
      requestWindowIsSignIn = open && options?.signIn === true
    },
    async capture(pause): Promise<NodeServerStopCapture> {
      const live = livePauses.get(pause.token)
      const frame = live?.callFrames[0]
      const target = live?.target
      if (!live || !frame || !target)
        throw new Error('The owned pause is no longer current.')
      const facts: NodeServerStopCapture['facts'] = []
      for (const inspection of target.inspections) {
        const result = await connection().request(
          'Debugger.evaluateOnCallFrame',
          {
            callFrameId: frame.callFrameId,
            expression: inspection.path,
            returnByValue: true,
          },
        )
        const value: unknown = result.result.value
        facts.push({
          path: inspection.path,
          mode: inspection.mode,
          display:
            typeof value === 'string' ? value : String(JSON.stringify(value)),
        })
      }
      return {
        path: target.path,
        line: target.line,
        sourceHash: target.hash,
        facts,
        unavailable: [],
        snapshot: { version: 1, frames: [], variables: [], limitations: [] },
      }
    },
    async resume(): Promise<void> {
      await connection().request('Debugger.resume', {})
    },
    async retireStops(): Promise<void> {
      for (const breakpointId of breakpoints.values())
        await connection().request('Debugger.removeBreakpoint', {
          breakpointId,
        })
      breakpoints.clear()
      breakpointLines.clear()
    },
    // A pause is reported as it arrives (the instrumentation pause before a script runs is no stop), a declared hit of a server run once its request context is read.
    hasUnreportedPause(): boolean {
      return pendingReports.size > 0
    },
    async arrivedStopsReported(): Promise<void> {
      await Promise.allSettled([...pendingReports])
    },
    async release(): Promise<void> {
      released = true
      cdp?.close()
      await waitUntil(
        () => cdp?.closed ?? true,
        'the inspector connection to close',
        5_000,
      )
    },
  }
}
