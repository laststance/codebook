import assert from 'node:assert/strict'
import { mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { BUN_SCRIPT_BOOTSTRAP } from '../bunScriptBootstrapPath'
import { StudyError } from '../errors'
import type { NodeScriptConfiguration } from '../nodeScriptConfigSchemas'
import type {
  BunScriptGateOutcome,
  NodeServerArmedStop,
  NodeServerDebugger,
  NodeServerDebuggerHandlers,
  NodeServerDebuggerInput,
  NodeServerDebuggerPause,
  NodeServerStopTarget,
} from '../nodeServerDebugger'
import { createOwnedNodeScriptRun } from '../ownedNodeScriptRun'
import { codebookStopLedger } from '../runtimeSupport/codebookStopLedger'
import { sha256 } from '../runtimeSupport/utils/sha256'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import type { ProcessOutputEvent } from '../utils/captureProcessOutput'
import type { NodeServerExit } from '../utils/launchNodeServer'

import { createManualClock } from './utils/createManualClock'
import { defer } from './utils/defer'
import { fakeScriptHistory } from './utils/nodeScriptRunHarness'
import {
  EDITOR_WORKSPACE,
  editorHarness,
  STOP_FILE,
} from './utils/nodeServerEditorHarness'
import { removeTestFolder } from './utils/removeTestFolder'

const WORKSPACE = '/repo-bun-script-test'
const ENTRY_FILE = `${WORKSPACE}/scripts/run.ts`
const VALID_HASH = 'b'.repeat(64)
const SAMPLE_HOLD_ID = '0'.repeat(32)

const TWO_STOPS = [
  { line: 14, column: 3 },
  { line: 20, column: 3 },
]

function plain<Value>(value: Value): Value {
  return JSON.parse(JSON.stringify(value))
}

function nextPauseOf(debug: NodeServerDebugger) {
  const buffered: NodeServerDebuggerPause[] = []
  const waiters: Array<(pause: NodeServerDebuggerPause) => void> = []
  const arrivals: number[] = []
  debug.subscribe({
    onArrival: (token) => arrivals.push(token),
    onPause: (pause) => {
      const waiter = waiters.shift()
      if (waiter) waiter(pause)
      else buffered.push(pause)
    },
    onResume: () => undefined,
    onEnd: () => undefined,
  })
  return {
    nextPause: (): Promise<NodeServerDebuggerPause> => {
      const next = buffered.shift()
      if (next) return Promise.resolve(next)
      return new Promise((resolve) => {
        waiters.push(resolve)
      })
    },
    arrivals,
  }
}

/** Fake CDP proxy connection that answers Bun script hold/gate requests and lets tests emit `Debugger.paused` or `Debugger.resumed`. */
function createScriptedGateCdp(
  options: {
    workingFolder?: string
    releaseResult?: unknown
    gateIds?: string[]
    failRemoveId?: string
    failReleaseWithDisconnect?: boolean
    onReleaseSent?: (
      emitPaused: (hitBreakpoints?: string[]) => void,
      emitResumed: () => void,
    ) => void
  } = {},
) {
  const listeners = new Map<string, Set<(params: unknown) => void>>()
  const requests: Array<{ method: string; params: unknown }> = []
  let closed = false
  let nextGateIndex = 0
  const gateIds = options.gateIds ?? ['cdp-gate-1', 'cdp-gate-2']
  const emitPaused = (hitBreakpoints?: string[]): void => {
    for (const listener of listeners.get('Debugger.paused') ?? [])
      listener({ reason: 'other', hitBreakpoints })
  }
  const emitResumed = (): void => {
    for (const listener of listeners.get('Debugger.resumed') ?? []) listener({})
  }
  return {
    requests,
    emitPaused,
    emitResumed,
    isClosed: () => closed,
    cdp: {
      get closed(): boolean {
        return closed
      },
      subscribe: async (events: string[]): Promise<void> => {
        requests.push({ method: 'JsDebug.subscribe', params: { events } })
      },
      on: (method: string, listener: (params: unknown) => void): void => {
        const set = listeners.get(method) ?? new Set()
        set.add(listener)
        listeners.set(method, set)
      },
      close: (): void => {
        closed = true
      },
      requestQuietly: async (method: string, params?: unknown) => {
        requests.push({ method, params })
        if (method === 'Debugger.setBreakpointByUrl') {
          const breakpointId =
            gateIds[nextGateIndex++] ?? `cdp-gate-${nextGateIndex}`
          return { breakpointId, locations: [] }
        }
        if (method === 'Debugger.removeBreakpoint') {
          const id = (params as { breakpointId?: string })?.breakpointId
          if (options.failRemoveId && id === options.failRemoveId)
            throw new Error('removeBreakpoint failed')
          return {}
        }
        if (method === 'Runtime.evaluate') {
          const expression = String(
            (params as { expression?: string })?.expression ?? '',
          )
          if (
            expression.includes("Object.hasOwn(hold, 'reached')") ||
            expression.includes('?.reached === true')
          )
            return { result: { value: true } }
          if (expression === 'process.cwd()')
            return {
              result: { value: options.workingFolder ?? EDITOR_WORKSPACE },
            }
          if (expression.includes('hold.release()')) {
            if (options.failReleaseWithDisconnect) {
              closed = true
              throw new Error('CDP disconnected while releasing hold')
            }
            options.onReleaseSent?.(emitPaused, emitResumed)
            return {
              result: {
                value:
                  options.releaseResult === undefined
                    ? true
                    : options.releaseResult,
              },
            }
          }
        }
        return {}
      },
    },
  }
}

/** Builds an in-memory `OwnedNodeScriptRun` configured with `loader: "bun"` and customizable gate/arm/exit hooks. */
function createBunScriptRunHarness(
  options: {
    workspace?: string
    entryFile?: string
    entryRelative?: string
    stopRelative?: string
    stopFile?: string
    stopLine?: number
    stopColumn?: number
    citedSources?: Array<{
      path: string
      hash: string
      text: string
      lineCount: number
    }>
    args?: string[]
    prepareGate?: (input: {
      holdToken: string
      entryFile: string
      stopFiles: string[]
      signal: AbortSignal
      beforeHoldRelease?: (signal: AbortSignal) => Promise<void>
      onHoldReleaseDispatched: () => void
      onHoldReleaseNotExecuted?: () => void
      onGatePaused?: () => void
    }) => Promise<BunScriptGateOutcome>
    armStops?: (
      stops: NodeServerStopTarget[],
      signal: AbortSignal,
    ) => Promise<NodeServerArmedStop[]>
    currentlyBoundStops?: () => NodeServerArmedStop[]
    releaseGate?: (
      signal: AbortSignal,
      options?: { onBeforeRelease?: () => void },
    ) => Promise<void>
    resolveStopsImpl?: () => Promise<NodeServerStopTarget[]>
    readProcessStartImpl?: () => Promise<string | undefined>
    readProcessCwdImpl?: () => Promise<string | undefined>
    rememberProcessImpl?: () => Promise<void>
    createDebuggerImpl?: (input: NodeServerDebuggerInput) => NodeServerDebugger
    failCloseOnce?: boolean
  } = {},
) {
  const workspace = options.workspace ?? WORKSPACE
  const entryRelative = options.entryRelative ?? 'scripts/run.ts'
  const entryFile = options.entryFile ?? `${workspace}/${entryRelative}`
  const stopRelative = options.stopRelative ?? entryRelative
  const stopFile = options.stopFile ?? `${workspace}/${stopRelative}`
  const stopLine = options.stopLine ?? 5
  const stopColumn = options.stopColumn ?? 1
  const order: string[] = []
  const events: Array<{ type: string; detail: unknown }> = []
  const closeOptions: Array<{ retried?: boolean }> = []
  const clock = createManualClock()
  const history = fakeScriptHistory(order)
  const exitEvent = defer<NodeServerExit>()
  const closeEvent = defer<NodeServerExit>()
  let exitFact: NodeServerExit | undefined
  let closeFact: NodeServerExit | undefined
  let outputText = ''
  let emitOutput:
    ((event: ProcessOutputEvent) => void | Promise<void>) | undefined
  let launchRequest: Record<string, unknown> | undefined
  let debugHandlers: NodeServerDebuggerHandlers | undefined
  let groupAlive = true
  let readStartCalls = 0
  let rememberCalls = 0
  let forgetCalls = 0
  let closeFailedOnce = false

  const configuration: NodeScriptConfiguration = {
    version: 1,
    adapter: 'node-script',
    book: {
      bookId: 'bun-script-book',
      revision: 1,
      nodeId: 'bun-script',
      anchorIndex: 0,
    },
    packageRoot: '.',
    entry: entryRelative,
    loader: 'bun',
    ...(options.args ? { args: options.args } : {}),
    source: {
      path: stopRelative,
      hash: VALID_HASH,
      line: stopLine,
      column: stopColumn,
    },
    inspections: [{ path: 'result', mode: 'value', required: true }],
  }

  const defaultStop: NodeServerStopTarget = {
    declaredStopIndex: 0,
    path: stopRelative,
    file: stopFile,
    line: stopLine,
    column: stopColumn,
    hash: VALID_HASH,
    inspections: [{ path: 'result', mode: 'value', required: true }],
  }

  const run = createOwnedNodeScriptRun({
    workspace,
    configuration,
    runId: 'bun-script-run-1',
    citedSources: options.citedSources ?? [
      {
        path: entryRelative,
        hash: VALID_HASH,
        text: 'const result = 1\n',
        lineCount: 1,
      },
    ],
    record: (type, detail) => {
      events.push({ type, detail })
    },
    history: history.sink,
    dependencies: {
      clock: {
        now: () => clock.now(),
        set: (callback, delayMs) => {
          const id = clock.setTimeout(callback, delayMs)
          return (): void => clock.clearTimeout(id)
        },
      },
      node: { executable: '/usr/local/bin/node', version: '24.23.0' },
      confirmRun: async () => true,
      resolveStops: async () =>
        options.resolveStopsImpl ? options.resolveStopsImpl() : [defaultStop],
      resolveLaunch: async () => ({
        packageRoot: workspace,
        entry: entryFile,
        loader: {
          kind: 'bun',
          executable: '/Users/learner/.bun/bin/bun',
          version: '1.5.0',
          bootstrap: BUN_SCRIPT_BOOTSTRAP,
        },
      }),
      createDebugger: (input) => {
        if (options.createDebuggerImpl) return options.createDebuggerImpl(input)
        const fakeDebugger: NodeServerDebugger = {
          assertSourcesUnchanged: () => undefined,
          attach: async (attachInput) => {
            order.push(
              `attach:${attachInput.runtime}:${Boolean(attachInput.bunScriptMode)}`,
            )
          },
          subscribe: (handlers) => {
            debugHandlers = handlers
            return { dispose: () => undefined }
          },
          prepareBunScriptGate: async (gateInput) => {
            order.push('prepareBunScriptGate')
            if (options.prepareGate) return options.prepareGate(gateInput)
            await gateInput.beforeHoldRelease?.(gateInput.signal)
            gateInput.onHoldReleaseDispatched()
            gateInput.onGatePaused?.()
            return { outcome: 'paused' }
          },
          armStops: async (stops, signal) => {
            order.push('armStops')
            if (options.armStops) return options.armStops(stops, signal)
            return stops.map((stop) => ({
              declaredStopIndex: stop.declaredStopIndex,
              breakpointId: 100 + stop.declaredStopIndex,
              boundLine: stop.line,
            }))
          },
          currentlyBoundStops: () =>
            options.currentlyBoundStops
              ? options.currentlyBoundStops()
              : [{ declaredStopIndex: 0, boundLine: stopLine }],
          releaseEntry: async () => {
            order.push('releaseEntry')
          },
          releaseBunScriptGate: async (signal, gateOptions) => {
            order.push('releaseBunScriptGate')
            if (options.releaseGate) {
              await options.releaseGate(signal, gateOptions)
              return
            }
            gateOptions?.onBeforeRelease?.()
          },
          setRequestWindow: (open) => {
            order.push(`window:${open}`)
          },
          capture: async () => ({
            path: stopRelative,
            line: stopLine,
            sourceHash: VALID_HASH,
            frameName: `run(${String(launchRequest?.bunScriptHoldToken ?? '')} ${BUN_SCRIPT_BOOTSTRAP})`,
            facts: [
              {
                path: 'result',
                mode: 'value',
                display: `val=${String(launchRequest?.bunScriptHoldToken ?? '')} at ${BUN_SCRIPT_BOOTSTRAP}`,
              },
            ],
            unavailable: [],
            snapshot: {
              version: 1,
              frames: [
                {
                  name: `fn_${String(launchRequest?.bunScriptHoldToken ?? '')}`,
                  line: stopLine,
                  column: stopColumn,
                  source: {
                    name: stopRelative,
                    text: 'const result = 1\n',
                    hash: VALID_HASH,
                    line: stopLine,
                  },
                  scopes: [{ name: 'Closure', variables: [] }],
                },
              ],
              variables: [],
              limitations: [],
              savesNoScopeValues: true,
            },
          }),
          resume: async () => {
            order.push('resume')
          },
          retireStops: async () => undefined,
          release: async () => {
            order.push('detach')
          },
          hasUnreportedPause: () => false,
        }
        return fakeDebugger
      },
      launch: async (request, _record, onOutput) => {
        order.push('launch')
        launchRequest = request
        emitOutput = onOutput
        return {
          pid: 55100,
          processGroup: 55100,
          inspectorEndpoint: async () => 'ws://127.0.0.1:59100/bun-script-id',
          output: () => outputText,
          elapsedMs: () => 25,
          exited: () => closeFact,
          whenExited: () => closeEvent.promise,
          waitForExit: async () => closeFact,
          exitedEvent: () => exitFact,
          whenExitEvent: () => exitEvent.promise,
          close: async (detach, closeInput) => {
            closeOptions.push({ retried: closeInput?.retried })
            if (options.failCloseOnce && !closeFailedOnce) {
              closeFailedOnce = true
              throw new Error('simulated close failure')
            }
            if (detach) await detach()
            order.push('close')
            groupAlive = false
            return closeFact ?? { exitCode: null, signal: 'SIGKILL' }
          },
        }
      },
      signalGroup: (_group, signal) => {
        order.push(`signal:${signal}`)
        if (signal === 'SIGKILL') groupAlive = false
      },
      isGroupGone: () => !groupAlive,
      isProcessGone: () => !groupAlive,
      readProcessStart: async () => {
        readStartCalls += 1
        return options.readProcessStartImpl
          ? options.readProcessStartImpl()
          : 'Sat Dec 19 07:00:00 2026'
      },
      readProcessCwd: async () =>
        options.readProcessCwdImpl ? options.readProcessCwdImpl() : workspace,
      readListeningPorts: async () => [],
      rememberProcess: async () => {
        rememberCalls += 1
        order.push('rememberProcess')
        if (options.rememberProcessImpl) await options.rememberProcessImpl()
      },
      forgetProcess: async () => {
        forgetCalls += 1
        order.push('forgetProcess')
      },
    },
  })

  return {
    run,
    order,
    events,
    closeOptions,
    clock,
    history,
    launchRequest: () => launchRequest,
    handlers: () => debugHandlers,
    counts: () => ({ readStartCalls, rememberCalls, forgetCalls }),
    printOutput: async (
      text: string,
      channel: 'stdout' | 'stderr' = 'stdout',
    ): Promise<void> => {
      outputText += text
      await emitOutput?.({ sequence: 1, elapsedMs: 12, channel, text })
    },
    exits: (fact: NodeServerExit, closePipes = true): void => {
      exitFact = fact
      exitEvent.resolve(fact)
      if (closePipes) {
        groupAlive = false
        closeFact = fact
        closeEvent.resolve(fact)
      }
    },
  }
}

// ---------------------------------------------------------------- [P0] prompt termination during stalled preparation

// Value: protects=[P0] Stop called while Bun script preparation hangs in an unresponsive gate/arming promise sends SIGKILL to the owned process group promptly without detaching first and without waiting on the stalled preparation; fails_when=Stop blocks on this.preparation until the 10 s deadline or detaches before killing; seam=OwnedNodeScriptRun + NodeProcessRun with hanging prepareBunScriptGate; no_claim=OS SIGKILL delivery
test('[P0] stop during a stalled Bun script gate kills the owned process group promptly without detaching first', async () => {
  // Arrange
  const gateEntered = defer<void>()
  const harness = createBunScriptRunHarness({
    // Deliberately ignore signal to prove NodeProcessRun kills without waiting for a stalled preparation.
    prepareGate: async () => {
      gateEntered.resolve()
      return await new Promise<BunScriptGateOutcome>(() => undefined)
    },
  })
  const preparing = harness.run.prepare().catch((error: unknown) => error)
  await gateEntered.promise

  // Act
  const stopping = harness.run.stop()
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(25)
  await stopping

  // Assert
  assert.ok(harness.order.includes('signal:SIGKILL'))
  assert.ok(harness.order.includes('detach'))
  assert.ok(
    harness.order.indexOf('signal:SIGKILL') < harness.order.indexOf('detach'),
    `expected SIGKILL before detach, got ${JSON.stringify(harness.order)}`,
  )
  assert.equal(harness.run.view().state, 'stopped')
  void preparing
})

// Value: protects=[P0] stop arriving while readProcessStart is in flight never lets a late rememberProcess write a stale orphan record after forgetProcess; fails_when=rememberProcess executes after stop aborted preparation; seam=OwnedNodeScriptRun + NodeProcessRun with gated readProcessStart; no_claim=workspaceState persistence
test('[P0] stop during readProcessStart never writes a late orphan record after forgetProcess', async () => {
  // Arrange
  const startRead = defer<string>()
  const readEntered = defer<void>()
  const harness = createBunScriptRunHarness({
    readProcessStartImpl: async () => {
      readEntered.resolve()
      return startRead.promise
    },
  })
  const preparing = harness.run.prepare().catch((error: unknown) => error)
  await readEntered.promise

  // Act
  const stopping = harness.run.stop()
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(25)
  await stopping
  startRead.resolve('Sat Dec 19 07:00:00 2026')
  await preparing

  // Assert
  assert.equal(harness.counts().rememberCalls, 0)
  assert.ok(harness.counts().forgetCalls >= 1)
})

// ---------------------------------------------------------------- [P1]/[P2] VscodeNodeServerDebugger Bun script mode & gate

// Value: protects=[P2] Bun script mode adds the workspace sourceMapPathOverrides and bunScriptBootstrap.mjs skipFiles strictly when bunScriptMode is true, keeping node-server Bun attach options identical; fails_when=node-server gains script overrides or script mode misses them; seam=editorHarness startDebugging configuration; no_claim=js-debug sourcemap resolution
test('VscodeNodeServerDebugger scopes workspace sourceMapPathOverrides and bunScriptBootstrap skipFiles strictly to bunScriptMode', async () => {
  // Arrange
  const scriptEditor = await editorHarness({ noAutomaticStop: true })
  const serverEditor = await editorHarness({ noAutomaticStop: true })
  const scriptDebug = scriptEditor.createDebugger(TWO_STOPS)
  const serverDebug = serverEditor.createDebugger(TWO_STOPS)

  // Act
  await scriptDebug.debug.attach({
    endpoint: 'ws://127.0.0.1:9229/s1',
    packageRoot: `${EDITOR_WORKSPACE}/examples/a`,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })
  await serverDebug.debug.attach({
    endpoint: 'ws://127.0.0.1:9229/s2',
    packageRoot: `${EDITOR_WORKSPACE}/examples/a`,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    signal: AbortSignal.timeout(5_000),
  })

  // Assert
  assert.deepEqual(
    plain(scriptEditor.started[0]?.configuration.sourceMapPathOverrides),
    {
      '/*': `${EDITOR_WORKSPACE}/examples/a/*`,
      [`${EDITOR_WORKSPACE}/*`]: `${EDITOR_WORKSPACE}/./*`,
    },
  )
  assert.ok(
    (scriptEditor.started[0]?.configuration.skipFiles as string[]).includes(
      BUN_SCRIPT_BOOTSTRAP,
    ),
  )
  assert.deepEqual(
    plain(serverEditor.started[0]?.configuration.sourceMapPathOverrides),
    { '/*': `${EDITOR_WORKSPACE}/examples/a/*` },
  )
  assert.equal(
    (serverEditor.started[0]?.configuration.skipFiles as string[]).includes(
      BUN_SCRIPT_BOOTSTRAP,
    ),
    false,
  )
  await scriptDebug.debug.release()
  await serverDebug.debug.release()
})

// Value: protects=[P1] a positively owned Bun script gate pause standing on a freshly verified declared stop is explicitly promoted through onArrival, codebookStopLedger, livePauses, and onPause without continuing past it; fails_when=gate is continued past the declared stop or classified unowned because armStops ran after the gate arrived; seam=VscodeNodeServerDebugger + editorHarness + fake gate CDP; no_claim=Bun inspector runtime
test('[P1] VscodeNodeServerDebugger promotes a positively owned gate pause on a verified declared stop through ledger and onPause', async () => {
  // Arrange
  codebookStopLedger.reset()
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        emitPaused(['cdp-gate-1'])
        editorRef?.adapter.stop('breakpoint', undefined, {
          file: STOP_FILE,
          line: 14,
          column: 3,
        })
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  const { nextPause, arrivals } = nextPauseOf(debug)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-promote',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })

  // Act
  let dispatched = false
  const outcome = await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => {
      dispatched = true
    },
  })
  await debug.armStops(
    TWO_STOPS.map((stop, index) => ({
      declaredStopIndex: index,
      path: 'src/routes/users.ts',
      file: STOP_FILE,
      line: stop.line,
      column: stop.column,
      hash: VALID_HASH,
      inspections: [{ path: 'user.id', mode: 'value', required: true }],
    })),
    AbortSignal.timeout(5_000),
  )
  debug.setRequestWindow(true)
  await debug.releaseBunScriptGate!(AbortSignal.timeout(5_000))
  const pause = await nextPause()

  // Assert
  assert.equal(dispatched, true)
  assert.deepEqual(plain(outcome), { outcome: 'paused' })
  assert.equal(fakeCdp.isClosed(), true)
  assert.equal(pause.declaredStopIndex, 0)
  assert.equal(arrivals.includes(pause.token), true)
  assert.equal(codebookStopLedger.isCodebookCausedStop(pause.sessionId), true)
  assert.equal(
    editor.requests.some((request) => request.command === 'continue'),
    false,
  )
  await debug.release()
})

// Value: protects=[P1] a pause at the gate without exclusive CDP gate IDs (exception, debugger statement, learner breakpoint) stays held and is NEVER auto-continued; fails_when=non-gate pause triggers DAP continue; seam=VscodeNodeServerDebugger + editorHarness + fake gate CDP; no_claim=Bun exception events
test('[P1] VscodeNodeServerDebugger keeps a non-gate pause (empty CDP hitBreakpoints) held without sending continue', async () => {
  // Arrange
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        // Exception / debugger statement: CDP paused carries empty hitBreakpoints.
        emitPaused([])
        editorRef?.adapter.stop('breakpoint', undefined, {
          file: STOP_FILE,
          line: 1,
          column: 1,
        })
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  const { nextPause } = nextPauseOf(debug)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-nongate',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })

  // Act
  await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => undefined,
  })
  await debug.armStops(
    TWO_STOPS.map((stop, index) => ({
      declaredStopIndex: index,
      path: 'src/routes/users.ts',
      file: STOP_FILE,
      line: stop.line,
      column: stop.column,
      hash: VALID_HASH,
      inspections: [{ path: 'user.id', mode: 'value', required: true }],
    })),
    AbortSignal.timeout(5_000),
  )
  debug.setRequestWindow(true)
  await debug.releaseBunScriptGate!(AbortSignal.timeout(5_000))
  const pause = await nextPause()

  // Assert
  assert.equal(pause.declaredStopIndex, undefined)
  assert.equal(
    editor.requests.some((request) => request.command === 'continue'),
    false,
  )
  await debug.release()
})

// Value: protects=[P1] a learner resuming the gate pause during arming makes releaseBunScriptGate refuse preparation instead of continuing a replacement pause; fails_when=stale gate sends continue to a later pause; seam=VscodeNodeServerDebugger + editorHarness; no_claim=editor toolbar UX
test('[P1] VscodeNodeServerDebugger refuses releaseBunScriptGate when the learner resumed the gate pause during arming', async () => {
  // Arrange
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        emitPaused(['cdp-gate-1'])
        editorRef?.adapter.stop('breakpoint', undefined, {
          file: STOP_FILE,
          line: 1,
          column: 1,
        })
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-stale',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })
  await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => undefined,
  })
  // Learner continues the gate pause and hits a new stop on thread 1 during arming.
  const finishContinue = editor.adapter.learnerSendsContinue(1)
  finishContinue({ allThreadsContinued: false })
  editor.adapter.stop('exception', undefined, { file: STOP_FILE, line: 99 }, 1)

  // Act / Assert
  await assert.rejects(
    debug.releaseBunScriptGate!(AbortSignal.timeout(5_000)),
    /no longer current/,
  )
  assert.equal(
    editor.requests.some((request) => request.command === 'continue'),
    false,
  )
  await debug.release()
})

// Value: protects=[P1] continuing a pure owned gate pause while another thread is paused uses singleThread when supported and holds when singleThread is unsupported; fails_when=gate continuation releases another paused thread; seam=VscodeNodeServerDebugger + editorHarness; no_claim=Bun worker threads
test('[P1] VscodeNodeServerDebugger continues a pure owned gate pause with singleThread when another thread is paused', async () => {
  // Arrange
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        emitPaused(['cdp-gate-1'])
        editorRef?.adapter.stop(
          'breakpoint',
          undefined,
          {
            file: STOP_FILE,
            line: 1,
            column: 1,
          },
          1,
        )
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    supportsSingleThreadExecution: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-single-thread',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })
  await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => undefined,
  })
  // Another thread stops on a learner exception before gate release.
  editor.adapter.stop('exception', undefined, { file: STOP_FILE, line: 50 }, 2)

  // Act
  await debug.releaseBunScriptGate!(AbortSignal.timeout(5_000))

  // Assert
  const continueRequest = editor.requests.find(
    (request) => request.command === 'continue',
  )
  assert.deepEqual(plain(continueRequest?.arguments), {
    threadId: 1,
    singleThread: true,
  })
  await debug.release()
})

// ---------------------------------------------------------------- [P1]/[P2] OwnedNodeScriptRun Bun lifecycle, early exit, masking, revalidation

// Value: protects=[P1] natural process exit after Bun hold release (empty script / syntax error / early process.exit(3)) resolves prepare, preserves observed end with exitCode and sanitized output, preserves history, and avoids spurious groupNotSignalled: gone; fails_when=early natural exit becomes SERVER_EXITED preparation failure or loses history; seam=OwnedNodeScriptRun with Bun gate outcome ended; no_claim=real Bun exit
test('[P1] natural exit after Bun hold release preserves observed end and durable history without spurious groupNotSignalled', async () => {
  // Arrange
  let harnessRef: ReturnType<typeof createBunScriptRunHarness> | undefined
  const harness = createBunScriptRunHarness({
    prepareGate: async (input) => {
      input.onHoldReleaseDispatched()
      await harnessRef?.printOutput('imported module exited early\n', 'stderr')
      harnessRef?.exits({ exitCode: 3, signal: null })
      return { outcome: 'ended' }
    },
  })
  harnessRef = harness

  // Act
  await harness.run.prepare()
  await waitUntil(
    () => (harness.run.view().end ? true : undefined),
    'observed early natural exit end',
    2_000,
    AbortSignal.timeout(2_000),
  )

  // Assert
  const view = harness.run.view()
  assert.equal(view.state, 'ended')
  assert.equal(view.runFailure, undefined)
  assert.equal(view.end?.kind, 'exited')
  assert.equal(view.end?.exitCode, 3)
  assert.equal(view.end?.groupNotSignalled, undefined)
  assert.match(view.end?.output.tail ?? '', /imported module exited early/)
  assert.ok(harness.history.told.some((entry) => entry.call === 'end'))
})

// Value: protects=[P1] debug session ending after hold release while Bun is still running (did not exit) fails preparation and kills first instead of pretending the script exited; fails_when=unmonitored script runs on or reports exited; seam=OwnedNodeScriptRun + manual clock; no_claim=VS Code session termination
test('[P1] debug session ending after Bun hold release while process has not exited fails preparation and kills first', async () => {
  // Arrange
  const gateEnded = defer<void>()
  const harness = createBunScriptRunHarness({
    prepareGate: async (input) => {
      input.onHoldReleaseDispatched()
      gateEnded.resolve()
      return { outcome: 'ended' }
    },
  })

  // Act
  const preparing = harness.run.prepare().catch((error: unknown) => error)
  await gateEnded.promise
  // Let prepareBunScript enter confirmNaturalExitAfterHold and register its settle timer on the manual clock.
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(600)
  const failure = await preparing

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.match(failure.message, /debug session ended before the Bun script/)
  assert.ok(harness.order.includes('signal:SIGKILL'))
})

// Value: protects=[P1] Bun script runs mask the private hold token and bootstrap path across output, captures, views, errors, and journal events EVEN WITH NO CLI ARGS, and enable dropInspectorLines; fails_when=holdToken or bootstrap path leaks when configuration.args is omitted; seam=OwnedNodeScriptRun with zero args; no_claim=real Bun stderr
test('[P1] Bun script runs mask hold token and bootstrap path everywhere even when no CLI args are declared', async () => {
  // Arrange
  const harness = createBunScriptRunHarness()

  // Act
  await harness.run.prepare()
  const holdToken = String(harness.launchRequest()?.bunScriptHoldToken ?? '')
  assert.match(holdToken, /^[0-9a-f]{32}$/)
  assert.equal(harness.launchRequest()?.dropInspectorLines, true)
  await harness.printOutput(`leaked ${holdToken} and ${BUN_SCRIPT_BOOTSTRAP}\n`)
  harness.handlers()?.onPause({
    token: 1,
    sessionId: 's1',
    threadId: 1,
    reason: 'breakpoint',
    declaredStopIndex: 0,
    location: { path: 'scripts/run.ts', line: 5 },
  })
  await waitUntil(
    () => (harness.run.view().captures.length === 1 ? true : undefined),
    'captured masked stop',
    2_000,
    AbortSignal.timeout(2_000),
  )
  const view = harness.run.view()
  await harness.run.stop()

  // Assert
  const serializedView = JSON.stringify(view)
  const serializedEvents = JSON.stringify(harness.events)
  const serializedHistory = JSON.stringify(harness.history.told)
  for (const text of [serializedView, serializedEvents, serializedHistory]) {
    assert.equal(text.includes(holdToken), false, 'holdToken leaked')
    assert.equal(
      text.includes(BUN_SCRIPT_BOOTSTRAP),
      false,
      'BUN_SCRIPT_BOOTSTRAP leaked',
    )
  }
})

// Value: protects=[P2] hardened assertEveryStopBound rejects missing, duplicate, and unexpected arming answers and uses script-specific unbound wording; fails_when=missing arming answer passes silently; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=js-debug replies
test('[P2] Bun script arming refuses missing stop answers and names script gate wording for unbound stops', async () => {
  // Arrange
  const missingHarness = createBunScriptRunHarness({
    armStops: async () => [],
  })
  const duplicateHarness = createBunScriptRunHarness({
    armStops: async () => [
      { declaredStopIndex: 0, boundLine: 5 },
      { declaredStopIndex: 0, boundLine: 5 },
    ],
  })

  // Act
  const missingFailure = await missingHarness.run
    .prepare()
    .catch((error: unknown) => error)
  const duplicateFailure = await duplicateHarness.run
    .prepare()
    .catch((error: unknown) => error)

  // Assert
  assert.ok(missingFailure instanceof StudyError)
  assert.match(
    missingFailure.message,
    /once the gated file loaded, so the script was not continued past the gate/,
  )
  assert.ok(duplicateFailure instanceof StudyError)
  assert.match(duplicateFailure.message, /duplicate arming answers/)
})

// Value: protects=[P2] pre-release disk source revalidation refuses with SOURCE_CHANGED if a cited file changed during attach before releasing the Bun hold; fails_when=modified source runs without SOURCE_CHANGED refusal; seam=OwnedNodeScriptRun with resolveStops throwing SOURCE_CHANGED on third call; no_claim=filesystem watch
test('[P2] pre-release source revalidation refuses with SOURCE_CHANGED if cited disk source changed during attach', async () => {
  // Arrange
  let resolveCount = 0
  let gateCalled = false
  const harness = createBunScriptRunHarness({
    resolveStopsImpl: async () => {
      resolveCount += 1
      // Call 1: checkSource before confirmation; Call 2: post-confirmation checkBeforeSpawning; Call 3: revalidateBeforeRelease before hold release.
      if (resolveCount >= 3)
        throw new StudyError(
          'SOURCE_CHANGED',
          'The cited source scripts/run.ts changed on disk since the article cited it.',
        )
      return [
        {
          declaredStopIndex: 0,
          path: 'scripts/run.ts',
          file: ENTRY_FILE,
          line: 5,
          column: 1,
          hash: VALID_HASH,
          inspections: [{ path: 'result', mode: 'value', required: true }],
        },
      ]
    },
    prepareGate: async (input) => {
      gateCalled = true
      input.onHoldReleaseDispatched()
      return { outcome: 'paused' }
    },
  })

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'SOURCE_CHANGED')
  assert.equal(gateCalled, false)
  assert.ok(harness.order.includes('signal:SIGKILL'))
})

// Value: protects=[P0] awaitFirstGateStopOrEnd captures the exact post-release stop even if earlier sessionStops were spliced out before release; fails_when=sessionStops length shrinkage makes prepareBunScriptGate miss the gate stop; seam=VscodeNodeServerDebugger + editorHarness; no_claim=Bun inspector
test('[P0] VscodeNodeServerDebugger captures the gate pause even after an earlier Bun stop is resumed and spliced', async () => {
  // Arrange
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        emitPaused(['cdp-gate-1'])
        editorRef?.adapter.stop('breakpoint', undefined, {
          file: STOP_FILE,
          line: 1,
          column: 1,
        })
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-splice',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })
  // Simulate an earlier pause arriving and then resuming (splicing sessionStops) right before the gate pause.
  editor.adapter.stop('breakpoint', undefined, { file: STOP_FILE, line: 99 }, 1)
  const finishEarlier = editor.adapter.learnerSendsContinue(1)
  finishEarlier({ allThreadsContinued: true })

  // Act
  const outcome = await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => undefined,
  })

  // Assert
  assert.deepEqual(plain(outcome), { outcome: 'paused' })
  await debug.release()
})

// Value: protects=[P1] an in-flight learner continue/step during gate arming causes releaseBunScriptGate to refuse rather than send a duplicate continue; fails_when=Codebook sends continue behind an unanswered learner step; seam=VscodeNodeServerDebugger + editorHarness; no_claim=Bun runtime
test('[P1] VscodeNodeServerDebugger refuses releaseBunScriptGate while a learner continue is still in flight', async () => {
  // Arrange
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        emitPaused(['cdp-gate-1'])
        editorRef?.adapter.stop(
          'breakpoint',
          undefined,
          { file: STOP_FILE, line: 1, column: 1 },
          1,
        )
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-pending-resume',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })
  await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => undefined,
  })
  // Learner sends Continue (still unanswered when releaseBunScriptGate runs).
  editor.adapter.learnerSendsContinue(1)

  // Act / Assert
  await assert.rejects(
    debug.releaseBunScriptGate!(AbortSignal.timeout(5_000)),
    /no longer current/,
  )
  assert.equal(
    editor.requests.some((request) => request.command === 'continue'),
    false,
  )
  await debug.release()
})

// Value: protects=[P1] stop() arriving during confirmNaturalExitAfterHold rejects prepare() instead of resolving cleanly as a natural exit; fails_when=SIGKILL from stop() satisfies confirmNaturalExitAfterHold; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=OS signaling
test('[P1] stop during confirmNaturalExitAfterHold rejects prepare instead of resolving cleanly', async () => {
  // Arrange
  const gateEnded = defer<void>()
  const harness = createBunScriptRunHarness({
    prepareGate: async (input) => {
      input.onHoldReleaseDispatched()
      gateEnded.resolve()
      return { outcome: 'ended' }
    },
  })

  // Act
  const preparing = harness.run.prepare().catch((error: unknown) => error)
  await gateEnded.promise
  await new Promise((resolve) => setImmediate(resolve))
  const stopping = harness.run.stop()
  // Simulated SIGKILL kills the process while stop() is running.
  harness.exits({ exitCode: null, signal: 'SIGKILL' })
  await stopping
  const failure = await preparing

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
})

// Value: protects=[P1] post-hold arming failure when Bun exits concurrently is preserved as RUNTIME_FAILED instead of being overwritten by SERVER_EXITED and swallowed as a natural exit; fails_when=missing stops pass silently when process exits; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=Bun inspector
test('[P1] post-hold arming failure with concurrent process exit rejects instead of pretending natural exit', async () => {
  // Arrange
  let harnessRef: ReturnType<typeof createBunScriptRunHarness> | undefined
  const harness = createBunScriptRunHarness({
    armStops: async () => {
      harnessRef?.exits({ exitCode: 0, signal: null })
      return []
    },
  })
  harnessRef = harness

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.match(failure.message, /did not bind|exited while Codebook was arming/)
})

// Value: protects=[P1]/[P2] post-spawn NODE_SCRIPT_SOURCE_REFUSED during revalidateBeforeRelease gets sideEffects: unknown (never none) and file:// bootstrap URL is masked even with no args; fails_when=post-spawn refusal keeps sideEffects none or file:// URL leaks; seam=OwnedNodeScriptRun; no_claim=filesystem symlink
test('[P1] post-spawn revalidation refusal upgrades sideEffects to unknown and masks file:// bootstrap URL', async () => {
  // Arrange
  let stopCallCount = 0
  const harness = createBunScriptRunHarness({
    resolveStopsImpl: async () => {
      stopCallCount += 1
      if (stopCallCount >= 3)
        throw new StudyError(
          'NODE_SCRIPT_SOURCE_REFUSED',
          `refused ${pathToFileURL(BUN_SCRIPT_BOOTSTRAP).href}`,
          undefined,
          undefined,
          undefined,
          { reason: 'outside-package', sideEffects: 'none' },
        )
      return [
        {
          declaredStopIndex: 0,
          path: 'scripts/run.ts',
          file: ENTRY_FILE,
          line: 5,
          column: 1,
          hash: VALID_HASH,
          inspections: [{ path: 'result', mode: 'value', required: true }],
        },
      ]
    },
  })

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(failure.details?.sideEffects, 'unknown')
  assert.match(
    failure.recoveryOverride ?? '',
    /already been spawned.*side effects are unknown/i,
  )
  assert.equal(
    failure.message.includes(pathToFileURL(BUN_SCRIPT_BOOTSTRAP).href),
    false,
  )
})

// ---------------------------------------------------------------- Ship Pass 1 regression tests

// Value: protects=[P1] pre-kill SIGKILL during stalled preparation marks server.close as retried: true so recycled PGIDs are always confirmed before any further signal; fails_when=server.close runs with retried: false after a pre-kill; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=OS PGID reuse
test('[P1] pre-kill SIGKILL during stalled preparation passes retried: true to server.close', async () => {
  // Arrange
  const gateEntered = defer<void>()
  const harness = createBunScriptRunHarness({
    prepareGate: async () => {
      gateEntered.resolve()
      return await new Promise<BunScriptGateOutcome>(() => undefined)
    },
  })
  const preparing = harness.run.prepare().catch(() => undefined)
  await gateEntered.promise

  // Act
  const stopping = harness.run.stop()
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(25)
  await stopping

  // Assert
  assert.equal(harness.closeOptions[0]?.retried, true)
  void preparing
})

// Value: protects=[P1] Bun stop binding recheck immediately before gate release refuses continuation if a breakpoint was withdrawn after armStops; fails_when=gate releases with an unbound declared stop; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=js-debug withdrawal events
test('[P1] Bun gate release rechecks stop bindings after final source revalidation and refuses withdrawn stops', async () => {
  // Arrange
  let boundReadCount = 0
  const harness = createBunScriptRunHarness({
    currentlyBoundStops: () => {
      boundReadCount += 1
      // Call 1 inside armStopsAtBunScriptGate succeeds; Call 2 inside releaseBunScriptGate's onBeforeRelease sees the stop withdrawn.
      return boundReadCount === 1
        ? [{ declaredStopIndex: 0, boundLine: 5 }]
        : []
    },
  })

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.match(failure.message, /did not bind on Bun/)
  assert.equal(harness.order.includes('window:true'), false)
})

// Value: protects=[P1] closed cited entry file hash drift (even when all declared stops live in an imported helper) is refused with SOURCE_CHANGED before releasing the Bun hold; fails_when=entry file edits slip past resolveStops; seam=OwnedNodeScriptRun + real disk entry file; no_claim=fs.watch
test('[P1] closed entry disk hash drift is refused with SOURCE_CHANGED before hold release even when stops live in helper', async (context) => {
  // Arrange
  const tempWs = await mkdtemp(join(tmpdir(), 'codebook-bun-entry-drift-'))
  context.after(() => removeTestFolder(tempWs))
  const entryPath = join(tempWs, 'entry.ts')
  const helperPath = join(tempWs, 'helper.ts')
  const originalEntry = 'import { compute } from "./helper"\ncompute()\n'
  const helperText = 'export function compute() { return 1 }\n'
  await writeFile(entryPath, originalEntry)
  await writeFile(helperPath, helperText)
  let holdDispatched = false
  let revalidatedCount = 0
  const harness = createBunScriptRunHarness({
    workspace: tempWs,
    entryRelative: 'entry.ts',
    entryFile: entryPath,
    stopRelative: 'helper.ts',
    stopFile: helperPath,
    citedSources: [
      {
        path: 'entry.ts',
        hash: sha256(originalEntry),
        text: originalEntry,
        lineCount: 2,
      },
      {
        path: 'helper.ts',
        hash: VALID_HASH,
        text: helperText,
        lineCount: 1,
      },
    ],
    resolveStopsImpl: async () => {
      revalidatedCount += 1
      // After initial launch resolution, overwrite closed entry.ts on disk before beforeHoldRelease revalidates.
      if (revalidatedCount === 3)
        await writeFile(entryPath, 'console.log("MODIFIED_ENTRY")\n')
      return [
        {
          declaredStopIndex: 0,
          path: 'helper.ts',
          file: helperPath,
          line: 1,
          column: 1,
          hash: VALID_HASH,
          inspections: [{ path: 'result', mode: 'value', required: true }],
        },
      ]
    },
    prepareGate: async (input) => {
      await input.beforeHoldRelease?.(input.signal)
      holdDispatched = true
      input.onHoldReleaseDispatched()
      return { outcome: 'paused' }
    },
  })

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'SOURCE_CHANGED')
  assert.match(failure.message, /entry\.ts changed on disk/)
  assert.equal(holdDispatched, false)
})

// Value: protects=[P1] VscodeNodeServerDebugger rejects releaseBunScriptGate after DAP terminated event marks boundSessionEnded() true (before editor termination notification arrives); fails_when=terminated session promotes a stale pause; seam=VscodeNodeServerDebugger + editorHarness; no_claim=VS Code termination event ordering
test('[P1] VscodeNodeServerDebugger refuses releaseBunScriptGate after DAP terminated event marks boundSessionEnded true', async () => {
  // Arrange
  let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
  const fakeCdp = createScriptedGateCdp({
    onReleaseSent: (emitPaused) => {
      queueMicrotask(() => {
        emitPaused(['cdp-gate-1'])
        editorRef?.adapter.stop(
          'breakpoint',
          undefined,
          { file: STOP_FILE, line: 14, column: 3 },
          1,
        )
      })
    },
  })
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    cdp: fakeCdp.cdp,
  })
  editorRef = editor
  const { debug } = editor.createDebugger(TWO_STOPS)
  await debug.attach({
    endpoint: 'ws://127.0.0.1:9229/gate-terminated',
    packageRoot: EDITOR_WORKSPACE,
    pid: 4242,
    processGroup: 4242,
    runtime: 'bun',
    bunScriptMode: true,
    signal: AbortSignal.timeout(5_000),
  })
  await debug.prepareBunScriptGate!({
    holdToken: SAMPLE_HOLD_ID,
    entryFile: STOP_FILE,
    stopFiles: [STOP_FILE],
    signal: AbortSignal.timeout(5_000),
    onHoldReleaseDispatched: () => undefined,
  })
  // Simulate DAP `terminated` event before editor's separate onDidTerminateDebugSession fires.
  editor.adapter.terminated()
  assert.equal(debug.boundSessionEnded?.(), true)

  // Act / Assert
  await assert.rejects(
    debug.releaseBunScriptGate!(AbortSignal.timeout(5_000)),
    /debug session already ended/,
  )
  assert.equal(
    editor.requests.some((request) => request.command === 'continue'),
    false,
  )
  await debug.release()
})

// Value: protects=[P1] slow startDebugging (>25 ms) retains tracker until pending attach settles so stop() stops the late-created session cleanly; fails_when=releaseOwned disposes tracker early and leaks the late pwa-node session; seam=VscodeNodeServerDebugger + editorHarness; no_claim=VS Code internal startDebugging queue
test('[P1] VscodeNodeServerDebugger retains tracker while startDebugging is pending and stops late session on release', async () => {
  // Arrange
  const startGate = defer<void>()
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    startDebuggingGate: startGate.promise,
  })
  const { debug } = editor.createDebugger(TWO_STOPS)
  const attachAbort = new AbortController()
  const attaching = debug
    .attach({
      endpoint: 'ws://127.0.0.1:9229/slow-attach',
      packageRoot: EDITOR_WORKSPACE,
      pid: 4242,
      processGroup: 4242,
      runtime: 'bun',
      bunScriptMode: true,
      signal: attachAbort.signal,
    })
    .catch((error: unknown) => error)

  // Act — release() completes while startDebugging is still pending, then startDebugging resolves and creates the late session.
  attachAbort.abort()
  await debug.release()
  startGate.resolve()
  const attachError = await attaching

  // Assert — attach rejected cleanly and the late session was immediately stopped.
  assert.ok(attachError instanceof Error)
  assert.ok(editor.stoppedSessionIds.length >= 1)
})

// Value: protects=[P1]/[P2] external stop() arriving during armStopsAtBunScriptGate or releaseBunScriptGate ends cleanly as state stopped with end.kind stopped and NO spurious RUNTIME_FAILED; fails_when=preserveBunPreparationError records abort as RUNTIME_FAILED; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=OS SIGKILL
test('[P1] external stop during Bun gate arming ends cleanly as stopped without spurious RUNTIME_FAILED', async () => {
  // Arrange
  const armEntered = defer<void>()
  const harness = createBunScriptRunHarness({
    armStops: async (_stops, signal) => {
      armEntered.resolve()
      return await new Promise<NodeServerArmedStop[]>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), {
          once: true,
        })
      })
    },
  })
  const preparing = harness.run.prepare().catch((error: unknown) => error)
  await armEntered.promise

  // Act
  const stopping = harness.run.stop()
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(25)
  await stopping
  await preparing

  // Assert
  const view = harness.run.view()
  assert.equal(view.state, 'stopped')
  assert.equal(view.runFailure, undefined)
  assert.equal(view.end?.kind, 'stopped')
  assert.equal(
    harness.events.some((event) => event.type === 'node-server.failure'),
    false,
  )
})

// Value: protects=[P2] Bun gate arming pause suspends the 60 s running-time clock so a 30 s arming delay does not steal execution budget after release; fails_when=runningTime counts during gate arming; seam=OwnedNodeScriptRun + manual clock; no_claim=wall-clock timers
test('[P2] Bun gate pause excludes arming duration from the 60 s running-time execution budget', async () => {
  // Arrange
  const armEntered = defer<void>()
  const armRelease = defer<void>()
  const harness = createBunScriptRunHarness({
    armStops: async (stops) => {
      armEntered.resolve()
      await armRelease.promise
      return stops.map((stop) => ({
        declaredStopIndex: stop.declaredStopIndex,
        breakpointId: 100,
        boundLine: stop.line,
      }))
    },
  })
  const preparing = harness.run.prepare()
  await armEntered.promise

  // Act — spend 35 s paused at the Bun entry gate while arming, then release and run 50 s of script execution.
  harness.clock.advance(35_000)
  armRelease.resolve()
  await preparing
  harness.clock.advance(50_000)

  // Assert — still running at 50 s of post-release execution (35 s gate delay did NOT count against 60 s budget).
  assert.equal(harness.run.view().state, 'running')
  harness.clock.advance(11_000)
  await waitUntil(
    () => (harness.run.view().end ? true : undefined),
    'running-time limit at 60 s execution',
    2_000,
    AbortSignal.timeout(2_000),
  )
  assert.equal(harness.run.view().end?.kind, 'limit')
  assert.equal(harness.run.view().end?.limit, 'running-time')
})

// Value: protects=[P2] zero-arg Bun runs do not attach knownValues (avoiding 1 s output buffering timestamp skew across breakpoints) while still passing bunScriptHoldToken for streaming fixedValues; fails_when=knownValues is set on zero-arg Bun launches; seam=OwnedNodeScriptRun launch request; no_claim=captureProcessOutput timers
test('[P2] zero-arg Bun runs omit knownValues output buffering while keeping bunScriptHoldToken and dropInspectorLines', async () => {
  // Arrange
  const harness = createBunScriptRunHarness()

  // Act
  await harness.run.prepare()
  const request = harness.launchRequest()
  await harness.run.stop()

  // Assert
  assert.equal(request?.knownValues, undefined)
  assert.match(String(request?.bunScriptHoldToken ?? ''), /^[0-9a-f]{32}$/)
  assert.equal(request?.dropInspectorLines, true)
})

// Value: protects=[P1] heldPause.path and node-server.learner-paused.path mask synthetic sourceURL exfiltration of CLI args or bunScriptHoldToken while keeping cited repository paths intact; fails_when=raw arg or hold token leaks via sourceURL; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=V8 sourceURL parsing
test('[P1] heldPause.path and learner-paused event mask synthetic sourceURL secrets while preserving cited repository paths', async () => {
  // Arrange
  const secretArg = 'top-secret-arg-val'
  const harness = createBunScriptRunHarness({ args: ['--token', secretArg] })
  await harness.run.prepare()
  const holdToken = String(harness.launchRequest()?.bunScriptHoldToken ?? '')

  // Act — emit a synthetic sourceURL pause carrying both secretArg and holdToken, then an uncited repository path under 1-char CLI arg.
  harness.handlers()?.onPause({
    token: 10,
    sessionId: 's1',
    threadId: 1,
    reason: 'debugger statement',
    location: {
      path: `eval-${secretArg}-${holdToken}.js`,
      line: 1,
      synthetic: true,
    },
  })
  const leakedView = harness.run.view()
  harness.handlers()?.onResume(10)
  harness.handlers()?.onPause({
    token: 11,
    sessionId: 's1',
    threadId: 1,
    reason: 'breakpoint',
    location: { path: 'src/other.ts', line: 5 },
  })
  const uncitedRepoView = harness.run.view()
  await harness.run.stop()

  // Assert
  assert.equal(leakedView.heldPause?.path?.includes(secretArg), false)
  assert.equal(leakedView.heldPause?.path?.includes(holdToken), false)
  assert.equal(uncitedRepoView.heldPause?.path, 'src/other.ts')
  const learnerEvents = harness.events.filter(
    (event) => event.type === 'node-server.learner-paused',
  )
  assert.equal(JSON.stringify(learnerEvents).includes(secretArg), false)
  assert.equal(JSON.stringify(learnerEvents).includes(holdToken), false)
})

// Value: protects=[P1] OS working-folder mismatch via readProcessCwd refuses Bun hold release even if JS process.cwd() is spoofed, and finishBunScriptNaturalExitAfterHold revalidates sources before accepting a clean exit; fails_when=spoofed process.cwd() or TOCTOU symlink swap completes cleanly; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=OS lsof/procfs
test('[P1] OS cwd mismatch refuses hold release and early natural exit revalidates sources before completing', async () => {
  // Arrange — Case 1: OS cwd moved outside packageRoot before hold release.
  let holdDispatched = false
  const cwdHarness = createBunScriptRunHarness({
    readProcessCwdImpl: async () => '/outside/tampered-dir',
    prepareGate: async (input) => {
      await input.beforeHoldRelease?.(input.signal)
      holdDispatched = true
      input.onHoldReleaseDispatched()
      return { outcome: 'paused' }
    },
  })

  // Act / Assert — Case 1
  const cwdFailure = await cwdHarness.run
    .prepare()
    .catch((error: unknown) => error)
  assert.ok(cwdFailure instanceof StudyError)
  assert.equal(cwdFailure.code, 'RUNTIME_FAILED')
  assert.match(cwdFailure.message, /working folder moved/)
  assert.equal(holdDispatched, false)

  // Arrange — Case 2: script exits immediately after hold release, but entry escaped package on disk before finishBunScriptNaturalExitAfterHold revalidation.
  let stopResolves = 0
  let endedHarnessRef: ReturnType<typeof createBunScriptRunHarness> | undefined
  const endedHarness = createBunScriptRunHarness({
    resolveStopsImpl: async () => {
      stopResolves += 1
      // Call 1: pre-confirm; Call 2: post-confirm; Call 3: pre-gate; Call 4: beforeHoldRelease; Call 5: finishBunScriptNaturalExitAfterHold.
      if (stopResolves >= 5)
        throw new StudyError(
          'NODE_SCRIPT_SOURCE_REFUSED',
          'entry symlink escaped packageRoot',
          undefined,
          undefined,
          undefined,
          { reason: 'outside-package', sideEffects: 'none' },
        )
      return [
        {
          declaredStopIndex: 0,
          path: 'scripts/run.ts',
          file: ENTRY_FILE,
          line: 5,
          column: 1,
          hash: VALID_HASH,
          inspections: [{ path: 'result', mode: 'value', required: true }],
        },
      ]
    },
    prepareGate: async (input) => {
      await input.beforeHoldRelease?.(input.signal)
      input.onHoldReleaseDispatched()
      endedHarnessRef?.exits({ exitCode: 0, signal: null })
      return { outcome: 'ended' }
    },
  })
  endedHarnessRef = endedHarness

  // Act / Assert — Case 2: rejected with NODE_SCRIPT_SOURCE_REFUSED (sideEffects: unknown), NOT swallowed as a clean exit.
  const swapFailure = await endedHarness.run
    .prepare()
    .catch((error: unknown) => error)
  assert.ok(swapFailure instanceof StudyError)
  assert.equal(swapFailure.code, 'NODE_SCRIPT_SOURCE_REFUSED')
  assert.equal(swapFailure.details?.sideEffects, 'unknown')
})

// Value: protects=[P2] stop() arriving during rememberProcess does NOT prematurely delete the orphan record if process teardown fails; fails_when=rememberLaunchedProcess deletes the record while process cleanup failed; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=Memento storage
test('[P2] stop during rememberProcess keeps orphan record when process close fails', async () => {
  // Arrange
  const rememberEntered = defer<void>()
  const rememberRelease = defer<void>()
  const harness = createBunScriptRunHarness({
    failCloseOnce: true,
    rememberProcessImpl: async () => {
      rememberEntered.resolve()
      await rememberRelease.promise
    },
  })
  const preparing = harness.run.prepare().catch(() => undefined)
  await rememberEntered.promise

  // Act — stop fails because close() throws; rememberProcess finishes while stop failed.
  const stopping = harness.run.stop().catch((error: unknown) => error)
  await new Promise((resolve) => setImmediate(resolve))
  harness.clock.advance(25)
  const stopError = await stopping
  rememberRelease.resolve()
  await preparing

  // Assert — forgetProcess was NOT called because teardown did not succeed.
  assert.ok(stopError instanceof StudyError)
  assert.equal(harness.counts().rememberCalls, 1)
  assert.equal(harness.counts().forgetCalls, 0)
})

// Value: protects=[P1]/[P2] VscodeNodeServerDebugger handles Debugger.resumed failing closed, cdp.closed fast disconnect returning ended, !supportsSingleThreadExecution holding when another thread is paused, and integrated OwnedNodeScriptRun promoted gate stop capture + continue; fails_when=any of these real-debugger paths breaks; seam=OwnedNodeScriptRun + VscodeNodeServerDebugger + editorHarness; no_claim=VS Code UI rendering
test('[P1] VscodeNodeServerDebugger covers Debugger.resumed, fast CDP disconnect, !supportsSingleThreadExecution hold, and integrated promoted-gate capture/continue', async () => {
  // Case 1: CDP Debugger.resumed before pause inspection fails closed (non-gate pause held, no continue).
  {
    let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
    const fakeCdp = createScriptedGateCdp({
      onReleaseSent: (emitPaused, emitResumed) => {
        queueMicrotask(() => {
          emitPaused(['cdp-gate-1'])
          emitResumed()
          editorRef?.adapter.stop(
            'breakpoint',
            undefined,
            { file: STOP_FILE, line: 1, column: 1 },
            1,
          )
        })
      },
    })
    const editor = await editorHarness({
      noAutomaticStop: true,
      noEntryPause: true,
      cdp: fakeCdp.cdp,
    })
    editorRef = editor
    const { debug } = editor.createDebugger(TWO_STOPS)
    await debug.attach({
      endpoint: 'ws://127.0.0.1:9229/gate-resumed',
      packageRoot: EDITOR_WORKSPACE,
      pid: 4242,
      processGroup: 4242,
      runtime: 'bun',
      bunScriptMode: true,
      signal: AbortSignal.timeout(5_000),
    })
    await debug.prepareBunScriptGate!({
      holdToken: SAMPLE_HOLD_ID,
      entryFile: STOP_FILE,
      stopFiles: [STOP_FILE],
      signal: AbortSignal.timeout(5_000),
      onHoldReleaseDispatched: () => undefined,
    })
    await debug.releaseBunScriptGate!(AbortSignal.timeout(5_000))
    assert.equal(
      editor.requests.some((request) => request.command === 'continue'),
      false,
    )
    await debug.release()
  }

  // Case 2: Fast CDP disconnect during hold release returns `{ outcome: 'ended' }`.
  {
    const fakeCdp = createScriptedGateCdp({ failReleaseWithDisconnect: true })
    const editor = await editorHarness({
      noAutomaticStop: true,
      noEntryPause: true,
      cdp: fakeCdp.cdp,
    })
    const { debug } = editor.createDebugger(TWO_STOPS)
    await debug.attach({
      endpoint: 'ws://127.0.0.1:9229/gate-disconnect',
      packageRoot: EDITOR_WORKSPACE,
      pid: 4242,
      processGroup: 4242,
      runtime: 'bun',
      bunScriptMode: true,
      signal: AbortSignal.timeout(5_000),
    })
    const outcome = await debug.prepareBunScriptGate!({
      holdToken: SAMPLE_HOLD_ID,
      entryFile: STOP_FILE,
      stopFiles: [STOP_FILE],
      signal: AbortSignal.timeout(5_000),
      onHoldReleaseDispatched: () => undefined,
    })
    assert.deepEqual(plain(outcome), { outcome: 'ended' })
    await debug.release()
  }

  // Case 3: !supportsSingleThreadExecution holds pure gate pause when another thread is paused instead of sending continue.
  {
    let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
    const fakeCdp = createScriptedGateCdp({
      onReleaseSent: (emitPaused) => {
        queueMicrotask(() => {
          emitPaused(['cdp-gate-1'])
          editorRef?.adapter.stop(
            'breakpoint',
            undefined,
            { file: STOP_FILE, line: 1, column: 1 },
            1,
          )
        })
      },
    })
    const editor = await editorHarness({
      noAutomaticStop: true,
      noEntryPause: true,
      supportsSingleThreadExecution: false,
      cdp: fakeCdp.cdp,
    })
    editorRef = editor
    const { debug } = editor.createDebugger(TWO_STOPS)
    await debug.attach({
      endpoint: 'ws://127.0.0.1:9229/gate-no-single-thread',
      packageRoot: EDITOR_WORKSPACE,
      pid: 4242,
      processGroup: 4242,
      runtime: 'bun',
      bunScriptMode: true,
      signal: AbortSignal.timeout(5_000),
    })
    await debug.prepareBunScriptGate!({
      holdToken: SAMPLE_HOLD_ID,
      entryFile: STOP_FILE,
      stopFiles: [STOP_FILE],
      signal: AbortSignal.timeout(5_000),
      onHoldReleaseDispatched: () => undefined,
    })
    editor.adapter.stop(
      'exception',
      undefined,
      { file: STOP_FILE, line: 50 },
      2,
    )
    await debug.releaseBunScriptGate!(AbortSignal.timeout(5_000))
    assert.equal(
      editor.requests.some((request) => request.command === 'continue'),
      false,
    )
    await debug.release()
  }

  // Case 4: Integrated OwnedNodeScriptRun + real VscodeNodeServerDebugger promotes gate pause at declared stop, captures it from real disk source, and continues it.
  {
    codebookStopLedger.reset()
    const tempWs = await realpath(
      await mkdtemp(join(tmpdir(), 'codebook-bun-integrated-')),
    )
    const realEntry = join(tempWs, 'run.ts')
    const realText = Array.from({ length: 20 }, (_, i) =>
      i === 13 ? '  const result = 42' : `// line ${i + 1}`,
    ).join('\n')
    const realHash = sha256(realText)
    await writeFile(realEntry, realText)
    try {
      let editorRef: Awaited<ReturnType<typeof editorHarness>> | undefined
      const fakeCdp = createScriptedGateCdp({
        workingFolder: tempWs,
        onReleaseSent: (emitPaused) => {
          queueMicrotask(() => {
            emitPaused(['cdp-gate-1'])
            editorRef?.adapter.stop(
              'breakpoint',
              undefined,
              { file: realEntry, line: 14, column: 3 },
              1,
            )
          })
        },
      })
      const editor = await editorHarness({
        noAutomaticStop: true,
        noEntryPause: true,
        cdp: fakeCdp.cdp,
        scriptedScopes: {
          frameName: 'run',
          scopes: [
            { name: 'Closure', variablesReference: 10, expensive: false },
          ],
          variables: {
            10: [
              {
                name: 'result',
                value: '42',
                type: 'number',
                variablesReference: 0,
              },
            ],
          },
        },
        evaluateAnswer: () => ({
          result: '42',
          type: 'number',
          variablesReference: 0,
        }),
      })
      editorRef = editor
      const harness = createBunScriptRunHarness({
        workspace: tempWs,
        entryRelative: 'run.ts',
        entryFile: realEntry,
        stopRelative: 'run.ts',
        stopFile: realEntry,
        stopLine: 14,
        stopColumn: 3,
        citedSources: [
          {
            path: 'run.ts',
            hash: realHash,
            text: realText,
            lineCount: 20,
          },
        ],
        resolveStopsImpl: async () => [
          {
            declaredStopIndex: 0,
            path: 'run.ts',
            file: realEntry,
            line: 14,
            column: 3,
            hash: realHash,
            inspections: [{ path: 'result', mode: 'value', required: true }],
          },
        ],
        createDebuggerImpl: (input) => editor.createDebuggerFor(input),
      })

      await harness.run.prepare()
      await waitUntil(
        () => (harness.run.view().pause ? true : undefined),
        'integrated promoted gate pause captured',
        2_000,
        AbortSignal.timeout(2_000),
      )
      const pause = harness.run.view().pause!
      assert.equal(pause.declaredStopIndex, 0)
      assert.equal(harness.run.view().captures[0]?.facts['value:result'], '42')
      await harness.run.continue({
        sessionId: pause.sessionId,
        threadId: pause.threadId,
        generation: pause.generation,
      })
      assert.ok(
        editor.requests.some((request) => request.command === 'continue'),
      )
      await harness.run.stop()
    } finally {
      await removeTestFolder(tempWs)
    }
  }
})

// Value: protects=[P2] aborted attach cleanup retains sessions whose stopDebugging failed so a subsequent release() retries stopping them; fails_when=stopActiveSessions(true) deletes failed sessions from active; seam=VscodeNodeServerDebugger + editorHarness(startDebuggingGate, stopFailures: 1); no_claim=VS Code internal session cleanup
test('[P2] aborted attach cleanup retains failed debug sessions so subsequent release retries stopping them', async () => {
  // Arrange
  const startGate = defer<void>()
  const editor = await editorHarness({
    noAutomaticStop: true,
    noEntryPause: true,
    startDebuggingGate: startGate.promise,
    stopFailures: 1,
  })
  const { debug } = editor.createDebugger(TWO_STOPS)
  const attachAbort = new AbortController()
  const attaching = debug
    .attach({
      endpoint: 'ws://127.0.0.1:9229/retry-aborted-attach',
      packageRoot: EDITOR_WORKSPACE,
      pid: 4242,
      processGroup: 4242,
      runtime: 'bun',
      bunScriptMode: true,
      signal: attachAbort.signal,
    })
    .catch((error: unknown) => error)

  // Act — abort attach (not release yet), let startDebugging resolve so cleanupAbortedAttach hits stopFailures: 1, then call release().
  attachAbort.abort()
  startGate.resolve()
  const attachError = await attaching
  assert.ok(attachError instanceof Error)
  const targetStopsBeforeRelease = editor.stoppedSessionIds.filter(
    (id) => id === editor.session.id,
  ).length
  await debug.release()
  const targetStopsAfterRelease = editor.stoppedSessionIds.filter(
    (id) => id === editor.session.id,
  ).length

  // Assert — failed stopDebugging during aborted attach was retried by release().
  assert.equal(targetStopsBeforeRelease, 1)
  assert.equal(targetStopsAfterRelease, 2)
})

// Value: protects=[P2] non-StudyError filesystem failure (e.g. EISDIR) during post-exit revalidation in finishBunScriptNaturalExitAfterHold rejects prepare as RUNTIME_FAILED instead of being overwritten by SERVER_EXITED and swallowed as a clean natural exit; fails_when=EISDIR becomes clean exitCode 0; seam=OwnedNodeScriptRun + NodeProcessRun; no_claim=OS filesystem races
test('[P2] filesystem error during post-exit Bun source revalidation rejects prepare instead of reporting a clean exit', async () => {
  // Arrange
  let stopResolves = 0
  let harnessRef: ReturnType<typeof createBunScriptRunHarness> | undefined
  const harness = createBunScriptRunHarness({
    resolveStopsImpl: async () => {
      stopResolves += 1
      if (stopResolves >= 5) {
        const fsError = Object.assign(
          new Error('EISDIR: illegal operation on a directory'),
          { code: 'EISDIR' },
        )
        throw fsError
      }
      return [
        {
          declaredStopIndex: 0,
          path: 'scripts/run.ts',
          file: ENTRY_FILE,
          line: 5,
          column: 1,
          hash: VALID_HASH,
          inspections: [{ path: 'result', mode: 'value', required: true }],
        },
      ]
    },
    prepareGate: async (input) => {
      await input.beforeHoldRelease?.(input.signal)
      input.onHoldReleaseDispatched()
      harnessRef?.exits({ exitCode: 0, signal: null })
      return { outcome: 'ended' }
    },
  })
  harnessRef = harness

  // Act
  const failure = await harness.run.prepare().catch((error: unknown) => error)

  // Assert
  assert.ok(failure instanceof StudyError)
  assert.equal(failure.code, 'RUNTIME_FAILED')
  assert.match(failure.message, /EISDIR/)
})
