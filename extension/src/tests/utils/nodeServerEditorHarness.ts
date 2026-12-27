import { resolve } from 'node:path'

import type { DebugProtocol } from '@vscode/debugprotocol'
import type * as vscode from 'vscode'

import type { NodeServerDebuggerInput } from '../../nodeServerDebugger'
import { awaitResponse } from '../../runtimeSupport/utils/awaitResponse'
import type { BunScriptGateCdp } from '../../utils/bunScriptEntryGate'
import type * as DebuggerModule from '../../vscodeNodeServerDebugger'

import { bindingWithStandIns } from './bindingWithStandIns'
import { loadModule } from './loadModule'
import { sourceBreakpointRequest } from './sourceBreakpointRequest'

/** The repository root of the editor harness; no file is read from it. */
export const EDITOR_WORKSPACE = '/repo-of-the-editor-test'
/** The file both declared stops lie in. */
export const STOP_FILE = `${EDITOR_WORKSPACE}/src/routes/users.ts`
/** The adapter's DAP ids for the two owned breakpoints, in the order they are armed. */
export const OWNED_IDS = [7, 8]
/** A breakpoint the learner set in the editor. */
export const LEARNER_BREAKPOINT_ID = 12

type FrameAt = { file: string; line: number; column?: number }

/**
 * A fake editor with a `pwa-node` adapter behind it: sessions, the DAP tracker, `setBreakpoints` requests and replies for the breakpoints the editor holds, stops and continues. It loads the real {@link OwnedRepositoryBreakpoint} and the debugger under test.
 * @param options.verifiedLine - The line the adapter verifies the breakpoints on when it differs from the requested one.
 * @param options.stopFailures - How many first `stopDebugging` calls the editor rejects.
 * @param options.stopGate - Holds every `stopDebugging` call until it settles.
 * @param options.documents - The editor's open documents.
 * @example
 * const editor = await editorHarness(); const debug = editor.debug({ stops }); await debug.attach(...)
 */
export async function editorHarness(
  options: {
    verifiedLine?: number
    /** The adapter reports no stop by itself after the attach (neither the entry pause nor a first stop), so a test delivers the first stop itself once the owned breakpoints are acknowledged, as a real hit can only follow its acknowledgement. */
    noAutomaticStop?: boolean
    /** The first stop the adapter reports after the attach, in place of the entry pause. */
    firstStop?: {
      reason: string
      ids?: number[]
      frame?: FrameAt
      /** The stop follows the adapter's acknowledgement of the owned breakpoints instead of the attach, as a hit by id can only do. */
      afterArming?: boolean
    }
    stopFailures?: number
    /** The adapter rejects the stack trace of a pause after the entry pause. */
    stackTraceFails?: boolean
    /** A Bun launch: no entry pause is continued, so every stack trace read is a pause's and the gate or failure above applies from the first one. */
    noEntryPause?: boolean
    /** Holds the adapter's stack trace of a pause after the entry pause until the test settles it. */
    stackTraceGate?: Promise<void>
    /** Delays the adapter's stack trace answer of every pause after the entry pause by this long, so a queue of reads takes a measurable time. */
    stackTraceDelayMs?: number
    /** Replaces the debugger's 20 s default deadline of one adapter read (its `awaitResponse`), so a test of cumulative latency runs in milliseconds. */
    readDeadlineMs?: number
    /** Holds `startDebugging` before root/target session creation until the test settles it, modelling a slow VS Code attach. */
    startDebuggingGate?: Promise<void>
    /** Allows the target child session to arrive even after `stopDebugging(rootSession)` already ran, modelling a child spawned before VS Code processed the root stop. */
    allowLateTargetAfterRootStop?: boolean
    /** Holds every `stopDebugging` call until the test settles it, so a release stays under way. */
    stopGate?: Promise<void>
    documents?: Array<{
      uri: { scheme: string; fsPath: string }
      getText: () => string
    }>
    /** How long after js-debug's root session the target child session starts; the root is announced first, as in the real tree. */
    childStartDelayMs?: number
    /** Replaces the adapter's registration reply for one owned breakpoint (its verified line and column, or a pending one); the id is the adapter's. */
    breakpointReply?: (
      requested: { line: number; column: number },
      id: number,
    ) => DebugProtocol.Breakpoint
    /** Called for each owned breakpoint's binding lookup (`getDebugProtocolBreakpoint`); the editor's answer waits for the promise it returns, as a slow editor does. */
    bindingLookupGate?: () => Promise<void>
    /** The adapter announces `supportsSingleThreadExecutionRequests` when the target session starts, and answers a continue that names `singleThread` for that thread only. */
    supportsSingleThreadExecution?: boolean
    /** Runs the real {@link captureReplayDebugSnapshot} over the Local scope offering these variables, instead of the empty snapshot stand-in. */
    localVariables?: DebugProtocol.Variable[]
    /** Scripts the stopped frame's scopes and each scope's variables (by `variablesReference`) and runs the real capture and the real declared inspections over them, as a Bun stop's closures need. */
    scriptedScopes?: {
      frameName?: string
      scopes: DebugProtocol.Scope[]
      variables: Record<number, DebugProtocol.Variable[]>
    }
    /** Answers the adapter's `evaluate` (the request-context read on a paused frame) with this body, or throws as a refusing adapter does; absent, the adapter answers an empty body, which carries no result. */
    evaluateAnswer?: (arguments_: unknown) => unknown
    /** Runs the real {@link bindOwnedNodeTestDebugSession} in place of the binding stand-in, with the bound of one attempt's wait for a proxy answer shortened to `boundMs`, while the target answers each `requestCDPProxy` `answerDelayMs` after it was asked, as a busy js-debug does; each answer names its request's number in its path (`/proxy-1` first). The CDP connection and the inspector's identity read stay stand-ins, and the address of each connection is kept in `proxyConnections`. */
    lateProxyAnswers?: { boundMs: number; answerDelayMs: number }
    /** Optional fake CDP proxy connection returned by the binding stand-in so Bun script entry-gate tests can drive CDP requests and `Debugger.paused` events directly against `VscodeNodeServerDebugger`. */
    cdp?: BunScriptGateCdp
  } = {},
) {
  const calls: string[] = []
  const requests: Array<{ command: string; arguments: unknown }> = []
  const started: Array<{
    configuration: vscode.DebugConfiguration
    options: vscode.DebugSessionOptions | undefined
  }> = []
  const bindings: Array<{
    name: string | undefined
    workingDirectory: string
  }> = []
  // The id of each session the binding stand-in was offered, in order, and each request js-debug's silent root received.
  const boundSessionIds: string[] = []
  const rootRequests: string[] = []
  // The id of the session each `stopDebugging` request names, in order.
  const stoppedSessionIds: string[] = []
  // With late proxy answers: how many `requestCDPProxy` the target received.
  let proxyRequests = 0
  // When the target child session was announced to the debugger's tracker factory.
  let childStartedAt: number | undefined
  // The timer of a delayed target start, and whether the run was stopped: a target never starts on a stopped run.
  let childStartTimer: NodeJS.Timeout | undefined
  let runStopped = false
  let tracker: vscode.DebugAdapterTracker | undefined
  let trackerFactory: vscode.DebugAdapterTrackerFactory | undefined
  let terminate: ((session: vscode.DebugSession) => void) | undefined
  let stopRequests = 0
  let requestSequence = 100
  let currentFrame: FrameAt | undefined
  // The file the declared stops lie in; a test that captures names a real one.
  let sourceFile = STOP_FILE
  class Position {
    constructor(
      readonly line: number,
      readonly character: number,
    ) {}
  }
  class Location {
    readonly range
    constructor(
      readonly uri: { fsPath: string },
      start: Position,
    ) {
      this.range = { start }
    }
  }
  let nextEditorBreakpointId = 0
  class SourceBreakpoint {
    readonly id = String(++nextEditorBreakpointId)
    constructor(
      readonly location: Location,
      /** The editor's checkbox of the breakpoint; a disabled one never pauses. */
      readonly enabled = true,
    ) {}
  }
  const editorBreakpoints: SourceBreakpoint[] = []
  const adapterReplies = new Map<SourceBreakpoint, DebugProtocol.Breakpoint>()
  let armed = 0
  // The entry pause is read normally; the pauses after it fail when asked.
  let entryDone = options.noEntryPause === true
  // Whether the first stop that waits for the owned breakpoints' acknowledgement was delivered.
  let firstStopAfterArmingDelivered = false
  /** Passes the editor's replacement of the file's breakpoints, and the adapter's reply, through the debugger's tracker. */
  const replaceBreakpoints = (): void => {
    const sequence = ++requestSequence
    tracker?.onWillReceiveMessage?.({
      type: 'request',
      seq: sequence,
      command: 'setBreakpoints',
      arguments: {
        source: { path: sourceFile },
        breakpoints: editorBreakpoints.map((breakpoint) =>
          sourceBreakpointRequest(breakpoint.location.range.start),
        ),
      },
    })
    tracker?.onDidSendMessage?.({
      type: 'response',
      seq: sequence + 1_000,
      request_seq: sequence,
      command: 'setBreakpoints',
      success: true,
      body: {
        breakpoints: editorBreakpoints.map((breakpoint) =>
          adapterReplies.get(breakpoint)!,
        ),
      },
    })
    // The first stop that follows the acknowledgement of the owned breakpoints.
    const first = options.firstStop
    if (first?.afterArming && !firstStopAfterArmingDelivered) {
      firstStopAfterArmingDelivered = true
      queueMicrotask(() => adapter.stop(first.reason, first.ids, first.frame))
    }
  }
  /** The target's answer to a `requestCDPProxy`: an empty body at once for the binding stand-in, which reads none; with late proxy answers, a proxy named after the request's number, given once the answer's delay passed. */
  const proxyAnswer = async (): Promise<unknown> => {
    const late = options.lateProxyAnswers
    if (!late) return {}
    const path = `/proxy-${++proxyRequests}`
    await new Promise((resolveAnswer) =>
      setTimeout(resolveAnswer, late.answerDelayMs),
    )
    return { host: '127.0.0.1', port: 9229, path }
  }
  // js-debug's root of an attach owns no target and never answers `requestCDPProxy`: its request stays open for good.
  const rootSession = {
    id: 'node-server-root-session',
    type: 'pwa-node',
    name: '',
    workspaceFolder: undefined,
    parentSession: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    customRequest(command: string): Promise<unknown> {
      rootRequests.push(command)
      return new Promise<never>(() => {})
    },
    getDebugProtocolBreakpoint: async () => undefined,
  }
  const session = {
    id: 'node-server-session',
    parentSession: rootSession,
    type: 'pwa-node',
    name: '',
    workspaceFolder: undefined,
    configuration: { type: 'pwa-node', name: '', request: 'attach' },
    getDebugProtocolBreakpoint: async (breakpoint: unknown) => {
      await options.bindingLookupGate?.()
      return (
        editorBreakpoints.find((candidate) => candidate === breakpoint) &&
        adapterReplies.get(breakpoint as SourceBreakpoint)
      )
    },
    async customRequest(
      command: string,
      arguments_?: unknown,
    ): Promise<unknown> {
      // The target answers the binding's `requestCDPProxy` probe; it is no part of the DAP traffic the tests count.
      if (command === 'requestCDPProxy') return proxyAnswer()
      // The editor passes Codebook's own requests through the same tracker as the learner's.
      const sequence = ++requestSequence
      tracker?.onWillReceiveMessage?.({
        type: 'request',
        seq: sequence,
        command,
        arguments: arguments_,
      })
      requests.push({ command, arguments: arguments_ })
      if (command === 'continue') entryDone = true
      // The adapter's reply passes the tracker too, before the request resolves.
      if (command === 'continue')
        tracker?.onDidSendMessage?.({
          type: 'response',
          seq: sequence + 1_000,
          request_seq: sequence,
          command,
          success: true,
          body: {
            allThreadsContinued:
              (arguments_ as { singleThread?: boolean } | undefined)
                ?.singleThread !== true,
          },
        })
      if (command === 'stackTrace' && options.stackTraceFails && entryDone)
        throw new Error('stackTrace timed out')
      if (command === 'stackTrace' && entryDone)
        await new Promise((resolve) =>
          setTimeout(resolve, options.stackTraceDelayMs ?? 0),
        )
      if (command === 'stackTrace' && entryDone) await options.stackTraceGate
      if (command === 'stackTrace')
        return {
          stackFrames: currentFrame
            ? [
                {
                  id: 1,
                  name: options.scriptedScopes?.frameName ?? 'getUser',
                  line: currentFrame.line,
                  column: currentFrame.column ?? 3,
                  source: { path: currentFrame.file },
                },
              ]
            : [],
        } satisfies DebugProtocol.StackTraceResponse['body']
      if (command === 'scopes') {
        return {
          scopes: options.scriptedScopes?.scopes ?? [
            { name: 'Local', variablesReference: 1, expensive: false },
          ],
        } satisfies DebugProtocol.ScopesResponse['body']
      }
      if (command === 'variables' && options.scriptedScopes) {
        return {
          variables:
            options.scriptedScopes.variables[
              (arguments_ as { variablesReference: number }).variablesReference
            ] ?? [],
        } satisfies DebugProtocol.VariablesResponse['body']
      }
      if (command === 'variables' && options.localVariables)
        return {
          variables: options.localVariables,
        } satisfies DebugProtocol.VariablesResponse['body']
      if (command === 'evaluate' && options.evaluateAnswer)
        return options.evaluateAnswer(arguments_)
      return {}
    },
  }
  const editor = {
    Uri: { file: (fsPath: string) => ({ fsPath }) },
    Position,
    Location,
    SourceBreakpoint,
    workspace: {
      getWorkspaceFolder: () => undefined,
      textDocuments: options.documents ?? [],
    },
    debug: {
      breakpoints: editorBreakpoints,
      addBreakpoints(added: SourceBreakpoint[]): void {
        calls.push('addBreakpoints')
        for (const breakpoint of added) {
          const id = OWNED_IDS[armed++]!
          const requested = breakpoint.location.range.start
          adapterReplies.set(
            breakpoint,
            options.breakpointReply?.(
              { line: requested.line + 1, column: requested.character + 1 },
              id,
            ) ?? {
              id,
              verified: true,
              line: options.verifiedLine ?? requested.line + 1,
              column: requested.character + 1,
            },
          )
          editorBreakpoints.push(breakpoint)
        }
        if (tracker) queueMicrotask(replaceBreakpoints)
      },
      removeBreakpoints(removed: SourceBreakpoint[]): void {
        calls.push('removeBreakpoints')
        for (const breakpoint of removed) {
          const index = editorBreakpoints.indexOf(breakpoint)
          if (index >= 0) editorBreakpoints.splice(index, 1)
        }
        if (tracker) queueMicrotask(replaceBreakpoints)
      },
      registerDebugAdapterTrackerFactory(
        _type: string,
        factory: vscode.DebugAdapterTrackerFactory,
      ) {
        trackerFactory = factory
        return {
          dispose(): void {
            if (trackerFactory === factory) trackerFactory = undefined
          },
        }
      },
      onDidTerminateDebugSession: (
        listener: (ended: vscode.DebugSession) => void,
      ) => {
        terminate = listener
        return {
          dispose(): void {
            if (terminate === listener) terminate = undefined
          },
        }
      },
      async startDebugging(
        _folder: unknown,
        configuration: vscode.DebugConfiguration,
        startOptions?: vscode.DebugSessionOptions,
      ) {
        started.push({ configuration, options: startOptions })
        session.name = configuration.name
        session.configuration = {
          ...session.configuration,
          name: configuration.name,
        }
        rootSession.name = configuration.name
        rootSession.configuration = {
          ...rootSession.configuration,
          name: configuration.name,
        }
        if (options.startDebuggingGate) await options.startDebuggingGate
        // js-debug announces its root first; the root has no target and its adapter is never read.
        await trackerFactory?.createDebugAdapterTracker(rootSession)
        const startTarget = async (): Promise<void> => {
          // A stop that came first leaves nothing to start unless the test explicitly models a late target racing root stop.
          if (runStopped && !options.allowLateTargetAfterRootStop) return
          childStartedAt = Date.now()
          tracker =
            (await trackerFactory?.createDebugAdapterTracker(session)) ??
            undefined
          if (options.supportsSingleThreadExecution)
            tracker?.onDidSendMessage?.({
              type: 'response',
              seq: 1,
              request_seq: 1,
              command: 'initialize',
              success: true,
              body: { supportsSingleThreadExecutionRequests: true },
            })
          if (options.noAutomaticStop || options.firstStop?.afterArming) return
          queueMicrotask(() =>
            options.firstStop
              ? adapter.stop(
                  options.firstStop.reason,
                  options.firstStop.ids,
                  options.firstStop.frame,
                )
              : adapter.stop('entry'),
          )
        }
        // The target child follows its root at once, or after the delay a test asks for.
        if (options.childStartDelayMs)
          childStartTimer = setTimeout(startTarget, options.childStartDelayMs)
        else await startTarget()
        return true
      },
      async stopDebugging(stopped?: vscode.DebugSession): Promise<void> {
        stoppedSessionIds.push(stopped?.id ?? 'no session named')
        // A stopped run starts no target later.
        runStopped = true
        clearTimeout(childStartTimer)
        // The release stops js-debug's root as well as the target; only requests for the target and its children are counted and failed, as before the root was modelled.
        if (stopped === rootSession) return
        calls.push('stopDebugging')
        await options.stopGate
        stopRequests += 1
        if (stopRequests <= (options.stopFailures ?? 0))
          throw new Error(`the adapter did not answer (stop ${stopRequests})`)
      },
    },
  }
  const breakpointModule = await loadModule<{
    OwnedRepositoryBreakpoint: unknown
    OwnedBreakpointMovedError: unknown
  }>(resolve(__dirname, '../../ownedRepositoryBreakpoint.js'), {
    vscode: editor,
  })
  // With late proxy answers, the real binding and its stand-ins, which keep the address of each connection it opens.
  const realBinding = options.lateProxyAnswers
    ? await bindingWithStandIns(options.lateProxyAnswers.boundMs)
    : undefined
  const module = await loadModule<typeof DebuggerModule>(
    resolve(__dirname, '../../vscodeNodeServerDebugger.js'),
    {
      vscode: editor,
      './ownedRepositoryBreakpoint': breakpointModule,
      // A test of cumulative latency shortens the one-read deadline, which the module takes from this stand-in.
      ...(options.readDeadlineMs === undefined
        ? {}
        : {
            './runtimeSupport/utils/awaitResponse': {
              awaitResponse: <Value>(
                response: PromiseLike<Value>,
                description: string,
                signal?: AbortSignal,
                timeoutMs = options.readDeadlineMs,
              ) => awaitResponse(response, description, signal, timeoutMs),
            },
          }),
      // With late proxy answers the real binding asks the target; otherwise a stand-in adopts the first session that answers.
      './utils/bindOwnedNodeTestDebugSession': realBinding ?? {
        bindOwnedNodeTestDebugSession: async (
          bound: vscode.DebugSession,
          _runId: string,
          workingDirectory: string,
          processGroup: number,
          _signal: AbortSignal,
          _assertActive: unknown,
          name?: string,
        ) => {
          // As the real binding does, ask the session before adopting it: a root that never answers holds this call open.
          await bound.customRequest('requestCDPProxy')
          bindings.push({ name, workingDirectory })
          boundSessionIds.push(bound.id)
          return {
            session: bound,
            identity: {
              pid: processGroup,
              processGroup,
              workspace: workingDirectory,
            },
            cdp: options.cdp ?? { close(): void {} },
          }
        },
      },
      // Scripted scopes run the real declared inspections over them.
      ...(options.scriptedScopes
        ? {}
        : {
            './utils/inspectNodeTestVariables': {
              inspectNodeTestVariables: async () => ({
                variables: [],
                facts: [
                  {
                    path: 'user.id',
                    mode: 'value',
                    display: '7',
                    type: 'number',
                  },
                ],
                unavailable: [],
              }),
            },
          }),
      // Absent, the real capture runs over the variables the Local scope offers.
      ...(options.localVariables || options.scriptedScopes
        ? {}
        : {
            './utils/captureReplayDebugSnapshot': {
              captureReplayDebugSnapshot: async () => ({
                version: 1,
                frames: [],
                variables: [],
                limitations: [],
              }),
            },
          }),
    },
  )
  /** The reasons of the stops whose paused file the editor opens, in order: it opens none for a stop with the protocol's `preserveFocusHint`, which it reads after the trackers had the message. */
  const openedPauses: string[] = []
  /** The adapter's side: stops and the learner's resume. */
  const adapter = {
    /** The adapter reports a stop of the thread (thread 1 unless named); with a frame, the stack answers it; `allThreadsStopped` is passed through when given. */
    stop(
      reason: string,
      hitBreakpointIds?: number[],
      frame?: FrameAt,
      threadId = 1,
      allThreadsStopped?: boolean,
    ): void {
      currentFrame = frame
      const body: DebugProtocol.StoppedEvent['body'] = {
        threadId,
        reason,
        ...(hitBreakpointIds ? { hitBreakpointIds } : {}),
        ...(allThreadsStopped === undefined ? {} : { allThreadsStopped }),
      }
      tracker?.onDidSendMessage?.({ type: 'event', event: 'stopped', body })
      if (body.preserveFocusHint !== true) openedPauses.push(reason)
    },
    /** The adapter reports that every thread stopped without naming one (a `stopped` event with no `threadId`). */
    stoppedWithoutThread(reason = 'pause'): void {
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'stopped',
        body: { reason, allThreadsStopped: true },
      })
    },
    /** The learner presses Continue (for thread 1 unless named) and the adapter has not answered yet: the editor's request reached the adapter; the returned function delivers the adapter's answer, accepted (every thread runs on, or only the named one when `allThreadsContinued` is false) or rejected (the thread stays paused). */
    learnerSendsContinue(
      threadId = 1,
    ): (answer?: {
      rejected?: boolean
      allThreadsContinued?: boolean
    }) => void {
      const sequence = ++requestSequence
      tracker?.onWillReceiveMessage?.({
        type: 'request',
        seq: sequence,
        command: 'continue',
        arguments: { threadId },
      })
      return (answer = {}) =>
        tracker?.onDidSendMessage?.({
          type: 'response',
          seq: sequence + 1_000,
          request_seq: sequence,
          command: 'continue',
          success: !answer.rejected,
          ...(answer.rejected
            ? { message: 'the thread is not paused' }
            : {
                body: {
                  allThreadsContinued: answer.allThreadsContinued ?? true,
                },
              }),
        })
    },
    /** The learner presses Step Over (for thread 1 unless named) and the adapter has not answered yet; the returned function delivers the adapter's answer: accepted in js-debug's order (the thread's `continued` event, then the response), or rejected (the thread stays paused). */
    learnerSendsStep(threadId = 1): (answer?: { rejected?: boolean }) => void {
      const sequence = ++requestSequence
      tracker?.onWillReceiveMessage?.({
        type: 'request',
        seq: sequence,
        command: 'next',
        arguments: { threadId },
      })
      return (answer = {}): void => {
        if (!answer.rejected) adapter.continued(threadId, false)
        tracker?.onDidSendMessage?.({
          type: 'response',
          seq: sequence + 1_000,
          request_seq: sequence,
          command: 'next',
          success: !answer.rejected,
        })
      }
    },
    /** The learner presses Continue: the editor's request reaches the adapter, which accepts it (every thread runs on) or rejects it (the thread stays paused). */
    learnerContinues(answer: { rejected?: boolean } = {}): void {
      adapter.learnerSendsContinue()(answer)
    },
    /** The learner presses Pause (for thread 1 unless named) and the adapter has not answered yet: the editor's `pause` request reached the adapter; the returned function delivers the adapter's answer, accepted (a `pause` stop follows when the test reports one) or rejected (the thread was already paused). */
    learnerSendsPause(threadId = 1): (answer?: { rejected?: boolean }) => void {
      const sequence = ++requestSequence
      tracker?.onWillReceiveMessage?.({
        type: 'request',
        seq: sequence,
        command: 'pause',
        arguments: { threadId },
      })
      return (answer = {}) =>
        tracker?.onDidSendMessage?.({
          type: 'response',
          seq: sequence + 1_000,
          request_seq: sequence,
          command: 'pause',
          success: !answer.rejected,
          ...(answer.rejected
            ? { message: 'the thread is already paused' }
            : {}),
        })
    },
    /** The learner presses Pause (for thread 1 unless named): the editor's `pause` request reaches the adapter, which accepts it (a `pause` stop follows when the test reports one) or rejects it (the thread was already paused). */
    learnerPauses(answer: { rejected?: boolean } = {}, threadId = 1): void {
      adapter.learnerSendsPause(threadId)(answer)
    },
    /** The adapter's later news about a breakpoint it acknowledged (a DAP `breakpoint` event). */
    breakpointNews(
      breakpoint: DebugProtocol.Breakpoint,
      reason: 'changed' | 'removed' = 'changed',
    ): void {
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'breakpoint',
        body: { reason, breakpoint },
      })
    },
    /** The adapter reports that a thread ran on by itself; `allThreadsContinued: false` limits it to that thread, `true` says every thread did, and an omitted flag leaves the event naming its thread alone. */
    continued(threadId: number, allThreadsContinued?: boolean): void {
      tracker?.onDidSendMessage?.({
        type: 'event',
        event: 'continued',
        body: {
          threadId,
          ...(allThreadsContinued === undefined ? {} : { allThreadsContinued }),
        },
      })
    },
    /** A child session of the run's attach (a debuggee it spawned) reports a stop; the run's debugger must not report it. */
    async childStops(reason = 'breakpoint'): Promise<void> {
      const child = {
        ...session,
        id: 'child-session',
        parentSession: session,
        configuration: { type: 'pwa-node', name: 'child', request: 'attach' },
      }
      const childTracker =
        await trackerFactory?.createDebugAdapterTracker(child)
      childTracker?.onDidSendMessage?.({
        type: 'event',
        event: 'stopped',
        body: { threadId: 2, reason },
      })
    },
    /** The adapter reports the debuggee gone (a DAP `terminated` event), before the editor ends the session. */
    terminated(): void {
      tracker?.onDidSendMessage?.({ type: 'event', event: 'terminated' })
    },
    /** The editor ends the session. */
    end(): void {
      terminate?.(session)
    },
  }
  return {
    module,
    editor,
    adapter,
    openedPauses,
    calls,
    requests,
    started,
    bindings,
    boundSessionIds,
    rootRequests,
    stoppedSessionIds,
    /** With late proxy answers, the address of each connection the real binding opened, in order; empty otherwise. */
    proxyConnections: realBinding?.connections ?? [],
    rootSession,
    /** When the target child session started, in wall-clock milliseconds; absent before it did. */
    childStartedAt: (): number | undefined => childStartedAt,
    editorBreakpoints,
    session,
    /** Creates the debugger under test for the input a run built, so a run drives the real debugger (its own stops and workspace). */
    createDebuggerFor(input: NodeServerDebuggerInput) {
      sourceFile = input.stops[0]?.file ?? sourceFile
      return module.createVscodeNodeServerDebugger(input)
    },
    /** Creates the debugger under test. */
    createDebugger(
      stops: Array<{ line: number; column: number }>,
      source: { file: string; hash: string; workspace: string } = {
        file: STOP_FILE,
        hash: 'a'.repeat(64),
        workspace: EDITOR_WORKSPACE,
      },
      citedSources: NodeServerDebuggerInput['citedSources'] = [],
      maskKnownText?: NodeServerDebuggerInput['maskKnownText'],
    ) {
      sourceFile = source.file
      const events: Array<{ type: string; detail: unknown }> = []
      const debug = module.createVscodeNodeServerDebugger({
        runId: 'run-9',
        workspace: source.workspace,
        citedSources,
        stops: stops.map((stop, declaredStopIndex) => ({
          declaredStopIndex,
          path: 'src/routes/users.ts',
          file: source.file,
          line: stop.line,
          column: stop.column,
          hash: source.hash,
          inspections: [],
        })),
        record: (type, detail) => events.push({ type, detail }),
        // These tests stand for a node-server run, which judges its stops by the window as it stood when they arrived.
        stopsJudgedByArrivalWindow: true,
        ...(maskKnownText ? { maskKnownText } : {}),
      })
      return { debug, events }
    },
  }
}
