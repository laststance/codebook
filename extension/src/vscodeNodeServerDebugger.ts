import { existsSync } from 'node:fs'
import { readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import { BUN_INSPECTOR_BOOTSTRAP } from './bunInspectorBootstrapPath'
import { BUN_SCRIPT_BOOTSTRAP } from './bunScriptBootstrapPath'
import {
  BUN_SCRIPT_CDP_PAUSE_SETTLE_MS,
  NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
  NODE_REPLAY_DEBUG_MAX_DEPTH,
  NODE_REPLAY_DEBUG_MAX_FRAMES,
  NODE_REPLAY_DEBUG_MAX_VARIABLES,
  NODE_SERVER_REQUEST_CONTEXT_EXPRESSION,
  NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS,
  NODE_SERVER_SESSION_NAME_PREFIX,
  NODE_TEST_ATTACH_TIMEOUT_MS,
} from './constants'
import type {
  DebugSessionId,
  DebugThreadId,
  OneBasedColumn,
  OneBasedLine,
  RunId,
  StopIndex,
} from './domainTypes'
import { StudyError } from './errors'
import {
  StopBoundElsewhereError,
  type BunScriptGateOutcome,
  type NodeServerArmedStop,
  type NodeServerDebugger,
  type NodeServerDebuggerHandlers,
  type NodeServerDebuggerInput,
  type NodeServerDebuggerPause,
  type NodeServerRequestContext,
  type NodeServerStopCapture,
  type NodeServerStopTarget,
  type ServerRuntime,
} from './nodeServerDebugger'
import {
  OwnedBreakpointMovedError,
  OwnedRepositoryBreakpoint,
} from './ownedRepositoryBreakpoint'
import {
  bunScriptHoldReachedExpression,
  bunScriptHoldReleaseExpression,
} from './runtimeSupport/bunScriptHold'
import { codebookStopLedger } from './runtimeSupport/codebookStopLedger'
import { NODE_REQUEST_CONTEXT_PRELOAD } from './runtimeSupport/nodeRequestContextPath'
import { SERVED_REQUEST_PRELOAD } from './runtimeSupport/servedRequestPath'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { sha256 } from './runtimeSupport/utils/sha256'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import { assertConfiguredSourceDocuments } from './utils/assertConfiguredSourceDocuments'
import {
  bindOwnedNodeTestDebugSession,
  type BoundNodeTestSession,
} from './utils/bindOwnedNodeTestDebugSession'
import { boundElsewhereRefusalText } from './utils/boundElsewhereRefusalText'
import {
  bunScriptGateUrls,
  installBunScriptGateBreakpoints,
  isPositiveBunScriptGateHit,
  matchPromotedGateDeclaredStop,
  removeBunScriptGateBreakpoints,
  type BunScriptGateCdp,
} from './utils/bunScriptEntryGate'
import { canonicalFsPath } from './utils/canonicalFsPath'
import { captureReplayDebugSnapshot } from './utils/captureReplayDebugSnapshot'
import { citedStatementLineRule } from './utils/citedStatementLineRule'
import type { StatementLineRule } from './utils/createStatementLineRule'
import { fileWriteStampOf } from './utils/fileWriteStampOf'
import { inspectNodeTestVariables } from './utils/inspectNodeTestVariables'
import { isArmingDeadline } from './utils/isArmingDeadline'
import { isDebugSessionOfRun } from './utils/isDebugSessionOfRun'
import { isDebugTargetSession } from './utils/isDebugTargetSession'
import { maskInspections } from './utils/maskInspections'
import { maskedStateOf } from './utils/maskSavedDebugSnapshot'
import { misplacedStopReason } from './utils/misplacedStopReason'
import { NodeServerResumeRefusedError } from './utils/nodeServerResumeRefusedError'
import { PendingResumeRequests } from './utils/pendingResumeRequests'
import { requestContextAnswerOf } from './utils/requestContextAnswerOf'
import { requestContextVerdict } from './utils/requestContextVerdict'
import { SharedAttempt } from './utils/sharedAttempt'
import { sourceImportBindings } from './utils/sourceImportBindings'
import { stopRunDebugSessions } from './utils/stopRunDebugSessions'
import { untilAborted } from './utils/untilAborted'

type StackBody = DebugProtocol.StackTraceResponse['body']

/**
 * The files js-debug skips in a run's attach: Node's own code, as js-debug's default does, and the compiled request-context wrappers Codebook preloads into the server (the Node preload's request wrappers and the Bun bootstrap's handler wrappers), so the learner's Call Stack view hides their frames and Step Out never lands in Codebook's code.
 * Read by {@link VscodeNodeServerDebugger.attach}; setting `skipFiles` replaces js-debug's default, so Node's internals are named again.
 */
const SKIPPED_FILES = [
  '<node_internals>/**',
  fileURLToPath(NODE_REQUEST_CONTEXT_PRELOAD),
  fileURLToPath(SERVED_REQUEST_PRELOAD),
  BUN_INSPECTOR_BOOTSTRAP,
]

/** One `stopped` event of the bound session, in arrival order. */
type NativeStop = {
  token: number
  sessionId: DebugSessionId
  threadId: DebugThreadId
  reason: string
  hitBreakpointIds?: number[]
  /** Whether the request window was open when the adapter's `stopped` arrived, so a classification that finishes later still tells a pause before the request from one it caused. Absent for a run that does not judge its stops by the arrival window ({@link NodeServerDebuggerInput.stopsJudgedByArrivalWindow}). */
  inRequestWindowAtStop?: boolean
  /** Whether the open window belonged to the sign-in request when the adapter's `stopped` arrived; present with `inRequestWindowAtStop`. */
  inSignInAtStop?: boolean
  /** Whether no request was out when the adapter's `stopped` arrived although the window was open: the run is between two of its requests, and only the stop's own context can still tie it to one. */
  isBetweenRequestsAtStop?: boolean
  /** Whether the learner asked for this stop (the first stop after an accepted Pause request), so the run holds it as the learner's whatever line it landed on. */
  learnerRequested?: boolean
  /** Whether this is the thread's first stop after a step of the learner, so a stop that goes on by itself stands here: the learner walks through the program. */
  isFirstAfterStep?: boolean
  /** Whether the adapter reported every thread stopped by this stop, whichever thread it names: a Continue of one thread then proves nothing about the others, so the stop ends only when every thread is confirmed running. */
  allThreadsStopped?: boolean
  /** Whether `inRequestWindowAtStop` rests on the learner's Continue that was still waiting for its answer when the stop arrived (the window is about to reopen), so a refused Continue takes it back. */
  windowFromPendingResume?: boolean
  /** The learner Continues that covered the stop's held pauses when it arrived, present with `windowFromPendingResume`: only their answers settle the verdict, whatever the request or the learner does after the arrival. */
  resumeBasis?: ResumeBasis
  /** A Bun run: the learner's enabled source breakpoints (none of the run's own) as the editor listed them when the adapter's `stopped` arrived, so a breakpoint removed while the stack was read still counts as a possible cause. */
  learnerBreakpoints?: LearnerBreakpointPlace[]
  /** The owned breakpoints the adapter's `stopped` named by id, with the line each is accepted on, as they stood when it arrived, so an editor change while the stack was read cannot erase a hit that already arrived. */
  ownedHits?: OwnedHit[]
  /** A Bun run: where each of the run's own declared stops stood verified when the adapter's `stopped` arrived, so an id-less stop is matched against the bindings that could have caused it and a binding verified while the stack was read does not count. */
  ownedPlaces?: OwnedStopPlace[]
}

/** What a verdict that rests on learner Continues in flight was built from when the stop arrived: the learner's held pauses (by token) and the sequence numbers of the Continue or step requests that covered them. */
type ResumeBasis = { heldTokens: number[]; requestSeqs: number[] }

/** The place of one breakpoint the learner set: the resolved file path and the one-based line. */
type LearnerBreakpointPlace = { file: string; line: OneBasedLine }

/** One owned breakpoint the adapter named as hit when a stop arrived: the declared stop it arms, its file and the line the stop is accepted on. */
type OwnedHit = {
  declaredStopIndex: StopIndex
  file: string
  line: OneBasedLine
  /** The stop's rule for a later line of its statement, while the debugger had named no place for it: the hit then comes ahead of the news that the stop was moved. */
  mayStandOn?: StatementLineRule['accepts']
  /** Why the hit holds and is not recorded, when the debugger put the stop elsewhere ({@link misplacedStopReason}). */
  heldBecause?: string
}

/** The verified place of one declared stop's owned breakpoint: the stop it arms, its file, the verified one-based line and the column when the adapter verified one. */
type OwnedStopPlace = {
  declaredStopIndex: StopIndex
  file: string
  line: OneBasedLine
  column?: OneBasedColumn
  /** The line it was declared on: a breakpoint of the learner there was moved to the same place. */
  declaredLine: OneBasedLine
  declaredColumn?: OneBasedColumn
}

/** One `pause` request of the editor (the learner's Pause), until the first stop after its acceptance settles it. */
type LearnerPauseRequest = {
  sessionId: DebugSessionId
  /** The thread the Pause names; absent when the request names none, which any stop of the session may settle (fail closed). */
  threadId?: DebugThreadId
  /** Whether the adapter accepted the request; an unanswered request is not accepted yet. */
  accepted: boolean
  /** The token of the stop that arrived while the request was unanswered and is taken as the one the request asked for: the adapter's answer, accepted or refused, then ends the request, and the stop stays held until it runs on. */
  settledByStopToken?: number
}

/** One paused state held at the Bun script temporary CDP entry gate between `prepareBunScriptGate` and `releaseBunScriptGate`. */
type PendingBunScriptGate = {
  stop: NativeStop
  trace: StackBody
  gateOwned: boolean
}

/** Evaluated on the bound Bun process once its pre-entry hold reports reached, to confirm `process.cwd()` before releasing. */
const BUN_SCRIPT_WORKING_FOLDER_EXPRESSION = 'process.cwd()'

/**
 * Says whether a session's first stop is the `--inspect-brk` entry pause rather than a hit or the learner's own Pause.
 * @param stop - The first stop of a Node session.
 * @returns `true` for a stop that names no breakpoint and settled no Pause of the learner.
 * @example isEntryStop(first) // => false for a declared stop hit before any entry pause
 */
function isEntryStop(
  stop: Pick<NativeStop, 'hitBreakpointIds' | 'learnerRequested'>,
): boolean {
  return !stop.hitBreakpointIds?.length && !stop.learnerRequested
}

/**
 * Tells the editor to open nothing for a pause that Codebook continues by itself.
 * Why: with a loader of the project (`node --import …`) the entry pause stands in that loader's file, and the learner saw a file nobody asked for before the first stop (seen natively).
 * The extension host hands an adapter's message to its trackers before it copies it for the editor (VS Code 1.151, Cursor, Devin Desktop and Antigravity alike), so the protocol's own `preserveFocusHint` can be set here. An editor that stops doing so opens the file again; nothing else depends on it.
 * @param body - The body of the adapter's `stopped` event, changed in place.
 * @example keepPausedFileClosed(event.body) // the editor lists the pause in Call Stack and opens no file
 */
function keepPausedFileClosed(body: DebugProtocol.StoppedEvent['body']): void {
  body.preserveFocusHint = true
}

/** A declared stop with the owned breakpoint that arms it, and the rule for the lines the debugger may bind it on. */
type ArmedStop = {
  target: NodeServerStopTarget
  breakpoint: OwnedRepositoryBreakpoint
  lineRule: StatementLineRule
}

/**
 * The editor's side of a node-server run: a `pwa-node` attach to the server's announced inspector, the owned breakpoints of every declared stop, and the stop-tracking of the session.
 * Created by {@link createVscodeNodeServerDebugger} when the environment makes a run; it follows the stop-tracking of {@link OwnedNodeTestRun} (a tracker on the owned session, `stopped` and resume bookkeeping) and uses the stop ledger's windowed API so a stop the learner makes stays the learner's.
 */
class VscodeNodeServerDebugger implements NodeServerDebugger {
  private readonly name: string
  private readonly abort = new AbortController()
  private readonly active = new Map<DebugSessionId, vscode.DebugSession>()
  /** The threads the adapter reported stopped that have not run on since, by session, each with the token of its newest stop (the only pause of the thread that a resume may still name). */
  private readonly pausedThreads = new Map<
    DebugSessionId,
    Map<number, number>
  >()
  /** The sessions whose adapter announced `supportsSingleThreadExecutionRequests`, so a Continue may name one thread alone. */
  private readonly singleThreadSessions = new Set<DebugSessionId>()
  /** The sessions whose adapter sent a DAP `terminated` event: the target is gone for the run before the editor's own termination notice reaches it. */
  private readonly adapterTerminatedSessions = new Set<DebugSessionId>()
  private readonly sessionStops: NativeStop[] = []
  /** The bound session's stops queued for the run that it has not been told about yet, by token. */
  private readonly unreportedStops = new Map<number, NativeStop>()
  /** The resume requests waiting for the adapter's answer. */
  private readonly pendingResumes = new PendingResumeRequests()
  /** The pauses the run knows, by token, with the stack read when they were classified. */
  private readonly livePauses = new Map<
    number,
    { stop: NativeStop; trace: StackBody; isCodebooksHit?: boolean }
  >()
  /** The learner's pause stops (the first stop of a session after an accepted editor `pause` request, whatever its reason) that have not run on, by token; the run's window opens again once none is held. */
  private readonly learnerPauseStops = new Map<number, NativeStop>()
  /** The stops of the session that named no thread (token to session id): the adapter said it stopped without saying where, so the learner holds the whole session until every thread is confirmed running. */
  private readonly unknownThreadHolds = new Map<number, string>()
  /** The editor's `pause` requests that are unanswered or accepted without a stop yet, as `<session id>:<request sequence>`, in the order they were sent; a refusal removes only its own request. */
  private readonly learnerPauseRequests = new Map<string, LearnerPauseRequest>()
  /** Whether the run meant its request window to be open ({@link setRequestWindow}), whatever a learner's pause did to the ledger since. */
  private requestWindowIntendedOpen = false
  /** Whether the window the run meant open belongs to the sign-in request, so a stop that arrives in it is the sign-in's. */
  private requestWindowIsSignIn = false
  /** Whether the window the run meant open has no request out, between two requests of the run. */
  private requestWindowIsBetweenRequests = false
  private armed: ArmedStop[] = []
  /** The places of the armed stops as the run heard them last ({@link tellPlaces}), so the same news is told once. */
  private toldPlaces = ''
  /** The write stamp of each declared stop's file as the debugger attached, when a held program has loaded none of them yet; a file that could not be read then has none. */
  private readonly writeStampsAtAttach = new Map<string, string>()
  private bound?: BoundNodeTestSession
  private handlers?: NodeServerDebuggerHandlers
  private entryReleased = false
  private entryToken?: number
  /** The runtime the attach named: a Bun launch maps Bun's source-map paths and copies its function scopes, which arrive as closures, into history. */
  private runtime: ServerRuntime = 'node'
  /** True only for a `node-script` `loader: "bun"` attach; keeps `node-server` `loader: "bun"` attach options unchanged. */
  private bunScriptMode = false
  /** Prepared Bun script gate pause held while declared stops are armed and verified before release. */
  private pendingBunScriptGate?: PendingBunScriptGate
  /** Captures the exact first DAP `stopped` event on the bound session after `dispatchBunScriptHoldRelease`, immune to `sessionStops` splicing. */
  private bunScriptGateCapture?: {
    sessionId: DebugSessionId
    firstStop?: NativeStop
  }
  private nextToken = 0
  private classification: Promise<void> = Promise.resolve()
  /** The classifications that wait for the answer to a learner Continue their window verdict rests on; each is woken by every answer ({@link reconcileProvisionalWindows}). */
  private readonly resumeAnswerWaiters = new Set<() => void>()
  private releaseBegun = false
  /** True while `vscode.debug.startDebugging(...)` is awaiting VS Code session creation; keeps tracker/termination alive until `attach()` finishes its abort cleanup. */
  private attachInFlight = false
  private trackersDisposed = false
  private primaryReleaseCompleted = false
  private readonly releaser = new SharedAttempt(() => this.releaseOwned())
  /** The one retirement of the owned breakpoints that every caller joins: the response and the capture budget may both end the request's stops, and the adapter confirms each removal once. */
  private readonly retirer = new SharedAttempt(() => this.retireOwnedStops())
  private readonly tracker: vscode.Disposable
  private readonly termination: vscode.Disposable

  constructor(private readonly input: NodeServerDebuggerInput) {
    this.name = `${NODE_SERVER_SESSION_NAME_PREFIX}${input.runId}`
    this.tracker = vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker: (session) => {
        if (!this.owns(session)) return
        // If release already started while `startDebugging` was in flight, track the late session until stopDebugging succeeds or termination fires so failed stops remain retryable by cleanup.
        if (this.releaseBegun) {
          this.active.set(session.id, session)
          void Promise.resolve(vscode.debug.stopDebugging(session)).then(
            () => {
              this.active.delete(session.id)
            },
            () => undefined,
          )
          return
        }
        this.active.set(session.id, session)
        this.input.record('node-server.session-started', {
          sessionId: session.id,
        })
        return {
          onWillReceiveMessage: (message): void =>
            this.onClientMessage(session, message),
          onDidSendMessage: (message): void =>
            this.onAdapterMessage(session, message),
          onError: (error) =>
            this.input.record('node-server.debugger-error', {
              message: error.message,
            }),
        }
      },
    })
    this.termination = vscode.debug.onDidTerminateDebugSession((session) =>
      this.onSessionTerminated(session),
    )
  }

  /** Whether a session is this run's attach or a child of it. */
  private owns(session: vscode.DebugSession): boolean {
    return isDebugSessionOfRun(session, this.name)
  }

  /** Rejects work on a session that ended or was cancelled. */
  private assertActive(sessionId: DebugSessionId): void {
    if (this.releaseBegun || !this.active.has(sessionId))
      throw new Error(
        'Owned Node server debugger session terminated or was cancelled.',
      )
  }

  assertSourcesUnchanged(): void {
    assertConfiguredSourceDocuments(
      this.input.workspace,
      this.input.citedSources,
      vscode.workspace.textDocuments,
    )
  }

  subscribe(handlers: NodeServerDebuggerHandlers): { dispose(): void } {
    this.handlers = handlers
    return {
      dispose: (): void => {
        if (this.handlers === handlers) this.handlers = undefined
      },
    }
  }

  // ---------------------------------------------------------------- the editor's messages

  /** A request the editor sends the adapter: breakpoint bookkeeping, and a learner's pause or resume. */
  private onClientMessage(
    session: vscode.DebugSession,
    message: DebugProtocol.ProtocolMessage,
  ): void {
    if (message.type !== 'request') return
    const request = message as DebugProtocol.Request
    for (const { breakpoint } of this.armed)
      breakpoint.onRequest(session, request)
    // A pause request makes the next stop the learner's, not the declared request's.
    if (request.command === 'pause') {
      codebookStopLedger.closeWindow([session.id])
      const threadId: unknown = request.arguments?.threadId
      this.learnerPauseRequests.set(`${session.id}:${request.seq}`, {
        sessionId: session.id,
        threadId: typeof threadId === 'number' ? threadId : undefined,
        accepted: false,
      })
    }
    // Whether the thread runs on is the adapter's answer: a rejected resume leaves it paused.
    // The request resumes only the stops that exist now: a stop that arrives before its answer is a later pause.
    this.pendingResumes.noteRequest(session.id, request, this.nextToken)
  }

  /** A message the adapter sends: replies and news for the breakpoints, a `continued` and a `stopped`. */
  private onAdapterMessage(
    session: vscode.DebugSession,
    message: DebugProtocol.ProtocolMessage,
  ): void {
    if (message.type === 'response')
      this.onAdapterResponse(session, message as DebugProtocol.Response)
    if (message.type === 'event')
      this.onAdapterEvent(session, message as DebugProtocol.Event)
  }

  /**
   * Handles an answer of the adapter: what it announced about its abilities, the breakpoint bookkeeping, and the answers to resume and Pause requests.
   * Called by {@link onAdapterMessage} for every response of the session.
   * @param session - The session the response came from.
   * @param response - The adapter's response.
   * @example this.onAdapterResponse(session, { type: 'response', seq: 9, request_seq: 7, command: 'continue', success: true }) // threads ran on
   */
  private onAdapterResponse(
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
    if (
      response.command === 'initialize' &&
      response.success &&
      response.body?.supportsSingleThreadExecutionRequests === true
    )
      this.singleThreadSessions.add(session.id)
    for (const { breakpoint } of this.armed)
      breakpoint.onResponse(session, response)
    if (response.command === 'setBreakpoints') this.tellPlaces(session)
    const answersResume = this.pendingResumes.isPending(
      session.id,
      response.request_seq,
    )
    this.onResumeAnswered(session.id, response)
    this.onLearnerPauseAnswered(session.id, response)
    // Whatever the answer was, a window verdict that rested on the Continue is now confirmed or taken back.
    if (answersResume) this.reconcileProvisionalWindows(session.id)
  }

  /**
   * Handles news of the adapter: breakpoint changes, threads that ran on, and stops.
   * Called by {@link onAdapterMessage} for every event of the session.
   * @param session - The session the event came from.
   * @param event - The adapter's event.
   * @example this.onAdapterEvent(session, { type: 'event', seq: 3, event: 'continued', body: { threadId: 1 } }) // every thread ran on
   */
  private onAdapterEvent(
    session: vscode.DebugSession,
    event: DebugProtocol.Event,
  ): void {
    if (event.event === 'breakpoint') {
      for (const { breakpoint } of this.armed)
        breakpoint.onEvent(session, event)
      this.tellPlaces(session)
    }
    if (event.event === 'continued') {
      const continued = (event as DebugProtocol.ContinuedEvent).body
      // An event names the thread that ran on, and only an explicit `allThreadsContinued: true` says the others did too: an omitted flag is no evidence about other threads (js-debug sends its own thread id with `false`; the DAP default for an omitted flag holds for a Continue's response, which {@link onResumeAnswered} keeps).
      // An event that names no thread and does not say all ran on proves nothing (fail closed).
      if (continued.allThreadsContinued === true) this.resumeThreads(session.id)
      else if (Number.isInteger(continued.threadId))
        this.resumeThreads(session.id, continued.threadId)
    }
    if (event.event === 'stopped')
      this.onStopped(session, (event as DebugProtocol.StoppedEvent).body)
    if (event.event === 'terminated') {
      // The session is over for writes from this turn on; the editor's termination notice that follows only cleans up.
      this.adapterTerminatedSessions.add(session.id)
      codebookStopLedger.closeWindow([session.id])
      // The adapter can no longer deliver a stop a Pause asked for, so no Pause request of the session stays pending.
      for (const [key, pauseRequest] of this.learnerPauseRequests)
        if (pauseRequest.sessionId === session.id)
          this.learnerPauseRequests.delete(key)
    }
  }

  /** Snapshots the arrival-time facts of one DAP `stopped` event into a {@link NativeStop}. */
  private buildNativeStop(
    session: vscode.DebugSession,
    sequence: number,
    body: DebugProtocol.StoppedEvent['body'],
  ): NativeStop {
    return {
      token: sequence,
      sessionId: session.id,
      threadId: body.threadId!,
      reason: body.reason,
      ...(body.allThreadsStopped === true ? { allThreadsStopped: true } : {}),
      hitBreakpointIds: Array.isArray(body.hitBreakpointIds)
        ? body.hitBreakpointIds.filter((id) => Number.isInteger(id))
        : undefined,
      // A server run judges every pause by the window as it stood when it arrived; a Bun pause also by the learner's breakpoints then (Bun runs during arming). A script run's stops are judged by its own lifecycle, so no arrival evidence is kept for it.
      ...(this.input.stopsJudgedByArrivalWindow
        ? this.windowAtArrival(session.id)
        : {}),
      ...(this.runtime === 'bun'
        ? {
            learnerBreakpoints: this.learnerBreakpointsNow(),
            ownedPlaces: this.ownedPlacesNow(session),
          }
        : {}),
      ownedHits: this.ownedHitsNow(session, body.hitBreakpointIds),
    }
  }

  /** The adapter reports a stop: it is remembered, and reported to the run once the entry pause is released. */
  private onStopped(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): void {
    // A stop that names no thread cannot be read or told from the learner's: the whole session stays the learner's.
    if (!Number.isInteger(body.threadId)) {
      this.holdStopOfUnknownThread(session, body)
      return
    }
    // Each stop gets the next number, so a classification never answers a later stop.
    const sequence = ++this.nextToken
    const threads =
      this.pausedThreads.get(session.id) ?? new Map<number, number>()
    // A thread that stops again ran on in between: its earlier stop is no pause any more, whatever its stack read or capture was about to say.
    this.supersedeEarlierStop(body.threadId!, threads)
    // The thread's newest stop is the only pause a resume may still name.
    threads.set(body.threadId!, sequence)
    this.pausedThreads.set(session.id, threads)
    const stop = this.buildNativeStop(session, sequence, body)
    // The first stop after an accepted learner `pause` request is the learner's, whatever its reason; its run-on reopens the request window.
    // A stop that arrives while a Pause is still unanswered stays the learner's too, and settles that request: when the adapter then refuses the Pause (the thread was already stopped) or accepts it, the stop is the one held, so it keeps the window closed until it runs on and no second stop is awaited.
    if (
      this.settleAcceptedLearnerPause(stop, body.allThreadsStopped === true) ||
      this.claimUnansweredLearnerPause(stop)
    ) {
      stop.learnerRequested = true
      this.learnerPauseStops.set(stop.token, stop)
    }
    if (this.pendingResumes.takeStepTo(session.id, stop.threadId))
      stop.isFirstAfterStep = true
    this.sessionStops.push(stop)
    if (this.isUnreleasedEntryPause(stop)) keepPausedFileClosed(body)
    this.recordBunScriptGateArrival(stop)
    this.input.record('node-server.dap-stopped', {
      sessionId: session.id,
      threadId: stop.threadId,
      reason: stop.reason,
    })
    if (!this.entryReleased) return
    // Once the release began, a stop of the bound session goes to the run at once: the detach's `continued` can follow in the same turn and would drop it from the classification queue before the run ends the group.
    if (this.releaseBegun && stop.sessionId === this.bound?.session.id) {
      this.reportStopDuringRelease(stop)
      return
    }
    this.enqueueClassification(stop)
  }

  /**
   * Says whether a stop that just arrived is the `--inspect-brk` pause which {@link releaseEntry} continues by itself; asked by {@link onStopped} while the adapter's message can still tell the editor to open nothing for it.
   * @param stop - The stop, already kept in {@link sessionStops}.
   * @returns `true` for the first stop of a session of Node, before the release, that names no breakpoint, no exception and no Pause of the learner; `false` for every other stop.
   * @example if (this.isUnreleasedEntryPause(stop)) keepPausedFileClosed(body)
   */
  private isUnreleasedEntryPause(stop: NativeStop): boolean {
    if (this.runtime !== 'node' || this.entryReleased) return false
    const isFirstOfSession =
      this.sessionStops.find(
        ({ sessionId }) => sessionId === stop.sessionId,
      ) === stop
    return isFirstOfSession && stop.reason !== 'exception' && isEntryStop(stop)
  }

  /** Records the exact first post-release stop on the bound session for `prepareBunScriptGate`, independent of `sessionStops` splicing. */
  private recordBunScriptGateArrival(stop: NativeStop): void {
    if (
      this.bunScriptGateCapture &&
      this.bunScriptGateCapture.firstStop === undefined &&
      stop.sessionId === this.bunScriptGateCapture.sessionId
    )
      this.bunScriptGateCapture.firstStop = stop
  }

  /**
   * Holds a stop that names no thread as the learner's: the write guard closes and the request window stays closed until every thread of the session is confirmed running (a resume of all threads).
   * Why it exists: such a stop cannot be classified (its stack needs a thread), and dropping it would let the run write a request while the server is stopped. A Pause request of the session that no stop met yet is settled by it.
   * Called by {@link onStopped}.
   * @param session - The session that stopped.
   * @param body - The adapter's `stopped` event.
   * @example this.holdStopOfUnknownThread(session, { reason: 'pause', allThreadsStopped: true }) // learnerPausePending() is true until every thread ran
   */
  private holdStopOfUnknownThread(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): void {
    const token = ++this.nextToken
    this.unknownThreadHolds.set(token, session.id)
    codebookStopLedger.closeWindow([session.id])
    // A Pause request waiting for its stop is met by this one.
    const stop = { sessionId: session.id, threadId: undefined, token }
    if (!this.settleAcceptedLearnerPause(stop, true))
      this.claimUnansweredLearnerPause(stop)
    this.input.record('node-server.dap-stopped', {
      sessionId: session.id,
      reason: body.reason,
    })
  }

  /**
   * Ends the earlier stop of a thread that has stopped again: the thread ran on in between, so the earlier stop is neither classified nor captured, and the run is told it is over.
   * Why it exists: the earlier stop's stack read or capture would otherwise describe the newer stop's frames under the earlier stop's declared index, and a Continue that names the earlier stop would act on the newer one. A stop the learner asked for by Pause stays held until a resume is confirmed (fail closed).
   * Called by {@link onStopped} before it records the new stop.
   * @param threadId - The thread that stopped again.
   * @param threads - The session's paused threads with their newest stop's token, before the new stop is entered.
   * @example this.supersedeEarlierStop(1, new Map([[1, 4]])) // stop 4 of thread 1 is dropped from the queue and the run hears onResume(4)
   */
  private supersedeEarlierStop(
    threadId: DebugThreadId,
    threads: Map<number, number>,
  ): void {
    const earlierToken = threads.get(threadId)
    if (earlierToken === undefined) return
    this.dropUnreportedStop(earlierToken)
    this.wakeResumeAnswerWaiters()
    // A Bun run hands its earlier stops to the run at the release; one that was replaced is none of them.
    if (this.runtime === 'bun') {
      const index = this.sessionStops.findIndex(
        (stop) => stop.token === earlierToken,
      )
      if (index >= 0) this.sessionStops.splice(index, 1)
    }
    // The learner's own Pause stop is never taken from the run's view here: only a confirmed resume ends it.
    if (
      !this.learnerPauseStops.has(earlierToken) &&
      this.livePauses.delete(earlierToken)
    )
      this.handlers?.onResume(earlierToken)
  }

  /**
   * Takes a stop the run has not been told about out of the classification queue, because its thread ran on, a newer stop of the thread replaced it or its session ended, and tells the run so with `onResume`.
   * Why it exists: the run held its running-time limits from the stop's arrival (`onArrival`); a stop that is never reported must give that time back, or the request's budget would stop counting for good.
   * Called by {@link supersedeEarlierStop}, {@link resumeThreads} and {@link onSessionTerminated}.
   * @param token - The stop's token; a stop that is not queued (reported already, or never the bound session's) changes nothing.
   * @example this.dropUnreportedStop(4) // stop 4 is never reported, and the run hears onResume(4)
   */
  private dropUnreportedStop(token: number): void {
    if (this.unreportedStops.delete(token)) this.handlers?.onResume(token)
  }

  /**
   * Reads the request window and its sign-in phase at the moment a stop arrives.
   * Why it exists: the classification finishes after the stack read, when the sign-in may be over and the window closed; the run judges the stop by what stood at arrival. Called by {@link onStopped} for every stop of a run that judges by the arrival window.
   * @param sessionId - The session that stopped.
   * @returns Whether the window was open, and whether it belonged to the sign-in request (only a window that is open can).
   * @example this.windowAtArrival('session-1') // => { inRequestWindowAtStop: true, inSignInAtStop: true } while the sign-in request is out
   */
  private windowAtArrival(
    sessionId: DebugSessionId,
  ): Pick<
    NativeStop,
    | 'inRequestWindowAtStop'
    | 'inSignInAtStop'
    | 'isBetweenRequestsAtStop'
    | 'windowFromPendingResume'
    | 'resumeBasis'
  > {
    // The window the run intends counts while the learner's Continue of the last held pause waits for its answer: the stop that arrives now is the request's, and the answer only reopens the ledger later.
    const isWindowOpen = codebookStopLedger.isWindowOpen(sessionId)
    const resumeBasis = isWindowOpen
      ? undefined
      : this.resumeBasisAtArrival(sessionId)
    const inRequestWindowAtStop = isWindowOpen || resumeBasis !== undefined
    return {
      inRequestWindowAtStop,
      inSignInAtStop: inRequestWindowAtStop && this.requestWindowIsSignIn,
      ...(this.requestWindowIsBetweenRequests
        ? { isBetweenRequestsAtStop: true }
        : {}),
      ...(resumeBasis ? { windowFromPendingResume: true, resumeBasis } : {}),
    }
  }

  /**
   * Reads what the request window rests on when the run intends it open but the learner's pauses of the session close it, and every one of those pauses has a Continue (or step) waiting for the adapter's answer.
   * Why it exists: a stop that arrives between the learner's Continue request and its reply belongs to the request, but the reply that reopens the ledger window comes later; the debugger judges the arrival by what the answer will produce, and takes it back when the adapter refuses the Continue. The held pauses and the covering requests are copied here, so the verdict is settled by those answers alone: a later HTTP response or a second Continue sent after the arrival cannot flip it. Called by {@link windowAtArrival}.
   * @param sessionId - The session the stop arrived on.
   * @returns The held pauses and covering requests when the run means its window open, the session is the bound live one, no Pause request of the learner is unsettled, no stop without a thread is held, at least one learner pause is held and each has a covering resume request in flight; otherwise `undefined`.
   * @example this.resumeBasisAtArrival('s1') // => { heldTokens: [3], requestSeqs: [9] } between the learner's Continue (seq 9) of the only held pause (token 3) and its reply
   */
  private resumeBasisAtArrival(
    sessionId: DebugSessionId,
  ): ResumeBasis | undefined {
    if (
      !this.requestWindowIntendedOpen ||
      sessionId !== this.bound?.session.id ||
      this.boundSessionEnded()
    )
      return undefined
    for (const pauseRequest of this.learnerPauseRequests.values())
      if (pauseRequest.sessionId === sessionId) return undefined
    // A stop that named no thread is held until every thread runs, which no answer to one Continue proves.
    if ([...this.unknownThreadHolds.values()].includes(sessionId))
      return undefined
    const held = [...this.learnerPauseStops.values()].filter(
      (stop) => stop.sessionId === sessionId,
    )
    const requestSeqs = new Set<number>()
    for (const stop of held) {
      const covering = this.pendingResumes.coveringRequestSeqs(sessionId, stop)
      // A held pause without a Continue in flight stays the learner's.
      if (covering.length === 0) return undefined
      for (const requestSeq of covering) requestSeqs.add(requestSeq)
    }
    return held.length > 0
      ? {
          heldTokens: held.map((stop) => stop.token),
          requestSeqs: [...requestSeqs],
        }
      : undefined
  }

  /**
   * Settles the window verdict of every stop that was judged by learner Continues still waiting for their answers, once all of those Continues are answered: confirmed when none of the pauses the learner held at the arrival is still held (every thread it held ran on), taken back when one is (a Continue was refused, or let only some threads run).
   * Why it exists: ownership granted by a Continue in flight is provisional; a stop must not be captured or continued by Codebook on a verdict the adapter's answer later contradicts. The verdict rests on the requests and held pauses copied at the arrival ({@link ResumeBasis}), never on the ledger or on Continues sent later. Called by {@link onAdapterMessage} after every answer to a resume or step request, and wakes the classifications that wait for it ({@link untilWindowVerdictIsFinal}).
   * @param sessionId - The session whose Continue was answered.
   * @example this.reconcileProvisionalWindows('s1') // the stop of 's1' judged by the Continue is judged as arrived outside the window when the learner's pause is still held
   */
  private reconcileProvisionalWindows(sessionId: DebugSessionId): void {
    for (const stop of this.unreportedStops.values()) {
      if (stop.sessionId !== sessionId || !stop.windowFromPendingResume)
        continue
      const basis = stop.resumeBasis
      // A Continue that covered the stop at its arrival and has no answer yet keeps the verdict provisional.
      if (
        basis?.requestSeqs.some((requestSeq) =>
          this.pendingResumes.isPending(sessionId, requestSeq),
        )
      )
        continue
      // Every covering Continue is answered: a pause the learner held then and still holds takes the verdict back (fail closed without a basis).
      if (
        !basis ||
        basis.heldTokens.some((token) => this.learnerPauseStops.has(token))
      )
        this.takeBackWindowVerdict(stop)
      else stop.windowFromPendingResume = false
    }
    this.wakeResumeAnswerWaiters()
  }

  /**
   * Judges a stop as arrived outside the request's window: a learner's pause was still held when it arrived.
   * @param stop - The stop whose provisional verdict is taken back.
   */
  private takeBackWindowVerdict(stop: NativeStop): void {
    stop.inRequestWindowAtStop = false
    stop.inSignInAtStop = false
    stop.windowFromPendingResume = false
  }

  /** Wakes every classification that waits for an answer to a learner Continue; each waiter removes itself when its wait ends ({@link untilWindowVerdictIsFinal}). */
  private wakeResumeAnswerWaiters(): void {
    for (const wake of [...this.resumeAnswerWaiters]) wake()
  }

  /**
   * Waits until a stop's window verdict no longer rests on a learner Continue that is still waiting for its answer.
   * Why it exists: classifying and acting on a provisional verdict (a capture, or an automatic Continue of a sign-in hit) cannot be taken back; the stop waits for the answer, and one that never comes in time is judged as arrived outside the window (fail closed). The verdict has one deadline: an answer to an unrelated resume request wakes the waiter without granting a fresh timeout, and the waiter leaves {@link resumeAnswerWaiters} however its wait ends. Called by {@link classifyAndReport} for a declared hit.
   * @param stop - The stop being classified.
   * @example await this.untilWindowVerdictIsFinal(stop) // returns at once for a stop judged by a window that was open
   */
  private async untilWindowVerdictIsFinal(stop: NativeStop): Promise<void> {
    const isProvisional = (): boolean =>
      Boolean(stop.windowFromPendingResume) &&
      this.unreportedStops.has(stop.token)
    if (!isProvisional()) return
    let settleWhenFinal: (() => void) | undefined
    const final = new Promise<void>((resolve) => {
      settleWhenFinal = (): void => {
        // An answer that leaves the verdict provisional keeps the same wait and its one deadline.
        if (!isProvisional()) resolve()
      }
      this.resumeAnswerWaiters.add(settleWhenFinal)
    })
    try {
      await awaitResponse(
        final,
        'the answer to the learner Continue',
        this.abort.signal,
      )
    } catch {
      // No answer in time, or the debugger is being released: the stop did not arrive inside the request's window.
      this.takeBackWindowVerdict(stop)
    } finally {
      if (settleWhenFinal) this.resumeAnswerWaiters.delete(settleWhenFinal)
    }
  }

  /**
   * Reads the learner's enabled source breakpoints that are none of the run's own, at the moment a Bun stop arrives.
   * Why it exists: the classification finishes after the stack read, and the editor's breakpoint list may not be read then (a learner's breakpoint that caused the pause can be removed during the wait). Called by {@link onStopped} for a Bun run.
   * @returns The place of each enabled breakpoint of the learner.
   * @example this.learnerBreakpointsNow() // => [{ file: '/repo/src/a.ts', line: 14 }]
   */
  private learnerBreakpointsNow(): LearnerBreakpointPlace[] {
    const ownedIds = new Set(
      this.armed.map(({ breakpoint }) => breakpoint.breakpoint.id),
    )
    return vscode.debug.breakpoints.flatMap((candidate) =>
      candidate instanceof vscode.SourceBreakpoint &&
      candidate.enabled &&
      !ownedIds.has(candidate.id)
        ? [
            {
              file: resolve(candidate.location.uri.fsPath),
              line: candidate.location.range.start.line + 1,
            },
          ]
        : [],
    )
  }

  /**
   * Reports a stop of the bound session that arrived after the release began, in the turn it arrived: its stack is not read (the release aborted the reads), so it counts as no declared stop, and the run ends the group before the detach resumes the paused code.
   * Called by {@link onStopped} after the release began.
   * @param stop - The adapter's stop.
   * @example this.reportStopDuringRelease(stop) // the run's onPause hears it with no declared stop index
   */
  private reportStopDuringRelease(stop: NativeStop): void {
    codebookStopLedger.recordStop(stop.sessionId, false)
    this.livePauses.set(stop.token, { stop, trace: { stackFrames: [] } })
    this.handlers?.onPause({
      token: stop.token,
      sessionId: stop.sessionId,
      threadId: stop.threadId,
      reason: stop.reason,
      declaredStopIndex: undefined,
      location: undefined,
    })
  }

  /** The adapter answered a resume request: an accepted one lets its thread, or every thread, run on; a rejected one leaves the pause as it was. */
  private onResumeAnswered(
    sessionId: DebugSessionId,
    response: DebugProtocol.Response,
  ): void {
    const ranOn = this.pendingResumes.takeAnswered(sessionId, response)
    if (ranOn)
      this.resumeThreads(sessionId, ranOn.threadId, ranOn.newestStopToken)
  }

  /**
   * Handles the adapter's answer to the editor's `pause` request: an accepted pause waits for the stop it causes, unless a stop already arrived for it ({@link claimUnansweredLearnerPause}) or its thread stands ({@link settlePauseOfStandingThread}), which settles it; a refused one (the thread was already paused) caused no stop, so only that request ends and the window it closed may open again.
   * Called by {@link onAdapterMessage} for every response.
   * @param sessionId - The session the response came from.
   * @param response - The adapter's response.
   * @example this.onLearnerPauseAnswered('s1', { type: 'response', seq: 9, request_seq: 7, command: 'pause', success: false }) // ends request 7 of 's1' and reopens its window when nothing else of the learner is outstanding
   */
  private onLearnerPauseAnswered(
    sessionId: DebugSessionId,
    response: DebugProtocol.Response,
  ): void {
    const key = `${sessionId}:${response.request_seq}`
    const pauseRequest = this.learnerPauseRequests.get(key)
    if (!pauseRequest) return
    // An accepted request that no stop has met yet waits for its stop; every other answer ends the request.
    if (
      response.success &&
      pauseRequest.settledByStopToken === undefined &&
      !this.settlePauseOfStandingThread(pauseRequest)
    ) {
      pauseRequest.accepted = true
      return
    }
    this.learnerPauseRequests.delete(key)
    this.reopenRequestWindow(sessionId)
  }

  /**
   * Lets the stop a thread stands at meet a Pause of that thread: the learner holds that stop until its thread runs on.
   * Why it exists: the learner can press Pause a moment after a stop arrived. js-debug accepts it and sends no stop for it, on Node and on Bun, because the thread stands already; a request that went on waiting kept every later request of the run from being sent.
   * Called by {@link onLearnerPauseAnswered} for an accepted Pause. The adapter answers in order, so a thread that a Continue before the Pause let go does not stand any more.
   * @param pauseRequest - The accepted request.
   * @returns `false` while the thread runs: its stop is still to come.
   * @example this.settlePauseOfStandingThread({ sessionId: 's1', threadId: 1, accepted: false }) // => true while thread 1 of 's1' stands
   */
  private settlePauseOfStandingThread({
    sessionId,
    threadId,
  }: LearnerPauseRequest): boolean {
    const threads = this.pausedThreads.get(sessionId)
    const [anyToken] = threads?.values() ?? []
    const token = threadId === undefined ? anyToken : threads?.get(threadId)
    const standing = this.sessionStops.find((stop) => stop.token === token)
    if (!standing) return false
    this.learnerPauseStops.set(standing.token, standing)
    return true
  }

  /**
   * Ends the oldest accepted learner `pause` request that the stop that just arrived answers: the first stop of the request's own thread after its acceptance, or any stop the adapter reports as stopping every thread.
   * Called by {@link onStopped} for every stop. A request the adapter has not answered yet is not settled: fail closed, the window stays closed until an accepted request meets its stop. A stop of another thread settles nothing: that thread can stop and run on by itself while the Pause still waits for its own.
   * @param stop - The stop that arrived.
   * @param allThreadsStopped - Whether the adapter reported every thread stopped (`allThreadsStopped` of the `stopped` event).
   * @returns `true` when the stop is a learner's pause stop; `false` when no accepted Pause request it answers was waiting.
   * @example this.settleAcceptedLearnerPause({ sessionId: 's1', threadId: 1 }, false) // => true after an accepted Pause of thread 1, false for a stop of thread 2
   */
  private settleAcceptedLearnerPause(
    stop: Pick<NativeStop, 'sessionId'> & { threadId?: DebugThreadId },
    allThreadsStopped: boolean,
  ): boolean {
    for (const [key, pauseRequest] of this.learnerPauseRequests)
      if (
        pauseRequest.sessionId === stop.sessionId &&
        pauseRequest.accepted &&
        (allThreadsStopped ||
          pauseRequest.threadId === undefined ||
          pauseRequest.threadId === stop.threadId)
      ) {
        this.learnerPauseRequests.delete(key)
        return true
      }
    return false
  }

  /**
   * Takes a stop that arrives while a Pause request of the learner is unanswered as that request's stop, when the request names the stop's thread (or no thread).
   * Why it exists: the adapter may refuse the Pause because the thread already stopped, or accept it after the stop was reported; either way the stop is the learner's to continue and the request needs no second stop. The oldest matching request is the one settled. Called by {@link onStopped} for every stop.
   * @param stop - The stop that arrived.
   * @returns `true` when such a request of the stop's session was unanswered and now carries the stop; `false` otherwise.
   * @example this.claimUnansweredLearnerPause({ sessionId: 's1', threadId: 1, token: 4 }) // => true between the editor's Pause request for thread 1 and the adapter's answer
   */
  private claimUnansweredLearnerPause(
    stop: Pick<NativeStop, 'sessionId' | 'token'> & {
      threadId?: DebugThreadId
    },
  ): boolean {
    for (const pauseRequest of this.learnerPauseRequests.values())
      if (
        pauseRequest.sessionId === stop.sessionId &&
        !pauseRequest.accepted &&
        pauseRequest.settledByStopToken === undefined &&
        (pauseRequest.threadId === undefined ||
          stop.threadId === undefined ||
          pauseRequest.threadId === stop.threadId)
      ) {
        pauseRequest.settledByStopToken = stop.token
        return true
      }
    return false
  }

  /**
   * Tells whether the learner still holds something of the session: an unanswered or unsettled `pause` request, or a pause stop that has not run on.
   * Called by {@link reopenRequestWindow}.
   * @param sessionId - The session to ask about.
   * @returns `true` while any learner-pause record of the session remains.
   * @example this.learnerHoldsPause('s1') // => true while a Pause of 's1' awaits its answer or its stop
   */
  private learnerHoldsPause(sessionId: DebugSessionId): boolean {
    for (const pauseRequest of this.learnerPauseRequests.values())
      if (pauseRequest.sessionId === sessionId) return true
    for (const stop of this.learnerPauseStops.values())
      if (stop.sessionId === sessionId) return true
    return [...this.unknownThreadHolds.values()].includes(sessionId)
  }

  /**
   * Opens the request window of the bound session again after a learner's pause ended, only when the run still means it open and the learner holds no other pause of the session: a window the run closed stays closed, and so does one while another Pause is unanswered, unsettled or held.
   * Called by {@link onLearnerPauseAnswered} and {@link endLearnerPausesThatRanOn}.
   * @param sessionId - The session whose window a learner's pause closed.
   * @example this.reopenRequestWindow(this.bound.session.id) // the next declared hit of the same request is attributed again
   */
  private reopenRequestWindow(sessionId: DebugSessionId): void {
    if (
      this.requestWindowIntendedOpen &&
      sessionId === this.bound?.session.id &&
      !this.boundSessionEnded() &&
      !this.learnerHoldsPause(sessionId)
    )
      codebookStopLedger.openWindow([sessionId])
  }

  /**
   * Records that paused threads ran on (Codebook's resume, the learner's Continue or a step, the adapter's own continue) and tells the run of each of its stops among them, reported or still being read.
   * @param sessionId - The session whose threads ran on.
   * @param threadId - The one thread that ran on; `undefined` for every thread of the session.
   * @param newestStopToken - The newest stop the resume applies to: a reply to a Continue or step request resumes only the stops that existed when the request was sent, so a stop that arrived before the reply stays a pause; omitted, every stop of the threads ran on.
   * @example this.resumeThreads('session-1', 2, 5) // thread 2's stops up to token 5 ran on; its stop 6 is still paused
   */
  private resumeThreads(
    sessionId: DebugSessionId,
    threadId?: DebugThreadId,
    newestStopToken = Number.POSITIVE_INFINITY,
  ): void {
    // A stop of every thread (`allThreadsStopped`) ends only when every thread runs: a Continue of one thread proves nothing about the others.
    const ranOn = (stop: NativeStop): boolean =>
      stop.sessionId === sessionId &&
      (threadId === undefined ||
        (stop.threadId === threadId && !stop.allThreadsStopped)) &&
      stop.token <= newestStopToken
    this.releasePausedThreads(sessionId, threadId, newestStopToken)
    // A stop that ran on is no pause any more: the release, which hands the session's earlier stops to the run, must not report it (a Bun target runs before its release).
    // Only a Bun run drops them here: a node run's release still finds the entry pause the learner continued first.
    if (this.runtime === 'bun')
      for (let index = this.sessionStops.length - 1; index >= 0; index -= 1)
        if (ranOn(this.sessionStops[index]!)) this.sessionStops.splice(index, 1)
    for (const [token, stop] of this.unreportedStops)
      if (ranOn(stop)) this.dropUnreportedStop(token)
    for (const [token, { stop }] of this.livePauses)
      if (ranOn(stop)) {
        this.livePauses.delete(token)
        this.handlers?.onResume(token)
      }
    this.endLearnerPausesThatRanOn(ranOn)
    if (threadId === undefined)
      this.endUnknownThreadHolds(sessionId, newestStopToken)
    // A classification that waited for a stop that ran on has nothing left to wait for.
    this.wakeResumeAnswerWaiters()
  }

  /**
   * Marks the threads a resume let run on as running, except a thread that stopped again after the resume's newest stop.
   * Called by {@link resumeThreads} before it drops the stops themselves.
   * @param sessionId - The session whose threads ran on.
   * @param threadId - The one thread that ran on; `undefined` for every thread of the session.
   * @param newestStopToken - The newest stop the resume applies to.
   * @example this.releasePausedThreads('session-1', undefined, 5) // every thread of 'session-1' runs, but one whose newest stop is 6 stays paused
   */
  private releasePausedThreads(
    sessionId: DebugSessionId,
    threadId: DebugThreadId | undefined,
    newestStopToken: number,
  ): void {
    const threads = this.pausedThreads.get(sessionId)
    if (!threads) return
    for (const [paused, newestToken] of [...threads])
      // A thread with a later stop (it arrived before the answer) is paused again, whatever the answer says.
      if (
        (threadId === undefined || paused === threadId) &&
        newestToken <= newestStopToken
      )
        threads.delete(paused)
  }

  /**
   * Ends the learner's pauses among the stops that ran on: the request under way is Codebook's again, so its window opens.
   * Called by {@link resumeThreads} after every resume.
   * @param ranOn - Whether a stop's thread ran on.
   * @example this.endLearnerPausesThatRanOn((stop) => stop.sessionId === 's1') // reopens the window of 's1' when its learner pause was among them
   */
  private endLearnerPausesThatRanOn(
    ranOn: (stop: NativeStop) => boolean,
  ): void {
    for (const [token, stop] of this.learnerPauseStops)
      if (ranOn(stop)) {
        this.learnerPauseStops.delete(token)
        this.reopenRequestWindow(stop.sessionId)
      }
  }

  /**
   * Ends the holds of stops that named no thread once every thread of their session ran on; the request window opens again when nothing else of the learner is held.
   * Why the token bound exists: a reply to a Continue confirms only the stops that existed when its request was sent, so a hold that arrived after the request stays (a newer threadless stop cannot be ended by the old Continue's answer).
   * Called by {@link resumeThreads} after a resume of all threads.
   * @param sessionId - The session whose threads all ran on.
   * @param newestStopToken - The newest stop the resume applies to; holds of later stops stay. Omitted, every hold of the session ends.
   * @example this.endUnknownThreadHolds('s1', 5) // the hold of stop 4 ends, the hold of stop 6 stays; learnerPausePending() stays true while it does
   */
  private endUnknownThreadHolds(
    sessionId: DebugSessionId,
    newestStopToken = Number.POSITIVE_INFINITY,
  ): void {
    let ended = false
    for (const [token, heldSession] of this.unknownThreadHolds)
      if (heldSession === sessionId && token <= newestStopToken) {
        this.unknownThreadHolds.delete(token)
        ended = true
      }
    if (ended) this.reopenRequestWindow(sessionId)
  }

  /**
   * Tells whether a pause is the newest stop of its thread and the thread has not run on since: the only pause a Codebook resume may name.
   * Why it exists: a thread's id alone cannot say which pause the caller means, and a resume sent for an older pause acts on the stop that replaced it (the learner's Continue of pause A and exception B that arrived before its answer).
   * @param pause - The pause the caller read (the entry stop of a node launch is one too).
   * @returns `true` when the pause's token is the newest stop of its still-paused thread.
   * @example this.isNewestPausedStop(pause) // => false after the same thread stopped again as a later stop
   */
  private isNewestPausedStop(
    pause: Pick<NativeStop, 'sessionId' | 'threadId' | 'token'>,
  ): boolean {
    return (
      this.pausedThreads.get(pause.sessionId)?.get(pause.threadId) ===
      pause.token
    )
  }

  hasUnreportedPause(): boolean {
    return this.unreportedStops.size > 0
  }

  /**
   * Settles when every stop that has arrived so far was classified and reported to the run; the queue never rejects (a failed read is journaled and the stop reported as no declared stop).
   * Called by the run through {@link NodeServerDebugger.arrivedStopsReported}.
   * @returns The classification queue as it stands now.
   * @example await debug.arrivedStopsReported() // every stop that arrived before this call is known to the run
   */
  arrivedStopsReported(): Promise<void> {
    return this.classification
  }

  private onSessionTerminated(session: vscode.DebugSession): void {
    this.pausedThreads.delete(session.id)
    this.singleThreadSessions.delete(session.id)
    this.adapterTerminatedSessions.delete(session.id)
    // An ended session holds no target, so none of its stops can be paused any more.
    for (const [token, stop] of this.unreportedStops)
      if (stop.sessionId === session.id) this.dropUnreportedStop(token)
    this.wakeResumeAnswerWaiters()
    codebookStopLedger.forget(session.id)
    this.pendingResumes.forgetSession(session.id)
    // An ended session holds no learner pause: its requests and held stops are dropped.
    for (const [key, pauseRequest] of this.learnerPauseRequests)
      if (pauseRequest.sessionId === session.id)
        this.learnerPauseRequests.delete(key)
    for (const [token, stop] of this.learnerPauseStops)
      if (stop.sessionId === session.id) this.learnerPauseStops.delete(token)
    for (const [token, heldSession] of this.unknownThreadHolds)
      if (heldSession === session.id) this.unknownThreadHolds.delete(token)
    if (!this.active.delete(session.id)) return
    this.input.record('node-server.session-terminated', {
      sessionId: session.id,
    })
    if (!this.releaseBegun && session.id === this.bound?.session.id)
      this.handlers?.onEnd('the debug session was terminated')
  }

  // ---------------------------------------------------------------- attach

  /** Builds the `skipFiles` list for `attach`, adding `bunScriptBootstrap.mjs` only for Bun script mode so `node-server` attach options stay unchanged. */
  private attachSkipFiles(): string[] {
    return this.bunScriptMode
      ? [...SKIPPED_FILES, BUN_SCRIPT_BOOTSTRAP]
      : SKIPPED_FILES
  }

  /** Builds Bun `sourceMapPathOverrides` for `attach`, adding the workspace override only for Bun script mode so `node-server` attach options stay unchanged. */
  private attachSourceMapPathOverrides(
    packageRoot: string,
    workspace: string,
  ): Record<string, string> | undefined {
    if (this.runtime !== 'bun') return undefined
    if (!this.bunScriptMode) return { '/*': `${packageRoot}/*` }
    return {
      '/*': `${packageRoot}/*`,
      [`${workspace}/*`]: `${workspace}/./*`,
    }
  }

  async attach(input: {
    endpoint: string
    packageRoot: string
    pid: number
    processGroup: number
    signal: AbortSignal
    runtime?: ServerRuntime
    bunScriptMode?: boolean
  }): Promise<void> {
    const { workspace, runId } = this.input
    if (this.releaseBegun)
      throw new Error(
        'The debugger release already began, so attach was aborted.',
      )
    input.signal.throwIfAborted()
    this.runtime = input.runtime ?? 'node'
    this.bunScriptMode = this.runtime === 'bun' && input.bunScriptMode === true
    const sourceMapPathOverrides = this.attachSourceMapPathOverrides(
      input.packageRoot,
      workspace,
    )
    const stampsTaken = this.rememberWriteStamps()
    let started = false
    this.attachInFlight = true
    try {
      started = await vscode.debug.startDebugging(
        vscode.workspace.getWorkspaceFolder(vscode.Uri.file(workspace)),
        {
          name: this.name,
          type: 'pwa-node',
          request: 'attach',
          websocketAddress: input.endpoint,
          cwd: workspace,
          restart: false,
          autoAttachChildProcesses: false,
          continueOnAttach: false,
          sourceMaps: true,
          // Codebook's preload and bootstrap frames sit between the learner's frames as Node's internals do: skipped alike.
          skipFiles: this.attachSkipFiles(),
          // Bun's inline source maps name each file from the folder Bun started in (`/src/index.ts`), which is the package root's real path.
          ...(sourceMapPathOverrides ? { sourceMapPathOverrides } : {}),
          internalConsoleOptions: 'neverOpen',
          timeout: NODE_TEST_ATTACH_TIMEOUT_MS,
        },
        // The editor would save the learner's modified documents as the session starts; a learner's document is saved by the learner alone.
        { suppressSaveBeforeStart: true },
      )
    } finally {
      this.attachInFlight = false
    }
    if (this.releaseBegun || input.signal.aborted) {
      await this.cleanupAbortedAttach(input.signal)
      throw new Error(
        'The debugger release already began, so attach was aborted.',
      )
    }
    if (!started)
      throw new Error('The native Node debugger refused the owned attach.')
    const attachSignal = AbortSignal.any([this.abort.signal, input.signal])
    this.bound = await waitUntil(
      () =>
        this.bindFirstOwnedSession({ ...input, signal: attachSignal }, runId),
      'owned native Node server debugger',
      NODE_TEST_ATTACH_TIMEOUT_MS,
      attachSignal,
    )
    if (this.releaseBegun) {
      this.bound.cdp.close()
      throw new Error(
        'The debugger release already began, so attach was aborted.',
      )
    }
    if (this.bound.identity.pid !== input.pid)
      throw new Error(
        'The debugger attached to another process than the launched server.',
      )
    // The run lets the program go on after the attach: its files must be stamped by then.
    await stampsTaken
  }

  /** Remembers the write stamp of every declared stop's file for {@link savedAgainNotes}; started by {@link attach} and awaited before it ends. */
  private async rememberWriteStamps(): Promise<void> {
    for (const { file } of this.input.stops) {
      const stamp = await fileWriteStampOf(file)
      if (stamp !== undefined) this.writeStampsAtAttach.set(file, stamp)
    }
  }

  /** Stops any sessions created while `startDebugging` was in flight and disposes deferred trackers if `release()` already ran. */
  private async cleanupAbortedAttach(signal: AbortSignal): Promise<void> {
    await this.stopActiveSessions(true)
    if (this.releaseBegun) this.disposeTrackers()
    signal.throwIfAborted()
  }

  /** Binds the first session of this run whose inspector belongs to the launched server; closes CDP immediately if aborted during bind. */
  private async bindFirstOwnedSession(
    input: { packageRoot: string; processGroup: number; signal: AbortSignal },
    runId: RunId,
  ) {
    for (const session of this.active.values()) {
      // A session without a parent is taken as js-debug's target-less attach root and never asked (its requestCDPProxy never answers).
      if (!isDebugTargetSession(session)) continue
      try {
        const bound = await bindOwnedNodeTestDebugSession(
          session,
          runId,
          input.packageRoot,
          input.processGroup,
          input.signal,
          (sessionId) => this.assertActive(sessionId),
          this.name,
        )
        if (this.releaseBegun || input.signal.aborted) {
          bound.cdp.close()
          input.signal.throwIfAborted()
          throw new Error(
            'The debugger release already began, so bind was aborted.',
          )
        }
        return bound
      } catch (error) {
        if (input.signal.aborted || this.releaseBegun) throw error
      }
    }
    return undefined
  }

  // ---------------------------------------------------------------- arming and the entry pause

  async armStops(
    stops: NodeServerStopTarget[],
    signal: AbortSignal,
  ): Promise<NodeServerArmedStop[]> {
    signal.throwIfAborted()
    if (this.releaseBegun)
      throw new Error(
        'The debugger release already began, so declared stops were not armed.',
      )
    const session = this.boundSession()
    // Every stop is requested before any acknowledgement is awaited.
    this.armed = stops.map((target) => {
      const lineRule = citedStatementLineRule(this.input.citedSources, target)
      const breakpoint = new OwnedRepositoryBreakpoint(
        target.file,
        target.line,
        target.column,
        lineRule.accepts,
      )
      return { target, breakpoint, lineRule }
    })
    const armedStops: NodeServerArmedStop[] = []
    for (const { target, breakpoint } of this.armed) {
      // A Bun arming that passed its deadline answers every stop it did not reach as unbound, so the run names the first one.
      if (this.runtime === 'bun' && isArmingDeadline(signal.reason))
        armedStops.push({
          declaredStopIndex: target.declaredStopIndex,
          ...this.boundLineAnswer(target, breakpoint.boundPlace(session)),
        })
      else
        armedStops.push(
          await this.armOneStop(target, breakpoint, session, signal),
        )
    }
    return armedStops
  }

  /**
   * Waits for one armed stop's acknowledgement and reads the line it is bound to.
   * Called by {@link armStops} for each stop in order.
   * @param target - The declared stop.
   * @param breakpoint - Its owned breakpoint.
   * @param session - The bound session.
   * @param signal - The arming's cancellation and deadline.
   * @returns The stop's arming answer; a Bun stop the deadline caught before its acknowledgement is answered unbound.
   * @throws The refusal of a stop bound elsewhere, or the abort reason when the run itself ended the arming.
   * @example await this.armOneStop(target, breakpoint, session, signal) // => { declaredStopIndex: 0, breakpointId: 4, boundLine: 14 }
   */
  private async armOneStop(
    target: NodeServerStopTarget,
    breakpoint: OwnedRepositoryBreakpoint,
    session: vscode.DebugSession,
    signal: AbortSignal,
  ): Promise<NodeServerArmedStop> {
    let receipt
    try {
      receipt = await this.registeredAsDeclared(
        breakpoint,
        target,
        session,
        signal,
      )
    } catch (error) {
      // A Bun stop the deadline caught before its acknowledgement is unbound; the run names it.
      if (this.runtime !== 'bun' || !isArmingDeadline(error)) throw error
      return { declaredStopIndex: target.declaredStopIndex }
    }
    // A pending reply names no place yet, so the adapter is asked once more while the server is still paused.
    if (receipt.status === 'pending') {
      try {
        // A Bun arming runs under one shared deadline (the signal's), so the lookup has no shorter bound of its own.
        await breakpoint.assertBoundAsDeclared(
          session,
          signal,
          this.runtime === 'bun' ? NODE_TEST_ATTACH_TIMEOUT_MS : undefined,
        )
      } catch (error) {
        // The shared deadline caught the lookup: the stop is unbound like every stop the deadline reaches; any other end belongs to the run.
        if (
          this.runtime !== 'bun' ||
          !(isArmingDeadline(error) || isArmingDeadline(signal.reason))
        )
          throw error
        return { declaredStopIndex: target.declaredStopIndex }
      }
    }
    return {
      declaredStopIndex: target.declaredStopIndex,
      breakpointId: receipt.breakpointId,
      ...this.boundLineAnswer(
        target,
        await this.boundPlaceOf(breakpoint, session, signal),
      ),
    }
  }

  /** What an armed stop's answer says of its place: the line, and that it is another one than declared. @example this.boundLineAnswer(target, { line: 178, column: 14 }) // => { boundLine: 178, movedTo: { line: 178, column: 14 } } for a stop declared on 177 */
  private boundLineAnswer(
    target: NodeServerStopTarget,
    place: { line: OneBasedLine; column?: OneBasedColumn } | undefined,
  ): Pick<NodeServerArmedStop, 'boundLine' | 'movedTo'> {
    return {
      boundLine: place?.line,
      ...(place && place.line !== target.line ? { movedTo: place } : {}),
    }
  }

  /**
   * Tells the run where its armed stops stand once the adapter's news changed that.
   * Why it exists: a stop of a module that loads late is bound only then, maybe on another line; the run says so before any hit.
   * Called for each answer and each breakpoint event of the adapter.
   * @param session - The session the news came from; only the bound one holds the run's stops.
   */
  private tellPlaces(session: vscode.DebugSession): void {
    if (session.id !== this.bound?.session.id || this.armed.length === 0) return
    const places = this.armed.map((armed) => this.placeNow(armed, session))
    const told = JSON.stringify(places)
    if (told === this.toldPlaces) return
    this.toldPlaces = told
    this.handlers?.onStopsPlaced?.(places)
  }

  /** Where one armed stop stands now, also when the debugger put it elsewhere. Called by {@link tellPlaces}. @example this.placeNow(armed, session) // => { declaredStopIndex: 0, boundLine: 185, heldBecause: 'its declared line 177 holds no code …' } */
  private placeNow(
    { target, breakpoint, lineRule }: ArmedStop,
    session: vscode.DebugSession,
  ): NodeServerArmedStop {
    const { declaredStopIndex } = target
    const refused = breakpoint.refusedPlace(session)
    return refused
      ? {
          declaredStopIndex,
          boundLine: refused.line,
          heldBecause: misplacedStopReason(
            target,
            refused,
            lineRule.moveTo(refused) !== 'unreadable',
          ),
        }
      : {
          declaredStopIndex,
          ...this.boundLineAnswer(target, breakpoint.boundPlace(session)),
        }
  }

  /**
   * Reads the place a freshly armed stop is bound to. A Bun run arms once the server listens, so a registration still pending is waited for until it verifies or the arming deadline passes; a node run arms before its files load and takes a pending stop as it is.
   * @param breakpoint - The armed stop's breakpoint.
   * @param session - The bound session.
   * @param signal - The arming's cancellation and deadline.
   * @returns The verified place (a reply without a column counts); `undefined` while the stop is unverified.
   * @throws The abort reason when the run itself ended the arming (an exit or a failure); the arming deadline is no throw, it leaves the stop unbound.
   * @example await this.boundPlaceOf(breakpoint, session, signal) // => { line: 14, column: 3 }
   */
  private async boundPlaceOf(
    breakpoint: OwnedRepositoryBreakpoint,
    session: vscode.DebugSession,
    signal: AbortSignal,
  ): Promise<{ line: OneBasedLine; column?: OneBasedColumn } | undefined> {
    const now = breakpoint.boundPlace(session)
    if (now !== undefined || this.runtime !== 'bun') return now
    try {
      return await waitUntil(
        () => breakpoint.boundPlace(session),
        'the arming of a declared stop',
        NODE_TEST_ATTACH_TIMEOUT_MS,
        signal,
      )
    } catch (error) {
      // The arming deadline (the wait's own budget or the signal's timeout) leaves the stop unbound; any other end belongs to the run.
      if (isArmingDeadline(error)) return undefined
      throw error
    }
  }

  /**
   * Re-reads where every armed stop stands now, so the run can refuse a stop the adapter withdrew after it verified it; called by the run right before it is marked prepared.
   * @returns One entry per armed stop; `boundLine` is absent for a stop that is no longer verified.
   * @example this.currentlyBoundStops() // => [{ declaredStopIndex: 0, boundLine: 14 }, { declaredStopIndex: 1 }]
   */
  currentlyBoundStops(): NodeServerArmedStop[] {
    const session = this.boundSession()
    return this.armed.map(({ target, breakpoint }) => ({
      declaredStopIndex: target.declaredStopIndex,
      ...this.boundLineAnswer(target, breakpoint.boundPlace(session)),
    }))
  }

  /** Waits for the adapter's acknowledgement of one stop; a stop it moved to another place is refused with the sentence of both positions. */
  private async registeredAsDeclared(
    breakpoint: OwnedRepositoryBreakpoint,
    target: NodeServerStopTarget,
    session: vscode.DebugSession,
    signal: AbortSignal,
  ) {
    try {
      return await breakpoint.registered(session, signal)
    } catch (error) {
      // The adapter's reply or later news put the stop elsewhere: the sentence names both places.
      const place =
        error instanceof OwnedBreakpointMovedError
          ? error.place
          : breakpoint.refusedPlace(session)
      if (!place) throw error
      throw new StopBoundElsewhereError(
        boundElsewhereRefusalText(
          { line: target.line, column: target.column },
          place,
        ),
      )
    }
  }

  /** The bound session; arming before the attach is a mistake of the run. */
  private boundSession(): vscode.DebugSession {
    if (!this.bound) throw new Error('The debugger is not attached yet.')
    return this.bound.session
  }

  async releaseEntry(
    signal: AbortSignal,
    options: { entryPause: boolean } = { entryPause: true },
  ): Promise<void> {
    const session = this.boundSession()
    // A Bun launch has no paused entry to continue: every stop from here on goes to the run.
    if (!options.entryPause) {
      this.entryToken = undefined
      this.entryReleased = true
      for (const stop of this.sessionStops) this.enqueueClassification(stop)
      return
    }
    const first = await waitUntil(
      () => this.sessionStops.find((stop) => stop.sessionId === session.id),
      'the entry pause of the server',
      NODE_TEST_ATTACH_TIMEOUT_MS,
      signal,
    )
    // Only a first stop that names no hit ids is the `--inspect-brk` entry break; one naming any id (owned, the learner's or both) is a breakpoint hit, reported as a pause and never continued here.
    // A first stop that settled a learner Pause is the learner's pause, kept paused for them even when it is the entry break.
    const isEntry = isEntryStop(first)
    this.entryToken = isEntry ? first.token : undefined
    this.entryReleased = true
    // A node run keeps every stop it saw during the arming, so only a stop that is still its thread's newest pause is handed to the run: one the learner already continued is no pause any more.
    for (const stop of this.sessionStops)
      if (stop.token !== this.entryToken && this.isNewestPausedStop(stop))
        this.enqueueClassification(stop)
    // The entry pause is continued exactly once, and only while it is still its thread's newest pause: a learner who continued it first, with the thread stopped again since, leaves nothing Codebook may resume.
    if (!isEntry || !this.isNewestPausedStop(first)) return
    // A Stop can come between the wait and this line: nothing is sent then, since the process is about to be ended.
    signal.throwIfAborted()
    await awaitResponse(
      session.customRequest('continue', { threadId: first.threadId }),
      'the entry continuation',
      signal,
    )
  }

  /** Evaluates one expression quietly over the bound CDP proxy, returning its primitive value or `undefined` when it threw. */
  private async evaluateQuietlyOnBoundCdp(
    cdp: BunScriptGateCdp,
    expression: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    const answer = await untilAborted(
      cdp.requestQuietly('Runtime.evaluate', {
        expression,
        returnByValue: true,
      }),
      signal,
    )
    return answer && !answer.exceptionDetails ? answer.result.value : undefined
  }

  /** Waits for `bunScriptBootstrap.mjs` to install its hold global and confirms `process.cwd()` still matches the verified `packageRoot`. */
  private async waitForBunScriptHoldAndFolder(
    bound: NonNullable<VscodeNodeServerDebugger['bound']>,
    holdToken: string,
    signal: AbortSignal,
  ): Promise<string> {
    const reachedExpression = bunScriptHoldReachedExpression(holdToken)
    await waitUntil(
      async () => {
        this.assertActive(bound.session.id)
        return (await this.evaluateQuietlyOnBoundCdp(
          bound.cdp,
          reachedExpression,
          signal,
        )) === true
          ? true
          : undefined
      },
      'the Bun script pre-entry hold',
      NODE_TEST_ATTACH_TIMEOUT_MS,
      signal,
    )
    const folder = await this.evaluateQuietlyOnBoundCdp(
      bound.cdp,
      BUN_SCRIPT_WORKING_FOLDER_EXPRESSION,
      signal,
    )
    if (typeof folder !== 'string')
      throw new Error(
        'The Bun script process named no working folder at its pre-entry hold, so Codebook did not run the script.',
      )
    const canonicalFolder = await realpath(folder).catch(() => resolve(folder))
    if (canonicalFolder !== bound.identity.workspace)
      throw new Error(
        'The Bun script process changed its working folder before release, so Codebook did not run the script.',
      )
    return folder
  }

  /** Waits for the exact first DAP `stopped` event captured after releasing the pre-entry hold, or for the bound session to terminate (never treating `releaseBegun` as natural exit). */
  private awaitFirstGateStopOrEnd(
    capture: { sessionId: DebugSessionId; firstStop?: NativeStop },
    signal: AbortSignal,
  ): Promise<{ kind: 'stopped'; stop: NativeStop } | { kind: 'ended' }> {
    return waitUntil(
      () => {
        if (capture.firstStop)
          return { kind: 'stopped' as const, stop: capture.firstStop }
        if (this.releaseBegun) return undefined
        if (this.boundSessionEnded()) return { kind: 'ended' as const }
        return undefined
      },
      'the entry gate of the Bun script',
      NODE_TEST_ATTACH_TIMEOUT_MS,
      signal,
    )
  }

  /** Reads the paused stack during Bun script gate preparation under both the debugger abort and preparation signal. */
  private async readStackForGate(
    session: vscode.DebugSession,
    stop: NativeStop,
    signal: AbortSignal,
  ): Promise<StackBody> {
    const combinedSignal = AbortSignal.any([this.abort.signal, signal])
    try {
      return (await awaitResponse(
        session.customRequest('stackTrace', {
          threadId: stop.threadId,
          startFrame: 0,
          levels: NODE_REPLAY_DEBUG_MAX_FRAMES,
        }),
        'the Bun script entry gate stack',
        combinedSignal,
      )) as StackBody
    } catch (error) {
      if (combinedSignal.aborted) throw error
      this.input.record('node-server.debugger-error', {
        message: error instanceof Error ? error.message : String(error),
      })
      return { stackFrames: [] }
    }
  }

  /** Tells whether a DAP stop and its post-release CDP pause evidence come exclusively from Codebook's temporary gate breakpoints with no CDP resume or learner Pause pending. */
  private hasExclusiveGateEvidence(
    sessionId: DebugSessionId,
    stop: NativeStop,
    cdpPauses: readonly { hitBreakpoints?: string[] }[],
    cdpResumed: boolean,
    installedGateIds: ReadonlySet<string>,
  ): boolean {
    if (
      cdpResumed ||
      stop.reason !== 'breakpoint' ||
      Boolean(stop.hitBreakpointIds?.length) ||
      Boolean(stop.learnerRequested) ||
      this.learnerHoldsPause(sessionId)
    )
      return false
    return (
      cdpPauses.length === 1 &&
      isPositiveBunScriptGateHit(cdpPauses[0]?.hitBreakpoints, installedGateIds)
    )
  }

  /** Positively verifies that the gate pause came exclusively from Codebook's temporary CDP `0:0` breakpoints with a readable top frame and no learner pause or breakpoint at that place. */
  private isVerifiedBunScriptGatePause(
    sessionId: DebugSessionId,
    stop: NativeStop,
    trace: StackBody,
    cdpPauses: readonly { hitBreakpoints?: string[] }[],
    cdpResumed: boolean,
    installedGateIds: ReadonlySet<string>,
  ): boolean {
    if (
      !this.hasExclusiveGateEvidence(
        sessionId,
        stop,
        cdpPauses,
        cdpResumed,
        installedGateIds,
      )
    )
      return false
    const topFrame = trace.stackFrames[0]
    if (!topFrame?.source?.path) return false
    return !this.learnerHeldBreakpointAt(
      stop,
      topFrame.source.path,
      topFrame.line,
    )
  }

  /** Releases the pre-entry hold atomically after validating `process.cwd()`; returns `'ended'` if the target disconnected/ended cleanly after dispatch, and invokes `onHoldReleaseNotExecuted` on explicit non-release. */
  private async dispatchBunScriptHoldRelease(
    bound: NonNullable<VscodeNodeServerDebugger['bound']>,
    holdToken: string,
    confirmedFolder: string,
    signal: AbortSignal,
    onHoldReleaseDispatched: () => void,
    onHoldReleaseNotExecuted?: () => void,
  ): Promise<'released' | 'ended'> {
    signal.throwIfAborted()
    this.assertActive(bound.session.id)
    this.assertSourcesUnchanged()
    onHoldReleaseDispatched()
    let releaseResult: unknown
    try {
      releaseResult = await this.evaluateQuietlyOnBoundCdp(
        bound.cdp,
        bunScriptHoldReleaseExpression(holdToken, confirmedFolder),
        signal,
      )
    } catch (error) {
      if (
        !signal.aborted &&
        !this.releaseBegun &&
        (this.boundSessionEnded() || bound.cdp.closed === true)
      )
        return 'ended'
      throw error
    }
    if (typeof releaseResult === 'string') {
      onHoldReleaseNotExecuted?.()
      throw new Error(
        'The Bun script process changed its working folder before release, so Codebook did not run the script.',
      )
    }
    if (releaseResult !== true) {
      onHoldReleaseNotExecuted?.()
      throw new Error(
        'The Bun script bootstrap held no active pre-entry hold for this run, so Codebook did not run the script.',
      )
    }
    return 'released'
  }

  /** Waits briefly for an in-flight CDP `Debugger.paused` event when DAP `stopped` arrived first, then removes every temporary gate breakpoint, checks the pause is still current, and reads its stack. */
  private async inspectBunScriptGatePause(
    bound: NonNullable<VscodeNodeServerDebugger['bound']>,
    stop: NativeStop,
    cdpState: {
      pauses: readonly { hitBreakpoints?: string[] }[]
      resumed: boolean
    },
    installedGateIds: readonly string[],
    signal: AbortSignal,
  ): Promise<PendingBunScriptGate> {
    if (cdpState.pauses.length === 0)
      await this.waitForInFlightCdpPause(cdpState.pauses, stop, signal)
    await removeBunScriptGateBreakpoints(bound.cdp, installedGateIds, signal)
    bound.cdp.close()
    this.assertGatePauseCurrent(bound.session.id, stop, signal)
    const trace = await this.readStackForGate(bound.session, stop, signal)
    this.assertGatePauseCurrent(bound.session.id, stop, signal)
    const gateOwned = this.isVerifiedBunScriptGatePause(
      bound.session.id,
      stop,
      trace,
      cdpState.pauses,
      cdpState.resumed,
      new Set(installedGateIds),
    )
    return { stop, trace, gateOwned }
  }

  /** Waits up to {@link BUN_SCRIPT_CDP_PAUSE_SETTLE_MS} for an in-flight CDP `Debugger.paused` event; swallows only its own settle timeout while propagating cancellation. */
  private async waitForInFlightCdpPause(
    cdpPauses: readonly { hitBreakpoints?: string[] }[],
    stop: NativeStop,
    signal: AbortSignal,
  ): Promise<void> {
    await waitUntil(
      () =>
        cdpPauses.length > 0 ||
        this.boundSessionEnded() ||
        !this.isGatePauseStillCurrent(stop)
          ? true
          : undefined,
      'the Bun script CDP gate pause',
      BUN_SCRIPT_CDP_PAUSE_SETTLE_MS,
      signal,
    ).catch((error: unknown) => {
      if (signal.aborted) throw error
    })
  }

  /** Tells whether a gate pause is still its thread's newest pause with no in-flight learner continue/step covering it. */
  private isGatePauseStillCurrent(stop: NativeStop): boolean {
    return (
      this.isNewestPausedStop(stop) &&
      this.pendingResumes.coveringRequestSeqs(stop.sessionId, stop).length === 0
    )
  }

  /** Verifies cancellation, session liveness (including DAP `terminated`), and that the captured gate pause is still current with no learner resume/step in flight. */
  private assertGatePauseCurrent(
    sessionId: DebugSessionId,
    stop: NativeStop,
    signal: AbortSignal,
  ): void {
    signal.throwIfAborted()
    this.assertActive(sessionId)
    if (this.boundSessionEnded())
      throw new Error(
        'The Bun script debug session already ended, so the entry pause is no longer current.',
      )
    if (!this.isGatePauseStillCurrent(stop))
      throw new Error(
        'The Bun script entry pause is no longer current, so preparation cannot continue.',
      )
  }

  async prepareBunScriptGate(input: {
    holdToken: string
    entryFile: string
    stopFiles: string[]
    signal: AbortSignal
    beforeHoldRelease?: (signal: AbortSignal) => Promise<void>
    onHoldReleaseDispatched: () => void
    onHoldReleaseNotExecuted?: () => void
    onGatePaused?: () => void
  }): Promise<BunScriptGateOutcome> {
    const bound = this.bound
    if (!bound) throw new Error('The debugger is not attached yet.')
    this.pendingBunScriptGate = undefined
    const gateSignal = AbortSignal.any([this.abort.signal, input.signal])
    // Close the bound CDP proxy immediately on abort so in-flight requests reject promptly instead of stalling Stop.
    const closeOnAbort = (): void => {
      bound.cdp.close()
    }
    if (gateSignal.aborted) {
      closeOnAbort()
      gateSignal.throwIfAborted()
    }
    gateSignal.addEventListener('abort', closeOnAbort, { once: true })
    const cdpState = {
      collecting: false,
      pauses: [] as Array<{ hitBreakpoints?: string[] }>,
      resumed: false,
    }
    bound.cdp.on('Debugger.paused', (params) => {
      if (cdpState.collecting)
        cdpState.pauses.push({ hitBreakpoints: params.hitBreakpoints })
    })
    bound.cdp.on('Debugger.resumed', () => {
      if (cdpState.collecting) cdpState.resumed = true
    })
    try {
      const confirmedFolder = await this.waitForBunScriptHoldAndFolder(
        bound,
        input.holdToken,
        gateSignal,
      )
      await untilAborted(
        bound.cdp.subscribe(['Debugger.paused', 'Debugger.resumed']),
        gateSignal,
      )
      const installedGateIds = await installBunScriptGateBreakpoints(
        bound.cdp,
        bunScriptGateUrls(input.entryFile, input.stopFiles),
        gateSignal,
      )
      await input.beforeHoldRelease?.(gateSignal)
      gateSignal.throwIfAborted()
      const capture: { sessionId: DebugSessionId; firstStop?: NativeStop } = {
        sessionId: bound.session.id,
      }
      this.bunScriptGateCapture = capture
      cdpState.collecting = true
      const releaseStatus = await this.dispatchBunScriptHoldRelease(
        bound,
        input.holdToken,
        confirmedFolder,
        gateSignal,
        input.onHoldReleaseDispatched,
        input.onHoldReleaseNotExecuted,
      )
      if (releaseStatus === 'ended') {
        if (capture.firstStop) {
          // A gate stop was already captured before the session/CDP ended: exit natural-exit mode and fail preparation rather than dropping the pause.
          input.onGatePaused?.()
          throw new Error(
            'The debug session or CDP connection ended just as the Bun script entry gate paused.',
          )
        }
        return { outcome: 'ended' }
      }
      const awaited = await this.awaitFirstGateStopOrEnd(capture, gateSignal)
      if (awaited.kind === 'ended') return { outcome: 'ended' }
      // Notify immediately on gate capture (before stack/remove awaits) so the owner suspends runningTime and exits natural-exit mode.
      input.onGatePaused?.()
      this.pendingBunScriptGate = await this.inspectBunScriptGatePause(
        bound,
        awaited.stop,
        cdpState,
        installedGateIds,
        gateSignal,
      )
      return { outcome: 'paused' }
    } finally {
      cdpState.collecting = false
      this.bunScriptGateCapture = undefined
      gateSignal.removeEventListener('abort', closeOnAbort)
      bound.cdp.close()
    }
  }

  /** Continues a proven Bun script entry-gate pause with the same stale-stop, session-ended, pending-learner-resume, and other-thread protections as {@link resume}. */
  private async continueGateStop(
    session: vscode.DebugSession,
    stop: NativeStop,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.boundSessionEnded() || !this.isGatePauseStillCurrent(stop))
      throw new Error(
        'The Bun script entry pause is no longer current, so Codebook did not continue it.',
      )
    const isAnotherThreadPaused = this.isAnotherThreadPaused(stop, {
      countsOwnStops: false,
    })
    if (isAnotherThreadPaused && !this.singleThreadSessions.has(session.id)) {
      this.enqueueClassification(stop)
      return
    }
    await awaitResponse(
      session.customRequest('continue', {
        threadId: stop.threadId,
        ...(isAnotherThreadPaused ? { singleThread: true } : {}),
      }),
      'the entry gate continuation',
      AbortSignal.any([this.abort.signal, signal]),
    )
  }

  /** Hands any other still-paused stops collected during Bun script preparation to ordinary classification. */
  private enqueueOtherPausedStops(excludeToken: number): void {
    for (const candidate of this.sessionStops)
      if (
        candidate.token !== excludeToken &&
        this.isNewestPausedStop(candidate)
      )
        this.enqueueClassification(candidate)
  }

  /** Promotes, holds, or continues a positively owned Bun script entry-gate pause against the freshly verified declared stops. */
  private async settleOwnedBunScriptGate(
    session: vscode.DebugSession,
    stop: NativeStop,
    trace: StackBody,
    signal: AbortSignal,
  ): Promise<void> {
    const topFrame = trace.stackFrames[0]
    const promotion = topFrame
      ? matchPromotedGateDeclaredStop(topFrame, this.ownedPlacesNow(session))
      : { kind: 'none' as const }
    if (promotion.kind === 'unique') {
      this.enqueuePromotedGateStop(stop, trace, promotion.declaredStopIndex)
      return
    }
    if (promotion.kind === 'ambiguous') {
      this.enqueueClassification(stop)
      return
    }
    this.entryToken = stop.token
    await this.continueGateStop(session, stop, signal)
  }

  async releaseBunScriptGate(
    signal: AbortSignal,
    options?: { onBeforeRelease?: () => void },
  ): Promise<void> {
    const pending = this.pendingBunScriptGate
    this.pendingBunScriptGate = undefined
    if (!pending)
      throw new Error(
        'The Bun script debugger has no prepared entry gate to release.',
      )
    const gateSignal = AbortSignal.any([this.abort.signal, signal])
    const session = this.boundSession()
    this.assertGatePauseCurrent(session.id, pending.stop, gateSignal)
    this.assertSourcesUnchanged()
    // Run final binding recheck and open the run window only after gate liveness and source checks pass.
    options?.onBeforeRelease?.()
    this.entryReleased = true
    this.enqueueOtherPausedStops(pending.stop.token)
    if (!pending.gateOwned || this.learnerHoldsPause(session.id)) {
      this.enqueueClassification(pending.stop)
      return
    }
    await this.settleOwnedBunScriptGate(
      session,
      pending.stop,
      pending.trace,
      gateSignal,
    )
  }

  /**
   * Explicitly promotes a positively identified Bun script entry-gate pause to its single matching freshly verified declared stop through `onArrival`, `codebookStopLedger`, `livePauses`, and `onPause`, leaving ordinary arrival-time classification unchanged.
   */
  private enqueuePromotedGateStop(
    stop: NativeStop,
    trace: StackBody,
    declaredStopIndex: StopIndex,
  ): void {
    const session = this.active.get(stop.sessionId)
    if (!session || session.id !== this.bound?.session.id) return
    this.unreportedStops.set(stop.token, stop)
    this.handlers?.onArrival?.(stop.token)
    this.classification = this.classification
      .then(() =>
        this.reportPromotedGateStop(session, stop, trace, declaredStopIndex),
      )
      .catch((error: unknown) => {
        this.input.record('node-server.debugger-error', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
  }

  /** Publishes one promoted Bun script entry-gate stop once its turn in the classification queue arrives, dropping it if the thread already ran on. */
  private reportPromotedGateStop(
    session: vscode.DebugSession,
    stop: NativeStop,
    trace: StackBody,
    declaredStopIndex: StopIndex,
  ): void {
    if (!this.unreportedStops.has(stop.token)) return
    const frame = trace.stackFrames[0]
    const reportedIndex = this.releaseBegun ? undefined : declaredStopIndex
    // A promoted gate pause arrived before the script's run window opened, so ownership checks the open window at promotion time rather than stale arrival-time window state.
    const isCodebooksHit =
      reportedIndex !== undefined && codebookStopLedger.isWindowOpen(session.id)
    codebookStopLedger.recordStop(session.id, isCodebooksHit)
    this.livePauses.set(stop.token, {
      stop,
      trace: this.releaseBegun ? { stackFrames: [] } : trace,
      isCodebooksHit,
    })
    this.unreportedStops.delete(stop.token)
    this.handlers?.onPause({
      token: stop.token,
      sessionId: stop.sessionId,
      threadId: stop.threadId,
      reason: stop.reason,
      declaredStopIndex: reportedIndex,
      location: this.releaseBegun ? undefined : this.locationOf(frame),
    })
  }

  // ---------------------------------------------------------------- classification of pauses

  /** Reads one stop's stack and reports it to the run, in arrival order; a stop of the bound session counts as unreported until then. */
  private enqueueClassification(stop: NativeStop): void {
    if (stop.sessionId === this.bound?.session.id) {
      this.unreportedStops.set(stop.token, stop)
      // The server stands paused while the stop is read: the run's running-time limits stop counting until it hears the stop reported or ended.
      this.handlers?.onArrival?.(stop.token)
    }
    this.classification = this.classification
      .then(() => this.classifyAndReport(stop))
      .catch((error: unknown) => {
        this.input.record('node-server.debugger-error', {
          message: error instanceof Error ? error.message : String(error),
        })
      })
  }

  /**
   * Reads the paused stack of a stop. A stack that cannot be read leaves an empty one: the pause is then reported as a pause that is no declared stop, so the run holds it and never lets a stop resume code it could not classify.
   * @param session - The bound session.
   * @param stop - The adapter's stop.
   * @returns The stack, or an empty one when the adapter failed to answer.
   */
  private async readStack(
    session: vscode.DebugSession,
    stop: NativeStop,
  ): Promise<StackBody> {
    try {
      return (await awaitResponse(
        session.customRequest('stackTrace', {
          threadId: stop.threadId,
          startFrame: 0,
          levels: NODE_REPLAY_DEBUG_MAX_FRAMES,
        }),
        'the paused stack',
        this.abort.signal,
      )) as StackBody
    } catch (error) {
      this.input.record('node-server.debugger-error', {
        message: error instanceof Error ? error.message : String(error),
      })
      return { stackFrames: [] }
    }
  }

  private async classifyAndReport(stop: NativeStop): Promise<void> {
    const session = this.active.get(stop.sessionId)
    // Only the bound session's pauses are the run's; a child session's stop is not reported. A stop queued before the release began is reported too, so the run can end the group before the detach resumes it.
    if (!session || session.id !== this.bound?.session.id) return
    // Once the release began the stack is not read (its requests are aborted): the pause is reported as no declared stop.
    const trace = this.releaseBegun
      ? { stackFrames: [] }
      : await this.readStack(session, stop)
    // A stop whose thread ran on while its stack was read is no pause any more, even if the thread stopped again since: the stack read may describe the newer stop.
    if (!this.unreportedStops.has(stop.token)) return
    const frame = trace.stackFrames[0]
    // Without a readable top frame the hit cannot be verified, so it is no declared stop.
    const hit = frame ? this.ownedHitOf(stop, frame) : undefined
    const declaredStopIndex = hit?.declaredStopIndex
    // A declared hit judged by a learner Continue that is still unanswered is not acted on before the answer confirms it.
    if (declaredStopIndex !== undefined) {
      await this.untilWindowVerdictIsFinal(stop)
      if (!this.unreportedStops.has(stop.token)) return
    }
    const { requestContext, answerAtStop } =
      declaredStopIndex !== undefined && frame
        ? await this.askAtDeclaredHit(session, stop, frame)
        : {}
    // A stop whose thread ran on while its context was read is no pause any more.
    if (!this.unreportedStops.has(stop.token)) return
    const isCodebooksHit = this.isCodebooksHit(
      stop,
      declaredStopIndex,
      requestContext,
    )
    codebookStopLedger.recordStop(session.id, isCodebooksHit)
    this.livePauses.set(stop.token, { stop, trace, isCodebooksHit })
    this.unreportedStops.delete(stop.token)
    this.handlers?.onPause({
      token: stop.token,
      sessionId: stop.sessionId,
      threadId: stop.threadId,
      reason: stop.reason,
      declaredStopIndex,
      ...(hit?.heldBecause ? { heldBecause: hit.heldBecause } : {}),
      location: this.locationOf(frame),
      // The learner asked for this stop: the run holds it as the learner's before any other rule.
      ...(stop.learnerRequested ? { learnerRequested: true } : {}),
      ...this.windowAtStop(stop),
      // What the request's own context answered on the paused frame; none when nothing answered.
      ...(requestContext ? { requestContext } : {}),
      ...(answerAtStop === undefined ? {} : { answerAtStop }),
    })
  }

  /**
   * Asks the paused process, on the frame of a declared hit, what the run needs to judge or to tell it.
   * Called by {@link classifyAndReport} once the hit's window verdict is final.
   * @returns The request's own context for a hit that arrived inside the request window (the run holds any other one outside the request whatever its context says), and the answer to the run's `expressionAtStop`; each absent when it was not asked or not answered.
   */
  private async askAtDeclaredHit(
    session: vscode.DebugSession,
    stop: NativeStop,
    frame: DebugProtocol.StackFrame,
  ): Promise<{
    requestContext?: NodeServerRequestContext
    answerAtStop?: string
  }> {
    const { expressionAtStop } = this.input
    return {
      requestContext: stop.inRequestWindowAtStop
        ? await this.requestContextAt(session, frame)
        : undefined,
      answerAtStop:
        expressionAtStop === undefined
          ? undefined
          : await this.readAtFrame(session, frame, expressionAtStop),
    }
  }

  /** Gives the request window and its sign-in phase as they stood when a stop arrived, the same state its ledger verdict used; nothing for a run that does not judge by the arrival window. Called by {@link classifyAndReport}. */
  private windowAtStop(
    stop: NativeStop,
  ): Pick<NodeServerDebuggerPause, 'inRequestWindowAtStop' | 'inSignInAtStop'> {
    return stop.inRequestWindowAtStop === undefined
      ? {}
      : {
          inRequestWindowAtStop: stop.inRequestWindowAtStop,
          inSignInAtStop: stop.inSignInAtStop,
        }
  }

  /**
   * Tells whether a classified stop is Codebook's own: a declared hit inside the request's window, unless the request's own context puts its work outside every request of the run (a declared request's context that arrived during the sign-in included); every other stop stays the learner's.
   * Why it exists: the stop ledger gives the keyboard to the learner at a stop that is not Codebook's, and a resume of another thread must not release such a stop ({@link isAnotherThreadPaused}); a stop the run holds as outside the request is the learner's to continue.
   * Called by {@link classifyAndReport} before the stop is reported.
   * @param stop - The adapter's stop, with the window and its sign-in phase as they stood when it arrived.
   * @param declaredStopIndex - The declared stop it hit; `undefined` for every other pause.
   * @param requestContext - What the request context answered on its paused frame, if it was read.
   * @returns `true` for a declared hit inside the window whose context does not put it outside the run's requests.
   * @example this.isCodebooksHit(stop, 0, { kind: 'read', context: null, seen: ['run-9/declared'] }) // => false
   */
  private isCodebooksHit(
    stop: NativeStop,
    declaredStopIndex: StopIndex | undefined,
    requestContext: NodeServerRequestContext | undefined,
  ): boolean {
    if (declaredStopIndex === undefined) return false
    const isInWindow =
      stop.inRequestWindowAtStop ??
      codebookStopLedger.isWindowOpen(stop.sessionId)
    if (!isInWindow) return false
    // The same verdict the run classifies by, with the sign-in phase of the arrival, so the ledger and the run agree on a stop held outside the request.
    const verdict = requestContextVerdict(requestContext, this.input.runId, {
      inSignInAtStop: stop.inSignInAtStop,
    })
    // Between two requests only a stop's own context makes it a request's.
    return stop.isBetweenRequestsAtStop
      ? verdict === 'declared'
      : verdict !== 'outside'
  }

  /**
   * Reads, on a declared stop's paused top frame, the request context the stopped work runs in: one read-only DAP `evaluate` of {@link NODE_SERVER_REQUEST_CONTEXT_EXPRESSION}, bounded by {@link NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS}, as the Next route read does.
   * Why it exists: inside the declared request's window, work that the sign-in, a timer or a background job started reaches a declared line too; the context the server's preload or bootstrap keeps tells the declared request's own work apart (Issue 388, O1).
   * Called by {@link classifyAndReport} for every declared hit that arrived inside the request window, after its window verdict is final.
   * @param session - The bound session.
   * @param frame - The paused top frame.
   * @returns The answer ({@link requestContextAnswerOf}); `undefined` once the release began, and for a runtime that refused or did not answer in time, which leaves the stop to the request window.
   * @example await this.requestContextAt(session, frame) // => { kind: 'read', context: 'run-9/declared', seen: ['run-9/declared'] }
   */
  private async requestContextAt(
    session: vscode.DebugSession,
    frame: DebugProtocol.StackFrame,
  ): Promise<NodeServerRequestContext | undefined> {
    return requestContextAnswerOf(
      await this.readAtFrame(
        session,
        frame,
        NODE_SERVER_REQUEST_CONTEXT_EXPRESSION,
      ),
    )
  }

  /**
   * Reads one constant expression on a paused frame, within {@link NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS}.
   * @returns The result's text as the adapter renders it; `undefined` once the release began, and for a runtime that refused or did not answer in time.
   * @example await this.readAtFrame(session, frame, SERVED_REQUEST_EXPRESSION) // => "'none'"
   */
  private async readAtFrame(
    session: vscode.DebugSession,
    frame: DebugProtocol.StackFrame,
    expression: string,
  ): Promise<string | undefined> {
    // The release aborts every read; a stop it meets is no declared stop any more.
    if (this.releaseBegun) return undefined
    try {
      const answer: unknown = await awaitResponse(
        session.customRequest('evaluate', {
          expression,
          frameId: frame.id,
          context: 'repl',
        }),
        "the stop's request context",
        this.abort.signal,
        NODE_SERVER_REQUEST_CONTEXT_TIMEOUT_MS,
      )
      // The adapter's body carries the string result; anything else is no answer.
      const result: unknown =
        typeof answer === 'object' && answer !== null
          ? Reflect.get(answer, 'result')
          : undefined
      return typeof result === 'string' ? result : undefined
    } catch (error) {
      this.input.record('node-server.debugger-error', {
        message: error instanceof Error ? error.message : String(error),
      })
      return undefined
    }
  }

  /**
   * Finds the armed declared stop a stop is the hit of: its reason is `breakpoint`, the adapter names the owned breakpoint's id, and the top frame stands in the stop's file on its verified line (on the declared line, or a later one of its statement, while the registration is pending), also where the debugger put the stop elsewhere.
   * A Bun target's stop that names no id is judged by its place alone: js-debug handles a Bun module's first pause as that module's entry pause (Bun has no instrumentation breakpoint), rewrites it as a plain breakpoint and drops the hit ids (Cycle 0152 N0), so an armed stop's own hit arrives without them.
   * @param stop - The adapter's stop, which carries the owned breakpoints it named when it arrived.
   * @param frame - The paused top frame.
   * @returns The declared stop index, with the reason to hold it when it stands elsewhere; `undefined` for every other pause.
   * @example this.ownedHitOf(stop, frame) // => { declaredStopIndex: 1 } for a hit of the second declared stop
   */
  private ownedHitOf(
    stop: NativeStop,
    frame: DebugProtocol.StackFrame,
  ): Pick<OwnedHit, 'declaredStopIndex' | 'heldBecause'> | undefined {
    if (stop.reason !== 'breakpoint') return undefined
    const hitIds = stop.hitBreakpointIds
    // A Bun stop without ids is judged by its place alone.
    if (this.runtime === 'bun' && !hitIds?.length) {
      const declaredStopIndex = this.armedStopAtFrame(frame, stop)
      return declaredStopIndex === undefined ? undefined : { declaredStopIndex }
    }
    if (!hitIds) return undefined
    // The owned breakpoints the adapter named when the stop arrived, never the registrations now.
    return stop.ownedHits?.find(
      (hit) =>
        frame.source?.path === hit.file &&
        (frame.line === hit.line ||
          hit.mayStandOn?.(frame.line, frame.column) === true),
    )
  }

  /**
   * Reads which owned breakpoints a stop's hit ids name, and the line each is accepted on, at the moment the stop arrives.
   * Why it exists: the classification finishes after the stack read, and an editor change meanwhile (a breakpoint removed or moved) must not change which breakpoint fired. An unbound breakpoint (no acknowledged id) is never hit; the line is the verified one, and while the registration is pending the declared line or a later one of its statement ({@link OwnedHit.mayStandOn}). Called by {@link onStopped} for every stop.
   * @param session - The session that stopped.
   * @param hitIds - The `hitBreakpointIds` of the adapter's `stopped` event.
   * One the debugger put elsewhere is named all the same, with the reason to hold it: its hit is Codebook's own stop and no pause of the learner's.
   * @returns The owned breakpoints named by id; empty when the event names none, and empty when it also names an id that is not an acknowledged owned breakpoint (a learner breakpoint fired on the same stop).
   * @example this.ownedHitsNow(session, [8]) // => [{ declaredStopIndex: 1, file: '/repo/src/a.ts', line: 20 }]
   * @example this.ownedHitsNow(session, [8, 12]) // => [] while 12 is the learner's breakpoint
   */
  private ownedHitsNow(
    session: vscode.DebugSession,
    hitIds: number[] | undefined,
  ): OwnedHit[] {
    if (!Array.isArray(hitIds)) return []
    const hits = this.armed.flatMap((armed) => {
      const hit = this.namedHitOf(armed, session, hitIds)
      return hit ? [hit] : []
    })
    // A hit id that is none of the run's breakpoints (the learner's own, or one not resolved) also holds the debugger paused, so the stop is not exclusively Codebook's: it names no owned hit and stays the learner's (fail closed).
    const ownIds = hits.map(({ id }) => id)
    return hitIds.every((id) => ownIds.includes(id))
      ? hits.map(({ hit }) => hit)
      : []
  }

  /** The hit of one armed stop when a pause names its breakpoint: by the acknowledged id, or, for a place the stop's rule refuses, by the id of that answer. Called by {@link ownedHitsNow}. @example this.namedHitOf(armed, session, [8])?.hit.line // => 20 */
  private namedHitOf(
    armed: ArmedStop,
    session: vscode.DebugSession,
    hitIds: readonly number[],
  ): { id: number; hit: OwnedHit } | undefined {
    const { target, breakpoint, lineRule } = armed
    const isRefused = breakpoint.refusedPlace(session) !== undefined
    const id = hitIds.find(
      (hitId) =>
        hitId === breakpoint.acknowledgedId(session) ||
        (isRefused && breakpoint.wasAnsweredWith(session, hitId)),
    )
    if (id === undefined) return undefined
    const { heldBecause } = this.placeNow(armed, session)
    const place = breakpoint.reportedPlace(session)
    return {
      id,
      hit: {
        declaredStopIndex: target.declaredStopIndex,
        file: target.file,
        line: place?.line ?? target.line,
        ...(place ? {} : { mayStandOn: lineRule.accepts }),
        ...(heldBecause ? { heldBecause } : {}),
      },
    }
  }

  /**
   * Finds the one armed stop an ID-less Bun pause is, by its place: the stop's file, its verified line and, when the verified place has a column, that column.
   * Why it exists: two stops may share a line (14:3 and 14:24) and a pause that names no id cannot be told between them by the line alone; an ambiguous or unmatched pause stays the learner's. Only a stop with a verified binding when the pause arrived is a candidate: a binding the adapter verified later cannot have caused an earlier stop.
   * Called by {@link ownedHitOf}.
   * @param frame - The top frame of the pause.
   * @param stop - The adapter's stop, which carries the learner's breakpoints and the run's own verified places as they stood when it arrived.
   * @returns The declared stop index when exactly one armed stop matches; `undefined` for none or several.
   * @example this.armedStopAtFrame({ line: 14, column: 24, source: { path: file } }, stop) // => 1 for stops at 14:3 and 14:24
   */
  private armedStopAtFrame(
    frame: DebugProtocol.StackFrame,
    stop: NativeStop,
  ): number | undefined {
    // An enabled breakpoint of the learner on the pause's line could have caused it, so the pause is not told apart: it stays the learner's (fail closed). The list is the one copied when the stop arrived, never the editor's list now.
    if (
      frame.source?.path &&
      this.learnerHeldBreakpointAt(stop, frame.source.path, frame.line)
    )
      return undefined
    // The run's own verified places are the ones copied when the stop arrived, never the bindings now.
    const matches = (stop.ownedPlaces ?? []).filter(
      (place) =>
        frame.source?.path === place.file &&
        frame.line === place.line &&
        // A verified place without a column matches any column of its line.
        (place.column === undefined || frame.column === place.column) &&
        // The debugger moves a breakpoint of the learner on the declared line to the same place, so the pause can be theirs.
        !this.learnerHeldBreakpointAt(
          stop,
          place.file,
          place.declaredLine,
          place.line,
        ),
    )
    return matches.length === 1 ? matches[0]?.declaredStopIndex : undefined
  }

  /**
   * Reads where each of the run's own declared stops stood verified at the moment a Bun stop arrives.
   * Why it exists: the classification finishes after the stack read, and an owned breakpoint the adapter verified meanwhile cannot have caused the earlier pause, while one it withdrew meanwhile still could have. Called by {@link onStopped} for a Bun run, beside {@link learnerBreakpointsNow}.
   * @param session - The session that stopped.
   * @returns The verified place of each armed stop that has one, with its declared stop index, file and declared line.
   * @example this.ownedPlacesNow(session) // => [{ declaredStopIndex: 0, file: '/repo/src/a.ts', line: 14, column: 3, declaredLine: 14, declaredColumn: 3 }]
   */
  private ownedPlacesNow(session: vscode.DebugSession): OwnedStopPlace[] {
    return this.armed.flatMap(({ target, breakpoint }) => {
      const place = breakpoint.boundPlace(session)
      return place
        ? [
            {
              declaredStopIndex: target.declaredStopIndex,
              file: target.file,
              line: place.line,
              column: place.column,
              declaredLine: target.line,
              declaredColumn: target.column,
            },
          ]
        : []
    })
  }

  /**
   * Tells whether the learner held an enabled breakpoint that is none of this run's own on a line of a file, or on one of several lines, when the stop arrived.
   * Why it exists: an ID-less Bun pause on a line could be the learner's own breakpoint; the copy taken at arrival is the evidence that tells them apart, and it stays whole when the learner removes the breakpoint while the stack is read. A disabled breakpoint cannot pause, and the run's own breakpoints (every declared stop's, not only the one being matched) are not the learner's. Called by {@link armedStopAtFrame}.
   * @param stop - The stop being classified.
   * @param file - The pause's file.
   * @param line - The one-based line of the pause, or the first of the lines.
   * @param lastLine - The last of the lines; the first when left out.
   * @returns `true` when an enabled source breakpoint of the learner lay there at arrival.
   * @example this.learnerHeldBreakpointAt(stop, '/repo/src/a.ts', 14) // => true when the learner's breakpoint on line 14 was enabled as the stop arrived
   */
  private learnerHeldBreakpointAt(
    stop: NativeStop,
    file: string,
    line: OneBasedLine,
    lastLine: OneBasedLine = line,
  ): boolean {
    const canonicalFile = canonicalFsPath(file)
    return (stop.learnerBreakpoints ?? []).some(
      (place) =>
        place.line >= line &&
        place.line <= lastLine &&
        canonicalFsPath(place.file) === canonicalFile,
    )
  }

  /** Names the top frame for an event: the repository-relative path when backed by an existing workspace file (keeping uncited repository files verbatim under 1-char CLI args), else the masked file name marked `synthetic: true`. */
  private locationOf(
    frame: DebugProtocol.StackFrame | undefined,
  ): { path: string; line: OneBasedLine; synthetic?: boolean } | undefined {
    const filePath = frame?.source?.path
    if (!frame || filePath === undefined) return undefined
    const inside = relative(this.input.workspace, filePath)
    const inWorkspace = Boolean(
      inside && !inside.startsWith('..') && !isAbsolute(inside),
    )
    const backedByRepositoryFile =
      inWorkspace && (!existsSync(this.input.workspace) || existsSync(filePath))
    if (backedByRepositoryFile) return { path: inside, line: frame.line }
    const rawName = basename(filePath)
    return {
      path: this.input.maskKnownText?.(rawName) ?? rawName,
      line: frame.line,
      synthetic: true,
    }
  }

  setRequestWindow(
    open: boolean,
    options?: { signIn: boolean; betweenRequests?: boolean },
  ): void {
    this.requestWindowIntendedOpen = open
    const opened = open ? options : undefined
    this.requestWindowIsSignIn = opened?.signIn === true
    this.requestWindowIsBetweenRequests = opened?.betweenRequests === true
    const sessionId = this.bound?.session.id
    if (!sessionId) return
    // The run's intent to send never establishes ownership of a stop the learner asked for: while the learner holds a Pause of the session the window stays closed, and it opens when the last learner pause ends ({@link reopenRequestWindow}). A session that ended or is being released never gets a window again.
    if (open && !this.boundSessionEnded() && !this.learnerHoldsPause(sessionId))
      codebookStopLedger.openWindow([sessionId])
    else codebookStopLedger.closeWindow([sessionId])
  }

  /**
   * Tells whether the bound debug session is over for the run: the adapter reported it terminated, the editor terminated it, or the run began releasing it.
   * Why it exists: the editor ends a session before the run learns whether the server exited (it waits up to 500 ms for that), and a request written in between would run with no debugger watching. The run reads it right before it writes a request; it turns true in the turn the editor reports the termination. Called by the run through {@link NodeServerDebugger.boundSessionEnded}.
   * @returns `true` once the adapter's `terminated` event arrived, the bound session left the editor's active sessions, or the release began; `false` before the attach.
   * @example debug.boundSessionEnded() // => true in the turn after the editor's onDidTerminateDebugSession for the bound session
   */
  boundSessionEnded(): boolean {
    const sessionId = this.bound?.session.id
    return (
      sessionId !== undefined &&
      (this.releaseBegun ||
        !this.active.has(sessionId) ||
        this.adapterTerminatedSessions.has(sessionId))
    )
  }

  /**
   * Tells whether the learner holds a pause of the bound session: a `pause` request that is unanswered or accepted without its stop, or a learner pause stop that has not run on.
   * Why it exists: the run reads it right before it writes a request, because a request written now would run while the learner asked for the server to stop. Called by the run through {@link NodeServerDebugger.learnerPausePending}.
   * @returns `true` while any learner-pause record of the bound session remains and the session lives; `false` before the attach and once the session ended ({@link boundSessionEnded}), so the run reports the ended session.
   * @example debug.learnerPausePending() // => true between the editor's Pause request and the Continue of its stop
   */
  learnerPausePending(): boolean {
    const sessionId = this.bound?.session.id
    // A session that ended is reported as ended, never as a learner's pause to wait for or continue.
    return (
      sessionId !== undefined &&
      !this.boundSessionEnded() &&
      this.learnerHoldsPause(sessionId)
    )
  }

  /**
   * Tells whether the learner's pending pause is only a Pause request that no stop has met: some request of the bound session waits for its answer or its stop, and the learner holds no pause stop.
   * Why it exists: the run words the refusal of a request differently when there is no stop to continue yet. Called by the run through {@link NodeServerDebugger.learnerPauseAwaitsStop}.
   * @returns `true` while a Pause request of the bound session is outstanding and no learner pause stop is held; `false` before the attach.
   * @example debug.learnerPauseAwaitsStop() // => true between the editor's Pause and the stop it causes
   */
  learnerPauseAwaitsStop(): boolean {
    const sessionId = this.bound?.session.id
    if (sessionId === undefined) return false
    const heldStops =
      [...this.learnerPauseStops.values()].some(
        (stop) => stop.sessionId === sessionId,
      ) || [...this.unknownThreadHolds.values()].includes(sessionId)
    return (
      !heldStops &&
      [...this.learnerPauseRequests.values()].some(
        (pauseRequest) => pauseRequest.sessionId === sessionId,
      )
    )
  }

  // ---------------------------------------------------------------- capture and resume

  async capture(
    pause: NodeServerDebuggerPause,
    signal: AbortSignal,
  ): Promise<NodeServerStopCapture> {
    const live = this.livePauses.get(pause.token)
    const armed = this.armed.find(
      ({ target }) => target.declaredStopIndex === pause.declaredStopIndex,
    )
    const session = this.active.get(pause.sessionId)
    const frame = live?.trace.stackFrames[0]
    if (!live || !armed || !session || !frame)
      throw new Error('The owned pause is no longer current.')
    const { target } = armed
    // The declared values belong to the declared line, so nothing is read where the debugger put the stop elsewhere.
    if (pause.heldBecause !== undefined)
      return {
        path: target.path,
        line: frame.line,
        column: frame.column,
        frameName: frame.name,
        sourceHash: target.hash,
        facts: [],
        unavailable: [],
        snapshot: { version: 1, frames: [], variables: [], limitations: [] },
      }
    const assertCurrent = (): void => {
      this.assertActive(session.id)
      if (!this.livePauses.has(pause.token))
        throw new Error('The owned pause changed during the capture.')
    }
    const scopes = (await awaitResponse(
      session.customRequest('scopes', { frameId: frame.id }),
      "the stop's scopes",
      signal,
    )) as DebugProtocol.ScopesResponse['body']
    // The stopped module's imports tell which export each imported name reads; this first read is verified by the second one below.
    const firstRead = await readFile(target.file)
    const inspected = await inspectNodeTestVariables(
      session,
      scopes.scopes,
      target.inspections,
      sourceImportBindings(firstRead.toString('utf8')),
      signal,
    )
    assertCurrent()
    const sourceBytes = await readFile(target.file)
    const savedAgain = await this.savedAgainNotes(target)
    assertCurrent()
    this.assertSourceIsCited(target, firstRead, sourceBytes)
    const snapshot = await captureReplayDebugSnapshot({
      stack: live.trace,
      verifiedSource: {
        name: target.path,
        text: sourceBytes.toString('utf8'),
        hash: target.hash,
        line: frame.line,
      },
      request: (command, arguments_) =>
        session.customRequest(command, arguments_),
      assertCurrent,
      signal,
      workspaceRoot: this.input.workspace,
      // Masked before the snapshot's cut, so a secret straddling it leaves no fragment; read at call time.
      maskKnownText: (text) => this.input.maskKnownText?.(text) ?? text,
      // A Bun stop saves no automatic copy of its scopes: the declared inspections above are what the replay keeps.
      ...(this.runtime === 'bun' ? { savesNoScopeValues: true as const } : {}),
      limits: {
        timeoutMs: NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
        maxFrames: NODE_REPLAY_DEBUG_MAX_FRAMES,
        maxVariables: NODE_REPLAY_DEBUG_MAX_VARIABLES,
        maxDepth: NODE_REPLAY_DEBUG_MAX_DEPTH,
        ...(this.input.savesLocalsFirst ? { topLevelFirst: true } : {}),
      },
    })
    assertCurrent()
    for (const fact of inspected.unavailable)
      snapshot.limitations.push(
        `Required fact ${fact} could not be read at this stop.`,
      )
    snapshot.limitations.push(...savedAgain)
    return {
      path: target.path,
      line: frame.line,
      column: frame.column,
      frameName: frame.name,
      sourceHash: target.hash,
      // The snapshot knows the neighbours of an inspected value, which can name it a secret; the live run, its chat and the history all read it from here.
      facts: maskInspections(inspected.facts, maskedStateOf(snapshot)),
      unavailable: inspected.unavailable,
      snapshot,
    }
  }

  /**
   * Words the one thing the cited bytes cannot tell: that the stop's file was saved again after the attach, so the program may have loaded another text although the file holds the cited one now.
   * Why a note and no refusal: an editor that saves an unchanged file moves the write time too, and the recorded source is then right. Called by {@link capture}, whose snapshot shows it under Recording limitations.
   * @param target - The declared stop being captured.
   * @returns The note, or nothing for a file that was not written since, or whose write time cannot be compared.
   * @example await this.savedAgainNotes(target) // => [] while nobody saved the file during the run
   */
  private async savedAgainNotes(
    target: NodeServerStopTarget,
  ): Promise<string[]> {
    const atAttach = this.writeStampsAtAttach.get(target.file)
    if (atAttach === undefined) return []
    const now = await fileWriteStampOf(target.file)
    if (now === undefined || now === atAttach) return []
    return [
      `${target.path} was saved again while this run was under way. It holds the cited text now, but Codebook cannot tell whether the program loaded another text in between.`,
    ]
  }

  /** Both reads of the stop's file must be the cited bytes, and the editor must hold no other text for a cited source. */
  private assertSourceIsCited(
    target: NodeServerStopTarget,
    firstRead: Buffer,
    secondRead: Buffer,
  ): void {
    if (sha256(firstRead) !== target.hash || sha256(secondRead) !== target.hash)
      throw new StudyError(
        'SOURCE_CHANGED',
        `The cited source ${target.path} changed on disk while its stop was captured. Read the source again, publish the article again and start a new run.`,
      )
    this.assertSourcesUnchanged()
  }

  /**
   * Continues the paused thread of a pause the run reserved: Codebook's own resume of a sign-in or start hit, an uncaptured hit, or the chat's continue of a capture.
   * A pause that another stop of its thread replaced is never continued (the continue would act on the newer stop). While any other thread of the session is paused (the learner's exception, say) the request names only this thread (`singleThread`) when the adapter supports that; an adapter that cannot continue one thread alone would run every thread, so nothing is sent and the stop stays held.
   * With `alone` nobody asked for the continue (a recorded stop goes on by itself), so another stop of Codebook's own counts as one more paused thread, and what the learner does comes first ({@link reasonToStand}).
   * @param pause - The pause the caller read.
   * @param signal - The run's cancellation.
   * @param options.alone - Whether the continue may let nothing else go.
   * @throws {@link NodeServerResumeRefusedError} `superseded`, `learner-pause-elsewhere` or `not-alone` when nothing was sent; the adapter's own failure otherwise.
   * @example await debug.resume(pause, signal) // sends continue { threadId: 2, singleThread: true } while thread 1 is paused by the learner
   */
  async resume(
    pause: NodeServerDebuggerPause,
    signal: AbortSignal,
    { alone = false }: { alone?: boolean } = {},
  ): Promise<void> {
    const session = this.active.get(pause.sessionId)
    // A pause that is not its thread's newest stop was replaced by a later one: a continue now would act on that stop, which the caller never read.
    if (!session || !this.isNewestPausedStop(pause))
      throw new NodeServerResumeRefusedError(
        'superseded',
        'The owned pause is no longer current.',
      )
    const isAnotherThreadPaused = this.isAnotherThreadPaused(pause, {
      countsOwnStops: alone,
    })
    const releasesOthers =
      isAnotherThreadPaused && !this.singleThreadSessions.has(session.id)
    const reason = alone && this.reasonToStand(pause, releasesOthers)
    if (reason) throw new NodeServerResumeRefusedError('not-alone', reason)
    if (releasesOthers)
      throw new NodeServerResumeRefusedError(
        'learner-pause-elsewhere',
        'Another thread of the server is paused, and this debugger cannot continue one thread alone, so Codebook did not continue the stop; it stays paused. Ask the learner to continue the paused threads in the debugger.',
      )
    await awaitResponse(
      session.customRequest('continue', {
        threadId: pause.threadId,
        // Naming the thread alone would let an adapter run every thread, the other paused one included.
        ...(isAnotherThreadPaused ? { singleThread: true } : {}),
      }),
      'the continuation',
      signal,
    )
  }

  /**
   * Says why a stop that would go on by itself has to stand: the learner comes first, whether they paused, step, or already let it go on themselves, and every other stop stays as it is.
   * Called by {@link resume} for a recorded stop, in the turn its continue would be sent; the caller keeps the stop and says why, so each reason completes "because".
   * @param pause - The recorded stop.
   * @param releasesOthers - Whether the continue would let another stopped thread go.
   * @returns The reason; `undefined` when the stop may go on.
   * @example this.reasonToStand(pause, false) // => 'the learner stepped here' for the first stop after a step of its thread
   */
  private reasonToStand(
    pause: NodeServerDebuggerPause,
    releasesOthers: boolean,
  ): string | undefined {
    // A second continue would act on whatever stop the first one leads to.
    if (
      this.pendingResumes.coveringRequestSeqs(pause.sessionId, pause).length > 0
    )
      return 'a Continue or a step for it is already on its way'
    if (this.learnerPausePending())
      return 'the learner holds or asked for a pause'
    if (this.livePauses.get(pause.token)?.stop.isFirstAfterStep)
      return 'the learner stepped here'
    return releasesOthers
      ? 'another thread of the server is stopped, and this debugger cannot continue one thread alone'
      : undefined
  }

  /**
   * Tells whether a thread of the pause's session other than the pause's own is paused by something other than a Codebook hit: a continue that names only the pause's thread could still release it. Another thread stopped on Codebook's own declared hit is no learner pause, so two owned hits on two threads never read as one.
   * Called by {@link resume}.
   * @param pause - The pause about to be continued.
   * @param options.countsOwnStops - Whether Codebook's own hits count too: a continue that nobody asked for may release none of them.
   * @returns `true` while the session reports another thread stopped that has not run on since; one on Codebook's own hit only when these count.
   * @example this.isAnotherThreadPaused({ sessionId: 's1', threadId: 2 }) // => true while thread 1 of 's1' is paused
   */
  private isAnotherThreadPaused(
    pause: Pick<NodeServerDebuggerPause, 'sessionId' | 'threadId' | 'token'>,
    { countsOwnStops }: { countsOwnStops: boolean },
  ): boolean {
    const threads = this.pausedThreads.get(pause.sessionId)
    // A stop of every thread, or of no named thread, holds threads that the paused-thread list does not name.
    const holdsWholeSession =
      [...this.unknownThreadHolds.values()].includes(pause.sessionId) ||
      [...this.learnerPauseStops.values()].some(
        (stop) =>
          stop.sessionId === pause.sessionId &&
          stop.allThreadsStopped === true &&
          stop.token !== pause.token,
      )
    return (
      holdsWholeSession ||
      (threads !== undefined &&
        [...threads].some(
          ([thread, token]) =>
            thread !== pause.threadId &&
            (countsOwnStops || !this.livePauses.get(token)?.isCodebooksHit),
        ))
    )
  }

  async retireStop(
    declaredStopIndex: StopIndex,
    signal: AbortSignal,
  ): Promise<void> {
    const armed = this.armed.find(
      ({ target }) => target.declaredStopIndex === declaredStopIndex,
    )
    if (!armed || armed.breakpoint.retired) return
    await untilAborted(
      armed.breakpoint.retire(this.boundSession(), this.abort.signal),
      signal,
    )
  }

  /**
   * Retires every owned breakpoint, joining the retirement already under way: the response that ends the request and the hit beyond the capture budget can ask for it in the same turn.
   * @param signal - This caller's cancellation; the retirement itself goes on for the other callers.
   * @example await Promise.all([debug.retireStops(signal), debug.retireStops(signal)]) // one retirement
   */
  async retireStops(signal: AbortSignal): Promise<void> {
    await untilAborted(this.retirer.run(), signal)
  }

  /**
   * Retires the owned breakpoints one after the other once the stops that already arrived are classified.
   * Why it exists: a stop that arrived while the request was out is classified by the owned breakpoints' binding, which a retirement ends, so the run hears of every stop that already arrived before its breakpoints go. Run once at a time through {@link retirer}.
   */
  private async retireOwnedStops(): Promise<void> {
    const session = this.boundSession()
    // Every queued read has its own deadline (and the debugger's release cancels them), so the queue as a whole needs none: a deadline of one read over several slow but healthy ones would fail a run whose reads each fit.
    await untilAborted(this.classification, this.abort.signal)
    // One after the other: each retirement waits for the adapter's reply that excludes it.
    for (const { breakpoint } of this.armed)
      await breakpoint.retire(session, this.abort.signal)
  }

  // ---------------------------------------------------------------- release

  release(): Promise<void> {
    const alreadyReleased = this.primaryReleaseCompleted
    // Run the primary release once; if a late sweep calls again after release already completed, stop any newly arrived sessions/breakpoints.
    return this.releaser.run().then(async () => {
      if (!alreadyReleased) return
      if (this.active.size > 0 || this.armed.length > 0) {
        this.clearArmedBreakpoints()
        await this.stopActiveSessions(true)
      }
      if (!this.attachInFlight) this.disposeTrackers()
    })
  }

  /** Removes every currently tracked owned breakpoint from VS Code and empties the armed list. */
  private clearArmedBreakpoints(): void {
    for (const { breakpoint } of this.armed) breakpoint.remove()
    this.armed = []
  }

  /** Stops all currently active sessions of this run and removes ONLY sessions whose `stopDebugging` succeeded so failed sessions stay retryable on later `release()` calls. */
  private async stopActiveSessions(ignoreErrors: boolean): Promise<void> {
    const sessionsToStop = [...this.active.values()]
    const stoppedIds = new Set<DebugSessionId>()
    try {
      await stopRunDebugSessions(sessionsToStop, async (session) => {
        await vscode.debug.stopDebugging(session)
        stoppedIds.add(session.id)
      })
    } catch (error) {
      for (const id of stoppedIds) this.active.delete(id)
      if (!ignoreErrors) throw error
      return
    }
    for (const id of stoppedIds) this.active.delete(id)
  }

  /** Disposes VS Code debug tracker and termination listeners once. */
  private disposeTrackers(): void {
    if (this.trackersDisposed) return
    this.trackersDisposed = true
    this.tracker.dispose()
    this.termination.dispose()
  }

  /** Removes the breakpoints, ends the sessions this run started and stops listening; keeps trackers alive while `startDebugging` is still pending so late sessions are stopped immediately. */
  private async releaseOwned(): Promise<void> {
    this.releaseBegun = true
    this.abort.abort()
    this.bound?.cdp.close()
    this.clearArmedBreakpoints()
    await this.stopActiveSessions(false)
    this.primaryReleaseCompleted = true
    if (!this.attachInFlight) this.disposeTrackers()
  }
}

/**
 * Creates the editor-backed debugger of one node-server run.
 * Called by the node-server run's dependencies (`createDebugger`) at the start of the run's preparation; nothing attaches until the run calls `attach`.
 * @param input - The run id (it names the debug session), the repository, the cited sources, the declared stops and the event journal.
 * @returns The debugger, listening to the editor's debug sessions of this run only.
 * @example
 * const debug = createVscodeNodeServerDebugger({ runId, workspace, citedSources, stops, record })
 * await debug.attach({ endpoint, packageRoot, pid, processGroup, signal })
 */
export function createVscodeNodeServerDebugger(
  input: NodeServerDebuggerInput,
): NodeServerDebugger {
  return new VscodeNodeServerDebugger(input)
}
