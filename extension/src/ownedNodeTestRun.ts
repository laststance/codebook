import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { readFile, realpath, rm } from 'node:fs/promises'
import {
  basename,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
} from 'node:path'
import { fileURLToPath } from 'node:url'

import type { DebugProtocol } from '@vscode/debugprotocol'
import * as vscode from 'vscode'

import type { ConfiguredDescriptor } from './configuredStudySchemas'
import {
  ACTIVE_TIMEOUT_MS,
  BUN_TEST_LOAD_TIME_STOP_TEXT,
  BUN_TEST_OUTSIDE_TEST_STOP_TEXT,
  BUN_TEST_WINDOW_READ_TIMEOUT_MS,
  MILLISECONDS_PER_SECOND,
  NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
  NODE_REPLAY_DEBUG_MAX_DEPTH,
  NODE_REPLAY_DEBUG_MAX_FRAMES,
  NODE_REPLAY_DEBUG_MAX_VARIABLES,
  NODE_SERVER_STOP_DEADLINE_MS,
  NODE_TEST_ATTACH_TIMEOUT_MS,
  NODE_TEST_EXIT_GRACE_MS,
  NODE_TEST_EXIT_PROBE_MS,
  PROGRAM_RUNNING_TIMEOUT_MS,
  NODE_TEST_STACK_LEVELS,
  REDACTION_MASK,
} from './constants'
import type {
  DebugFrameId,
  DebugSessionId,
  DebugThreadId,
  OneBasedColumn,
  OneBasedLine,
  RuntimeId,
  StopIndex,
  StopNumber,
} from './domainTypes'
import {
  NODE_TEST_BUN_FAILED_RECOVERY,
  NODE_TEST_VITEST_FAILED_RECOVERY,
  StudyError,
} from './errors'
import type { NodeTestConfiguration } from './nodeTestConfigSchemas'
import {
  NODE_NATIVE_TEST_BOOTSTRAP,
  NODE_NATIVE_TEST_REPORTER,
  NODE_NATIVE_TEST_WINDOW_READ_TIMEOUT_MS,
  NODE_NATIVE_TIMING_DOUBT_ADVICE,
  NODE_NATIVE_TIMING_DOUBT_TEXT,
  NODE_TEST_NODE_NATIVE_FAILED_RECOVERY,
  followedTestOutsideStopText,
  followedTestRunnerText,
  followedTestUnreachedStopText,
  nodeNativeTestWindowExpression,
  severalNodeNativeTestsEnteredText,
  unconfirmedNodeNativeTestWindowText,
  type NodeNativeTestWindow,
  type NodeNativeTimingDoubt,
  type NodeNativeTestWindowPhase,
} from './nodeTestNativeConstants'
import {
  NodeTestOutputTerminal,
  type PrepareOutputTerminalPlace,
} from './nodeTestOutputTerminal'
import {
  OwnedBreakpointMovedError,
  OwnedRepositoryBreakpoint,
} from './ownedRepositoryBreakpoint'
import {
  PACKAGE_TEST_RUNNER_BOOTSTRAPS,
  packageTestFailedRecovery,
  type FollowedTestRunner,
} from './packageTestRunnerConstants'
import type { ReplayDebugSnapshot } from './replayDebugSchemas'
import type { NodeTestRuntime } from './runtime'
import { BASELINE_TIER_OFF_PRELOAD } from './runtimeSupport/baselineTierOffPath'
import {
  BUN_TEST_CALLBACK_APART_MARKER,
  bunTestHoldReachedExpression,
  bunTestHoldReleaseExpression,
  bunTestOwnTimeoutExpression,
  bunTestWindowExpression,
  type BunTestWindow,
} from './runtimeSupport/bunTestHold'
import { Cdp } from './runtimeSupport/cdp'
import { codebookStopLedger } from './runtimeSupport/codebookStopLedger'
import { RESUME_COMMANDS } from './runtimeSupport/constants'
import { awaitResponse } from './runtimeSupport/utils/awaitResponse'
import { CdpRequestTimeoutError } from './runtimeSupport/utils/cdpRequestTimeoutError'
import { sha256 } from './runtimeSupport/utils/sha256'
import { waitUntil } from './runtimeSupport/utils/waitUntil'
import { assertConfiguredSourceDocuments } from './utils/assertConfiguredSourceDocuments'
import {
  bindOwnedNodeTestDebugSession,
  type BoundNodeTestSession,
} from './utils/bindOwnedNodeTestDebugSession'
import { boundElsewhereRefusalText } from './utils/boundElsewhereRefusalText'
import { bunTestAttachOptions } from './utils/bunTestAttachOptions'
import { bunTestCallbackApartText } from './utils/bunTestCallbackApartText'
import { bunTestFolderChangedText } from './utils/bunTestFolderChangedText'
import { bunTestRanAgainText } from './utils/bunTestRanAgainText'
import { bunTestWindowOf } from './utils/bunTestWindowOf'
import { canonicalFsPath } from './utils/canonicalFsPath'
import { captureReplayDebugSnapshot } from './utils/captureReplayDebugSnapshot'
import { causeRootsFor } from './utils/causeRootsFor'
import { citedStatementLineRule } from './utils/citedStatementLineRule'
import type { StatementLineRule } from './utils/createStatementLineRule'
import { declaredLineIfMoved } from './utils/declaredLineIfMoved'
import {
  inspectNodeTestVariables,
  type NodeTestFact,
} from './utils/inspectNodeTestVariables'
import { isArmingDeadline } from './utils/isArmingDeadline'
import { isAtOrInsideFolder } from './utils/isAtOrInsideFolder'
import { isDebugSessionOfRun } from './utils/isDebugSessionOfRun'
import { isDebugTargetSession } from './utils/isDebugTargetSession'
import { judgeNodeNativePause } from './utils/judgeNodeNativePause'
import { launchNodeTest } from './utils/launchNodeTest'
import { listVitestTestFiles } from './utils/listVitestTestFiles'
import type { RetryRunnerListingRelease } from './utils/listWithTestRunner'
import { maskTestInspections } from './utils/maskTestInspections'
import { nodeTestVitestFailure } from './utils/nodeTestVitestFailure'
import {
  openNodeTestOutputTerminal,
  type NodeTestOutputSurface,
  type OutputTerminalCloseBound,
} from './utils/openRunOutputTerminal'
import {
  ownTimeoutFactSchema,
  type OwnTimeoutFact,
} from './utils/ownTimeoutFact'
import { parseNodeNativeTestWindow } from './utils/parseNodeNativeTestWindow'
import { PausedSessions } from './utils/pausedSessions'
import type {
  NodeTestAnyRunPlan,
  NodeTestExecutionPlan,
} from './utils/planNodeTestExecution'
import {
  prepareBunTestLaunch,
  verifyBunTestFile,
  verifyBunTestWorkingFolder,
  type PreparedBunTestLaunch,
} from './utils/prepareBunTestLaunch'
import {
  prepareNodeNativeTestLaunch,
  verifyNodeNativeTestFile,
  verifyNodeNativeTestWorkingFolder,
} from './utils/prepareNodeNativeTestLaunch'
import {
  prepareNodeTestLaunch,
  verifyFrozenExplicitVitestInputs,
  type PreparedNodeTestLaunch,
} from './utils/prepareNodeTestLaunch'
import {
  preparePackageTestLaunch,
  verifyPackageTestFiles,
  type PreparedFollowedTestLaunch,
} from './utils/preparePackageTestLaunch'
import { readBunTestEntries } from './utils/readBunTestEntries'
import { realOrSame } from './utils/realOrSame'
import { releaseRunnerListings } from './utils/releaseRunnerListings'
import { repositoryPosixPath } from './utils/repositoryPosixPath'
import { sanitizeCause, type CauseRoots } from './utils/sanitizeCause'
import { selectCheckedNodeFrame } from './utils/selectCheckedNodeFrame'
import { severalBunTestsEnteredText } from './utils/severalBunTestsEnteredText'
import {
  sourceImportBindings,
  type SourceImports,
} from './utils/sourceImportBindings'
import {
  StopNotPlacedError,
  stopNotPlacedReason,
} from './utils/stopNotPlacedError'
import { thrownMessage } from './utils/thrownMessage'
import { titlesEqual } from './utils/titlesEqual'
import { unboundBunStopText } from './utils/unboundBunStopText'
import { unconfirmedBunTestWindowText } from './utils/unconfirmedBunTestWindowText'
import { verifyBunTestResult } from './utils/verifyBunTestResult'
import {
  type SingleTestResult,
  verifyNodeNativeTestResult,
} from './utils/verifyNodeNativeTestResult'
import {
  NodeTestInspectorFolderError,
  verifyNodeTestInspectorOwnership,
} from './utils/verifyNodeTestInspectorOwnership'
import { verifyVitestTestResult } from './utils/verifyVitestTestResult'
import {
  findVitestOwnTimeoutPlace,
  VITEST_OWN_TIMEOUT_EXPRESSION,
  vitestOwnTimeoutOf,
} from './utils/vitestOwnTimeout'
import {
  parseVitestFrameEvaluateResult,
  parseVitestTestWindow,
  VITEST_TEST_WINDOW_EXPRESSION,
  VITEST_TEST_WINDOW_JSON_EXPRESSION,
  type VitestTestWindow,
} from './utils/vitestTestWindow'
import { VITEST_WORKER_CALL_RELEASE_EXPRESSION } from './utils/vitestWorkerCallDeadlines'
import { withoutBunTestBootstrapFrames } from './utils/withoutBunTestBootstrapFrames'

/** The place of one source breakpoint the learner set: its file as the editor names it, resolved (compared with the declared source in one path form, {@link canonicalFsPath}), and the one-based line. */
type LearnerBreakpointPlace = {
  file: string
  line: OneBasedLine
  /** It has a condition or a hit count, so it can stand there without pausing. */
  isConditional?: true
}

/** A place in a source, both counted from 1. */
type SourcePlace = { line: OneBasedLine; column: OneBasedColumn }

/** A declared stop as a pause is compared with it: its real file and its place. */
type DeclaredStopPlace = { file: string; source: SourcePlace }

/** One DAP `stopped` event observed on an owned session, in arrival order; `hitBreakpointIds` names the breakpoints the adapter says caused it. */
type NativePause = {
  sessionId: DebugSessionId
  threadId: DebugThreadId
  reason: string
  afterClientResume: boolean
  hitBreakpointIds?: number[]
  /** Whether it follows the learner's step ({@link OwnedNodeTestRun.followsLearnerStep}): the newest request to run on (by sequence number) that the adapter accepted before it was a step (any but a plain Continue, the only one Codebook sends), or a step sent after that request still waited for the adapter's answer; the adapter names the breakpoint a step lands on as its reason, so the reason does not tell. */
  afterLearnerStep: boolean
  /** A test-window run (`bun-test` or `node-native`): the learner's enabled source breakpoints that can pause (none of the run's own, no logpoint) in a declared stop's statement, as the editor listed them when the pause arrived, so a pause that names no hit id is not taken for the declared stop where one of them could have made it, also after the learner removed it while the stack was read. */
  learnerBreakpoints?: LearnerBreakpointPlace[]
}

/** A pause at the declared stop's place, as {@link OwnedNodeTestRun.captureStop} captures it: the pause and its matched top frame, and for a Bun pause whose window was read inside the cited test, the tests Bun had entered then (the attempt of the cited test it paused in). */
type StopCandidate = {
  stop: NativePause
  frame: DebugProtocol.StackFrame
  testsEntered?: BunTestWindow['testsEntered']
  /** Set for a `node-native` pause that counts by its timing ({@link NodeTestSourceStop.attribution}). */
  attribution?: NodeTestSourceStop['attribution']
}

/** A declared stop the debugger could not place, so the test ran on without it (API 1.68); the run resource lists it as a browser run lists its own. */
export type NodeTestStopNotReached = {
  /** The stop's position in the declared stop list. */
  declaredIndex: StopIndex
  /** `<path>:<line>` as declared. */
  stop: string
  /** What the debugger answered, with the position it would take. */
  reason: string
}

export type NodeTestSourceStop = {
  index: number
  runId: RuntimeId
  sessionId: DebugSessionId
  threadId: DebugThreadId
  elapsedMs: number
  worker: BoundNodeTestSession['identity']
  /** The stop as it was declared. */
  source: NodeTestConfiguration['source']
  /** Where it stood: at the declared line, or on a later one of the same statement. */
  frame: DebugProtocol.StackFrame
  variables: DebugProtocol.Variable[]
  facts: NodeTestFact[]
  debuggerSnapshot: ReplayDebugSnapshot
  /** A Bun run's sentence once it could not attribute its stops to the cited test by this stop (its test window unread at a declared stop's pause, or a second test Bun entered: {@link OwnedNodeTestRun.reportRefusal} before Bun's report); the history's journal keeps it with the stop, so a save or a read before the seal refuses every stop of the run and a recovered journal keeps the withdrawal. */
  unattributed?: string
  /** `timing` when the stopped work has no async context of its own and counts because it ran while the cited test, and only that test, ran (a `node-native` run: {@link judgeNodeNativePause}); absent when it ran in the test's own work. */
  attribution?: 'timing'
  /** What became of the timeout that the test gives itself ({@link OwnedNodeTestRun.ownTimeout}); absent for a test without one. */
  ownTimeout?: OwnTimeoutFact
  /** The declared stops between the captured stop before this one and this one, which the test ran on without ({@link OwnedNodeTestRun.stopsNotReached}); absent without one. The history's journal keeps them with the stop, because its stop indexes then have a gap. */
  stopsNotReached?: readonly NodeTestStopNotReached[]
}

/** The sealed command of one run: Vitest's, `bun test`, or one whose Node process Codebook follows (`node --test`, Jest, Mocha). */
type PreparedOwnedTestLaunch =
  PreparedNodeTestLaunch | PreparedBunTestLaunch | PreparedFollowedTestLaunch

/** Extra stack frames requested on `node-native` runs so stripping Codebook's preload and `AsyncLocalStorage.run` wrappers leaves a full {@link NODE_TEST_STACK_LEVELS} window of user frames. */
const NODE_NATIVE_STACK_EXTRA_LEVELS = 8

/** Maximum milliseconds waited for the V8 liveness probe when `node-native` stderr prints `Waiting for the debugger to disconnect`. */
const NODE_NATIVE_DISCONNECT_PROBE_TIMEOUT_MS = 500

/** Matches loopback or remote `ws://` / `wss://` inspector URLs (including IPv6 `[::1]`) so caught CDP errors never leak inspector endpoints into durable history or events. */
const INSPECTOR_WEBSOCKET_URL =
  /\bwss?:\/\/(?:\[[^\s\]]+\]|[^\s'"<>)}\]]+)[^\s'"<>)}]*/gi

/**
 * Probes a bound `node-native` CDP connection to verify whether its target V8 context has ended before auto-detaching on a stderr disconnect notice.
 *
 * Why it exists: raw stderr can emit `Waiting for the debugger to disconnect` from test output or an inspected child process while the target V8 context is still live; on Node 24's genuine disconnect wait, `Runtime.evaluate('1')` rejects immediately (`Cannot find context with specified id`).
 * Called by {@link OwnedNodeTestRun.detachForDebuggerDisconnectNotice}.
 *
 * @param cdp - Bound CDP connection to probe.
 * @param timeoutMs - Maximum milliseconds to wait before treating the probe as inconclusive (live/busy).
 * @returns `true` only when the CDP probe itself rejects (context destroyed or connection closed); `false` when it resolves or times out.
 * @example await isNodeNativeContextEnded(bound.cdp, NODE_NATIVE_DISCONNECT_PROBE_TIMEOUT_MS)
 */
async function isNodeNativeContextEnded(
  cdp: Pick<Cdp, 'request'>,
  timeoutMs: number,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const probe = Promise.resolve()
      .then(() =>
        cdp.request(
          'Runtime.evaluate',
          { expression: '1', returnByValue: true },
          timeoutMs,
        ),
      )
      .then(
        () => false,
        (error: unknown) => !(error instanceof CdpRequestTimeoutError),
      )
    const timedOut = new Promise<boolean>((resolveTimer) => {
      timer = setTimeout(() => resolveTimer(false), timeoutMs)
      timer.unref?.()
    })
    return await Promise.race([probe, timedOut])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/** Cached normalized spellings (raw and realpath) of `nodeNativeTestBootstrap.js` and `baselineTierOff.js` for zero-I/O stack frame filtering. */
let cachedNodeNativePreloadPaths: ReadonlySet<string> | undefined

/**
 * Normalizes a file path or `file://` URL into a case-folded (on darwin/win32) string for preload frame matching without filesystem I/O.
 * Called by {@link nodeNativePreloadPaths} and {@link isNodeNativePreloadFrame}.
 *
 * @param candidate - Raw path or `file://` URL from a DAP stack frame or preload constant.
 * @returns Normalized comparable path string.
 * @example comparablePreloadPath('file:///ext/dist/nodeNativeTestBootstrap.js')
 */
function comparablePreloadPath(candidate: string): string {
  let fsPath = candidate
  if (candidate.startsWith('file://')) {
    try {
      fsPath = fileURLToPath(candidate)
    } catch {
      fsPath = candidate
    }
  }
  const normalized = normalize(fsPath)
  return process.platform === 'darwin' || process.platform === 'win32'
    ? normalized.toLowerCase()
    : normalized
}

/**
 * Adds a preload path and its `realpathSync.native` spelling (when resolvable) to `target`.
 * Called by {@link nodeNativePreloadPaths}.
 *
 * @param target - Mutable set collecting comparable preload spellings.
 * @param preloadPath - Raw absolute preload path.
 * @example addPreloadSpellings(paths, NODE_NATIVE_TEST_BOOTSTRAP)
 */
function addPreloadSpellings(target: Set<string>, preloadPath: string): void {
  target.add(comparablePreloadPath(preloadPath))
  try {
    target.add(comparablePreloadPath(realpathSync.native(preloadPath)))
  } catch {
    // Keep the raw spelling when realpath is unavailable.
  }
}

/**
 * Returns the memoized set of comparable spellings for `nodeNativeTestBootstrap.js` and `baselineTierOff.js`.
 * Called by {@link stripNodeNativeBootstrapFrames}.
 *
 * @returns Comparable spellings set.
 * @example nodeNativePreloadPaths()
 */
function nodeNativePreloadPaths(): ReadonlySet<string> {
  if (cachedNodeNativePreloadPaths) return cachedNodeNativePreloadPaths
  const paths = new Set<string>()
  addPreloadSpellings(paths, NODE_NATIVE_TEST_BOOTSTRAP)
  for (const bootstrap of Object.values(PACKAGE_TEST_RUNNER_BOOTSTRAPS))
    addPreloadSpellings(paths, bootstrap)
  addPreloadSpellings(paths, BASELINE_TIER_OFF_PRELOAD)
  cachedNodeNativePreloadPaths = paths
  return paths
}

/**
 * Tells whether a DAP stack frame runs inside Codebook's `node-native` preload (`nodeNativeTestBootstrap.js` or `baselineTierOff.js`).
 * Called by {@link isNodeNativeWrapperFrame}.
 *
 * @param frame - Stack frame to inspect.
 * @param preloadPaths - Memoized comparable preload spellings.
 * @returns `true` when `frame.source.path` matches a Codebook preload file.
 * @example isNodeNativePreloadFrame(frame, preloadPaths)
 */
function isNodeNativePreloadFrame(
  frame: DebugProtocol.StackFrame | undefined,
  preloadPaths: ReadonlySet<string>,
): boolean {
  const framePath = frame?.source?.path
  return (
    framePath !== undefined &&
    preloadPaths.has(comparablePreloadPath(framePath))
  )
}

/**
 * Tells whether a DAP stack frame is Node's internal `AsyncLocalStorage.run` entry (`async_hooks` or Node 24's `async_context_frame`).
 * Called by {@link isNodeNativeWrapperFrame} only for frames directly beneath a preload frame so user `AsyncLocalStorage.run` frames stay intact.
 *
 * @param frame - Stack frame to inspect.
 * @returns `true` for Node's internal `AsyncLocalStorage.run` frame.
 * @example isNodeNativeAsyncContextFrame(frame)
 */
function isNodeNativeAsyncContextFrame(
  frame: DebugProtocol.StackFrame | undefined,
): boolean {
  if (!frame) return false
  const framePath = frame.source?.path
  if (framePath === undefined) return false
  const isAsyncSource =
    framePath === '<node_internals>/async_hooks' ||
    framePath === 'node:async_hooks' ||
    framePath.includes('/async_local_storage/')
  return isAsyncSource && /^(?:AsyncLocalStorage\.)?run$/.test(frame.name)
}

/**
 * Tells whether a DAP stack frame is a nameless/native wrapper frame (no source path and not an async boundary label).
 * Called by {@link isNodeNativeWrapperFrame}.
 *
 * @param frame - Stack frame to inspect.
 * @returns `true` when `frame` is a native frame without a source path.
 * @example isNodeNativeEngineFrame(frame)
 */
function isNodeNativeEngineFrame(frame: DebugProtocol.StackFrame): boolean {
  return !frame.source?.path && frame.presentationHint !== 'label'
}

/**
 * Classifies whether a `node-native` stack frame belongs solely to Codebook's preload wrapping (`nodeNativeTestBootstrap.js`, `baselineTierOff.js`, or directly enclosing `AsyncLocalStorage.run`/native frames).
 * Called by {@link stripNodeNativeBootstrapFrames}.
 *
 * @param frame - Frame being evaluated.
 * @param above - Callee frame immediately above `frame`.
 * @param twoAbove - Callee frame two levels above `frame`.
 * @param preloadPaths - Memoized comparable preload spellings.
 * @returns `true` when `frame` should be omitted from recorded replay stacks.
 * @example isNodeNativeWrapperFrame(frame, frames[i - 1], frames[i - 2], preloadPaths)
 */
function isNodeNativeWrapperFrame(
  frame: DebugProtocol.StackFrame,
  above: DebugProtocol.StackFrame | undefined,
  twoAbove: DebugProtocol.StackFrame | undefined,
  preloadPaths: ReadonlySet<string>,
): boolean {
  if (isNodeNativePreloadFrame(frame, preloadPaths)) return true
  if (isNodeNativePreloadFrame(above, preloadPaths))
    return (
      isNodeNativeAsyncContextFrame(frame) || isNodeNativeEngineFrame(frame)
    )
  return (
    isNodeNativeEngineFrame(frame) &&
    isNodeNativeAsyncContextFrame(above) &&
    isNodeNativePreloadFrame(twoAbove, preloadPaths)
  )
}

/**
 * Tells whether an async boundary label frame precedes a non-empty section whose frames were all stripped as preload wrappers.
 * Called by {@link stripNodeNativeBootstrapFrames}.
 *
 * @param frames - Original DAP stack frames.
 * @param omitted - Boolean mask of omitted wrapper frames.
 * @param labelIndex - Index of the label frame.
 * @param truncated - Whether DAP may hold additional frames past `frames`.
 * @returns `true` when the label's section became empty and should also be omitted.
 * @example isEmptyNodeNativeAsyncSection(frames, omitted, 2, false)
 */
function isEmptyNodeNativeAsyncSection(
  frames: readonly DebugProtocol.StackFrame[],
  omitted: readonly boolean[],
  labelIndex: number,
  truncated: boolean,
): boolean {
  const nextLabel = frames.findIndex(
    (entry, idx) => idx > labelIndex && entry.presentationHint === 'label',
  )
  if (nextLabel === -1 && truncated) return false
  const section = omitted.slice(
    labelIndex + 1,
    nextLabel === -1 ? frames.length : nextLabel,
  )
  return section.length > 0 && section.every(Boolean)
}

/**
 * Computes the final `totalFrames` and bounded `stackFrames` (capped at `maxLevels`) after stripping `node-native` preload wrapper frames.
 * Called by {@link stripNodeNativeBootstrapFrames}.
 *
 * @param kept - Surviving user/runtime frames after wrapper removal.
 * @param removedCount - Count of stripped wrapper and empty-label frames.
 * @param rawTotal - Original `totalFrames` (or inferred `fetched + 1` when page filled `requestLevels`).
 * @param maxLevels - Maximum frames retained in the replay snapshot (`NODE_TEST_STACK_LEVELS`).
 * @returns Filtered DAP `StackTraceResponse['body']`.
 * @example finalizeStrippedNodeNativeStack(kept, 7, 15, 32)
 */
function finalizeStrippedNodeNativeStack(
  kept: DebugProtocol.StackFrame[],
  removedCount: number,
  rawTotal: number | undefined,
  maxLevels: number,
): DebugProtocol.StackTraceResponse['body'] {
  const adjustedTotal =
    rawTotal === undefined
      ? undefined
      : Math.max(kept.length, rawTotal - removedCount)
  if (kept.length <= maxLevels)
    return adjustedTotal === undefined
      ? { stackFrames: kept }
      : { stackFrames: kept, totalFrames: adjustedTotal }
  return {
    stackFrames: kept.slice(0, maxLevels),
    totalFrames: adjustedTotal ?? kept.length,
  }
}

/**
 * Strips `nodeNativeTestBootstrap.js`, `baselineTierOff.js`, directly enclosing `AsyncLocalStorage.run`/native wrapper frames, and emptied async section labels from a `node-native` DAP call stack so saved replays expose only user/runtime frames up to `maxLevels`.
 * Called by {@link OwnedNodeTestRun.stopStackOf} when `this.isFollowedNodeRun`.
 *
 * @param stack - Raw DAP `stackTrace` response body.
 * @param requestLevels - `levels` requested from DAP (`NODE_TEST_STACK_LEVELS + NODE_NATIVE_STACK_EXTRA_LEVELS`).
 * @param maxLevels - Maximum kept frames (`NODE_TEST_STACK_LEVELS`).
 * @returns Cleaned DAP `StackTraceResponse['body']`.
 * @example stripNodeNativeBootstrapFrames(trace, 40, 32)
 */
function stripNodeNativeBootstrapFrames(
  stack: DebugProtocol.StackTraceResponse['body'],
  requestLevels: number,
  maxLevels: number,
): DebugProtocol.StackTraceResponse['body'] {
  const preloadPaths = nodeNativePreloadPaths()
  const omitted = stack.stackFrames.map((frame, idx, all) =>
    isNodeNativeWrapperFrame(frame, all[idx - 1], all[idx - 2], preloadPaths),
  )
  const rawTotal =
    stack.totalFrames ??
    (stack.stackFrames.length >= requestLevels
      ? stack.stackFrames.length + 1
      : undefined)
  const truncated =
    rawTotal !== undefined && rawTotal > stack.stackFrames.length
  const kept = stack.stackFrames.filter((frame, idx, all) =>
    frame.presentationHint === 'label'
      ? !isEmptyNodeNativeAsyncSection(all, omitted, idx, truncated)
      : !omitted[idx],
  )
  return finalizeStrippedNodeNativeStack(
    kept,
    stack.stackFrames.length - kept.length,
    rawTotal,
    maxLevels,
  )
}

/**
 * Tells whether a `node-native` pause lies outside the cited test while no second test has entered, which changes no attribution whether or not the pause still holds.
 * Called by {@link OwnedNodeTestRun.stopInsideCitedNodeNativeTest}.
 *
 * @param testWindow - The window at the pause; `undefined` when it could not be read.
 * @param countsBy - What the pause counts by ({@link judgeNodeNativePause}).
 * @returns `true` for such a pause.
 * @example isOutsideFirstNodeNativeTest({ phase: 'hook', testsEntered: 0, … }, undefined) // => true
 */
function isOutsideFirstNodeNativeTest(
  testWindow: NodeNativeTestWindow | undefined,
  countsBy: 'test' | 'timing' | undefined,
): boolean {
  return (
    testWindow !== undefined &&
    testWindow.phase !== 'test' &&
    testWindow.testsEntered <= 1 &&
    countsBy === undefined
  )
}

/**
 * Gives the attribution of a stop that counts by its timing as an object to spread, so a stop of the test's own work gains no key.
 * Called by {@link OwnedNodeTestRun.captureStop} for the captured stop and for its `node-test.source-stopped` event.
 *
 * @param stop - The stop, or the candidate it was captured from.
 * @returns `{ attribution: 'timing' }`, or an empty object.
 * @example timingAttributionOf({}) // => {}
 */
function timingAttributionOf(
  stop: Pick<NodeTestSourceStop, 'attribution'>,
): Pick<NodeTestSourceStop, 'attribution'> {
  return stop.attribution === undefined ? {} : { attribution: stop.attribution }
}

/** No import binding: Bun binds an imported name as a plain closure variable, so a Bun stop reads every declared root from its scopes alone. */
const NO_SOURCE_IMPORTS: SourceImports = {
  declarations: [],
  names: new Map(),
}

/** What a Bun test's run evaluates in the test process once the test reached the hold, to read the folder its process runs in now. */
const BUN_TEST_WORKING_FOLDER_EXPRESSION = 'process.cwd()'

/** What a look at a Bun pause at a declared stop's place answers when a resume or step of the pause, still waiting for the adapter's answer, kept it from being judged once its test window was read ({@link OwnedNodeTestRun.stopInsideCitedTest}): the adapter may refuse that request, and the pause then holds the test where it was, so the wait for the stop looks at it again (crf#11). */
const LOOK_AT_PAUSE_AGAIN = 'look-at-pause-again'

/**
 * The wait for one declared stop: which pauses were looked at, and how long the test could run meanwhile. Made by {@link OwnedNodeTestRun.captureStop}; {@link OwnedNodeTestRun.lookForStop} moves it on at every look.
 * Only time the test could run counts against the stop's budget: while a pause holds it the learner decides when it continues, and Codebook's look at a pause, with the wait after that look, is no running time either.
 * @example
 * const wait = new StopWait(0, launch.stops[0], 0)
 * wait.beginLook()
 * wait.assertWithinBudget() // throws once the test ran for the whole budget without a pause
 */
class StopWait {
  /** The pauses looked at already: each is examined at its first look, the only look that captures, unless a resume or step of it that waited for its answer kept it from being judged ({@link LOOK_AT_PAUSE_AGAIN}). */
  readonly examined = new Set<NativePause>()
  private runningMs = 0
  private lastLookMs = performance.now()
  /** Whether a pause held the test at the latest look, so the time until the next one does not count. */
  private isHeld = false

  /**
   * @param index - The declared stop awaited.
   * @param selected - That stop.
   * @param fromIndex - The first native pause that can belong to it.
   */
  constructor(
    readonly index: number,
    readonly selected: PreparedOwnedTestLaunch['stops'][number],
    readonly fromIndex: number,
  ) {}

  /** Begins a look, counting the time since the last one unless a pause held the test then. @example wait.beginLook() */
  beginLook(): void {
    const nowMs = performance.now()
    if (!this.isHeld) this.runningMs += nowMs - this.lastLookMs
    this.lastLookMs = nowMs
    this.isHeld = false
  }

  /** Notes that a pause holds the test at this look. @example wait.holdClock() */
  holdClock(): void {
    this.isHeld = true
  }

  /** Ends the wait once the test ran for the whole budget and no pause holds it. @throws When the budget is spent. @example wait.assertWithinBudget() */
  assertWithinBudget(): void {
    if (!this.isHeld && this.runningMs > PROGRAM_RUNNING_TIMEOUT_MS)
      throw new Error(
        `The test ran for ${PROGRAM_RUNNING_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds, its pauses left out, without reaching ${this.selected.source.path}:${this.selected.source.line}.`,
      )
  }
}

/** The cited test's window at a pause that began while the hold kept every test waiting. */
const HELD_BUN_TEST_WINDOW: BunTestWindow = {
  insideTest: false,
  testsEntered: 0,
}

/** The name of the file in a Bun run's private report folder where the test bootstrap writes how many tests Bun entered once the tests ended ({@link bunTestEntriesFileOf}). */
const BUN_TEST_ENTRIES_FILE_NAME = 'tests-entered'

/**
 * Names the file where the test bootstrap of a Bun run writes how many tests Bun entered once the tests ended: in the run's private report folder, which the release removes with it.
 * Called by {@link OwnedNodeTestRun}'s release of the hold, which names the file to the bootstrap ({@link bunTestHoldReleaseExpression}), and by its check of the attempts once Bun's report confirmed the cited test, so both name one file.
 * @param launch - The sealed `bun test` command.
 * @returns The file's path.
 * @example bunTestEntriesFileOf(launch) // => '/tmp/codebook-bun-test-report-x/tests-entered'
 */
function bunTestEntriesFileOf(
  launch: Pick<PreparedBunTestLaunch, 'report'>,
): string {
  return join(launch.report.directory, BUN_TEST_ENTRIES_FILE_NAME)
}

/**
 * Words how an owned test process ended before a declared stop, the first sentence of every early-exit explanation.
 * @param exit - How the process ended.
 * @param stopNumber - The one-based number of the declared stop it did not reach.
 * @returns The sentence.
 * @example earlyExitSentence({ exitCode: 0, signal: null }, 2) // => 'Owned Node test exited with code 0 before declared stop 2.'
 */
function earlyExitSentence(
  exit: { exitCode: number | null; signal: NodeJS.Signals | null },
  stopNumber: StopNumber,
): string {
  return `Owned Node test exited with ${exit.signal ? `signal ${exit.signal}` : `code ${exit.exitCode}`} before declared stop ${stopNumber}.`
}

/**
 * Says when a declared stop is reached, for an early-exit explanation: the first stop has no previous stop, so its reach depends only on the test running its line.
 * @param stopNumber - The one-based number of the declared stop the test did not reach.
 * @returns The clause, without its full stop.
 * @example stopReachClause(1) // => 'The first declared stop is reached only when the test runs its line'
 */
function stopReachClause(stopNumber: StopNumber): string {
  return stopNumber === 1
    ? 'The first declared stop is reached only when the test runs its line'
    : 'A declared stop is reached only when the test runs its line after the previous stop'
}

/** Owns a checked repository test process (Vitest on Node, or Bun's test runner for an `adapter: "bun-test"` plan) and ordered native source pauses until explicit release. Called by the Node profile runtime after citation checks. @example const run = new OwnedNodeTestRun(workspace, config, node, record, descriptor.sources, plan, service.causeRoots); await run.prepare(); while (run.hasNextStop()) await run.advance(); await run.complete(); await run.stop() */
export class OwnedNodeTestRun {
  readonly id: RuntimeId = randomUUID()
  private readonly abort = new AbortController()
  private readonly active = new Map<DebugSessionId, vscode.DebugSession>()
  private readonly stops: NativePause[] = []
  /** The owned sessions paused now, with the time each spent paused; a pause ends at a `continued` event or once the adapter accepts a resume or step, and a Bun test's wait for its hold counts only the time between pauses. */
  private readonly pausedSessions = new PausedSessions()
  /** Sessions whose client sent a resume or step request after their latest `stopped` event. */
  private readonly clientResumes = new Set<DebugSessionId>()
  /** Each owned session's newest resume or step request that the adapter accepted: its sequence number, and whether it was the learner's step ({@link NativePause.afterLearnerStep}); a request the adapter refused, and the answer to an older request than this one, change nothing ({@link settleRunOnRequest}), and a step older than this one that still waits for its answer no longer counts ({@link followsLearnerStep}). */
  private readonly acceptedRunOnRequests = new Map<
    DebugSessionId,
    { seq: number; isLearnerStep: boolean }
  >()
  /** Each owned session's resume and step requests that wait for the adapter's answer, by sequence number, each with whether it is the learner's step: {@link settleRunOnRequest} applies an accepted one to {@link acceptedRunOnRequests}, and a pause that arrives while a step newer than the session's newest accepted request waits follows that step ({@link followsLearnerStep}); an older step no longer counts, since that newer request ran the test on. */
  private readonly unansweredRunOnRequests = new Map<
    DebugSessionId,
    Map<number, boolean>
  >()
  private readonly name = `codebook node test ${this.id}`
  private readonly tracker: vscode.Disposable
  private readonly termination: vscode.Disposable
  private owned?: Awaited<ReturnType<typeof launchNodeTest>>
  private breakpoint?: OwnedRepositoryBreakpoint
  /** The rule for the lines the debugger may put {@link breakpoint}'s stop on: the declared line, or a later one of its statement. */
  private stopLineRule?: StatementLineRule
  private outputTerminal?: NodeTestOutputSurface
  private releaseOutputTerminalPlace?: (
    bound?: OutputTerminalCloseBound,
  ) => Promise<void>
  /** Leaves {@link outputTerminal} to the window at the run's end, when it shows the test's output. */
  private leaveOutputToWindow?: () => boolean
  private bound?: BoundNodeTestSession
  private preparation?: Promise<NodeTestSourceStop>
  /** The release under way ({@link release}); a failed one is dropped, so the next call runs it again. */
  private cleanup?: Promise<void>
  /** Count of in-flight {@link stop} calls sharing {@link stopDeadlineAtMs}. */
  private activeStopCalls = 0
  /** Earliest absolute `performance.now()` deadline among active {@link stop} calls so prepare unwind and terminal release share one 10 s budget. */
  private stopDeadlineAtMs?: number
  /** Set by the first {@link release}: from then on {@link advance} and {@link complete} refuse, also while a failed release waits to be run again. */
  private releaseBegun = false
  private acceptedStop?: NodeTestSourceStop
  /** The index of the last declared stop the test paused at as declared, set before its values are captured; {@link explainEarlyExit} explains no failure after it. */
  private reachedStopIndex?: number
  /** The indexes of the declared stops a Bun test paused at outside the cited test ({@link stopInsideCitedTest}, and before the hold's release {@link classifyHoldPause}); {@link bunEarlyExitText} names that when the test then ends before the stop. */
  private readonly stopsPausedOutsideTest = new Set<number>()
  /** The pause of the run's own first-stop breakpoint that held a Bun test when its hold was released ({@link prepareFirstBunStop}): it is outside the cited test whatever its window answers, and {@link captureStop} resumes it ({@link resumeReleasedAtPause}). */
  private releasedAtPause?: NativePause
  /** The latest pause before a Bun test's release that the run's own breakpoint alone made ({@link classifyHoldPause}), while its `node-test.stop-outside-test` waits: journaled once, with `resumed: true` when Codebook resumes it after the release ({@link resumeReleasedAtPause}), or with `resumed: false` once it no longer holds the test without that Continue ({@link settleOwnHoldPause}); a run that ends while it still holds the test (a refusal before or at the release, or a Stop) journals no record of it. */
  private unrecordedOwnPause?: NativePause
  /** The native pause event behind {@link acceptedStop}; a client resume or a different later pause revokes its continuation authority, while a same-frame stack refresh inherits it. */
  private acceptedPause?: NativePause
  private launch?: PreparedOwnedTestLaunch
  /** The sentence of the first result check that refused the run ({@link verifyResult}): the report's own, or, for a Bun run whose report confirmed the cited test, that Bun ran it more than once ({@link bunTestRanAgainRefusal}); {@link reportRefusal} gives it. */
  private refusedByReport?: string
  /** The sentence a Bun run keeps from a pause at a declared stop read after Bun had entered a second test ({@link severalBunTestsEnteredText}) until Bun's report is read: the report then shows another test, or the cited test that Bun ran more than once, and the run's stops stay withdrawn with that sentence ({@link reportRefusal}). A report that confirms the cited test clears it only when no stop was captured inside the test. */
  private refusedAfterSecondTest?: string
  /** For each declared stop a Bun run captured at a pause whose window it read inside the cited test, the attempt of the cited test it paused in: how many tests Bun had entered then. {@link bunTestRanAgainRefusal} compares them with the count at the end. */
  private readonly capturedStopAttempts: Array<BunTestWindow['testsEntered']> =
    []
  /** The sentence a Bun run keeps from a pause at a declared stop whose test window it could not read ({@link unconfirmedBunTestWindowText}): Bun's report shows which test ran, never where a pause came from, so, unlike {@link refusedAfterSecondTest}, no report clears it ({@link reportRefusal}). */
  private refusedUnconfirmedWindow?: string
  /** Why the test bootstrap kept no window of the cited test, as the latest read of the window answered it ({@link readBunTestWindow}): {@link withdrawAtPause} names it in {@link refusedUnconfirmedWindow}, so the learner reads that cause (a `bunfig.toml` test preload that names `bun:test`, for example) rather than only a hook or a timer; `undefined` after a read that found a window, failed, or got any other answer. */
  private windowAbsenceReason?: string
  /** The final continuation while it waits for the process and reads Vitest's report; the release removes the report only once it settled (EN5). */
  private completing?: Promise<unknown>
  /** The read of Bun's report after the test ended before a declared stop ({@link bunEarlyExitText}); the release removes the report only once it settled, as it waits for {@link completing}. */
  private readingEarlyExitReport?: Promise<unknown>
  /** Guards against detaching more than once when Node prints `Waiting for the debugger to disconnect`. */
  private detachedForDisconnectNotice = false
  /** Prevents overlapping V8 context liveness probes when multiple disconnect notices arrive concurrently. */
  private detachNoticeCheckInFlight = false
  /** Tracks a disconnect notice arriving while an earlier probe was in flight so a genuine notice behind a spurious one still runs a follow-up check. */
  private pendingDisconnectNoticeRecheck = false
  /** Records Node's one-time `Waiting for the debugger to disconnect.` stderr notice until detached, released, or proven live by a CDP probe. */
  private sawDisconnectNotice = false
  /** True only while {@link resumeToEnd} waits for exit after a refused final `continue` on `node-native`, permitting a disconnect-notice probe despite `remainsPaused`. */
  private awaitingRefusedFinalContinueExit = false
  /** The adapter's id for the breakpoint of the stop being awaited, from its registration receipt. */
  private ownedBreakpointId?: number
  private advancing = false
  /** The declared stops the debugger could not place while the test stood at an earlier stop, in declared order: the test ran on without them ({@link giveUpUnplacedStop}), and the run resource lists them. */
  readonly stopsNotReached: NodeTestStopNotReached[] = []
  /** Listings whose process group could not be confirmed as ended, each with the retry that releases it; {@link releaseOwned} runs them, and a release fails while one still cannot be confirmed. */
  private readonly unreleasedListings: RetryRunnerListingRelease[] = []
  /** The `node-test.stop-outside-test` records the run journaled already, each by its stop, its tests entered and its resume ({@link recordStopOutsideTest}). */
  private readonly journaledOutsidePauses = new Set<string>()
  /** Why the latest pause at a stop's place (by stop index) that ran while the cited `node-native` test ran did not count, for the error of a run that ends before the stop. */
  private readonly timingDoubts = new Map<number, string>()
  /**
   * While a Bun wait looks at each new pause ({@link looksAtEachPause}), the records of the latest pause, which wait until it is told apart: its `node-test.dap-stopped` and, once its stack was read, its `node-test.frame-checked`.
   * Why it exists: a hook that runs the declared line in a loop pauses there again and again, and a pause Codebook resumes as a repeat of a journaled `node-test.stop-outside-test` record keeps neither ({@link forgetPauseRecords}), so the loop does not spend the events the service keeps (a run's first 10,000) and push the learner's later events out (p3/red-team#1); any other pause's records are journaled before the run's next record ({@link journalPauseRecords}).
   */
  private pendingPauseRecords?: {
    pause: NativePause
    records: Array<{ type: string; detail: unknown }>
  }
  /** Whether a Bun wait looks at each new pause now, so that its records wait until it is told apart ({@link pendingPauseRecords}): {@link captureStop}'s wait for a stop. */
  private looksAtEachPause = false
  /** The debugger's id of the function a Vitest 3 worker keeps to end its calls' limits ({@link prepareWorkerCallRelease}). */
  private workerCallRelease?: Promise<string | undefined>
  /** Whether the run journaled that it ended Vitest 3's worker call limits, or why it could not ({@link journalWorkerCallRelease}). */
  private isWorkerCallReleaseJournaled = false
  /** What became of the timeout that the cited test gives itself, once the run knows it: at Bun's hold, else at the first stop. */
  private ownTimeout?: OwnTimeoutFact
  /** Why the timeouts of a Vitest test could not be switched off ({@link attachWithTimeoutsOff}). */
  private timeoutsOnReason?: string

  /**
   * Journals one event of the run, after the records of a pause that waited until it was told apart ({@link journalPauseRecords}), so the run's events keep the order they happened in.
   * Every event of the run goes through it, the launch's output events included.
   * @param type - The event's type.
   * @param detail - The event's detail.
   * @returns What the journal answers for it (the service's history write for an output event).
   * @example this.record('node-test.bun-hold-reached', { elapsedMs: 120 })
   */
  private readonly record = (type: string, detail?: unknown): unknown => {
    this.journalPauseRecords()
    return this.journal(type, detail)
  }

  constructor(
    private readonly workspace: string,
    private readonly configuration: NodeTestConfiguration,
    private readonly node: string,
    /** Journals one event of the run for the service; the run calls it through {@link record}. */
    private readonly journal: (type: string, detail?: unknown) => unknown,
    /** The article's text of every source the selected node cites; {@link prepareOwned} refuses the run, and {@link prepareFirstBunStop}, {@link advance} and {@link captureStop} end it at a Bun test's release, at a continuation or at a stop, while the editor holds other text for one of them. A trial without an article gives none. */
    private readonly citedSources: ConfiguredDescriptor['sources'],
    /** The execution plan of the run's pre-history check: for Vitest the Vitest root, the Vitest and the filter, for Bun/node-native the working folder and the test's path, which {@link prepareOwned} compares again and launches with. */
    private readonly plan: NodeTestAnyRunPlan,
    /** The private roots the test's output must not carry, frozen for the run and handed to its launch: the service's set (its storage folders, the opened repository, the home folder), else, for a run without a service (the native trial), the opened repository and the home folder. */
    private readonly privateRoots: CauseRoots = causeRootsFor([], workspace),
    /** Optional editor presentation hook reserving the left editor column for the run's live output terminal; absent in plain-Node unit tests. */
    private readonly prepareOutputTerminalPlace?: PrepareOutputTerminalPlace,
  ) {
    this.tracker = vscode.debug.registerDebugAdapterTrackerFactory('*', {
      createDebugAdapterTracker: (session) => {
        if (!this.owner(session)) return
        this.active.set(session.id, session)
        // Every stop of an owned Node test session belongs to the run, so the keyboard stays where Codebook left it.
        codebookStopLedger.ownSession(session.id)
        this.record('node-test.session-started', {
          sessionId: session.id,
          parentId: session.parentSession?.id,
        })
        return {
          onWillReceiveMessage: (message): void => {
            if (message.type !== 'request') return
            const request = message as DebugProtocol.Request
            this.breakpoint?.onRequest(session, request)
            // Adapters need not send `continued` after a client resume or step, so the request itself revokes the captured pause; whether the test runs on is the adapter's answer to it.
            if (RESUME_COMMANDS.has(request.command)) {
              this.pausedSessions.requestResume(session.id, request.seq)
              this.clientResumes.add(session.id)
              this.noteRunOnRequest(session.id, request)
            }
          },
          onDidSendMessage: (message): void => {
            if (message.type === 'response')
              this.onAdapterResponse(session, message as DebugProtocol.Response)
            // The adapter's later news about the owned breakpoint (a pending one it verifies) is read before the editor drops its column.
            this.forwardBreakpointNews(session, message)
            if (
              message.type === 'event' &&
              (message as DebugProtocol.Event).event === 'continued'
            ) {
              this.pausedSessions.resume(session.id)
              this.retryPendingDisconnectNotice()
            }
            if (
              message.type === 'event' &&
              (message as DebugProtocol.Event).event === 'stopped'
            )
              this.onStopped(
                session,
                (message as DebugProtocol.StoppedEvent).body,
              )
          },
          onError: (error) =>
            this.record('node-test.debugger-error', { message: error.message }),
        }
      },
    })
    this.termination = vscode.debug.onDidTerminateDebugSession((session) => {
      this.pausedSessions.resume(session.id)
      this.clientResumes.delete(session.id)
      this.acceptedRunOnRequests.delete(session.id)
      this.unansweredRunOnRequests.delete(session.id)
      codebookStopLedger.forget(session.id)
      if (this.active.delete(session.id))
        this.record('node-test.session-terminated', { sessionId: session.id })
    })
  }

  /**
   * Handles a DAP response from an owned debug session: forwards breakpoint replies, settles pause/step tracking, and retries any deferred `node-native` disconnect-notice probe once an accepted resume clears pause state.
   * Called by the debug adapter tracker registered in the constructor.
   *
   * @param session - Owned debug session emitting the response.
   * @param response - DAP response payload.
   * @example this.onAdapterResponse(session, { request_seq: 12, success: true, command: 'continue', type: 'response', seq: 1 })
   */
  private onAdapterResponse(
    session: vscode.DebugSession,
    response: DebugProtocol.Response,
  ): void {
    this.breakpoint?.onResponse(session, response)
    const wasPaused = this.pausedSessions.remainsPaused(session.id)
    // A resume or step the adapter refused leaves the test paused, so the time a learner's pause still holds it is never counted as running time.
    this.pausedSessions.settleResume(
      session.id,
      response.request_seq,
      response.success === true,
    )
    // Nor does such a request change whether the next pause follows the learner's step.
    this.settleRunOnRequest(session.id, response)
    if (wasPaused && !this.pausedSessions.remainsPaused(session.id))
      this.retryPendingDisconnectNotice()
  }

  /**
   * Keeps one `stopped` event of an owned session as a pause of the run, in arrival order, marks the session paused and journals the pause as `node-test.dap-stopped`; the tracker of every owned session calls it.
   * A test-window run (`vitest-node`, `bun-test`, or `node-native`) also keeps the learner's breakpoints as they stood when the pause arrived ({@link learnerBreakpointsNow}), because an outside-test pause may name no hit id and is then judged by its place. While a test-window wait looks at each new pause ({@link looksAtEachPause}), its `node-test.dap-stopped` waits until the pause is told apart ({@link pendingPauseRecords}), after the records of the pause before it.
   * @param session - The owned session that stopped.
   * @param body - The event's body; a stop that names no thread is no pause the run can read, and is not kept.
   * @example this.onStopped(session, { reason: 'breakpoint', threadId: 1, hitBreakpointIds: [7] })
   */
  private onStopped(
    session: vscode.DebugSession,
    body: DebugProtocol.StoppedEvent['body'],
  ): void {
    if (!Number.isInteger(body.threadId)) return
    this.pausedSessions.pause(session.id)
    const hitBreakpointIds = Array.isArray(body.hitBreakpointIds)
      ? body.hitBreakpointIds.filter((id) => Number.isInteger(id))
      : undefined
    const pause: NativePause = {
      sessionId: session.id,
      threadId: body.threadId!,
      reason: body.reason,
      afterClientResume: this.clientResumes.delete(session.id),
      afterLearnerStep: this.followsLearnerStep(session.id),
      hitBreakpointIds,
      learnerBreakpoints: this.learnerBreakpointsNow(),
    }
    this.stops.push(pause)
    const arrival = {
      type: 'node-test.dap-stopped',
      detail: {
        sessionId: session.id,
        threadId: body.threadId,
        reason: body.reason,
      },
    }
    // While a Bun wait looks at each new pause, its arrival waits until it is told apart, after the earlier pause's records (p3/red-team#1).
    if (this.looksAtEachPause) {
      this.journalPauseRecords()
      this.pendingPauseRecords = { pause, records: [arrival] }
    } else this.record(arrival.type, arrival.detail)
    if (session.id === this.bound?.session.id)
      void this.releaseWorkerCallDeadlines()
  }

  /**
   * Keeps the function that ends the 60-second limits of a Vitest 3 worker's calls ({@link VITEST_WORKER_CALL_RELEASE_EXPRESSION}) in the worker, before the test file runs, and ends the limits of the pause that holds the worker by then; a Vitest that sets no limit is asked nothing.
   * Called by {@link attachOwned} once the debugger is bound to the worker.
   * @param launch - The sealed launch.
   * @example this.prepareWorkerCallRelease(launch)
   */
  private prepareWorkerCallRelease(launch: PreparedOwnedTestLaunch): void {
    if (!('hasWorkerCallDeadlines' in launch)) return
    this.workerCallRelease = awaitResponse(
      this.bound!.cdp.request('Runtime.evaluate', {
        expression: VITEST_WORKER_CALL_RELEASE_EXPRESSION,
      }),
      "the function that ends Vitest's worker call limits",
      this.abort.signal,
      BUN_TEST_WINDOW_READ_TIMEOUT_MS,
    ).then((answer) => answer.result.objectId)
    void this.releaseWorkerCallDeadlines()
  }

  /**
   * Ends the 60-second limits of the calls a paused Vitest 3 worker waits on, so that reading at a pause never fails the run.
   * Why at the pause and not before Codebook's Continue: the learner may continue in the native debugger, and a learner's own breakpoint pauses the worker too.
   * Called by {@link onStopped} for each pause of the bound session, and by {@link prepareWorkerCallRelease}. The run goes on without the answer: when the limits cannot be ended, only pauses of a minute or more can fail the run, as before.
   * @example void this.releaseWorkerCallDeadlines() // journals node-test.worker-call-deadlines { released: 1 } at the run's first pause with a waiting call
   */
  private async releaseWorkerCallDeadlines(): Promise<void> {
    if (!this.workerCallRelease) return
    try {
      const objectId = await this.workerCallRelease
      const answer = await awaitResponse(
        this.bound!.cdp.request('Runtime.callFunctionOn', {
          objectId,
          functionDeclaration: 'function () { return this() }',
          returnByValue: true,
        }),
        "the end of Vitest's worker call limits",
        this.abort.signal,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      )
      const released: unknown = answer.result.value
      if (typeof released !== 'number')
        throw new Error("The test process's timers could not be read.")
      // A pause with no waiting call has nothing to journal.
      if (released > 0) this.journalWorkerCallRelease({ released })
    } catch (error) {
      this.journalWorkerCallRelease({
        reason: this.sanitizeWindowReadError(error, ''),
      })
    }
  }

  /**
   * Journals the first answer of {@link releaseWorkerCallDeadlines} alone, so a hook that pauses again and again spends one of the run's events on it.
   * @param detail - How many limits ended, or why they could not be.
   * @example this.journalWorkerCallRelease({ released: 1 })
   */
  private journalWorkerCallRelease(
    detail: { released: number } | { reason: string },
  ): void {
    // A run that ended meanwhile has nothing left to protect.
    if (this.isWorkerCallReleaseJournaled || this.abort.signal.aborted) return
    this.isWorkerCallReleaseJournaled = true
    this.record('node-test.worker-call-deadlines', detail)
  }

  /**
   * Notes a resume or step request the editor sent to an owned session, with whether it is the learner's step, until the adapter answers it ({@link settleRunOnRequest}): Codebook only ever sends a plain Continue, so any other request to run on is the learner's.
   * Why it exists: only the adapter's answer tells whether a request ran the test on, so a request alone must not change whether the next pause follows the learner's step: a Continue refused while the learner's accepted step still ran, or the learner's step refused while the thread ran, made the run resume the learner's pause or hold its own (Cycle 0157 /gstack-ship pass 1).
   * Called by the tracker of every owned session for each request to run on ({@link RESUME_COMMANDS}).
   * @param sessionId - The session the request was sent to.
   * @param request - The request: its sequence number, which the adapter's answer names, and its command.
   * @example this.noteRunOnRequest('owned-bun-session', { seq: 90, command: 'next' }) // the learner's Step Over, waiting for its answer
   */
  private noteRunOnRequest(
    sessionId: DebugSessionId,
    request: Pick<DebugProtocol.Request, 'seq' | 'command'>,
  ): void {
    const unanswered =
      this.unansweredRunOnRequests.get(sessionId) ?? new Map<number, boolean>()
    unanswered.set(request.seq, request.command !== 'continue')
    this.unansweredRunOnRequests.set(sessionId, unanswered)
  }

  /**
   * Settles a resume or step request with the adapter's answer: an accepted step makes the session's later pauses follow the learner's step, an accepted Continue ends that, also for an older step that still waits for its answer ({@link followsLearnerStep}), and a refused request changes nothing, as if it had not been sent; nor does the answer to an older request (by sequence number) than the newest one the adapter accepted.
   * Why the order: a Continue can reach a breakpoint of the learner's before its answer arrives, so the learner can step from there and the step's answer can come first; that older Continue's late answer cleared the step, and Codebook took the step's landing on its own breakpoint for a pause it may resume (Cycle 0157 /gstack-ship pass 2).
   * Called by the tracker of every owned session for each response, also one to any other request, which changes nothing.
   * @param sessionId - The session that answered.
   * @param response - The adapter's answer: the sequence number of the request it answers and whether it succeeded.
   * @example
   * this.settleRunOnRequest('owned-bun-session', { request_seq: 91, success: false }) // a Continue refused while the learner's step ran: the step still counts
   * this.settleRunOnRequest('owned-bun-session', { request_seq: 92, success: true }) // a Continue accepted after the learner's step 93 was: the step still counts
   * this.settleRunOnRequest('owned-bun-session', { request_seq: 90, success: true }) // the late answer to a step older than the accepted Continue 91: changes nothing
   */
  private settleRunOnRequest(
    sessionId: DebugSessionId,
    response: Pick<DebugProtocol.Response, 'request_seq' | 'success'>,
  ): void {
    const unanswered = this.unansweredRunOnRequests.get(sessionId)
    const isLearnerStep = unanswered?.get(response.request_seq)
    // An answer to any other request changes nothing.
    if (!unanswered || isLearnerStep === undefined) return
    unanswered.delete(response.request_seq)
    // A refused request left the test where it was.
    if (!response.success) return
    const newest = this.acceptedRunOnRequests.get(sessionId)
    // The adapter already accepted a newer request, which the session's state follows.
    if (newest !== undefined && newest.seq > response.request_seq) return
    this.acceptedRunOnRequests.set(sessionId, {
      seq: response.request_seq,
      isLearnerStep,
    })
  }

  /**
   * Tells whether a pause that a session reports now follows the learner's step ({@link NativePause.afterLearnerStep}): the newest resume or step request the adapter accepted was a step, or a step sent after that request (or before the adapter accepted any) still waits for its answer, which an adapter may send after the pause the step led to (fail closed: the pause stays the learner's).
   * Why only a newer step: a step can lead to a pause before the adapter answers it, and the learner can press Continue there and have it accepted first; counted while it still waited, the older step made the next pause of Codebook's own breakpoint the learner's, and the run waited for a Continue nobody had a reason to press (Cycle 0157 /gstack-ship pass 3).
   * Called by {@link onStopped} for each pause.
   * @param sessionId - The session that paused.
   * @returns `true` from the adapter's acceptance of the learner's step until it accepts a newer Continue, and while a step of the learner sent after the newest accepted request waits for its answer; `false` otherwise, also while only a step older than that request waits for its answer.
   * @example
   * this.followsLearnerStep('owned-bun-session') // => true after the learner's accepted Step Over, though a Continue sent while it ran was refused, or an older Continue was accepted after it
   * this.followsLearnerStep('owned-bun-session') // => false once the adapter accepted the learner's Continue 91 while their Step Over 90 still waits for its answer
   */
  private followsLearnerStep(sessionId: DebugSessionId): boolean {
    const newest = this.acceptedRunOnRequests.get(sessionId)
    // An accepted step makes every later pause follow it until the adapter accepts a newer request.
    if (newest?.isLearnerStep === true) return true
    // A step that waits for its answer counts only when it was sent after the newest accepted request, which ran the test on past an older step's landing.
    return [...(this.unansweredRunOnRequests.get(sessionId) ?? [])].some(
      ([seq, isLearnerStep]) =>
        isLearnerStep && (newest === undefined || seq > newest.seq),
    )
  }

  /**
   * Journals the records a pause kept while it waited to be told apart ({@link pendingPauseRecords}), in the order they happened.
   * Called by {@link record} before every other event of the run, by {@link onStopped} when a later pause arrives, and by {@link captureStop} when its wait ends.
   * @example this.journalPauseRecords() // journals the node-test.dap-stopped and node-test.frame-checked of the learner's pause the wait looked at last
   */
  private journalPauseRecords(): void {
    const pending = this.pendingPauseRecords
    if (!pending) return
    this.pendingPauseRecords = undefined
    for (const { type, detail } of pending.records) this.journal(type, detail)
  }

  /**
   * Journals one record of a look at a pause: kept with the pause's other records while they wait until it is told apart ({@link pendingPauseRecords}), else journaled now.
   * Called by {@link examinePause} for `node-test.frame-checked`.
   * @param pause - The pause looked at.
   * @param type - The record's type.
   * @param detail - The record's detail.
   * @example this.recordOfPause(pause, 'node-test.frame-checked', { index: 0, exact: true, … })
   */
  private recordOfPause(
    pause: NativePause,
    type: string,
    detail: unknown,
  ): void {
    const pending = this.pendingPauseRecords
    // A pause whose records wait keeps this one with them, in order.
    if (pending?.pause === pause) pending.records.push({ type, detail })
    else this.record(type, detail)
  }

  /**
   * Drops the records a pause kept while it waited to be told apart, for a pause Codebook resumes as a repeat of an already journaled `node-test.stop-outside-test` record (the same stop, tests entered and resume): a hook that runs the declared line in a loop then spends no events of its own beyond its first pause's (p3/red-team#1).
   * Called by {@link stopInsideCitedTest} for such a pause.
   * @param pause - The pause Codebook resumes.
   * @example this.forgetPauseRecords(pause) // the hook's 2nd pause at slug.ts:3:3 journals no node-test.dap-stopped or node-test.frame-checked
   */
  private forgetPauseRecords(pause: NativePause): void {
    if (this.pendingPauseRecords?.pause === pause)
      this.pendingPauseRecords = undefined
  }

  /**
   * Reads the learner's enabled source breakpoints that are not the run's own and can pause, on a line a stop is declared at or on a later line of the current stop's statement, at the moment a pause arrives, as the Bun server route does: a logpoint (a breakpoint with a log message) logs its message instead of pausing, so no pause is ever its, and a pause is judged by its place only in a declared stop's statement ({@link learnerHeldBreakpointAt}), so no other breakpoint is kept.
   * Why it exists: the pause is judged after its stack was read, and the learner may remove the breakpoint that made it meanwhile; a hook that pauses at a declared stop again and again keeps a copy of those few breakpoints with each pause, not of every breakpoint the learner set. Called by {@link onStopped} for every pause.
   * @returns The place of each enabled source breakpoint of the learner that can pause where a declared stop stands.
   * @example this.learnerBreakpointsNow() // => [{ file: '/repo/packages/app/src/slug.ts', line: 3 }] for a stop declared on line 3, without the learner's logpoint there or their breakpoint on line 9
   */
  private learnerBreakpointsNow(): LearnerBreakpointPlace[] {
    const ownedId = this.breakpoint?.breakpoint?.id
    // Only a breakpoint in a declared stop's statement can be compared with a pause's place (p3/outside-voice#9).
    const declaredLines = new Set(
      this.launch?.stops.map((stop) => stop.source.line),
    )
    // A logpoint never pauses, so it cannot have made a pause that names no hit id (p3/adversarial-native#5).
    const isStopLine = (line: OneBasedLine): boolean =>
      declaredLines.has(line) || this.stopLineRule?.accepts(line) === true
    return vscode.debug.breakpoints.flatMap((candidate) =>
      candidate instanceof vscode.SourceBreakpoint &&
      candidate.enabled &&
      !candidate.logMessage &&
      candidate.id !== ownedId &&
      isStopLine(candidate.location.range.start.line + 1)
        ? [
            {
              file: resolve(candidate.location.uri.fsPath),
              line: candidate.location.range.start.line + 1,
              ...((candidate.condition || candidate.hitCondition) && {
                isConditional: true as const,
              }),
            },
          ]
        : [],
    )
  }

  /** Acquires the exact checked test and waits for its native source breakpoint and variable scope. @example const sourceStop = await run.prepare() */
  prepare(): Promise<NodeTestSourceStop> {
    if (this.preparation) return this.preparation
    this.preparation = this.prepareOwned().catch(async (error: unknown) => {
      // A failure once the first stop was reached (while its values are captured, or later) has another cause than the test's exit.
      const failure =
        this.reachedStopIndex === undefined
          ? await this.explainEarlyExit(error, 1)
          : error
      await this.release()
      throw nodeTestVitestFailure(failure)
    })
    return this.preparation
  }

  /**
   * Checks, launches and attaches the cited test up to its first declared stop; the work behind {@link prepare}, which releases everything when this rejects. A Bun test's working folder and its `bunfig.toml` ({@link verifyBunTestWorkingFolder}), then its cited test path and `testHash` ({@link verifyBunTestFile}), are compared with the plan once more right before Bun starts, after the second Bun lookup and the output terminal's wait; the run's cancellation is read last, so a run stopped or its output closed during those checks starts no test process.
   * @returns The first declared stop, captured at its native pause.
   * @throws A `SOURCE_CHANGED` {@link StudyError} before the test runner is asked anything while the editor holds other text for a cited source than the article cites; a changed plan's `INVALID_CONFIGURATION` {@link StudyError} before Bun starts when a Bun test's working folder, its `bunfig.toml` or its test file (the cited path's real file, or that file's bytes) changed since the plan; the cancellation's reason before the test process starts once it fired; otherwise the failure of the check, the launch, the attach or the wait that failed.
   * @example
   * ```ts
   * this.preparation = this.prepareOwned() // => the stop at theme.ts:1:14 with its variables and facts
   * ```
   */
  private async prepareOwned(): Promise<NodeTestSourceStop> {
    // The debugger is started without saving, so the editor would show unsaved lines at a pause while the test executes the saved file: refused first, before the listing, the terminal, the test and the debugger.
    assertConfiguredSourceDocuments(
      this.workspace,
      this.citedSources,
      vscode.workspace.textDocuments,
    )
    const launch = (this.launch = await this.prepareLaunch())
    // Each wait below has a bound of its own and names what it waited for, so only the run's cancellation ends them together.
    const { signal } = this.abort
    signal.throwIfAborted()
    const onClosedByLearner = (): void => {
      this.record('node-test.output-surface-closed')
      this.abort.abort(
        new Error('Owned Node test output surface closed during capture.'),
      )
    }
    const openedTerminal = await openNodeTestOutputTerminal({
      runId: this.id,
      editor: vscode,
      signal,
      createTerminal: (location, onPlacementTerminalClosed) =>
        new NodeTestOutputTerminal(
          this.id,
          vscode,
          () => {
            onPlacementTerminalClosed?.()
            onClosedByLearner()
          },
          location,
        ),
      preparePlace: this.prepareOutputTerminalPlace,
      onClosedByLearner,
      releaseBound: () => ({
        timeoutMs: this.remainingTerminalReleaseMs(performance.now()),
      }),
      onPlacementFallback: (error) => {
        this.record('node-test.output-surface-placement-fallback', {
          cause: sanitizeCause(error, this.privateRoots),
        })
      },
    })
    this.outputTerminal = openedTerminal.terminal
    this.releaseOutputTerminalPlace = openedTerminal.release
    this.leaveOutputToWindow = openedTerminal.leaveToWindow
    if (openedTerminal.terminalName !== undefined)
      this.record('node-test.output-surface-ready', {
        terminal: openedTerminal.terminalName,
      })
    await this.verifyLaunchBeforeSpawn(launch, signal)
    // Read last, with nothing awaited from here to the spawn: a Stop or a closed output during the checks above starts no test process, its bunfig.toml preloads and test file included.
    signal.throwIfAborted()
    this.owned = await launchNodeTest(
      // The private roots are hidden in every chunk of the test's output before the terminal, the journal and the history see it.
      {
        ...launch,
        privateRoots: this.privateRoots,
        ...(this.isFollowedNodeRun
          ? {
              onDebuggerDisconnectNotice: (): void => {
                this.onDebuggerDisconnectNotice()
              },
            }
          : {}),
      },
      this.node,
      this.record,
      (event) => {
        if (!this.outputTerminal)
          throw new Error('Owned Node test output terminal was closed.')
        this.outputTerminal.write(event)
        return Promise.resolve(this.record('node-test.output', event)).then(
          () => undefined,
        )
      },
      signal,
    )
    const endpoint = await this.owned.inspectorEndpoint(signal)
    signal.throwIfAborted()
    // Bun has no entry pause: its first stop is armed once the test file has loaded, behind the test bootstrap's hold.
    if (launch.runner === 'bun-test') {
      await this.attachOwned(launch, endpoint, signal)
      return this.prepareFirstBunStop(launch)
    }
    // Vitest, Node's own runner, Jest and Mocha all wait at their --inspect-brk entry pause, so the first stop is armed before any module loads.
    this.addStopBreakpoint(launch.stops[0]!)
    await ('windowToken' in launch
      ? this.attachOwned(launch, endpoint, signal)
      : this.attachWithTimeoutsOff(launch, endpoint, signal))
    return this.prepareFirstVitestStop(launch, signal)
  }

  /**
   * Records Node's one-time `Waiting for the debugger to disconnect.` stderr notice as sticky until detached, released, or proven live, then probes and detaches once eligible.
   * Called via {@link launchNodeTest}'s `onDebuggerDisconnectNotice` hook for `adapter: "node-native"`.
   *
   * @example this.onDebuggerDisconnectNotice()
   */
  private onDebuggerDisconnectNotice(): void {
    if (this.detachedForDisconnectNotice || this.releaseBegun) return
    this.sawDisconnectNotice = true
    void this.detachForDebuggerDisconnectNotice()
  }

  /**
   * Retries a deferred `node-native` disconnect-notice probe once the debug session binds or clears pause state.
   * Called by {@link attachOwned}, {@link onAdapterResponse}, and the `continued` event handler in the debug adapter tracker.
   *
   * @example this.retryPendingDisconnectNotice()
   */
  private retryPendingDisconnectNotice(): void {
    if (!this.sawDisconnectNotice || this.detachNoticeCheckInFlight) return
    void this.detachForDebuggerDisconnectNotice()
  }

  /**
   * Reports whether the run is currently eligible to probe and detach on a `node-native` debugger-disconnect notice: not already detached, release not begun, debug session bound and active, and either not paused or waiting on exit after a refused final `continue`.
   * Called by {@link detachForDebuggerDisconnectNotice}.
   *
   * @returns `true` when probing/detaching is permitted.
   * @example this.canDetachForDisconnectNotice()
   */
  private canDetachForDisconnectNotice(): boolean {
    return (
      !this.detachedForDisconnectNotice &&
      !this.releaseBegun &&
      this.bound !== undefined &&
      this.active.size > 0 &&
      (this.awaitingRefusedFinalContinueExit ||
        !this.pausedSessions.remainsPaused(this.bound.session.id))
    )
  }

  /**
   * Selects the active root debug sessions (falling back to all active sessions) to stop when detaching on a verified disconnect notice.
   * Called by {@link detachDisconnectTargets}.
   *
   * @returns Active debug sessions to stop.
   * @example this.disconnectNoticeTargets()
   */
  private disconnectNoticeTargets(): vscode.DebugSession[] {
    const sessions = [...this.active.values()]
    const roots = sessions.filter((session) => !session.parentSession)
    return roots.length > 0 ? roots : sessions
  }

  /**
   * Latches `detachedForDisconnectNotice`, closes the bound CDP connection, and stops the active root debug sessions once the V8 context has been verified ended.
   * Called by {@link detachForDebuggerDisconnectNotice}.
   *
   * @param bound - Bound session whose context was verified ended.
   * @example await this.detachDisconnectTargets(bound)
   */
  private async detachDisconnectTargets(
    bound: NonNullable<OwnedNodeTestRun['bound']>,
  ): Promise<void> {
    const targets = this.disconnectNoticeTargets()
    if (targets.length === 0) return
    this.detachedForDisconnectNotice = true
    this.sawDisconnectNotice = false
    bound.cdp.close()
    await Promise.allSettled(
      targets.map((session) => vscode.debug.stopDebugging(session)),
    )
  }

  /**
   * Applies the outcome of a disconnect-notice liveness probe: detaches when the context has ended and detachment is allowed, or preserves {@link sawDisconnectNotice} if a pause arrived while the probe was in flight so a later resume or refused-continue exit still retries.
   * Called by {@link detachForDebuggerDisconnectNotice}.
   *
   * @param bound - Bound debug session probed.
   * @param contextEnded - Whether the CDP probe confirmed the V8 context ended.
   * @example await this.applyDisconnectProbeOutcome(bound, true)
   */
  private async applyDisconnectProbeOutcome(
    bound: NonNullable<OwnedNodeTestRun['bound']>,
    contextEnded: boolean,
  ): Promise<void> {
    if (!contextEnded) return
    if (this.bound === bound && this.canDetachForDisconnectNotice()) {
      await this.detachDisconnectTargets(bound)
      return
    }
    if (!this.detachedForDisconnectNotice && !this.releaseBegun)
      this.sawDisconnectNotice = true
  }

  /**
   * Detaches the native debugger once a finished `node --test --inspect-brk` process writes Node's `Waiting for the debugger to disconnect` notice AND a short-timeout CDP liveness probe confirms the target V8 context has ended.
   * Keeps {@link sawDisconnectNotice} set while unbound or paused so bind/resume transitions retry automatically; clears it once probed live, and preserves it if the probe confirmed termination while a pause deferred detachment.
   * Called by {@link onDebuggerDisconnectNotice}, {@link retryPendingDisconnectNotice}, and {@link waitForExitAfterRefusedContinue}.
   *
   * @example await this.detachForDebuggerDisconnectNotice()
   */
  private async detachForDebuggerDisconnectNotice(): Promise<void> {
    if (this.detachNoticeCheckInFlight) {
      this.pendingDisconnectNoticeRecheck = true
      return
    }
    if (!this.canDetachForDisconnectNotice()) return
    const bound = this.bound!
    this.sawDisconnectNotice = false
    this.detachNoticeCheckInFlight = true
    try {
      const contextEnded = await isNodeNativeContextEnded(
        bound.cdp,
        NODE_NATIVE_DISCONNECT_PROBE_TIMEOUT_MS,
      )
      await this.applyDisconnectProbeOutcome(bound, contextEnded)
    } finally {
      const shouldRecheck = this.pendingDisconnectNoticeRecheck
      this.detachNoticeCheckInFlight = false
      this.pendingDisconnectNoticeRecheck = false
      if (shouldRecheck && this.canDetachForDisconnectNotice())
        void this.detachForDebuggerDisconnectNotice()
    }
  }

  /**
   * Re-verifies runner-specific pre-spawn invariants right before spawning the test process (after the output terminal opens): Bun working folder/`bunfig.toml`/test hash, `node-native` working folder/test hash, or Vitest explicit `config`, `packageRoot`, and Vitest 3 sibling workspace basis ({@link verifyFrozenExplicitVitestInputs}).
   * Called by {@link prepareOwned}.
   *
   * @param launch - Sealed test launch.
   * @param signal - The run's cancellation.
   * @example await this.verifyLaunchBeforeSpawn(launch, signal)
   */
  private async verifyLaunchBeforeSpawn(
    launch: PreparedOwnedTestLaunch,
    signal: AbortSignal,
  ): Promise<void> {
    if (launch.runner === 'bun-test') {
      await verifyBunTestWorkingFolder(launch, signal)
      await verifyBunTestFile(launch, this.configuration)
      return
    }
    if (launch.runner === 'node-native') {
      await verifyNodeNativeTestWorkingFolder(launch, signal)
      await verifyNodeNativeTestFile(launch, this.configuration)
      return
    }
    if ('readFiles' in launch)
      return verifyPackageTestFiles(launch, this.configuration)
    if (
      launch.explicitConfig !== undefined ||
      launch.explicitPackageRoot !== undefined ||
      launch.explicitWorkspaceBasis !== undefined
    )
      await verifyFrozenExplicitVitestInputs(
        launch.workspace,
        launch.testFile,
        launch,
      )
  }

  /**
   * Seals the run's test command right before its launch: `bun test` for a Bun plan, `node --test` for a `node-native` plan, or Vitest after its file listings.
   * @returns The sealed command.
   * @throws Every refusal of the sealing step.
   * @example const launch = await this.prepareLaunch()
   */
  private prepareLaunch(): Promise<PreparedOwnedTestLaunch> {
    const plan = this.plan
    if (plan.runner === 'bun-test')
      return prepareBunTestLaunch(this.workspace, this.configuration, plan)
    if (plan.runner === 'node-native')
      return prepareNodeNativeTestLaunch(
        this.workspace,
        this.configuration,
        plan,
      )
    if ('readFiles' in plan)
      return preparePackageTestLaunch(this.workspace, this.configuration, plan)
    return this.prepareVitestLaunch(plan)
  }

  /**
   * Seals the Vitest command of the run after Vitest's listings, each of which ends within its own time ({@link listVitestTestFiles}).
   * @param plan - The run's Vitest plan.
   * @returns The sealed Vitest command.
   * @throws The listings' failures and every refusal of {@link prepareNodeTestLaunch}.
   * @example const launch = await this.prepareVitestLaunch(plan) // => { vitestRoot: '/repo', program: '/repo/node_modules/vitest/vitest.mjs', … }
   */
  private prepareVitestLaunch(
    plan: NodeTestExecutionPlan,
  ): Promise<PreparedNodeTestLaunch> {
    return prepareNodeTestLaunch(
      this.workspace,
      this.configuration,
      (request) =>
        listVitestTestFiles({
          ...request,
          node: this.node,
          signal: this.abort.signal,
          // A failed release is journaled with its group and folder. A listing that failed keeps its own reason; a listing that finished but whose process group could not be confirmed as ended refuses the run, so the test is not started.
          onReleaseFailed: (failure, retryRelease) => {
            this.record('node-test.vitest-listing-not-released', failure)
            this.unreleasedListings.push(retryRelease)
            // The launch's root claim re-check hears of it too, so it refuses instead of reading a clean failure.
            request.onReleaseFailed?.(failure, retryRelease)
          },
        }),
      plan,
    )
  }

  /**
   * Attaches the debugger to a Vitest test with the timeouts that its file gives its tests switched off: a breakpoint whose condition never pauses gives Vitest the run's limit in their place ({@link findVitestOwnTimeoutPlace}).
   * Why a connection of its own comes first: Vitest waits for a debugger before it loads anything, and js-debug lets it run on before Codebook can use js-debug's connection, so a first stop in the test file itself came too late for the change (measured with js-debug 1.151 and Vitest 3.0 to 5.1). It closes once js-debug's connection holds the breakpoint too. It changes nothing before the process proved to be the run's own.
   * Called by {@link prepareOwned}. A run that cannot switch them off goes on; {@link readVitestOwnTimeout} reads at the first stop what became of the test's.
   * @param launch - The sealed Vitest command.
   * @param endpoint - The inspector the process announced.
   * @param signal - The run's cancellation.
   * @throws What {@link attachOwned} throws, and the signal's reason once it aborted.
   * @example await this.attachWithTimeoutsOff(launch, 'ws://127.0.0.1:9229/…', signal)
   */
  private async attachWithTimeoutsOff(
    launch: PreparedNodeTestLaunch,
    endpoint: string,
    signal: AbortSignal,
  ): Promise<void> {
    const opening = Cdp.connect(endpoint, () => undefined)
    /** Ends the wait for one answer of the change with the attach: a debugger that answers nothing holds no stop. */
    const answered = <Answer>(answer: Promise<Answer>): Promise<Answer> =>
      awaitResponse(
        answer,
        "the change of the test's own timeouts",
        signal,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      )
    /** Runs one step of the change, whose failure only leaves the timeouts on. */
    const attempt = <Result>(
      step: () => Promise<Result>,
    ): Promise<Result | undefined> =>
      step().catch((error: unknown) => {
        signal.throwIfAborted()
        this.timeoutsOnReason = this.sanitizeWindowReadError(error, '')
        return undefined
      })
    try {
      const place = await attempt(async () => {
        const early = await answered(opening)
        await answered(
          verifyNodeTestInspectorOwnership(
            early,
            launch.vitestRoot,
            this.owned!.processGroup!,
            signal,
            () => this.abort.signal.throwIfAborted(),
          ),
        )
        const found = await findVitestOwnTimeoutPlace(launch.program, signal)
        if (!found)
          throw new Error(
            'This version of Vitest sets its timeouts in a way Codebook does not know.',
          )
        await answered(early.request('Debugger.enable', {}))
        await answered(early.request('Debugger.setBreakpointByUrl', found))
        return found
      })
      // A Stop, a closed output or the budget's end during the change starts no debugger.
      signal.throwIfAborted()
      await this.attachOwned(launch, endpoint, signal)
      if (place)
        await attempt(() =>
          answered(
            this.bound!.cdp.request('Debugger.setBreakpointByUrl', place),
          ),
        )
    } finally {
      // Also a connection that opens only after the wait for it ended.
      void opening.then(
        (early) => early.close(),
        () => undefined,
      )
    }
  }

  /**
   * Reads at a Vitest test's first stop what became of its own timeout, in the paused frame where Vitest keeps its state in another context (`vmThreads`, `vmForks`).
   * Called by {@link captureStop}. Bun's hold and Node's window tell it otherwise.
   * @param index - The stop's index: a later stop has the first one's answer.
   * @param frameId - The paused frame.
   * @throws When the run was cancelled.
   * @example await this.readVitestOwnTimeout(0, 1) // this.ownTimeout is { offMs: 300 } for test('adds', body, 300)
   */
  private async readVitestOwnTimeout(
    index: number,
    frameId: DebugFrameId,
  ): Promise<void> {
    if (this.tracksTestWindow || index > 0) return
    let answer: unknown
    try {
      answer = await this.evaluateInTest(
        VITEST_OWN_TIMEOUT_EXPRESSION,
        "what became of the test's own timeout",
        this.abort.signal,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      )
      if (answer === 'no worker')
        answer = Reflect.get(
          Object(
            await awaitResponse(
              this.bound!.session.customRequest('evaluate', {
                expression: VITEST_OWN_TIMEOUT_EXPRESSION,
                frameId,
                context: 'variables',
              }),
              "what became of the test's own timeout",
              this.abort.signal,
              BUN_TEST_WINDOW_READ_TIMEOUT_MS,
            ),
          ),
          'result',
        )
    } catch {
      this.abort.signal.throwIfAborted()
    }
    const fact = vitestOwnTimeoutOf(answer)
    if (fact)
      this.keepOwnTimeout(
        fact,
        this.timeoutsOnReason ??
          'Vitest did not say what became of the timeout of this test.',
      )
  }

  /**
   * Keeps what Node's test bootstrap says at a pause about the cited test's own timeout; a window that could not be read says nothing certain.
   * Called by {@link stopInsideCitedNodeNativeTest}.
   * @param testWindow - The window at the pause.
   * @example this.keepNodeOwnTimeout({ …, ownTimeoutOffMs: 300 }) // this.ownTimeout is { offMs: 300 }
   */
  private keepNodeOwnTimeout(
    testWindow: NodeNativeTestWindow | undefined,
  ): void {
    if (testWindow === undefined)
      this.keepOwnTimeout(
        { countsPauses: true },
        "The test bootstrap could not follow the test, so it changed no timeout of the test's.",
      )
    else if (testWindow.ownTimeoutOffMs !== undefined)
      this.keepOwnTimeout({ offMs: testWindow.ownTimeoutOffMs }, '')
  }

  /**
   * Keeps what Bun's test bootstrap says at the hold about the cited test's own timeout.
   * Called by {@link waitForBunHold}, while the tests are held.
   * @param answer - The fact, why Bun kept every timeout, or `null` for a test without one.
   * @example this.keepBunOwnTimeout({ offMs: 300 })
   */
  private keepBunOwnTimeout(answer: unknown): void {
    if (answer === null || answer === undefined) return
    this.keepOwnTimeout(
      ownTimeoutFactSchema.safeParse(answer).data ?? { countsPauses: true },
      typeof answer === 'string'
        ? answer
        : 'Codebook changes only the timeout of a plain test() without a done parameter.',
    )
  }

  /**
   * Gives what a captured stop says beside its place and its values, as an object to spread, so a stop with nothing to say gains no key.
   * Called by {@link captureStop}.
   * @param target - The candidate the stop is captured from.
   * @returns `attribution` for a stop that counts by its timing, and `ownTimeout` for a test with a timeout of its own.
   * @example this.notedFactsOf({ attribution: 'timing' }) // => { attribution: 'timing' }
   */
  private notedFactsOf(
    target: Pick<NodeTestSourceStop, 'attribution'>,
  ): Pick<NodeTestSourceStop, 'attribution' | 'ownTimeout'> {
    return {
      ...timingAttributionOf(target),
      ...(this.ownTimeout && { ownTimeout: this.ownTimeout }),
    }
  }

  /**
   * Keeps what became of the cited test's own timeout for every stop the run captures, and says in the run's events why pauses count, when they do.
   * Called once the run knows it, before the first stop is captured; the first answer stays.
   * @param fact - What became of it.
   * @param onReason - Why it could not be switched off, for the events.
   * @example this.keepOwnTimeout({ countsPauses: true }, 'bun:test imported before the bootstrap')
   */
  private keepOwnTimeout(fact: OwnTimeoutFact, onReason: string): void {
    if (this.ownTimeout) return
    this.ownTimeout = fact
    if ('countsPauses' in fact)
      this.record('node-test.own-timeouts-count-pauses', { reason: onReason })
  }

  /**
   * Starts the run's `pwa-node` attach to the announced inspector and binds the session whose target is the launched test process ({@link bindOwnedNodeTestDebugSession}); a Bun test's attach adds the bootstrap's skipped frames and the source-map overrides of {@link bunTestAttachOptions}.
   * A failed binding is tried again until the budget ends, except a Bun test's process that runs in another folder than its working folder ({@link NodeTestInspectorFolderError}): Bun loads the test file while the debugger attaches, so a `process.chdir()` at load time moved it there, and the run ends at once ({@link bunFolderChangedRefusal}). A Vitest worker is still held at its entry pause and is tried again.
   * @param launch - The sealed command: its folders name the attach's and the binding's working directory.
   * @param endpoint - The inspector the process announced.
   * @param signal - The run's cancellation.
   * @throws When the editor refuses the attach, a Bun test's process runs in another folder than its working folder, the test process exited, or no session binds within the budget.
   * @example await this.attachOwned(launch, 'ws://127.0.0.1:9229/…', signal)
   */
  /**
   * Returns runner-specific `pwa-node` attach options (Bun source-map overrides and skipped frames, or `node-native` skipped preload/reporter frames).
   * Called by {@link attachOwned}.
   *
   * @param launch - Sealed test launch.
   * @returns Extra debug configuration properties.
   * @example this.attachOptionsFor(launch)
   */
  private attachOptionsFor(
    launch: PreparedOwnedTestLaunch,
  ): Record<string, unknown> {
    if (launch.runner === 'bun-test') return bunTestAttachOptions(launch)
    if (launch.runner === 'node-native')
      return {
        skipFiles: [
          '<node_internals>/**',
          BASELINE_TIER_OFF_PRELOAD,
          NODE_NATIVE_TEST_BOOTSTRAP,
          NODE_NATIVE_TEST_REPORTER,
        ],
      }
    if ('readFiles' in launch)
      return {
        // Jest gives the code it transforms the name of the source file: without this pause the debugger stops in the transformed code, at the source's line number, before it knows the map.
        pauseForSourceMap: true,
        skipFiles: [
          '<node_internals>/**',
          BASELINE_TIER_OFF_PRELOAD,
          PACKAGE_TEST_RUNNER_BOOTSTRAPS[launch.runner],
        ],
      }
    return {}
  }

  private async attachOwned(
    launch: PreparedOwnedTestLaunch,
    endpoint: string,
    signal: AbortSignal,
  ): Promise<void> {
    const started = await vscode.debug.startDebugging(
      vscode.workspace.getWorkspaceFolder(vscode.Uri.file(launch.workspace)),
      {
        name: this.name,
        type: 'pwa-node',
        request: 'attach',
        websocketAddress: endpoint,
        cwd: launch.workspace,
        restart: false,
        autoAttachChildProcesses: false,
        continueOnAttach: false,
        sourceMaps: true,
        ...this.attachOptionsFor(launch),
        internalConsoleOptions: 'neverOpen',
        timeout: NODE_TEST_ATTACH_TIMEOUT_MS,
      },
      // Without this the editor saves every modified editor of the learner as the session starts; a learner's document is saved by the learner alone.
      { suppressSaveBeforeStart: true },
    )
    signal.throwIfAborted()
    if (!started)
      throw new Error('Native Node debugger refused the owned attach.')
    // The test runs in the folder it was started in (Vitest's root, or Bun/node-native's working folder); the debugger's attach stays bound to the opened checkout.
    const workingDirectory =
      'workingFolder' in launch ? launch.workingFolder : launch.vitestRoot
    this.bound = await waitUntil(
      () => this.bindTestSession(launch, workingDirectory, signal),
      'owned native Node test debugger',
      NODE_TEST_ATTACH_TIMEOUT_MS,
      signal,
    )
    this.record('node-test.worker-verified', {
      sessionId: this.bound.session.id,
      identity: this.bound.identity,
    })
    this.prepareWorkerCallRelease(launch)
    this.retryPendingDisconnectNotice()
  }

  /**
   * Looks once through the editor's sessions for the one whose target is the launched test process, and binds it; called by {@link attachOwned} until one is bound.
   * @param launch - The sealed command.
   * @param workingDirectory - The folder the test was started in, which the process must still run in.
   * @param signal - The run's cancellation.
   * @returns The bound session, or `undefined` while none is the launched test's.
   * @throws When a Bun test's process runs in another folder than its working folder, the test process exited, or the run was cancelled.
   * @example await this.bindTestSession(launch, '/repo/packages/app', signal)
   */
  private async bindTestSession(
    launch: PreparedOwnedTestLaunch,
    workingDirectory: string,
    signal: AbortSignal,
  ): Promise<BoundNodeTestSession | undefined> {
    let folderRefusal: Error | undefined
    for (const session of this.active.values()) {
      // A session without a parent is taken as js-debug's target-less attach root and never asked (its requestCDPProxy never answers).
      if (!isDebugTargetSession(session)) continue
      try {
        return await bindOwnedNodeTestDebugSession(
          session,
          this.id,
          workingDirectory,
          this.owned!.processGroup!,
          signal,
          (sessionId) => this.assertActive(sessionId),
        )
      } catch (error) {
        if (signal.aborted) throw error
        // A Bun test's own process that runs in another folder moved there while its file loaded: every later read finds that folder, so it is not asked again.
        if (
          launch.runner === 'bun-test' &&
          error instanceof NodeTestInspectorFolderError
        )
          folderRefusal = this.bunFolderChangedRefusal(
            launch,
            error.workingFolder,
          )
      }
    }
    // Refused only once no other session of the round bound.
    if (folderRefusal) throw folderRefusal
    // A test process that exited binds no session (a Bun test whose file failed at once, before any pause): the wait ends now, and the run explains the exit.
    if (await this.hasTestExited())
      throw new Error(
        'Owned Node test exited before its debugger session was bound.',
      )
    return undefined
  }

  /**
   * Words the refusal of a Bun test whose process, as its binding read it, runs in another folder than the working folder it was started in ({@link bunTestFolderChangedText}): a folder of the repository by its repository path, any other only as outside the repository, since its path can name the learner's home.
   * Called by {@link bindTestSession} when the binding of a Bun test reads such a folder, by {@link assertBunTestFolderAtHold} when the folder read once the test reached the hold is another, and by {@link prepareFirstBunStop} when the release found the process in another folder than that read, and released nothing.
   * @param launch - The sealed `bun test` command: the repository's real root and the working folder.
   * @param seenFolder - The real folder the test process runs in.
   * @returns The error to throw.
   * @example throw this.bunFolderChangedRefusal(launch, '/repo/packages/app/test/fixtures') // "The Bun test's process changed its working folder … it runs in packages/app/test/fixtures instead of its working folder packages/app, …"
   */
  private bunFolderChangedRefusal(
    launch: PreparedBunTestLaunch,
    seenFolder: string,
  ): Error {
    const seen = isAtOrInsideFolder(launch.workspace, seenFolder)
      ? repositoryPosixPath(launch.workspace, seenFolder)
      : 'a folder outside the repository'
    return new Error(
      bunTestFolderChangedText(seen, launch.execution.workingFolder),
    )
  }

  /**
   * Tells whether the owned test process has exited, without waiting for an exit that has not happened.
   * Called by {@link bindTestSession} when no session of the run binds: Bun has no entry pause, so a test file that fails at once (a missing package under `--no-install`, a syntax error) ends the process while the debugger attaches.
   * @returns `true` once the process's exit was observed; `false` while it runs.
   * @example await this.hasTestExited() // => true after Bun exited with code 1
   */
  private async hasTestExited(): Promise<boolean> {
    return (
      (await this.owned!.waitForExit(NODE_TEST_EXIT_PROBE_MS)) !== undefined
    )
  }

  /**
   * Lets a Vitest test run from its entry pause to its first declared stop: waits for the adapter's acknowledgement of the stop armed before the attach, continues the entry pause and captures the stop.
   * @param launch - The sealed Vitest command.
   * @param signal - The run's cancellation.
   * @returns The first declared stop, captured at its native pause.
   * @throws The registration's refusal, a missing entry pause within the budget, or the capture's failure.
   * @example await this.prepareFirstVitestStop(launch, signal) // => { index: 0, frame: { line: 1, column: 14, … }, … }
   */
  private async prepareFirstVitestStop(
    launch: PreparedNodeTestLaunch | PreparedFollowedTestLaunch,
    signal: AbortSignal,
  ): Promise<NodeTestSourceStop> {
    const owned = this.owned!,
      bound = this.bound!
    const registration = await this.registeredAsDeclared(
      launch.stops[0]!.source,
      signal,
    )
    this.ownedBreakpointId = registration.breakpointId
    this.record('node-test.breakpoint-ack', {
      status: registration.status,
      elapsedMs: owned.elapsedMs(),
    })
    const entry = await waitUntil(
      () => this.stops.find((stop) => stop.sessionId === bound.session.id),
      "the test's pause at its entry, before which a loader or preload of the project may run",
      PROGRAM_RUNNING_TIMEOUT_MS,
      signal,
    )
    // js-debug reports no entry pause when the owned breakpoint lies in the test file that Vitest pauses at the start of: the first pause is then the breakpoint's own hit, the declared stop (F155). Continuing it as an entry pause would run the test past its declared stop.
    if (this.isOwnedBreakpointHit(entry)) {
      this.record('node-test.entry-pause-absent', {
        elapsedMs: owned.elapsedMs(),
      })
      return this.captureStop(0, this.stops.indexOf(entry))
    }
    // Re-verify the test file's identity and testHash right before releasing the entry pause so a save during debugger attach cannot execute unverified bytes.
    if ('windowToken' in launch) {
      await verifyNodeNativeTestFile(launch, this.configuration)
      signal.throwIfAborted()
      this.abort.signal.throwIfAborted()
    }
    // The learner may have continued the entry pause meanwhile, and the thread may stand at another pause, which is not Codebook's to resume.
    if (!this.isCurrentPause(entry))
      throw new Error(
        `The entry pause changed while Codebook prepared ${this.configuration.testFile}; Codebook did not resume the changed pause. Start the run again and let Codebook continue the entry pause.`,
      )
    const fromIndex = this.stops.length
    // An adapter that never answers would hold the preparation, which a stop waits for; every request below takes the run's cancellation for the same reason.
    await awaitResponse(
      bound.session.customRequest('continue', {
        threadId: entry.threadId,
      }),
      'the entry continuation',
      this.abort.signal,
    )
    this.record('node-test.entry-continued', {
      elapsedMs: owned.elapsedMs(),
    })
    return this.captureStop(0, fromIndex)
  }

  /**
   * Lets a Bun test run to its first declared stop once its file has loaded: waits until the test bootstrap's hold reports reached with the test process still in its working folder ({@link waitForBunHold}), arms the first stop and waits until the debugger verifies it ({@link armDeclaredStop}), waits out a pause of the learner's that began meanwhile, whom the run tells of it once, compares the test file Bun loaded with its `testHash` once more once no pause but one of the run's own breakpoint holds the test ({@link ownHoldPause}), again after any pause that began meanwhile ({@link verifyBunTestFile}), checks once more that the debugger still verifies the stop ({@link assertNextStopArmed}) and that the cited sources open in the editor hold the cited text, releases the hold in the evaluation that compares the test process's folder with the one the hold's read confirmed, so a process a timer moved meanwhile is refused with its tests still held (crf#07), and captures the stop, resuming a pause of the run's own breakpoint that the test was released at ({@link captureStop}).
   *
   * Why it exists: Bun offers no entry pause like Vitest's `--inspect-brk`, and a stop armed before Bun loads its file can silently never pause (Cycle 0156 probe: "Breakpoint for given location already exists"). The hold runs after the file and the library code it imports loaded, before the first test, so the stop binds once, at its mapped place; the hold is released only while it is verified, and only on the test file the history names.
   * Why the hold is released at such a pause, not after it: a timer that the test file set while it loaded (a 10 ms interval) can pause at the stop again before any later look, so a run that resumed it and waited for a look without a pause never released the test (Cycle 0157, review round). Nothing runs while the pause holds the process, and the test begins once the paused callback ended (Bun 1.4.5).
   * Called by {@link prepareOwned} for an `adapter: "bun-test"` run, once the debugger is bound. The arming gets its own budget once the hold is reached, however long the test file took to load, as the Bun server route's late arming does; a learner's pause before the release has none, since only the learner continues it.
   * @param launch - The sealed `bun test` command, with the run's hold token.
   * @returns The first declared stop, captured at its native pause.
   * @throws The hold's or the release's failure, the refusal of a test process that runs in another folder once the hold is reached or at the release, which then releases nothing ({@link bunTestFolderChangedText}), the refusal of a stop bound elsewhere or not at all, also when the debugger no longer verifies it right before the release ({@link unboundBunStopText}), a changed plan's `INVALID_CONFIGURATION` {@link StudyError} before the release for a test file saved with other content or whose cited path leads elsewhere since the check right before Bun started, also one saved while a pause held the test, the session's end or the run's cancellation while a pause holds the test before the release, a `SOURCE_CHANGED` {@link StudyError} before the release while the editor holds other text for a cited source than the article cites, or the capture's failure.
   * @example await this.prepareFirstBunStop(launch) // => { index: 0, frame: { line: 3, column: 3, … }, … }
   */
  private async prepareFirstBunStop(
    launch: PreparedBunTestLaunch,
  ): Promise<NodeTestSourceStop> {
    const { loadPauses, workingFolder } = await this.waitForBunHold(launch)
    this.record('node-test.bun-hold-reached', {
      elapsedMs: this.owned!.elapsedMs(),
    })
    const armingSignal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(NODE_TEST_ATTACH_TIMEOUT_MS),
    ])
    const registration = await this.armDeclaredStop(0, armingSignal)
    this.record('node-test.breakpoint-ack', {
      status: registration.status,
      elapsedMs: this.owned!.elapsedMs(),
    })
    // The hold keeps the tests waiting, not the program: a timer or a promise callback of the loaded file can still pause the test once the hold was reached, at the learner's breakpoint (or the Pause button can) or at the first stop's own breakpoint, armed now. Such a pause comes before every pause the stop's wait looks at, so it is told apart here: the learner's is waited out without a budget, and the test is released at one the run's own breakpoint alone made.
    // A pause the learner was told of while the file loaded stays theirs, and is not reported again.
    const sessionId = this.bound!.session.id,
      examinedPauses = new Map<NativePause, boolean>(
        [...loadPauses].map((pause) => [pause, false]),
      )
    const { ownPause } = await waitUntil(
      async () => {
        // A pause of the run's own that the learner continued since the last look is journaled first, as not resumed.
        this.settleOwnHoldPause()
        this.assertActive(sessionId)
        const ownPause = await this.ownHoldPause(sessionId, examinedPauses)
        // Only an accepted resume or step, or a `continued` event, ends a pause: a Continue the adapter has not answered can still be refused, and the test then stays paused where it was.
        if (!ownPause && this.pausedSessions.remainsPaused(sessionId))
          return undefined
        // Bun has loaded the test file by now: one saved with other content or moved since the check right before Bun started (while the debugger attached, or while a pause held the test, which no budget bounds) is refused before any of its tests runs, so the history never names a testHash Bun did not run. Compared once no pause of the learner's holds the test: the last await before the release.
        const pausesBeforeTheRead = this.stops.length
        await verifyBunTestFile(launch, this.configuration)
        // A pause that began while the file was read is told apart first, and the file compared again after it.
        return this.stops.length === pausesBeforeTheRead
          ? { ownPause }
          : undefined
      },
      'the learner to continue a pause before the Bun test hold is released',
      Number.POSITIVE_INFINITY,
      this.abort.signal,
    )
    // A pause of the run's own that the learner continued during the last look (before ownHoldPause returned) is journaled before the release, as not resumed.
    this.settleOwnHoldPause()
    // Every pause from the release on may be the first declared stop. The one the test is released at is looked at too: the stop's wait resumes it, as outside the cited test, unless the learner continued it.
    this.releasedAtPause = ownPause
    const fromIndex = ownPause
      ? this.stops.indexOf(ownPause)
      : this.stops.length
    // Nor is the test released to a stop the debugger no longer verifies on its declared line (its news withdrew or moved the binding while the stop was armed or while a pause held the test): on Bun it never binds again, so the test would run past it. Read after the last wait, as before a later stop's resume.
    this.assertNextStopArmed(0)
    // Nor is the test released on a cited source the learner changed in the editor without saving while it loaded or while its stop was armed, as a Vitest test is not resumed on one: the stop would mark a line of that text. Compared last, so nothing is awaited between this and the release.
    assertConfiguredSourceDocuments(
      this.workspace,
      this.citedSources,
      vscode.workspace.textDocuments,
    )
    const released = await this.evaluateInTest(
      bunTestHoldReleaseExpression(
        launch.holdToken,
        bunTestEntriesFileOf(launch),
        workingFolder,
      ),
      'the release of the Bun test hold',
    )
    // A test process that a timer of the loaded file moved to another folder since the hold's read keeps its tests held: the release compared the folder before it released anything (crf#07).
    if (typeof released === 'string')
      throw this.bunFolderChangedRefusal(launch, await realOrSame(released))
    if (released !== true)
      throw new Error(
        'The Bun test bootstrap holds no hold of this run, so the test could not be released to its first declared stop.',
      )
    this.record('node-test.bun-hold-released', {
      elapsedMs: this.owned!.elapsedMs(),
    })
    return this.captureStop(0, fromIndex)
  }

  /**
   * Waits until a Bun test reached the test bootstrap's hold: its file and the modules it imports have loaded, and its first test waits for the release. Once the hold reports reached, the test process's working folder is read again ({@link assertBunTestFolderAtHold}): the binding confirmed it when the debugger attached, and Bun went on loading the file after that.
   * Only time the test could run counts against the budget: the session's running clock ({@link PausedSessions.runningClockMs}) stands still from each pause (the learner's own breakpoint in code that runs while the file loads) to its resume. A paused test is asked nothing, and a read of the hold or of the folder that a pause overtakes is not waited for ({@link evaluateUnlessPaused}); only the learner continues such a pause, which the run reports once ({@link reportLoadPause}), and both are read again afterwards.
   * Called by {@link prepareFirstBunStop}.
   * @param launch - The sealed `bun test` command: the run's hold token and its working folder.
   * @returns The pauses it reported as the learner's, which the caller's wait before the release does not report again, and the folder the test process's `process.cwd()` named once the hold was reached, as the check confirmed it, which the release compares again (crf#07).
   * @throws When the test's session ends (the process exited before the hold, for instance when its file failed to load), the run is cancelled, a read of the hold or of the folder gets no answer within the active bound while the test runs, the test runs {@link PROGRAM_RUNNING_TIMEOUT_MS} without reaching the hold, or its process runs in another folder than its working folder once it reached the hold ({@link bunTestFolderChangedText}).
   * @example await this.waitForBunHold(launch) // => { loadPauses: Set(0) {}, workingFolder: '/repo/packages/app' } once the hold reports reached and the test process still runs in packages/app
   */
  private async waitForBunHold(
    launch: PreparedBunTestLaunch,
  ): Promise<{ loadPauses: Set<NativePause>; workingFolder: string }> {
    const sessionId = this.bound!.session.id
    const startedMs = this.pausedSessions.runningClockMs(sessionId)
    const reportedPauses = new Set<NativePause>()
    const workingFolder = await waitUntil(
      async () => {
        this.assertActive(sessionId)
        // Only time the test could run counts.
        if (
          this.pausedSessions.runningClockMs(sessionId) - startedMs >
          PROGRAM_RUNNING_TIMEOUT_MS
        )
          throw new Error(
            `The test file did not finish loading within ${PROGRAM_RUNNING_TIMEOUT_MS / MILLISECONDS_PER_SECOND} seconds, its pauses left out.`,
          )
        // A paused test is asked nothing: the learner continues it.
        if (this.pausedSessions.has(sessionId)) {
          await this.reportLoadPause(sessionId, reportedPauses)
          return undefined
        }
        const answer = await this.evaluateUnlessPaused(
          bunTestHoldReachedExpression(launch.holdToken),
          'the Bun test hold',
        )
        if (answer?.value !== true) return undefined
        // The file has loaded: a process.chdir() it ran after the debugger bound (behind an awaited initialization) is refused now, before any stop is armed.
        const folder = await this.evaluateUnlessPaused(
          BUN_TEST_WORKING_FOLDER_EXPRESSION,
          "the Bun test's working folder",
        )
        // A read a pause overtook is asked again, with the hold, once the learner continued.
        if (folder === undefined) return undefined
        const workingFolder = await this.assertBunTestFolderAtHold(
          launch,
          folder.value,
        )
        const ownTimeout = await this.evaluateUnlessPaused(
          bunTestOwnTimeoutExpression(
            launch.holdToken,
            this.configuration.testTitles ?? [],
          ),
          "what became of the test's own timeout",
        )
        if (ownTimeout === undefined) return undefined
        this.keepBunOwnTimeout(ownTimeout.value)
        return workingFolder
      },
      'the Bun test hold',
      Number.POSITIVE_INFINITY,
      this.abort.signal,
    )
    return { loadPauses: reportedPauses, workingFolder }
  }

  /**
   * Refuses a Bun test whose process runs in another folder than its working folder once the test reached the hold, with the sentence of a folder changed while the test file loaded ({@link bunFolderChangedRefusal}).
   *
   * Why it exists: the binding confirmed the folder when the debugger attached, but Bun goes on loading the test file after that: a test module that awaits an initialization lets the debugger bind first and can call `process.chdir()` before the file has loaded, and the test would then run with other relative paths than the run's manifest names (Cycle 0156 /gstack-ship pass 2, Codex structured review).
   * Called by {@link waitForBunHold} once the hold reports reached, before any stop is armed.
   * @param launch - The sealed `bun test` command.
   * @param answeredFolder - What the test process's `process.cwd()` evaluated to.
   * @returns The folder as the process named it, confirmed, which the release compares with the folder the process runs in then ({@link bunTestHoldReleaseExpression}).
   * @throws The folder refusal ({@link bunTestFolderChangedText}) for another folder than the real working folder the binding confirmed; an `Error` when the process named no folder.
   * @example
   * await this.assertBunTestFolderAtHold(launch, '/repo/packages/app') // => '/repo/packages/app'
   * await this.assertBunTestFolderAtHold(launch, '/repo/packages/app/test/fixtures') // throws "The Bun test's process changed its working folder … it runs in packages/app/test/fixtures instead of its working folder packages/app, …"
   */
  private async assertBunTestFolderAtHold(
    launch: PreparedBunTestLaunch,
    answeredFolder: unknown,
  ): Promise<string> {
    // An evaluation that threw names no folder the run could confirm.
    if (typeof answeredFolder !== 'string')
      throw new Error(
        "The Bun test's process named no working folder once its file had loaded, so Codebook cannot confirm that the debugger belongs to this run and did not run the test.",
      )
    // A folder removed since is compared by the path the process names, as Bun keeps naming it.
    const seenFolder = await realpath(answeredFolder).catch(() =>
      resolve(answeredFolder),
    )
    if (seenFolder !== this.bound!.identity.workspace)
      throw this.bunFolderChangedRefusal(launch, seenFolder)
    return answeredFolder
  }

  /**
   * Reports the pause that holds a Bun test while its file loads, once per pause, as `node-test.learner-paused` with its place ({@link recordLearnerPause}), so the agent can ask the learner to continue it in the native debugger as at a pause before a declared stop; Codebook never resumes it.
   * Called by {@link waitForBunHold} at each look while the test is paused; a pause already reported records nothing, and one whose stack could not be read records nothing yet: the next look reads it again while it still holds the test, so a passing adapter failure does not leave it unreported for good (p3/adversarial-native#3), and one the learner continued meanwhile is not looked at again.
   * @param sessionId - The bound session.
   * @param reported - The pauses this wait has reported.
   * @example await this.reportLoadPause(sessionId, reported) // records { index: 0, path: 'packages/app/src/lower.ts', line: 2, column: 3, reason: 'breakpoint' }
   */
  private async reportLoadPause(
    sessionId: DebugSessionId,
    reported: Set<NativePause>,
  ): Promise<void> {
    const latest = this.stops
      .filter((stop) => stop.sessionId === sessionId)
      .at(-1)
    if (!latest || reported.has(latest)) return
    const trace = await this.pausedStackOf(latest)
    // A stack that could not be read names no place: the pause counts as reported only once a read named it.
    if (!trace) return
    reported.add(latest)
    this.recordLearnerPause(0, latest, trace.stackFrames[0])
  }

  /**
   * Looks at the pause that holds a Bun test once it reached the hold and before its release, tells it apart at the first look that reads its stack ({@link classifyHoldPause}), and gives one the run's own breakpoint alone made while it is still the session's latest pause and nobody asked it to run on ({@link isCurrentPause}); any other pause is left to the learner.
   * Called by {@link prepareFirstBunStop} at each look of its wait before the release, which releases the test at the pause it gives.
   * @param sessionId - The bound session.
   * @param examined - Each pause this wait told apart, with whether the run's own breakpoint alone made it; a pause the learner was told of while the test loaded starts as the learner's, and one whose stack could not be read is not kept, so the next look reads it again.
   * @returns The run's own pause that holds the test; `undefined` while none does.
   * @example await this.ownHoldPause(sessionId, examined) // => the pause at slug.ts:3:3 that the run's own breakpoint made while the tests were held
   */
  private async ownHoldPause(
    sessionId: DebugSessionId,
    examined: Map<NativePause, boolean>,
  ): Promise<NativePause | undefined> {
    const latest = this.stops.findLast((stop) => stop.sessionId === sessionId)
    if (!latest || !this.pausedSessions.remainsPaused(sessionId))
      return undefined
    // Each pause is told apart once, at the first look that reads its stack while it holds the test.
    if (!examined.has(latest)) {
      const isOwn = await this.classifyHoldPause(latest)
      // A stack that could not be read told nothing apart: the next look reads it again (p3/adversarial-native#3).
      if (isOwn === undefined) return undefined
      examined.set(latest, isOwn)
    }
    // The learner may have pressed Continue meanwhile.
    return examined.get(latest) && this.isCurrentPause(latest)
      ? latest
      : undefined
  }

  /**
   * Tells apart one pause of a Bun test once it reached the hold and before its release. A pause at the first declared stop's place ({@link checkFrameAtBoundPlace}) is outside the cited test, since the hold keeps every test waiting, and is handled as such a pause in a `beforeAll` hook is ({@link stopInsideCitedTest}): kept as a stop that paused only outside the cited test for the early-exit explanation ({@link bunEarlyExitText}), and, when a breakpoint or step of the learner can have made it too ({@link isOwnedBreakpointPauseAlone}), journaled as `node-test.stop-outside-test` with no test entered and not resumed, and left to the learner as `node-test.learner-paused`. One the run's own breakpoint alone made waits for its record ({@link unrecordedOwnPause}): journaled once Codebook resumes it after the release ({@link resumeReleasedAtPause}), or once it no longer holds the test without that Continue ({@link settleOwnHoldPause}); the test file's hash, the stop's binding and the editor's text are compared after this look, and a refusal there sends no Continue. Any other pause is the learner's, reported as `node-test.learner-paused` ({@link recordLearnerPause}). Only a stack answer that came while the pause still held its session as read ({@link isCurrentPause}) tells it apart: one that came once the learner continued it may describe a later pause on its thread, so it records and counts nothing, and the next look examines the current pause, or this one again once the adapter refused a resume of it that waited for its answer.
   *
   * Why it exists: the first stop is armed while the hold keeps the tests waiting, not the program, so a timer or callback the loaded file set can run the stop's line before the release; taken for the learner's, such a pause held the run for good while it waited for a Continue, also with no breakpoint of the learner at all (Cycle 0156 /gstack-ship pass 2, outside voice). Journaled as resumed at this look, such a pause read `resumed: true` in a run whose release a changed test file then refused, with no Continue sent, and a second record when the learner continued it first (Cycle 0157 /gstack-ship pass 1); journaled only where the stop's wait looked at it, it had no record at all when the learner continued it before that look (pass 2). Judged by an answer that came once the learner had continued it and its thread had paused again, a pause took that later pause's place: journaled as `node-test.stop-outside-test` or `node-test.learner-paused` there, and counted as a stop that paused outside the cited test, which changed the early-exit sentence (pass 3).
   * Called by {@link ownHoldPause} for each pause, until a read of its stack tells it apart.
   * @param pause - The pause.
   * @returns `true` when the run's own breakpoint alone made it, so Codebook may release the test at it and resume it, which journals nothing yet; `false` for a pause the learner continues; `undefined` when its stack could not be read (continued meanwhile, or a read the adapter failed or did not answer in time), or the answer came once the pause no longer held its session as read, which records and counts nothing, and the next look reads again while the pause holds the test.
   * @example
   * await this.classifyHoldPause(pause) // => true for a pause at slug.ts:3:3 that names only the run's own breakpoint
   * await this.classifyHoldPause(pause) // => undefined, with no record, for the learner's pause whose stack was answered once they continued it and the run's own breakpoint paused the thread at slug.ts:3:3
   */
  private async classifyHoldPause(
    pause: NativePause,
  ): Promise<boolean | undefined> {
    const trace = await this.pausedStackOf(pause)
    // A stack that could not be read tells the pause apart from nothing yet, nor does an answer that came once the pause no longer held its session as read: the learner continued it, and the answer may describe a later pause on its thread.
    if (!trace || !this.isCurrentPause(pause)) return undefined
    const selected = this.launch!.stops[0]!
    const checkedFrame = this.checkFrameAtBoundPlace(
      trace.stackFrames,
      selected,
      pause,
    )
    // Only a pause at the first stop's place can be the run's own breakpoint's; any other is the learner's.
    if (checkedFrame.status !== 'matched') {
      this.recordLearnerPause(0, pause, trace.stackFrames[0])
      return false
    }
    const isOwn = this.isOwnedBreakpointPauseAlone(
      pause,
      selected,
      checkedFrame.frame.line,
    )
    // The hold keeps every test waiting, so the pause is outside the cited test and Bun has entered no test yet.
    this.stopsPausedOutsideTest.add(0)
    // A pause the run's own breakpoint alone made is journaled once Codebook resumes it, after the checks before the release, which can still refuse the run, or once it no longer holds the test; an earlier such pause that no longer holds it is journaled first.
    if (isOwn) {
      this.settleOwnHoldPause()
      this.unrecordedOwnPause = pause
      return true
    }
    // A pause a breakpoint or step of the learner made too stays theirs to continue.
    this.recordStopOutsideTest({
      index: 0,
      testsEntered: HELD_BUN_TEST_WINDOW.testsEntered,
      resumed: false,
    })
    this.recordLearnerPause(0, pause, checkedFrame.frame)
    return false
  }

  /**
   * Reads the top frames of a pause, which name the pause's place, for a look at a pause that may have ended meanwhile.
   * Called by {@link reportLoadPause} and {@link classifyHoldPause} at each look at a pause before a Bun test's first stop until a read names its place, and by {@link checkedWithCallers} for the callers of a pause away from the declared source.
   * @param pause - The pause.
   * @param levels - How many frames to read from the top: the top frame alone unless a caller asks for more.
   * @returns The adapter's answer, with those frames; `undefined` when the stack could not be read: the pause was continued meanwhile, the adapter failed the read or did not answer within the active bound (the caller reads it again at its next look while it holds the test), or the run was cancelled, which ends the caller's wait at its next look.
   * @example await this.pausedStackOf(pause) // => { stackFrames: [{ id: 1, name: 'lower', line: 2, column: 3, source: { path: '/repo/packages/app/src/lower.ts' } }] }
   */
  private async pausedStackOf(
    pause: NativePause,
    levels = 1,
  ): Promise<DebugProtocol.StackTraceResponse['body'] | undefined> {
    try {
      return (await awaitResponse(
        this.bound!.session.customRequest('stackTrace', {
          threadId: pause.threadId,
          startFrame: 0,
          levels,
        }),
        'the paused stack',
        this.abort.signal,
      )) as DebugProtocol.StackTraceResponse['body']
    } catch {
      // A pause continued meanwhile names no place any more, a failed read names none yet (the caller reads again while the pause holds the test), and a cancelled run ends the wait at its next look.
      return undefined
    }
  }

  /**
   * Evaluates one expression in a Bun test that may pause while the answer is awaited: a pause that begins first leaves the answer unread, so a paused test's late answer neither holds the wait nor fails it at the answer's bound, and the caller asks again once the learner continued. The bound ({@link evaluateInTest}) thus counts only time the test runs.
   * Called by {@link waitForBunHold} for each read of the hold, and of the test process's working folder once the hold is reached.
   * @param expression - The expression ({@link bunTestHoldReachedExpression}, {@link BUN_TEST_WORKING_FOLDER_EXPRESSION}).
   * @param description - What is asked, named when the answer does not come in time.
   * @returns `{ value }` with the expression's value (`undefined` when it threw); `undefined` when the test paused before it answered.
   * @throws When the run is cancelled, or the answer does not come within the active bound while the test runs.
   * @example await this.evaluateUnlessPaused(bunTestHoldReachedExpression(token), 'the Bun test hold') // => { value: true }
   */
  private async evaluateUnlessPaused(
    expression: string,
    description: string,
  ): Promise<{ value: unknown } | undefined> {
    const sessionId = this.bound!.session.id
    const reading = new AbortController()
    const signal = AbortSignal.any([this.abort.signal, reading.signal])
    try {
      return await Promise.race([
        this.evaluateInTest(expression, description, signal).then((value) => ({
          value,
        })),
        waitUntil(
          () => this.pausedSessions.has(sessionId),
          description,
          Number.POSITIVE_INFINITY,
          signal,
        ).then(() => undefined),
      ])
    } finally {
      // The side that lost ends here: the watch for a pause stops, and an answer that comes later is not read.
      reading.abort()
    }
  }

  /**
   * Evaluates one expression in the test process through the bound session's CDP connection, as the ownership check does; used for the Bun test bootstrap's hold, the test process's working folder at the hold and the cited test's window.
   * @param expression - The expression ({@link bunTestHoldReachedExpression}, {@link BUN_TEST_WORKING_FOLDER_EXPRESSION}, {@link bunTestHoldReleaseExpression}, {@link bunTestWindowExpression}).
   * @param description - What is asked, named when the answer does not come in time.
   * @param signal - Ends the wait for the answer: the run's cancellation unless a caller stops reading earlier ({@link evaluateUnlessPaused}).
   * @param timeoutMs - How long the answer may take: the active bound unless a caller names a shorter one ({@link BUN_TEST_WINDOW_READ_TIMEOUT_MS}).
   * @returns The value the expression evaluated to, or `undefined` when it threw.
   * @throws When the signal aborts, or the answer does not come within the bound.
   * @example await this.evaluateInTest(bunTestHoldReachedExpression(token), 'the Bun test hold') // => true
   */
  private async evaluateInTest(
    expression: string,
    description: string,
    signal: AbortSignal = this.abort.signal,
    timeoutMs = ACTIVE_TIMEOUT_MS,
  ): Promise<unknown> {
    const answer = await awaitResponse(
      this.bound!.cdp.request('Runtime.evaluate', {
        expression,
        returnByValue: true,
      }),
      description,
      signal,
      timeoutMs,
    )
    return answer.exceptionDetails ? undefined : answer.result.value
  }

  /**
   * Arms one declared stop: adds its owned breakpoint, waits for the adapter's acknowledgement, and makes sure it binds as declared before the test runs on. A Bun test runs the loaded module on as it is, so its stop is waited for until the debugger verifies it ({@link waitForBunBinding}); a Vitest stop whose reply was pending is asked about once more while the test is still paused.
   * Called by {@link prepareFirstBunStop} for a Bun test's first stop and by {@link placeDeclaredStop} for every later stop.
   * @param index - The declared stop's index.
   * @param signal - The caller's budget and the run's cancellation.
   * @returns The adapter's receipt.
   * @throws The refusal of a stop bound elsewhere ({@link boundElsewhereRefusalText}) or, on Bun, not bound at all ({@link unboundBunStopText}).
   * @example const receipt = await this.armDeclaredStop(1, signal) // => { status: 'bound', breakpointId: 7, … }
   */
  private async armDeclaredStop(
    index: number,
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<OwnedRepositoryBreakpoint['registered']>>> {
    const stop = this.launch!.stops[index]!
    const breakpoint = this.addStopBreakpoint(stop)
    const registered = await this.registeredAsDeclared(stop.source, signal)
    this.ownedBreakpointId = registered.breakpointId
    if (this.runsOnBun) await this.waitForBunBinding(index, signal)
    // A pending reply names no position, so the adapter is asked once more while the test is still paused.
    else if (registered.status === 'pending')
      await breakpoint.assertBoundAsDeclared(this.bound!.session, signal)
    return registered
  }

  /**
   * Adds the editor's breakpoint of a declared stop, with the rule for the lines the debugger may put it on ({@link citedStatementLineRule}): a stop on `return (` stands on the line below, where its element begins, and is that stop there.
   * Called by {@link prepareOwned} for the first stop of a test that waits at its entry pause, and by {@link armDeclaredStop} for every other stop.
   * @param stop - The declared stop: its file and its place in the cited source.
   * @returns The breakpoint, which is the run's owned one from now on.
   * @example this.addStopBreakpoint(launch.stops[0]!)
   */
  private addStopBreakpoint(
    stop: Pick<PreparedOwnedTestLaunch['stops'][number], 'file' | 'source'>,
  ): OwnedRepositoryBreakpoint {
    this.stopLineRule = citedStatementLineRule(this.citedSources, stop.source)
    this.breakpoint = new OwnedRepositoryBreakpoint(
      stop.file,
      stop.source.line,
      stop.source.column,
      this.stopLineRule.accepts,
    )
    return this.breakpoint
  }

  /**
   * Waits until the debugger verified the owned breakpoint of a Bun test's declared stop in its statement, as the Bun server route's late arming does; a stop still unverified when the arming deadline passes never binds, and is refused before the test runs on.
   * @param index - The declared stop's index.
   * @param signal - The caller's budget and the run's cancellation.
   * @throws The refusal of {@link unboundBunStopText} at the deadline; the refusal of news that put the breakpoint in another statement; the session's end or the run's cancellation.
   * @example await this.waitForBunBinding(0, signal) // resolves once the breakpoint verified at 3:3
   */
  private async waitForBunBinding(
    index: number,
    signal: AbortSignal,
  ): Promise<void> {
    const stop = this.launch!.stops[index]!,
      bound = this.bound!
    try {
      await waitUntil(
        () => {
          this.assertActive(bound.session.id)
          // News that put the breakpoint in another statement refuses the stop at once.
          this.assertNotMovedByNews(stop.source)
          return this.breakpoint?.boundPlace(bound.session)
        },
        'the arming of a declared stop',
        NODE_TEST_ATTACH_TIMEOUT_MS,
        signal,
      )
    } catch (error) {
      // Only the arming deadline leaves the stop unbound; any other end (an exit, a cancellation, a binding elsewhere) keeps its own words.
      if (!isArmingDeadline(error)) throw error
      throw this.unboundBunStopRefusal(index)
    }
  }

  /**
   * Words the refusal of a Bun test's declared stop that the debugger has not verified (or no longer verifies) on its declared line, with the test version of the unbound-stop sentence ({@link unboundBunStopText}).
   * Called by {@link waitForBunBinding} at its arming deadline and by {@link assertNextStopArmed} for a stop whose binding the adapter's news withdrew.
   * @param index - The declared stop's index.
   * @returns The error to throw.
   * @example throw this.unboundBunStopRefusal(1) // 'Declared stop 2 at src/slug.ts:4 did not bind on Bun: …'
   */
  private unboundBunStopRefusal(index: number): Error {
    const stop = this.launch!.stops[index]!
    return new StopNotPlacedError(
      unboundBunStopText(
        {
          declaredStopIndex: index,
          path: stop.source.path,
          line: stop.source.line,
        },
        'test',
      ),
    )
  }

  /**
   * Refuses the next declared stop right before the test is released or resumed to it when the adapter's news since its arming put its breakpoint in another statement, or, on Bun, withdrew its binding: a Bun test never binds it again, while a pending Vitest stop still binds when its module loads.
   * Called by {@link placeDeclaredStop} after its last wait (the accepted pause's check reads the paused frame of a refreshed pause again), so news that arrived meanwhile is refused before the continuation and not one resume later, and by {@link prepareFirstBunStop} for a Bun test's first stop right before the hold's release, after its wait for a pause that held the test.
   * @param index - The next declared stop's index.
   * @throws The refusal of {@link boundElsewhereRefusalText} for a breakpoint the news put elsewhere; on Bun, the refusal of {@link unboundBunStopRefusal} for one it left unverified.
   * @example this.assertNextStopArmed(1) // throws 'Declared breakpoint 4:3 is bound at 6:3; …' once the adapter reported 6:3
   */
  private assertNextStopArmed(index: number): void {
    this.assertNotMovedByNews(this.launch!.stops[index]!.source)
    if (this.runsOnBun && !this.breakpoint?.boundPlace(this.bound!.session))
      throw this.unboundBunStopRefusal(index)
  }

  /**
   * Reads which export each name a stopped module imports stands for, for {@link inspectNodeTestVariables}; called by {@link captureStop} with the stopped source's first read.
   * @param sourceBytes - The stopped source's bytes.
   * @returns The module's import bindings ({@link sourceImportBindings}) for a Vitest stop; none for a Bun stop, where an imported name is a plain closure variable and no module variable binds it.
   * @example this.sourceImportsOf(bytes).declarations.length // => 0 on Bun
   */
  private sourceImportsOf(sourceBytes: Buffer): SourceImports {
    return this.runsOnBun
      ? NO_SOURCE_IMPORTS
      : sourceImportBindings(sourceBytes.toString('utf8'))
  }

  /**
   * Says what a stop's replay snapshot copies of its scopes, for {@link captureReplayDebugSnapshot}; called by {@link captureStop}.
   * @returns `{ savesNoScopeValues: true }` for a Bun stop, whose paused function's own variables Bun reports as `Closure (<fn>)` scopes like an enclosing function's and the module's, so the declared inspections are what the replay keeps; nothing for a Vitest stop.
   * @example this.scopeCaptureOf() // => { savesNoScopeValues: true } on Bun
   */
  private scopeCaptureOf(): { savesNoScopeValues?: true } {
    return this.runsOnBun ? { savesNoScopeValues: true } : {}
  }

  /** Whether the run's test runs on Bun's test runner (an `adapter: "bun-test"` plan). @example this.runsOnBun // => true */
  private get runsOnBun(): boolean {
    return this.plan.runner === 'bun-test'
  }

  /** The runner whose Node process Codebook follows with a preload that keeps the test window and writes a report: Node's own, Jest or Mocha; `undefined` for Vitest and Bun. @example this.followedRunner // => 'jest' */
  private get followedRunner(): FollowedTestRunner | undefined {
    const { runner } = this.plan
    return runner === undefined ||
      runner === 'vitest-node' ||
      runner === 'bun-test'
      ? undefined
      : runner
  }

  /** Whether the run has a {@link followedRunner}. @example this.isFollowedNodeRun // => true */
  private get isFollowedNodeRun(): boolean {
    return this.followedRunner !== undefined
  }

  /** Whether the run tracks a synchronous preload test window and may withdraw its stops' attribution: every runner but Vitest. @example this.tracksTestWindow // => true */
  private get tracksTestWindow(): boolean {
    return this.runsOnBun || this.isFollowedNodeRun
  }

  /**
   * Tells whether a pause is the hit of the owned breakpoint itself, which {@link prepareOwned} must not take for the entry pause.
   * @param stop - A `stopped` event of the bound session.
   * @returns `true` for a `breakpoint` pause whose hit breakpoint ids include the id the adapter acknowledged for the owned breakpoint; `false` for the entry pause and for a learner's own breakpoint.
   * @example
   * this.isOwnedBreakpointHit({ reason: 'breakpoint', hitBreakpointIds: [7], ... }) // => true when the owned breakpoint is 7
   */
  private isOwnedBreakpointHit(stop: NativePause): boolean {
    return (
      stop.reason === 'breakpoint' &&
      this.ownedBreakpointId !== undefined &&
      stop.hitBreakpointIds?.includes(this.ownedBreakpointId) === true
    )
  }

  /**
   * Hands the adapter's `breakpoint` events to the owned breakpoint, for the tracker of the owned session: a pending breakpoint the adapter verifies later names its place only there, and the tracker reads it with its column, which both editors drop for a breakpoint requested at column 1.
   * @param session - The owned session that sent the message.
   * @param message - Any message of the adapter; only a `breakpoint` event is forwarded.
   * @example
   * ```ts
   * this.forwardBreakpointNews(session, { type: 'event', event: 'breakpoint', body: { reason: 'changed', breakpoint: { id: 4, verified: true, line: 20, column: 12 } } })
   * ```
   */
  private forwardBreakpointNews(
    session: vscode.DebugSession,
    message: DebugProtocol.ProtocolMessage,
  ): void {
    if (message.type !== 'event') return
    const event = message as DebugProtocol.Event
    if (event.event === 'breakpoint') this.breakpoint?.onEvent(session, event)
  }

  /**
   * Waits for the adapter's acknowledgement of the current stop's owned breakpoint, for {@link prepareOwned} and {@link advance}; news that put the breakpoint in another statement before the receipt was read is refused with the sentence of every such binding.
   * @param declared - The position the stop was declared at.
   * @param signal - The caller's cancellation and budget.
   * @returns The adapter's receipt, `pending` or `bound`.
   * @throws The refusal of {@link boundElsewhereRefusalText} when the adapter's reply or news names a place in another statement; every other failure of the registration unchanged.
   * @example
   * ```ts
   * const registered = await this.registeredAsDeclared(next.source, signal) // { status: 'pending', breakpointId: 4, ... }
   * ```
   */
  private async registeredAsDeclared(
    declared: { line: OneBasedLine; column: OneBasedColumn },
    signal: AbortSignal,
  ): Promise<Awaited<ReturnType<OwnedRepositoryBreakpoint['registered']>>> {
    try {
      return await this.breakpoint!.registered(this.bound!.session, signal)
    } catch (error) {
      // The adapter names the other place in its reply, or in later news about the breakpoint.
      const place =
        error instanceof OwnedBreakpointMovedError
          ? error.place
          : this.breakpoint?.refusedPlace(this.bound!.session)
      if (!place) throw error
      throw new StopNotPlacedError(boundElsewhereRefusalText(declared, place))
    }
  }

  /**
   * Refuses a stop whose owned breakpoint the adapter's news put in another statement, at the moment that news arrives; {@link placeDeclaredStop} asks it right before the test is resumed ({@link assertNextStopArmed}), {@link waitForBunBinding} while a Bun stop is armed and {@link captureStop} at every look while the test runs, so the stop does not end one resume later or at its budget.
   * @param declared - The position the stop was declared at.
   * @throws The refusal of {@link boundElsewhereRefusalText}, naming both positions.
   * @example
   * ```ts
   * this.assertNotMovedByNews(next.source) // throws 'Declared breakpoint 20:1 is bound at 22:5; …' once the adapter reported 22:5
   * ```
   */
  private assertNotMovedByNews(declared: {
    line: OneBasedLine
    column: OneBasedColumn
  }): void {
    const place = this.breakpoint?.refusedPlace(this.bound!.session)
    if (place)
      throw new StopNotPlacedError(boundElsewhereRefusalText(declared, place))
  }

  /**
   * Classifies the paused stack against the declared stop, at the place where the debugger has it; called by {@link examinePause} once for each pause, and by {@link classifyHoldPause} for a pause before a Bun test's release.
   * The debugger may put a breakpoint on another column of its line (F155) or on a later line of its statement, and the stop is then captured there ({@link standsAtStop}); a pause anywhere else keeps the declared position.
   * @param frames - The paused thread's frames, top first.
   * @param selected - The declared stop: its file and position.
   * @param pause - The stopped event being examined.
   * @returns The classification of {@link selectCheckedNodeFrame}, matched at the paused place when the stop stands there.
   * @example
   * this.checkFrameAtBoundPlace(frames, selected, pause).status // 'matched' for a stop declared at 16:5 and bound at 16:29, or at 17:7 in the same statement
   */
  private checkFrameAtBoundPlace(
    frames: DebugProtocol.StackFrame[],
    selected: DeclaredStopPlace,
    pause: Pick<
      NativePause,
      'reason' | 'hitBreakpointIds' | 'learnerBreakpoints'
    >,
  ): ReturnType<typeof selectCheckedNodeFrame> {
    const check = (place: SourcePlace) =>
      selectCheckedNodeFrame(
        frames,
        selected.file,
        place.line,
        place.column,
        pause.reason,
      )
    // The declared place first: a pause there is the declared stop whoever set the breakpoint that paused (F220).
    const atDeclared = check(selected.source)
    if (atDeclared.status !== 'wrong-position') return atDeclared
    const { line, column } = atDeclared.observedFrame
    return this.standsAtStop({ line, column }, selected, pause)
      ? check({ line, column })
      : atDeclared
  }

  /**
   * Tells whether a pause of a breakpoint away from the declared position is the declared stop all the same, because the debugger put the stop there: on another column of its line, or on a later line of its statement.
   * The place is the verified one of the owned breakpoint. While the debugger has named none on that line (its news can come after the pause), the pause that the owned breakpoint itself hit shows it. A learner's own breakpoint at that place stays the learner's, but for the one case of {@link learnerStandsInForStop}; a Bun pause that names no hit id is judged by its place ({@link isAtBoundPlace}).
   * Called by {@link checkFrameAtBoundPlace}.
   * @param paused - Where the top frame stands.
   * @param selected - The declared stop.
   * @param pause - The stopped event being examined.
   * @returns `false` for every place in another statement, also when the owned breakpoint was hit there.
   * @example
   * this.standsAtStop({ line: 47, column: 5 }, stopAtReturnOnLine46, { reason: 'breakpoint', hitBreakpointIds: [7] }) // => true while 7 is the run's own breakpoint
   */
  private standsAtStop(
    paused: SourcePlace,
    selected: DeclaredStopPlace,
    pause: Pick<NativePause, 'hitBreakpointIds' | 'learnerBreakpoints'>,
  ): boolean {
    if (
      paused.line !== selected.source.line &&
      !this.stopLineRule?.accepts(paused.line, paused.column)
    )
      return false
    // A Bun pause that names no hit id is judged by its place alone (js-debug drops a Bun pause's hit ids in some modules, Cycle 0152 N0).
    if (this.isPlaceJudgedPause(pause))
      return this.isAtBoundPlace(selected, paused, pause)
    const isOwnedHit =
      this.ownedBreakpointId !== undefined &&
      pause.hitBreakpointIds?.includes(this.ownedBreakpointId) === true
    const verified = this.breakpoint?.verifiedPlace(this.bound!.session)
    // The place the debugger named on this line: the pause is there and is not a learner's own breakpoint.
    if (verified?.line === paused.line)
      return (
        verified.column === paused.column &&
        (isOwnedHit || pause.hitBreakpointIds === undefined)
      )
    return (
      isOwnedHit ||
      (verified === undefined &&
        this.learnerStandsInForStop(selected, paused.line, pause))
    )
  }

  /**
   * Tells whether a breakpoint of the learner on the declared line pauses in place of the run's own, which the debugger never set.
   * Why it exists: Node keeps one breakpoint for each place in the running code, so where the learner's `return (` was set first, the run's own on the same line stays without a place and is never hit. The pause is the declared stop, as a learner's pause at the declared position is (F220); taken for the learner's alone, the test ran past its stop.
   * Called by {@link standsAtStop} for a pause in the stop's statement while the debugger has no place for the owned breakpoint.
   * @param selected - The declared stop.
   * @param pausedLine - The line where the top frame stands.
   * @param pause - The pause, which names the breakpoints that were hit.
   * @returns `true` when the pause names a breakpoint, and the learner had one on the declared line as it arrived; `false` when that one has a condition or a hit count and another one of theirs lies on the paused line, since the first can have let the program pass.
   * @example this.learnerStandsInForStop(stopAtReturnOnLine46, 47, { hitBreakpointIds: [12], learnerBreakpoints: [{ file, line: 46 }] }) // => true
   */
  private learnerStandsInForStop(
    { file, source }: DeclaredStopPlace,
    pausedLine: OneBasedLine,
    pause: Pick<NativePause, 'hitBreakpointIds' | 'learnerBreakpoints'>,
  ): boolean {
    if (!pause.hitBreakpointIds?.length) return false
    const isAnotherPossible =
      pausedLine !== source.line &&
      this.learnerHeldBreakpointAt(pause, file, pausedLine)
    return this.learnerHeldBreakpointAt(
      {
        learnerBreakpoints: pause.learnerBreakpoints?.filter(
          ({ isConditional }) => !isConditional || !isAnotherPossible,
        ),
      },
      file,
      source.line,
    )
  }

  /**
   * Tells whether a pause is judged by its place alone: a Bun test's pause that names no hit id, as js-debug reports a Bun module's first pause (it rewrites Bun's pause as a plain breakpoint and drops the hit ids, Cycle 0152 N0).
   * @param pause - The stopped event being examined.
   * @returns `true` for an id-less pause of a Bun test; `false` for every Vitest pause and for a Bun pause that names ids, which the ids judge.
   * @example this.isPlaceJudgedPause({ reason: 'breakpoint' }) // => true on Bun
   */
  private isPlaceJudgedPause(pause: { hitBreakpointIds?: number[] }): boolean {
    return this.runsOnBun && !pause.hitBreakpointIds?.length
  }

  /**
   * Tells whether a paused place in the stop's statement is where the debugger bound the owned breakpoint, for a pause that names no hit id: its bound place when the adapter named a column; when it named none, any column of the bound line, unless a breakpoint of the learner lay on a line from the declared to the bound one when the pause arrived, which could have made it. Such a pause is not told apart and stays the learner's (fail closed), as the Bun server route judges an id-less pause.
   * The learner's breakpoint and the declared source are compared as one form of their paths ({@link canonicalFsPath}: the real path, without letter case on macOS and Windows), because the editor names a breakpoint's file as the learner opened the folder (through a symbolic link, `/tmp` for `/private/tmp`, or in other letter case) while the declared source is the real file the run resolved.
   * @param selected - The declared stop, in whose source the pause is.
   * @param paused - The paused frame's place.
   * @param pause - The pause, with the learner's breakpoints as they stood when it arrived.
   * @returns `true` when the owned breakpoint is bound on that line at that column, or at no named column while no breakpoint of the learner could have paused there.
   * @example
   * this.isAtBoundPlace(stopAtLine3, { line: 3, column: 3 }, pause) // => true for a breakpoint bound at 3:3
   * this.isAtBoundPlace(stopAtLine3, { line: 3, column: 7 }, pause) // => false for a binding that named no column while the learner's breakpoint on /tmp/repo/src/slug.ts:3 was enabled
   */
  private isAtBoundPlace(
    { file, source }: DeclaredStopPlace,
    paused: SourcePlace,
    pause: Pick<NativePause, 'learnerBreakpoints'>,
  ): boolean {
    const bound = this.breakpoint?.boundPlace(this.bound!.session)
    if (bound?.line !== paused.line) return false
    // A named column is the owned breakpoint's own place.
    if (bound.column !== undefined) return bound.column === paused.column
    return !this.learnerHeldBreakpointAt(pause, file, source.line, paused.line)
  }

  /** Reports whether another declared checked source stop must be captured before the test may finish. @example while (run.hasNextStop()) await run.advance() */
  hasNextStop(): boolean {
    return this.nextStopIndex() !== undefined
  }

  /**
   * Finds the declared stop the test is continued to next: the one after the captured stop, or after the last one the debugger could not place.
   * Called by {@link hasNextStop} and by {@link advance} for each stop it tries to place.
   * @returns The stop's index; `undefined` before the first stop, and once no declared stop is left.
   * @example this.nextStopIndex() // => 3 at stop 1 when stop 2 could not be placed
   */
  private nextStopIndex(): number | undefined {
    if (!this.acceptedStop || !this.launch) return undefined
    const passedIndex = Math.max(
      this.acceptedStop.index,
      this.stopsNotReached.at(-1)?.declaredIndex ?? 0,
    )
    return passedIndex + 1 < this.launch.stops.length
      ? passedIndex + 1
      : undefined
  }

  /**
   * Retires the last owned breakpoint, arms the next declared stop, resumes the test and captures the stop's actual paused state; called by the service for a continuation that has a next declared stop.
   * A stop the debugger cannot place while the test still stands at the last one is given up ({@link giveUpUnplacedStop}), and the one after it is armed instead.
   * @returns The next declared stop the debugger could place, captured at its native pause; `undefined` when it could place none of those left: nothing was resumed then, and {@link complete} runs the test to its end.
   * @throws When no next stop can be captured, the accepted pause changed, the debugger moves the next breakpoint once the test runs on, or the capture fails; a `SOURCE_CHANGED` {@link StudyError}, without a resume, while the editor holds other text for a cited source than the article cites. Every failure releases the run.
   * @example
   * ```ts
   * const next = await run.advance() // => { index: 1, frame: { line: 1, column: 14, ... }, ... }
   * ```
   */
  async advance(): Promise<NodeTestSourceStop | undefined> {
    const previous = this.acceptedStop,
      bound = this.bound,
      launch = this.launch,
      breakpoint = this.breakpoint
    if (
      !previous ||
      !bound ||
      !launch ||
      !breakpoint ||
      !this.hasNextStop() ||
      this.advancing ||
      this.releaseBegun
    )
      throw new Error('Node test has no next declared source stop to capture.')
    this.advancing = true
    let index = this.nextStopIndex()
    // Set once Codebook asked the test to run on: only then can the test have ended before the next declared stop.
    let continued = false
    try {
      await this.assertAcceptedPause(previous, 'the next declared stop')
      await breakpoint.retire(bound.session, this.armingSignal())
      // Armed during the previous pause, as the first stop of a Bun test is armed during its hold.
      while (
        index !== undefined &&
        !(await this.placeDeclaredStop(index, previous))
      )
        index = this.nextStopIndex()
      if (index === undefined) return undefined
      // The test is not resumed on a cited source the learner changed in the editor without saving: the next pause would mark a line of that text. Compared last, so nothing is awaited between this and the resume.
      assertConfiguredSourceDocuments(
        this.workspace,
        this.citedSources,
        vscode.workspace.textDocuments,
      )
      const fromIndex = this.stops.length
      continued = true
      await awaitResponse(
        bound.session.customRequest('continue', {
          threadId: previous.threadId,
        }),
        'the continuation to the next declared stop',
        this.abort.signal,
      )
      return await this.captureStop(index, fromIndex)
    } catch (error) {
      // A test that ended before the next declared stop is named as such, with its exit, before the release ends the evidence of it. A refusal before the continuation (the learner resumed or stopped, a changed source, a breakpoint bound elsewhere) keeps its own words.
      // Only a test that ran on and did not reach the next stop ended early; a failure while a reached stop is captured keeps its own words.
      const failure =
        continued && index !== undefined && this.reachedStopIndex !== index
          ? // The stop's number counts from 1.
            await this.explainEarlyExit(error, index + 1)
          : error
      await this.release()
      throw failure
    } finally {
      this.advancing = false
    }
  }

  /**
   * Arms a declared stop while the test stands at the last one, or gives it up when the debugger cannot place it; called by {@link advance} for each stop it tries.
   * @param index - The declared stop's index.
   * @param previous - The stop the test stands at.
   * @returns `true` once the stop is armed and the test still stands at `previous`; `false` for a stop that was given up.
   * @throws Every other failure, which ends the run: the pause was resumed, the adapter did not answer, or a breakpoint that could not be placed could not be removed either.
   * @example if (!(await this.placeDeclaredStop(2, previous))) index = this.nextStopIndex()
   */
  private async placeDeclaredStop(
    index: number,
    previous: NodeTestSourceStop,
  ): Promise<boolean> {
    try {
      await this.armDeclaredStop(index, this.armingSignal())
      // The learner can resume or step while the registration is awaited.
      await this.assertAcceptedPause(previous, 'the next declared stop')
      // Read after the last wait, and nothing is awaited between this and the resume: news that arrived meanwhile, also while the paused frame of a refreshed pause was read again, refuses the stop while the test is still paused.
      this.assertNextStopArmed(index)
      return true
    } catch (error) {
      if (!(error instanceof StopNotPlacedError)) throw error
      await this.giveUpUnplacedStop(index, previous, error)
      return false
    }
  }

  /**
   * Goes on without a declared stop the debugger could not place: removes its breakpoint and lists the stop with what the debugger answered, the position it would take included.
   * Why it exists: one wrong line in the declaration ended a run that stood at its fourth stop, and the learner had to be asked again (Cycle 0204). Called by {@link placeDeclaredStop} before anything is resumed.
   * @param index - The declared stop's index.
   * @param previous - The stop the test stands at.
   * @param refusal - Why the stop could not be placed.
   * @throws `refusal` when the breakpoint's removal is not confirmed or the test no longer stands at `previous`: a breakpoint that may still be set could pause the test where nothing expects it.
   * @example await this.giveUpUnplacedStop(2, previous, new StopNotPlacedError('Declared breakpoint 9:1 is bound at 11:5; …'))
   */
  private async giveUpUnplacedStop(
    index: number,
    previous: NodeTestSourceStop,
    refusal: StopNotPlacedError,
  ): Promise<void> {
    try {
      await this.breakpoint!.retire(this.bound!.session, this.armingSignal())
      await this.assertAcceptedPause(previous, 'the next declared stop')
    } catch {
      throw refusal
    }
    const { path, line } = this.launch!.stops[index]!.source
    this.stopsNotReached.push({
      declaredIndex: index,
      stop: `${path}:${line}`,
      reason: stopNotPlacedReason(refusal),
    })
    this.record('node-test.stop-not-placed', { index, path, line })
  }

  /** Bounds one step of a stop's arming, and ends it with the run. @example await this.armDeclaredStop(2, this.armingSignal()) */
  private armingSignal(): AbortSignal {
    return AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(NODE_TEST_ATTACH_TIMEOUT_MS),
    ])
  }

  /**
   * Gives the declared stops the test ran on without since the last captured stop, as the field of what the run observes next; called by {@link captureStop} for a stop and by {@link completeOwned} for the result.
   * @returns `{ stopsNotReached }`, or an empty object when every stop up to now was captured.
   * @example this.stopsNotReachedSinceLastStop() // => { stopsNotReached: [{ declaredIndex: 2, stop: 'src/slug.ts:9', reason: 'The debugger could not place …' }] }
   */
  private stopsNotReachedSinceLastStop(): {
    stopsNotReached?: NodeTestStopNotReached[]
  } {
    const lastIndex = this.acceptedStop?.index ?? -1
    const stopsNotReached = this.stopsNotReached.filter(
      ({ declaredIndex }) => declaredIndex > lastIndex,
    )
    return stopsNotReached.length ? { stopsNotReached } : {}
  }

  /**
   * Waits for the declared stop, then captures its values, stack and verified source for the history.
   *
   * A pause Codebook did not make, such as the learner's own breakpoint, is never resumed here. It is reported once as `node-test.learner-paused`,
   * and the time the test spends held there, also while a Continue of it waits for the adapter's answer ({@link PausedSessions.remainsPaused}: the adapter can still refuse it), does not count against the stop budget. Called by {@link prepareOwned} and {@link advance}.
   * A Bun pause at the stop's place counts only inside the cited test ({@link stopInsideCitedTest}); one outside it is not captured, and the stop is awaited on. One that a resume or step of it, waiting for the adapter's answer, kept from being judged is looked at again once the adapter refused that request ({@link LOOK_AT_PAUSE_AGAIN}).
   * Each time a new pause holds the test it is examined at once ({@link examinePause}), without waiting for the next poll, and a look at a pause that is not the stop counts against no budget, nor does the wait until the next look: a hook that runs the declared line in a loop neither waits a poll interval at each of its pauses nor spends the stop's budget (Cycle 0156 /gstack-ship pass 2, red team). On Bun a pause's records wait until it is told apart ({@link pendingPauseRecords}), so a pause Codebook resumes as a repeat of a journaled outside-test record spends none of the run's events either (p3/red-team#1).
   * A required fact the debugger cannot read fails nothing: the stop is accepted with the facts that could be read and names the missing one among its debugger limitations, and the service refuses the continuation that reached it (Cycle 0052 task 5). Nor does a call stack the adapter refuses to read while the stop's pause holds the test: the replay keeps the top frame the look checked, as a truncated stack ({@link stopStackOf}).
   *
   * @param index - Declared stop to capture.
   * @param fromIndex - First native pause that can belong to this stop.
   * @returns The accepted stop.
   * @throws When the session ends, the owned breakpoint pauses elsewhere in the declared source, the running test exceeds the budget, or capture fails; a `SOURCE_CHANGED` {@link StudyError} when the editor holds other text for a cited source than the article cites at the pause.
   * @example
   * ```ts
   * await this.captureStop(0, this.stops.length) // => { index: 0, frame: { line: 217, column: 21, ... }, facts: [...], ... }
   * ```
   */
  private async captureStop(
    index: number,
    fromIndex: number,
  ): Promise<NodeTestSourceStop> {
    const launch = this.launch!,
      bound = this.bound!,
      selected = launch.stops[index]!
    const wait = new StopWait(index, selected, fromIndex)
    // Every runner examines each new pause in turn so hook pauses resumed repeatedly spend no extra event slots (p3/red-team#1).
    this.looksAtEachPause = true
    const target = await waitUntil(
      () => this.lookForStop(wait),
      'checked Node source stop',
      Number.POSITIVE_INFINITY,
      this.abort.signal,
    ).finally(() => {
      this.looksAtEachPause = false
      // The records of the stop's pause, or of one that held the test as the wait ended, are journaled now, and so is the pause the test was released at once it no longer holds the test.
      this.journalPauseRecords()
      this.settleOwnHoldPause()
    })
    // The declared stop is reached: a failure while it is captured is no early exit of the test.
    this.reachedStopIndex = index
    // Capturing gets its own budget once the stop is reached, however long the learner held the test before it.
    const signal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(NODE_TEST_ATTACH_TIMEOUT_MS),
    ])
    this.assertActive(bound.session.id)
    const scopes = (await awaitResponse(
      bound.session.customRequest('scopes', {
        frameId: target.frame.id,
      }),
      "the stop's scopes",
      signal,
    )) as DebugProtocol.ScopesResponse['body']
    const local =
      scopes.scopes.find((scope) =>
        scope.name.toLowerCase().includes('local'),
      ) ?? scopes.scopes[0]
    if (!local)
      throw new Error(
        'Native debugger supplied no variable scope at the source stop.',
      )
    // The stopped module's imports tell which export each imported name reads (Cycle 0052 task 70); these bytes are verified with the second read after the capture (task 97).
    const capturedSourceBytes = await readFile(selected.file)
    const sourceImports = this.sourceImportsOf(capturedSourceBytes)
    const result = await inspectNodeTestVariables(
      bound.session,
      scopes.scopes,
      selected.inspections,
      sourceImports,
      signal,
    )
    signal.throwIfAborted()
    this.assertActive(bound.session.id)
    const assertCurrent = (): void => {
      this.assertActive(bound.session.id)
      if (
        !this.pausedSessions.has(bound.session.id) ||
        this.stops
          .filter((stop) => stop.sessionId === bound.session.id)
          .at(-1) !== target.stop
      )
        throw new Error(
          'Owned Node source pause changed during historical debugger capture.',
        )
    }
    assertCurrent()
    const sourceBytes = await readFile(selected.file)
    assertCurrent()
    // Both reads must be the declared source: the imports were read from the first, the snapshot cites the second.
    if (
      sha256(capturedSourceBytes) !== selected.source.hash ||
      sha256(sourceBytes) !== selected.source.hash
    )
      throw new Error(
        'Node test source changed during historical debugger capture.',
      )
    // The file is the cited one; a document the learner changed without saving since the start would still make the editor's debugger mark another line than the test executes at this pause.
    assertConfiguredSourceDocuments(
      this.workspace,
      this.citedSources,
      vscode.workspace.textDocuments,
    )
    this.record('node-test.snapshot-started', {
      index,
      elapsedMs: this.owned?.elapsedMs() ?? 0,
    })
    // Asked for only once the pause is the stop: js-debug answers a stack that reaches a frame of Bun's own code about half a second later, which each look at a pause outside the cited test would cost.
    const stack = await this.stopStackOf(target, signal, assertCurrent)
    const debuggerSnapshot = await captureReplayDebugSnapshot({
      stack,
      verifiedSource: {
        name: selected.source.path,
        text: sourceBytes.toString('utf8'),
        hash: selected.source.hash,
        line: target.frame.line,
      },
      request: (command, arguments_) =>
        bound.session.customRequest(command, arguments_),
      assertCurrent,
      signal,
      workspaceRoot: this.workspace,
      ...this.scopeCaptureOf(),
      limits: {
        timeoutMs: NODE_REPLAY_DEBUG_CAPTURE_TIMEOUT_MS,
        maxFrames: NODE_REPLAY_DEBUG_MAX_FRAMES,
        maxVariables: NODE_REPLAY_DEBUG_MAX_VARIABLES,
        maxDepth: NODE_REPLAY_DEBUG_MAX_DEPTH,
      },
    })
    await this.readVitestOwnTimeout(index, target.frame.id)
    assertCurrent()
    // A required fact the debugger could not read is named among the stop's limitations: the stop keeps its other facts and the run stays paused here (Cycle 0052 task 5).
    for (const fact of result.unavailable)
      debuggerSnapshot.limitations.push(
        `Required fact ${fact} could not be read at this stop.`,
      )
    this.acceptedPause = target.stop
    // A Bun stop keeps the attempt of the cited test it paused in, which Bun's report alone cannot show.
    if (target.testsEntered !== undefined)
      this.capturedStopAttempts.push(target.testsEntered)
    // A Bun run that could not attribute its stops to the cited test by now journals that with the stop, so a save or a read before the seal, and a recovered journal, keep the withdrawal.
    const withdrawal = this.withdrawalBeforeReport
    const stop = (this.acceptedStop = {
      index,
      runId: this.id,
      sessionId: bound.session.id,
      threadId: target.stop.threadId,
      elapsedMs: this.owned?.elapsedMs() ?? 0,
      worker: bound.identity,
      source: selected.source,
      frame: target.frame,
      // The snapshot knows the neighbours of an inspected value, which can name it a secret; the live run, its chat and the history all read it from here.
      ...maskTestInspections(result, debuggerSnapshot),
      debuggerSnapshot,
      ...(withdrawal === undefined ? {} : { unattributed: withdrawal }),
      ...this.notedFactsOf(target),
      ...this.stopsNotReachedSinceLastStop(),
    })
    this.record('node-test.source-stopped', {
      index,
      sessionId: stop.sessionId,
      threadId: stop.threadId,
      path: stop.source.path,
      line: stop.frame.line,
      column: stop.frame.column,
      ...declaredLineIfMoved(stop.source, stop.frame),
      variableNames: stop.variables.map((value) => value.name),
      ...timingAttributionOf(stop),
    })
    this.revealOutput()
    return stop
  }

  /**
   * Looks once for the declared stop a wait is for: examines, one after another, each pause that holds the test and was not looked at before. A pause that holds the test is the learner's, or one Codebook examines now.
   * Each time a new pause holds the test it is examined at once, so a hook that runs the declared line in a loop costs no poll interval at each of its pauses; an earlier pause's thread may already be running.
   * Called by {@link captureStop} at every poll of its wait.
   * @param wait - The wait, which keeps what was examined and the time the test ran.
   * @returns The stop once a pause is the declared stop; `undefined` while none is.
   * @throws When the session ended, the stop's breakpoint was moved away, a pause cannot be examined ({@link examinePause}), or the running test exceeded the stop budget.
   * @example await this.lookForStop(wait) // => undefined while the learner's own breakpoint holds the test
   */
  private async lookForStop(
    wait: StopWait,
  ): Promise<StopCandidate | undefined> {
    const sessionId = this.bound!.session.id
    wait.beginLook()
    for (;;) {
      // The pause a Bun test was released at, which the learner continued before a look examined it (to a newer pause, or on to the test's end), is journaled first, as not resumed: a look examines only the latest pause.
      this.settleOwnHoldPause()
      // A test process that ended can never reach this stop; fail now instead of at the budget.
      this.assertActive(sessionId)
      // Neither can a stop whose breakpoint the adapter's news put in another statement.
      this.assertNotMovedByNews(wait.selected.source)
      const latest = this.stops
        .slice(wait.fromIndex)
        .filter((candidate) => candidate.sessionId === sessionId)
        .at(-1)
      // A pause holds the test until it ends, also while a Continue of it waits for the adapter's answer, which can still refuse it: that wait spends no running time (p3 pending-continue-spends-budget).
      if (!latest || !this.pausedSessions.remainsPaused(sessionId)) break
      wait.holdClock()
      // Nothing is asked of a pause whose Continue waits for its answer, and a pause seen before was not captured at its first look, the only look that captures: the learner holds it.
      if (!this.pausedSessions.has(sessionId) || wait.examined.has(latest))
        break
      wait.examined.add(latest)
      const stopCandidate = await this.examinePause(
        wait.index,
        wait.selected,
        latest,
      )
      // A pause a resume or step of it kept from being judged is looked at again once the adapter refused that request and the pause still holds the test; an accepted one ends the pause, and a newer pause replaces it (crf#11).
      if (stopCandidate === LOOK_AT_PAUSE_AGAIN) wait.examined.delete(latest)
      else if (stopCandidate) return stopCandidate
    }
    wait.assertWithinBudget()
    return undefined
  }

  /**
   * Reads the call stack that a declared stop's replay records ({@link captureReplayDebugSnapshot}): its frames up to {@link NODE_TEST_STACK_LEVELS} from the top, without the test bootstrap's ({@link withoutBunTestBootstrapFrames}). When the adapter refuses that read, or does not answer it within the active bound, while the stop's pause still holds the test as captured ({@link isCurrentPause}) and the capture goes on, the stop keeps the top frame its look checked, with a total one frame above it, so the replay says "Call stack is truncated.".
   * Why it exists: the look at a pause reads its top frame alone, and the stop's frames are read only once the pause is the stop (Cycle 0157 review round); a refused read then ended the capture after the stop's source and declared values were checked, where the stack that the look had read sufficed before (Cycle 0157 /gstack-ship pass 3, final-range CLI pass).
   * Called by {@link captureStop} once the stop's source and declared values were read and checked.
   * @param target - The stop's pause, with the top frame its look checked.
   * @param signal - The capture's own budget, with the run's cancellation.
   * @param assertCurrent - Throws once the stop's pause no longer holds the test as captured, or its session ended.
   * @returns
   * - The debugger's answer, without the test bootstrap's frames
   * - After a refused or unanswered read: the checked top frame alone, with a `totalFrames` of 2
   * @throws The read's failure once the run was cancelled, the capture's budget ran out or the pause no longer holds the test as captured; `assertCurrent`'s failure for an answer that came once the pause changed.
   * @example
   * await this.stopStackOf(target, signal, assertCurrent) // => { stackFrames: [slugify, joinsLowercaseWords] }
   * await this.stopStackOf(target, signal, assertCurrent) // => { stackFrames: [slugify], totalFrames: 2 } once the adapter refused the read while the stop still holds the test
   */
  private async stopStackOf(
    target: StopCandidate,
    signal: AbortSignal,
    assertCurrent: () => void,
  ): Promise<DebugProtocol.StackTraceResponse['body']> {
    let trace: DebugProtocol.StackTraceResponse['body']
    const requestLevels = this.isFollowedNodeRun
      ? NODE_TEST_STACK_LEVELS + NODE_NATIVE_STACK_EXTRA_LEVELS
      : NODE_TEST_STACK_LEVELS
    try {
      trace = (await awaitResponse(
        this.bound!.session.customRequest('stackTrace', {
          threadId: target.stop.threadId,
          startFrame: 0,
          levels: requestLevels,
        }),
        "the stop's call stack",
        signal,
      )) as DebugProtocol.StackTraceResponse['body']
    } catch (error) {
      // A cancelled run, a capture whose budget ran out, or a pause that no longer holds the test as captured ends the capture with the read's failure, as before.
      if (signal.aborted || !this.isCurrentPause(target.stop)) throw error
      const checkedFrames = [target.frame]
      // The frames below the checked one went unread: a total above the frames kept makes the replay say that its call stack is truncated.
      return {
        stackFrames: checkedFrames,
        totalFrames: checkedFrames.length + 1,
      }
    }
    assertCurrent()
    if (this.isFollowedNodeRun)
      return stripNodeNativeBootstrapFrames(
        trace,
        requestLevels,
        NODE_TEST_STACK_LEVELS,
      )
    return withoutBunTestBootstrapFrames(
      trace,
      this.plan.runner === 'bun-test' ? 'bun-test' : undefined,
      NODE_TEST_STACK_LEVELS,
    )
  }

  /**
   * Examines a pause of the owned session at its first look, the only look that captures: reads its paused frame, checks it against the declared stop at the place the debugger bound it at ({@link checkFrameAtBoundPlace}) and journals `node-test.frame-checked` (on Bun with the pause's other records, once it is told apart: {@link recordOfPause}), whose observed frame, for a pause whose top frame lies outside the declared source, is the declared source's frame among its callers ({@link checkedWithCallers}). A pause at the stop's place is the stop unless it is a Bun pause outside the cited test ({@link stopInsideCitedTest}); any other pause is the learner's, journaled once as `node-test.learner-paused` and never resumed here.
   * Called by {@link lookForStop} each time a new pause holds the test while it waits for a declared stop.
   * @param index - The declared stop being awaited.
   * @param selected - The declared stop.
   * @param pause - The pause, current and not looked at before.
   * @returns The stop candidate when the pause is the declared stop; `undefined` when it is not (the learner's pause, or a Bun pause outside the cited test, which Codebook resumed or left to the learner), and when it no longer held the test once its stack, or its callers, were read; {@link LOOK_AT_PAUSE_AGAIN} for a pause that a resume or step of it, waiting for its answer, kept from being judged once its stack or its callers were read, or, at a Bun stop's place, once its window was read ({@link stopInsideCitedTest}).
   * @throws When the owned breakpoint paused elsewhere in the declared source, the stack of a pause that still holds the test cannot be read, or the continuation of a pause outside the cited test fails.
   * @example
   * await this.examinePause(0, selected, pause) // => { stop: pause, frame: { line: 3, column: 3, … } } at the declared stop
   * await this.examinePause(0, selected, pause) // => undefined for the learner's breakpoint at src/lower.ts:2:3, journaled as node-test.learner-paused
   * await this.examinePause(0, selected, pause) // => 'look-at-pause-again' at the declared stop while the learner's Continue of it waited for its answer
   * await this.examinePause(0, selected, pause) // => undefined, with no record, once the learner continued the pause and the adapter refused its stack read
   * await this.examinePause(0, selected, pause) // => undefined, with no record, once the learner continued their pause at src/lower.ts:2:3 while its callers were read
   */
  private async examinePause(
    index: number,
    selected: PreparedOwnedTestLaunch['stops'][number],
    pause: NativePause,
  ): Promise<StopCandidate | typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    const trace = await this.currentPauseTop(pause)
    // The learner continued the pause while its stack was read: the next look examines the current pause, or this one again once the adapter refused a resume of it that waited for its answer.
    if (!trace) return this.lookAgainWhileResumeAwaited(pause)
    const atTop = this.checkFrameAtBoundPlace(
      trace.stackFrames,
      selected,
      pause,
    )
    // A pause whose top frame lies outside the declared source (the learner's) reads its callers too, for its record alone.
    const checkedFrame =
      atTop.observedFrame === undefined
        ? await this.checkedWithCallers(selected, pause, atTop)
        : atTop
    // The learner continued the pause while its callers were read: the next look examines the current pause, or this one again once the adapter refused a resume of it that waited for its answer.
    if (!checkedFrame) return this.lookAgainWhileResumeAwaited(pause)
    // Kept with the pause's arrival while its records wait until it is told apart.
    this.recordOfPause(pause, 'node-test.frame-checked', {
      index,
      requestedLine: selected.source.line,
      requestedColumn: selected.source.column,
      observedLine: checkedFrame.observedFrame?.line ?? null,
      observedColumn: checkedFrame.observedFrame?.column ?? null,
      sameSource: Boolean(checkedFrame.observedFrame),
      exact: checkedFrame.status === 'matched',
      elapsedMs: this.owned?.elapsedMs() ?? 0,
    })
    if (checkedFrame.status === 'matched')
      return this.stopInsideCitedTest(index, {
        stop: pause,
        frame: checkedFrame.frame,
      })
    // The learner's own breakpoint may sit anywhere, even in the declared source; only the owned breakpoint pausing elsewhere means the stop moved. An id-less Bun pause away from the bound place cannot be the owned breakpoint, whose binding verified before the test ran on.
    const learnerBreakpoint =
      this.isPlaceJudgedPause(pause) ||
      (pause.reason === 'breakpoint' &&
        this.ownedBreakpointId !== undefined &&
        pause.hitBreakpointIds !== undefined &&
        !pause.hitBreakpointIds.includes(this.ownedBreakpointId))
    if (checkedFrame.status === 'wrong-position' && !learnerBreakpoint) {
      throw new Error(
        `Native Node debugger stopped at ${checkedFrame.observedFrame.line}:${checkedFrame.observedFrame.column} instead of declared ${selected.source.line}:${selected.source.column}.`,
      )
    }
    this.recordLearnerPause(index, pause, trace.stackFrames[0])
    return undefined
  }

  /**
   * Reads the top frame of a pause at a look of the stop's wait, for a pause the learner may continue while it is read: an answer counts only while the pause still holds its session as Codebook read it ({@link isCurrentPause}).
   * Why it exists: the learner can press Continue while the stack is read; the adapter then refuses the read of a thread that runs, which ended the run before the test reached its stop, or answers with the frames of a later pause on that thread, which the look judged with the earlier pause's breakpoint ids (Cycle 0157 /gstack-ship pass 2).
   * Called by {@link examinePause} at the first look at each pause.
   * @param pause - The pause, current when the read began.
   * @returns The adapter's answer, with the top frame; `undefined` when the pause no longer held the test as read once the read ended, whether the adapter answered or refused it.
   * @throws The read's failure while the pause still holds the test as read; the run's cancellation.
   * @example await this.currentPauseTop(pause) // => undefined once the learner continued the pause and the adapter refused the read
   */
  private async currentPauseTop(
    pause: NativePause,
  ): Promise<DebugProtocol.StackTraceResponse['body'] | undefined> {
    try {
      const trace = (await awaitResponse(
        this.bound!.session.customRequest('stackTrace', {
          threadId: pause.threadId,
          startFrame: 0,
          levels: 1,
        }),
        'the paused stack',
        this.abort.signal,
      )) as DebugProtocol.StackTraceResponse['body']
      // An answer that came once the learner continued the pause may describe a later pause.
      return this.isCurrentPause(pause) ? trace : undefined
    } catch (error) {
      // A cancelled run, or a failed read of a pause that still holds the test, ends the wait as before.
      if (this.abort.signal.aborted || this.isCurrentPause(pause)) throw error
      return undefined
    }
  }

  /**
   * Checks the callers of a pause whose top frame lies outside the declared source against the declared stop, for that pause's `node-test.frame-checked` record: its frames up to {@link NODE_REPLAY_DEBUG_MAX_FRAMES} name the declared source's frame that called the paused code, which the look at the top frame alone cannot.
   * Why it exists: the look at a pause reads only its top frame, which is all a pause at the declared stop's place needs (40 resumed pauses of a hook then took 2.8 s instead of 20.9 s), but a learner's pause in a function the declared source calls then journaled `sameSource: false` and no observed line (Cycle 0157 /gstack-ship pass 1); the extra read costs only a pause that holds the test until the learner continues it. The learner can continue the pause while its callers are read: its top frame's check then describes a pause that no longer holds the test, which the look reported as the learner's to continue (Cycle 0157 /gstack-ship pass 3, final-range CLI pass).
   * Called by {@link examinePause} for a pause whose top frame lies outside the declared source.
   * @param selected - The declared stop.
   * @param pause - The pause.
   * @param atTop - The check of the pause's top frame alone.
   * @returns The check of the pause's frames, whose observed frame is the first one in the declared source; `atTop` when they could not be read while the pause still holds the test as read; `undefined` once the pause no longer holds the test as read ({@link isCurrentPause}), whether the read was answered (the frames may then be a later pause's) or failed.
   * @example
   * await this.checkedWithCallers(selected, pause, atTop) // => { status: 'unrelated', observedFrame: { name: 'slugify', line: 3, column: 17, … } } for the learner's pause in lower(), which slugify calls
   * await this.checkedWithCallers(selected, pause, atTop) // => undefined once the learner continued that pause while its callers were read
   */
  private async checkedWithCallers(
    selected: PreparedOwnedTestLaunch['stops'][number],
    pause: NativePause,
    atTop: ReturnType<typeof selectCheckedNodeFrame>,
  ): Promise<ReturnType<typeof selectCheckedNodeFrame> | undefined> {
    const stack = await this.pausedStackOf(pause, NODE_REPLAY_DEBUG_MAX_FRAMES)
    // The learner continued the pause while its callers were read: an answer may describe a later pause, and the top frame's check one that no longer holds the test.
    if (!this.isCurrentPause(pause)) return undefined
    // A failed read of a pause that still holds the test keeps the top frame's check.
    return stack
      ? this.checkFrameAtBoundPlace(stack.stackFrames, selected, pause)
      : atTop
  }

  /**
   * Decides whether a pause at the declared stop's place is the cited test's observation, for {@link captureStop}: a Vitest pause is verified synchronously against `globalThis.__vitest_worker__.current` ({@link stopInsideCitedVitestTest}), a `node-native` pause against its synchronous `AsyncLocalStorage` window ({@link stopInsideCitedNodeNativeTest}), and a Bun pause against the test bootstrap's window from `beforeEach` to `afterEach` ({@link bunTestWindowExpression}).
   *
   * Why it exists: on Bun a `beforeAll` or `afterAll` hook of the test file, or of a describe, can run the declared line while Bun's report still shows that the cited test passed; captured there, the hook's values would be replayed as the test's (Cycle 0156 /gstack-ship pass 1, outside voice). So would those of a timer that the test file set while it loaded and that fires while the test runs (Cycle 0157, crf#08).
   * A Bun pause outside the window is not captured and is journaled as `node-test.stop-outside-test`: Codebook resumes it when its own breakpoint alone can have made it ({@link isOwnedBreakpointPauseAlone}), and leaves one that a breakpoint or step of the learner made too to the learner, as `node-test.learner-paused`; {@link bunEarlyExitText} names it when the test then ends before the stop. A window that cannot be read ({@link readBunTestWindow}) keeps the pause as the stop, but the run then attributes its stops to no test for good ({@link refusedUnconfirmedWindow}, /gstack-ship pass 2): Bun's report shows which test ran, never where a pause came from. A window read after Bun entered a second test withdraws them until Bun's report is read ({@link refusedAfterSecondTest}), whether the pause is inside the window or not. Either withdrawal is journaled for the history as soon as it stands ({@link withdrawAtPause}), also when no stop is captured after it (/gstack-ship pass 3).
   * Codebook resumes only a pause that is still current right before its Continue ({@link isCurrentPause}): the learner can continue it while its stack and window are read, and reach a pause of their own on its thread, which a Continue with that thread would resume. A pause that is no longer current is left as it is (`resumed: false`), and the next look examines the pause that replaced it, or this one again once the adapter refused a resume or step of it that waited for its answer ({@link lookAgainWhileResumeAwaited}). Its window's answer may then describe that later pause (the learner continued a hook's pause and the test reached this stop inside the cited test while the window was read), so for a pause that is no longer current once its window was read the answer neither makes it the stop nor changes the run's attribution, a read that ran out of time included; only a window read closed while Bun had entered at most one test still journals it as outside the cited test, not resumed.
   * The pause a Bun test was released at ({@link releasedAtPause}) is outside the cited test whatever its window answers, since it began while the hold kept every test waiting: it is resumed without a window read ({@link resumeReleasedAtPause}).
   * Called by {@link captureStop} at the first look at each pause whose frame matched the stop, the only look that captures, so a pause it refuses is never captured later.
   * @param index - The declared stop being awaited.
   * @param candidate - The pause at the stop's place, with its matched frame.
   * @returns The candidate when the pause counts; `undefined` when it does not; {@link LOOK_AT_PAUSE_AGAIN} when a resume or step of the pause still waited for the adapter's answer once its window was read.
   * @throws When the run is cancelled, or the continuation of a pause outside the test fails.
   * @example
   * await this.stopInsideCitedTest(0, candidate) // => undefined for a pause in an afterAll hook, which Codebook resumed
   * await this.stopInsideCitedTest(0, candidate) // => undefined, with no Continue, once the learner continued that pause to their own breakpoint while its window was read
   * await this.stopInsideCitedTest(0, candidate) // => undefined, and no withdrawal, for a beforeAll hook's pause the learner continued to this stop inside the cited test while its window was read
   * await this.stopInsideCitedTest(0, candidate) // => 'look-at-pause-again' while the learner's Continue of the stop's pause, sent while its window was read, waits for its answer
   */
  private async stopInsideCitedTest(
    index: number,
    candidate: StopCandidate,
  ): Promise<StopCandidate | typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    const launch = this.launch
    if (launch && 'windowToken' in launch)
      return this.stopInsideCitedNodeNativeTest(index, candidate, launch)
    if (launch?.runner === 'bun-test')
      return this.stopInsideCitedBunTest(index, candidate, launch)
    return this.stopInsideCitedVitestTest(index, candidate, launch!)
  }

  /**
   * Verifies that a live `'test'` Vitest worker window matches the cited test file and exact structured `testTitles`.
   * Called by {@link stopInsideCitedVitestTest}.
   */
  private assertVitestWindowMatchesCited(
    index: number,
    testWindow: Extract<VitestTestWindow, { kind: 'test' }>,
    launch: PreparedNodeTestLaunch,
  ): void {
    if (testWindow.filepath !== undefined) {
      const windowPath = isAbsolute(testWindow.filepath)
        ? testWindow.filepath
        : resolve(launch.vitestRoot, testWindow.filepath)
      if (canonicalFsPath(windowPath) !== canonicalFsPath(launch.testFile))
        throw new Error(
          `Vitest paused at declared stop ${index + 1} while running another test file instead of ${this.configuration.testFile}, so the pause cannot be attributed to the cited test.`,
        )
    }
    if (!titlesEqual(testWindow.titlePath, launch.testTitles))
      throw new Error(
        `Vitest paused at declared stop ${index + 1} inside a different test (${JSON.stringify(testWindow.titlePath)}) instead of the cited test (${JSON.stringify(launch.testTitles)}), so the pause cannot be attributed to the cited test.`,
      )
  }

  /**
   * Evaluates a `vitest-node` pause at a declared stop's place against Vitest's live worker state (`globalThis.__vitest_worker__.current`): captures only when inside the active body of the exact cited `testTitles` (and file), skips/resumes hook and module-load pauses (`outside`, `hook`, `beforeEach`, `afterEach`), and refuses attribution immediately when Vitest paused in a different colliding test or when worker identity cannot be confirmed.
   * Called by {@link stopInsideCitedTest}.
   *
   * @param index - Declared stop index.
   * @param candidate - Matched pause candidate.
   * @param launch - Sealed `vitest-node` launch.
   * @returns Stop candidate when inside the cited test, `undefined` when resumed/left to learner, or {@link LOOK_AT_PAUSE_AGAIN}.
   * @throws When Vitest paused inside another test or active test identity cannot be confirmed.
   * @example await this.stopInsideCitedVitestTest(0, candidate, launch)
   */
  private async stopInsideCitedVitestTest(
    index: number,
    candidate: StopCandidate,
    launch: PreparedNodeTestLaunch,
  ): Promise<StopCandidate | typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    const testWindow = await this.readVitestTestWindow(
      index,
      candidate.frame.id,
      candidate.stop,
    )
    // If the learner continued while worker state was read, the answer may describe a later pause.
    if (!this.isCurrentPause(candidate.stop))
      return this.lookAgainWhileResumeAwaited(candidate.stop)
    if (testWindow?.kind === 'outside')
      return this.handleOutsideTestPause(
        index,
        candidate,
        launch.stops[index]!,
        0,
        testWindow.phase,
      )
    if (testWindow === undefined)
      throw new Error(
        `Vitest paused at declared stop ${index + 1}, but Codebook could not confirm which Vitest test was running (${this.windowAbsenceReason ?? 'Vitest worker state unavailable'}), so the pause cannot be attributed to the cited test.`,
      )
    this.assertVitestWindowMatchesCited(index, testWindow, launch)
    return candidate
  }

  /**
   * Evaluates {@link VITEST_TEST_WINDOW_JSON_EXPRESSION} on the paused call frame via DAP `evaluate` (`context: 'variables'`) as a fallback for Vitest `vmThreads` and `vmForks` pools where `__vitest_worker__` lives only on the VM context.
   * Called by {@link readVitestTestWindow} when default-context `Runtime.evaluate` reports `kind: 'absent'`.
   *
   * @param frameId - DAP frame id of the paused stack frame.
   * @returns Validated {@link VitestTestWindow}, or `undefined` when the frame evaluate fails or is unrecognized.
   * @throws When the run is aborted during the frame evaluation.
   * @example await this.readVitestTestWindowOnFrame(1)
   */
  private async readVitestTestWindowOnFrame(
    frameId: DebugFrameId,
  ): Promise<VitestTestWindow | undefined> {
    this.abort.signal.throwIfAborted()
    const session = this.bound?.session
    if (!session) return undefined
    try {
      const response = await awaitResponse(
        session.customRequest('evaluate', {
          expression: VITEST_TEST_WINDOW_JSON_EXPRESSION,
          frameId,
          context: 'variables',
        }),
        "the cited Vitest test's frame window",
        this.abort.signal,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      )
      const result =
        response && typeof response === 'object' && 'result' in response
          ? (response as { result?: unknown }).result
          : undefined
      return parseVitestFrameEvaluateResult(result)
    } catch {
      this.abort.signal.throwIfAborted()
      return undefined
    }
  }

  /**
   * Records an unconfirmed Vitest test window reason unless the learner already moved past `stop`.
   * Called by {@link readVitestTestWindow}.
   */
  private recordUnconfirmedVitestWindow(
    index: number,
    stop: NativePause,
    reason: string,
  ): undefined {
    if (!this.isCurrentPause(stop)) return undefined
    this.windowAbsenceReason = reason
    this.record('node-test.test-window-unconfirmed', { index, reason })
    return undefined
  }

  /**
   * Reads the live Vitest test window over CDP (`globalThis.__vitest_worker__.current`), falling back to paused-frame DAP `evaluate` for `vmThreads`/`vmForks` pools and journaling `node-test.test-window-unconfirmed` when the pause is still current and worker identity cannot be confirmed.
   * Called by {@link stopInsideCitedVitestTest}.
   *
   * @param index - Declared stop index.
   * @param frameId - DAP frame id of the paused stack frame.
   * @param stop - Current native pause event being evaluated.
   * @returns Confirmed `'test'` or `'outside'` {@link VitestTestWindow}, or `undefined` when unconfirmed.
   * @example await this.readVitestTestWindow(0, 1, pause)
   */
  private async readVitestTestWindow(
    index: number,
    frameId: DebugFrameId,
    stop: NativePause,
  ): Promise<Exclude<VitestTestWindow, { kind: 'absent' }> | undefined> {
    this.windowAbsenceReason = undefined
    let answer: unknown
    try {
      answer = await this.evaluateInTest(
        VITEST_TEST_WINDOW_EXPRESSION,
        "the cited Vitest test's window",
        this.abort.signal,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      )
    } catch (error) {
      this.abort.signal.throwIfAborted()
      return this.recordUnconfirmedVitestWindow(
        index,
        stop,
        this.sanitizeWindowReadError(error, ''),
      )
    }
    this.abort.signal.throwIfAborted()
    let parsed = parseVitestTestWindow(answer)
    if (
      parsed?.kind === 'absent' &&
      parsed.workerUnavailable === true &&
      this.isCurrentPause(stop)
    ) {
      // Vitest vmThreads/vmForks inject __vitest_worker__ only on the VM context, not the outer worker's default context.
      const onFrame = await this.readVitestTestWindowOnFrame(frameId)
      this.abort.signal.throwIfAborted()
      if (onFrame !== undefined) parsed = onFrame
    }
    if (parsed === undefined)
      return this.recordUnconfirmedVitestWindow(
        index,
        stop,
        'Vitest worker state returned an unrecognized test window.',
      )
    if (parsed.kind === 'absent')
      return this.recordUnconfirmedVitestWindow(index, stop, parsed.reason)
    return parsed
  }

  /**
   * Evaluates a `bun-test` pause at a declared stop's place against the Bun test bootstrap's window.
   * Called by {@link stopInsideCitedTest}.
   *
   * @param index - Declared stop index.
   * @param candidate - Matched pause candidate.
   * @param launch - Sealed `bun-test` launch.
   * @returns Stop candidate when inside the cited test, `undefined` when resumed/left to the learner, or {@link LOOK_AT_PAUSE_AGAIN}.
   * @example await this.stopInsideCitedBunTest(0, candidate, launch)
   */
  private async stopInsideCitedBunTest(
    index: number,
    candidate: StopCandidate,
    launch: PreparedBunTestLaunch,
  ): Promise<StopCandidate | typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    // The pause the test was released at began while the hold kept every test waiting.
    if (candidate.stop === this.releasedAtPause)
      return this.resumeReleasedAtPause(candidate.stop)
    const testWindow = await this.readBunTestWindow(index, launch.holdToken)
    // The learner may have continued this pause while its window was read, and the test may have run on (to this stop inside the cited test, for instance): the answer may then describe that later moment (p3 window-answer-for-replaced-pause).
    const isOutsideFirstTest =
      testWindow !== undefined &&
      !testWindow.insideTest &&
      testWindow.testsEntered <= 1
    // So a pause that no longer holds the test is not made the stop and changes no attribution, and the next look examines its successor, or this pause again once the adapter refused a resume of it that waited for its answer; only a window read closed before a second test, which changes neither, still journals it below as not resumed.
    if (!isOutsideFirstTest && !this.isCurrentPause(candidate.stop))
      return this.lookAgainWhileResumeAwaited(candidate.stop)
    this.withdrawAtPause(index, testWindow)
    if (testWindow === undefined) return candidate
    // The stop keeps the attempt of the cited test it paused in.
    if (testWindow.insideTest)
      return { ...candidate, testsEntered: testWindow.testsEntered }
    return this.handleOutsideTestPause(
      index,
      candidate,
      launch.stops[index]!,
      testWindow.testsEntered,
    )
  }

  /**
   * Evaluates a `node-native` pause at a declared stop's place against the window kept by `nodeNativeTestBootstrap.ts` ({@link judgeNodeNativePause}): captures the cited test's own work and, as counted by its timing, work without an async context of its own that ran while only the cited test ran; resumes/skips every other pause (module load, a hook, another test, after the test, or work it cannot tell); and withdraws attribution when the window is unconfirmed (`untracked: true` — including Node 24.0–24.18 without `getTestContext()` whenever paused outside tracked windows/suites) or a second test entered.
   * Called by {@link stopInsideCitedTest}.
   *
   * @param index - Declared stop index.
   * @param candidate - Matched pause candidate.
   * @param launch - Sealed `node-native` launch.
   * @returns Stop candidate when it counts as the cited test's (or is unconfirmed), `undefined` when resumed/left to learner, or {@link LOOK_AT_PAUSE_AGAIN}.
   * @example await this.stopInsideCitedNodeNativeTest(0, candidate, launch)
   */
  private async stopInsideCitedNodeNativeTest(
    index: number,
    candidate: StopCandidate,
    launch: PreparedFollowedTestLaunch,
  ): Promise<StopCandidate | typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    const testWindow = await this.readNodeNativeTestWindow(
      index,
      launch.windowToken,
    )
    const judgement =
      testWindow && judgeNodeNativePause(testWindow, launch.testTitles)
    const countsBy = judgement?.countsBy
    if (
      !isOutsideFirstNodeNativeTest(testWindow, countsBy) &&
      !this.isCurrentPause(candidate.stop)
    )
      return this.lookAgainWhileResumeAwaited(candidate.stop)
    // Only now: a read that the learner's Continue overtook says nothing about the test.
    this.keepNodeOwnTimeout(testWindow)
    this.withdrawNodeNativeAtPause(index, testWindow, countsBy !== undefined)
    if (testWindow === undefined || judgement === undefined) return candidate
    if (judgement.countsBy === undefined)
      return this.passOverNodeNativePause(
        index,
        candidate,
        launch.stops[index]!,
        testWindow,
        judgement.doubt,
      )
    return {
      ...candidate,
      testsEntered: testWindow.testsEntered,
      ...(countsBy === 'timing' ? { attribution: 'timing' } : {}),
    }
  }

  /**
   * Passes over a `node-native` pause that does not count as the cited test's, and keeps why work that ran while that test ran does not count, for the error of a run that ends before the stop.
   * Called by {@link stopInsideCitedNodeNativeTest}.
   *
   * @param index - Declared stop index.
   * @param candidate - Matched pause candidate.
   * @param stop - Declared stop metadata.
   * @param testWindow - The window at the pause.
   * @param doubt - What keeps work without an async context from counting, if anything ({@link judgeNodeNativePause}).
   * @returns `undefined` or {@link LOOK_AT_PAUSE_AGAIN}.
   * @example await this.passOverNodeNativePause(0, candidate, launch.stops[0]!, testWindow, 'other-server')
   */
  private passOverNodeNativePause(
    index: number,
    candidate: StopCandidate,
    stop: PreparedFollowedTestLaunch['stops'][number],
    testWindow: NodeNativeTestWindow,
    doubt: NodeNativeTimingDoubt | undefined,
  ): Promise<typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    const reason = doubt && NODE_NATIVE_TIMING_DOUBT_TEXT[doubt]
    if (reason !== undefined)
      this.timingDoubts.set(
        index,
        `${reason} ${NODE_NATIVE_TIMING_DOUBT_ADVICE}`,
      )
    return this.handleOutsideTestPause(
      index,
      candidate,
      stop,
      testWindow.testsEntered,
      testWindow.phase,
      reason,
    )
  }

  /**
   * Shared handler for a pause at a declared stop's place occurring outside the cited test body (`vitest-node`, `bun-test`, and `node-native`): records `stopsPausedOutsideTest`, resumes only when the owned breakpoint alone caused the current pause, or hands it to the learner.
   * Called by {@link stopInsideCitedVitestTest}, {@link stopInsideCitedBunTest}, and {@link stopInsideCitedNodeNativeTest}.
   *
   * @param index - Declared stop index.
   * @param candidate - Matched pause candidate.
   * @param stop - Declared stop metadata.
   * @param testsEntered - Number of tests entered so far.
   * @param phase - Optional `node-native` window phase (`outside`, `hook`, `beforeEach`, `afterEach`, `test`).
   * @param reason - Why a `node-native` pause that ran while the cited test ran does not count all the same.
   * @returns `undefined` or {@link LOOK_AT_PAUSE_AGAIN}.
   * @example await this.handleOutsideTestPause(0, candidate, launch.stops[0]!, 0, 'beforeEach')
   */
  private async handleOutsideTestPause(
    index: number,
    candidate: StopCandidate,
    stop: { file: string; source: { line: OneBasedLine } },
    testsEntered: number,
    phase?: NodeNativeTestWindowPhase,
    reason?: string,
  ): Promise<typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    this.stopsPausedOutsideTest.add(index)
    // Read with nothing awaited before the Continue: the learner may have continued this pause, and reached another on its thread, while its stack and window were read.
    const isCurrent = this.isCurrentPause(candidate.stop)
    const resumed =
      isCurrent &&
      this.isOwnedBreakpointPauseAlone(
        candidate.stop,
        stop,
        candidate.frame.line,
      )
    const journaled = this.recordStopOutsideTest({
      index,
      testsEntered,
      resumed,
      ...(phase !== undefined ? { phase } : {}),
      ...(reason !== undefined ? { reason } : {}),
    })
    if (!isCurrent) return this.lookAgainWhileResumeAwaited(candidate.stop)
    if (!resumed) {
      this.recordLearnerPause(index, candidate.stop, candidate.frame)
      return undefined
    }
    if (!journaled) this.forgetPauseRecords(candidate.stop)
    await awaitResponse(
      this.bound!.session.customRequest('continue', {
        threadId: candidate.stop.threadId,
      }),
      'the continuation of a pause outside the cited test',
      this.abort.signal,
    )
    return undefined
  }

  /**
   * Sanitizes a caught `evaluateInTest` failure for `node-native` window reads: hides private roots, redacts credential shapes and control characters ({@link sanitizeCause}), masks `ws://`/`wss://` inspector URLs, and masks the run's per-run window token.
   * Called by {@link readNodeNativeTestWindow} before storing `windowAbsenceReason` or journaling `node-test.test-window-unconfirmed`.
   *
   * @param error - Caught CDP evaluation failure.
   * @param windowToken - Per-run window token to redact if echoed.
   * @returns Sanitized cause safe for events, durable history, and replay responses.
   * @example this.sanitizeWindowReadError(error, windowToken)
   */
  private sanitizeWindowReadError(error: unknown, windowToken: string): string {
    const sanitized = sanitizeCause(error, this.privateRoots).replace(
      INSPECTOR_WEBSOCKET_URL,
      REDACTION_MASK,
    )
    return windowToken.length > 0
      ? sanitized.split(windowToken).join(REDACTION_MASK)
      : sanitized
  }

  /**
   * Reads the synchronous `AsyncLocalStorage` test-window state of a paused `node-native` process over CDP; marks `node-test.test-window-unconfirmed` when the read fails, returns no window, or `nodeNativeTestBootstrap.ts` flags `untracked: true` (an untracked `node:test` handle on Node 24.19+, or any pause outside tracked windows/suites on Node 24.0–24.18 without `getTestContext()`).
   * Called by {@link stopInsideCitedNodeNativeTest}.
   *
   * @param index - Declared stop index.
   * @param windowToken - Per-run window token passed to `nodeNativeTestBootstrap.ts`.
   * @returns Confirmed {@link NodeNativeTestWindow}, or `undefined` when unconfirmed.
   * @example await this.readNodeNativeTestWindow(0, launch.windowToken)
   */
  private async readNodeNativeTestWindow(
    index: number,
    windowToken: string,
  ): Promise<NodeNativeTestWindow | undefined> {
    this.windowAbsenceReason = undefined
    let answer: unknown
    try {
      answer = await this.evaluateInTest(
        nodeNativeTestWindowExpression(windowToken),
        "the cited test's window",
        this.abort.signal,
        NODE_NATIVE_TEST_WINDOW_READ_TIMEOUT_MS,
      )
    } catch (error) {
      this.abort.signal.throwIfAborted()
      const reason = this.sanitizeWindowReadError(error, windowToken)
      this.windowAbsenceReason = reason
      this.record('node-test.test-window-unconfirmed', { index, reason })
      return undefined
    }
    const parsed = parseNodeNativeTestWindow(answer)
    if (parsed === undefined) {
      const reason = "Codebook's test bootstrap answered no test window."
      this.windowAbsenceReason = reason
      this.record('node-test.test-window-unconfirmed', { index, reason })
      return undefined
    }
    if (parsed.untracked) {
      const reason =
        parsed.registrationsCount === 0
          ? 'registrationsCount is 0 because the test bypassed import/require("node:test") or ran on Node without getTestContext() before any tracked registration'
          : 'an untracked node:test handle entered a test outside the bootstrap wrapper'
      this.windowAbsenceReason = reason
      this.record('node-test.test-window-unconfirmed', { index, reason })
      return undefined
    }
    return parsed
  }

  /**
   * Records a second-test/non-matching-test stop attribution withdrawal for a `node-native` pause.
   * Called by {@link withdrawNodeNativeAtPause}.
   *
   * @param index - Declared stop index.
   * @param testWindow - Confirmed window.
   * @param matchesCited - Whether the window is in `phase === "test"` matching `testTitles`.
   * @example this.withdrawNodeNativeSecondTest(0, testWindow, false)
   */
  private withdrawNodeNativeSecondTest(
    index: number,
    testWindow: NodeNativeTestWindow,
    matchesCited: boolean,
  ): void {
    const enteredOtherTest =
      testWindow.testsEntered > 1 ||
      (testWindow.phase === 'test' && !matchesCited)
    if (!enteredOtherTest || this.refusedAfterSecondTest !== undefined) return
    // Report the real multi-test count only when more than one test entered; a single non-matching test states that accurately instead of fabricating 2.
    this.refusedAfterSecondTest =
      testWindow.testsEntered > 1
        ? severalNodeNativeTestsEnteredText(
            testWindow.testsEntered,
            this.configuration.testFile,
            index + 1,
            this.followedRunner,
          )
        : `${followedTestRunnerText(this.followedRunner)} had entered another test of ${this.configuration.testFile} (not the cited test) when declared stop ${index + 1} paused, so no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test.`
    this.journalStopsUnattributed(
      this.refusedAfterSecondTest,
      this.owned?.elapsedMs() ?? 0,
    )
  }

  /**
   * Withdraws stop attribution for a `node-native` run when a pause occurs with an unconfirmed test window or after a second / non-matching test entered.
   * Called by {@link stopInsideCitedNodeNativeTest}.
   *
   * @param index - Declared stop index.
   * @param testWindow - Confirmed window or `undefined` when unconfirmed.
   * @param matchesCited - Whether the window is in `phase === "test"` matching `testTitles`.
   * @example this.withdrawNodeNativeAtPause(0, testWindow, false)
   */
  private withdrawNodeNativeAtPause(
    index: number,
    testWindow: NodeNativeTestWindow | undefined,
    matchesCited: boolean,
  ): void {
    if (testWindow !== undefined) {
      this.withdrawNodeNativeSecondTest(index, testWindow, matchesCited)
      return
    }
    if (this.refusedUnconfirmedWindow !== undefined) return
    this.refusedUnconfirmedWindow = unconfirmedNodeNativeTestWindowText(
      this.configuration.testFile,
      index + 1,
      this.windowAbsenceReason,
    )
    this.journalStopsUnattributed(
      this.refusedUnconfirmedWindow,
      this.owned?.elapsedMs() ?? 0,
    )
  }

  /**
   * Resumes the pause a Bun test was released at ({@link releasedAtPause}) at the look of the stop's wait that matched it, and journals its `node-test.stop-outside-test` with `resumed: true` right before the Continue; a pause the learner continued meanwhile is left as it is, and journaled with `resumed: false` once it no longer holds the test ({@link settleOwnHoldPause}).
   * Why it exists: the pause began while the hold kept every test waiting, so it is outside the cited test whatever its window answers, and the run's own breakpoint alone made it ({@link classifyHoldPause}); journaled at a look where a Continue of the learner's still waited for its answer, it read `resumed: false`, and `resumed: true` as well once the adapter refused that Continue and Codebook resumed it (Cycle 0157 /gstack-ship pass 2).
   * Called by {@link stopInsideCitedTest} for that pause.
   * @param pause - The pause the test was released at.
   * @returns `undefined` once Codebook resumed it, or once it no longer holds the test; {@link LOOK_AT_PAUSE_AGAIN} while a resume or step of it waits for the adapter's answer.
   * @throws When the run is cancelled, or the Continue fails.
   * @example await this.resumeReleasedAtPause(pause) // => undefined, with { index: 0, testsEntered: 0, resumed: true } journaled and the Continue sent
   */
  private async resumeReleasedAtPause(
    pause: NativePause,
  ): Promise<typeof LOOK_AT_PAUSE_AGAIN | undefined> {
    // Read with nothing awaited before the Continue: the learner may have continued it while its stack was read.
    if (!this.isCurrentPause(pause)) {
      this.settleOwnHoldPause()
      return this.lookAgainWhileResumeAwaited(pause)
    }
    this.unrecordedOwnPause = undefined
    this.recordStopOutsideTest({
      index: 0,
      testsEntered: HELD_BUN_TEST_WINDOW.testsEntered,
      resumed: true,
    })
    await awaitResponse(
      this.bound!.session.customRequest('continue', {
        threadId: pause.threadId,
      }),
      'the continuation of a pause outside the cited test',
      this.abort.signal,
    )
    return undefined
  }

  /**
   * Withdraws a Bun run's stops' attribution at a pause at a declared stop's place, before Bun's report could: once Bun had entered a second test (until the report decides, {@link refusedAfterSecondTest}, p1/outside-voice#3), or when the pause's test window could not be read (for good, {@link refusedUnconfirmedWindow}); each withdrawal is journaled for the history the first time it stands ({@link journalStopsUnattributed}), whether or not a stop is captured after it (Cycle 0156 /gstack-ship pass 3).
   * Called by {@link stopInsideCitedTest} for each Bun pause at a declared stop's place, right after its window was read, inside or outside the cited test.
   * @param index - The declared stop being awaited.
   * @param testWindow - The window as read ({@link readBunTestWindow}); `undefined` when it could not be read.
   * @example this.withdrawAtPause(1, { insideTest: false, testsEntered: 2 }) // refusedAfterSecondTest holds the sentence, journaled once
   */
  private withdrawAtPause(
    index: number,
    testWindow: BunTestWindow | undefined,
  ): void {
    // A pause after Bun entered a second test can be no stop the run attributes to the cited test before Bun's report tells which tests ran.
    if (
      testWindow !== undefined &&
      testWindow.testsEntered > 1 &&
      this.refusedAfterSecondTest === undefined
    ) {
      this.refusedAfterSecondTest = severalBunTestsEnteredText(
        testWindow.testsEntered,
        this.configuration.testFile,
        index + 1,
      )
      this.journalStopsUnattributed(
        this.refusedAfterSecondTest,
        this.owned?.elapsedMs() ?? 0,
      )
    }
    // A pause whose window could not be read may be a hook's, which no report shows: it is still captured, but no stop of the run is attributed to the cited test, whatever the report says.
    if (
      testWindow === undefined &&
      this.refusedUnconfirmedWindow === undefined
    ) {
      this.refusedUnconfirmedWindow = unconfirmedBunTestWindowText(
        this.configuration.testFile,
        index + 1,
        this.windowAbsenceReason,
      )
      this.journalStopsUnattributed(
        this.refusedUnconfirmedWindow,
        this.owned?.elapsedMs() ?? 0,
      )
    }
  }

  /**
   * Hands a Bun run's withdrawal of its stops' attribution to the history's journal at once, as `node-test.stops-unattributed` with the sentence and the time: the service writes it as a storage-only entry ({@link NodeTestHistoryWriter.appendStopsUnattributed}), so a save or a read before the seal, and a journal recovered after the window closed, refuse every stop of the run, also those captured before it (Cycle 0156 /gstack-ship pass 3).
   * Called by {@link withdrawAtPause} and by {@link verifyResult}, the first time each withdrawal stands; a Vitest run journals nothing, since an older Codebook reads its header 2 journal strictly.
   * @param reason - The run's sentence.
   * @param elapsedMs - When the run saw it, on the test process's clock, taken in the step that hands it over, so no entry the journal received before is later; for a report read at the test's end, the result's own time, which the result entry that follows it carries too.
   * @example this.journalStopsUnattributed(this.refusedAfterSecondTest, this.owned?.elapsedMs() ?? 0)
   */
  private journalStopsUnattributed(reason: string, elapsedMs: number): void {
    if (!this.tracksTestWindow) return
    // The write settles on its own: one the history refuses ends its timeline, which its seal then reads as partial.
    void Promise.resolve(
      this.record('node-test.stops-unattributed', { reason, elapsedMs }),
    ).catch(() => undefined)
  }

  /**
   * Reads the cited test's window at a Bun test's pause: one read of the test bootstrap's window ({@link bunTestWindowExpression}) through the bound session's CDP connection, as the hold is read, within {@link BUN_TEST_WINDOW_READ_TIMEOUT_MS}; a window it cannot read is journaled as `node-test.test-window-unconfirmed` with why: the read's failure, the bootstrap's own reason when it keeps no window (kept for {@link withdrawAtPause} as {@link windowAbsenceReason}), or that it answered no window.
   * Called by {@link stopInsideCitedTest} for each Bun pause at a declared stop's place.
   * @param index - The declared stop being awaited.
   * @param holdToken - The run's hold token.
   * @returns The window ({@link bunTestWindowOf}); `undefined` when the read got no answer in time, failed, was answered with the bootstrap's reason for keeping none, or with no window.
   * @throws When the run is cancelled.
   * @example
   * await this.readBunTestWindow(0, launch.holdToken) // => { insideTest: false, testsEntered: 1 } at a pause in an afterAll hook
   * await this.readBunTestWindow(0, launch.holdToken) // => undefined, journaling "The test bootstrap kept no test window: a hook was refused." beside a bootstrap that answered that reason
   */
  private async readBunTestWindow(
    index: number,
    holdToken: string,
  ): Promise<BunTestWindow | undefined> {
    // Each read answers anew, so a withdrawal names only the reason of the read right before it.
    this.windowAbsenceReason = undefined
    let answer: unknown
    try {
      answer = await this.evaluateInTest(
        bunTestWindowExpression(holdToken),
        "the cited test's window",
        this.abort.signal,
        BUN_TEST_WINDOW_READ_TIMEOUT_MS,
      )
    } catch (error) {
      // A cancelled run ends here; any other failure leaves the window unconfirmed.
      this.abort.signal.throwIfAborted()
      this.record('node-test.test-window-unconfirmed', {
        index,
        reason: thrownMessage(error),
      })
      return undefined
    }
    const read = bunTestWindowOf(answer)
    // A window the bootstrap keeps is the pause's answer.
    if (read !== undefined && !('absence' in read)) return read
    // A bootstrap that kept no window gives its reason, which the event and the withdrawal name; any other answer gives none.
    this.windowAbsenceReason = read?.absence
    this.record('node-test.test-window-unconfirmed', {
      index,
      reason:
        read === undefined
          ? 'The test bootstrap answered no test window.'
          : `The test bootstrap kept no test window: ${read.absence}.`,
    })
    return undefined
  }

  /**
   * Tells whether the run's own breakpoint alone can have made a pause at the declared stop's place, so Codebook may resume it: a `breakpoint` pause that no step of the learner led to ({@link NativePause.afterLearnerStep}) and that names only the owned breakpoint's id, or names none (a Bun module's pause, Cycle 0152 N0) while no breakpoint of the learner lay on a line from the declared to the paused one when it arrived ({@link learnerHeldBreakpointAt}, which compares the paths in one form).
   * Called by {@link stopInsideCitedTest} for a Bun pause outside the cited test, and by {@link classifyHoldPause} for a pause at the first stop's place before the hold's release; a pause it refuses stays the learner's (fail closed).
   * @param pause - The pause, with the learner's breakpoints as they stood when it arrived.
   * @param selected - The declared stop: its file and line.
   * @param pausedLine - The line the pause stands on, in the stop's statement.
   * @returns `true` when no breakpoint or step of the learner can have made the pause.
   * @example
   * this.isOwnedBreakpointPauseAlone({ reason: 'breakpoint', hitBreakpointIds: [7, 12], … }, stop, 3) // => false while 12 is the learner's
   * this.isOwnedBreakpointPauseAlone({ reason: 'breakpoint', learnerBreakpoints: [{ file: '/tmp/repo/src/slug.ts', line: 3 }], … }, { file: '/private/tmp/repo/src/slug.ts', source: { line: 3 } }, 3) // => false: the learner's breakpoint lay on the line
   */
  private isOwnedBreakpointPauseAlone(
    pause: NativePause,
    selected: { file: string; source: { line: OneBasedLine } },
    pausedLine: OneBasedLine,
  ): boolean {
    // The adapter names the breakpoint that a step lands on, so the learner's step shows only in the request before the pause.
    if (pause.reason !== 'breakpoint' || pause.afterLearnerStep) return false
    const hitIds = pause.hitBreakpointIds ?? []
    // An id-less pause is the owned breakpoint's alone only when learner breakpoints were snapshotted and none could have paused there (fail closed).
    if (hitIds.length === 0) {
      if (pause.learnerBreakpoints === undefined) return false
      return !this.learnerHeldBreakpointAt(
        pause,
        selected.file,
        selected.source.line,
        pausedLine,
      )
    }
    return hitIds.every((id) => id === this.ownedBreakpointId)
  }

  /**
   * Tells whether an enabled source breakpoint of the learner lay on a line of a file, or on one of several lines, when a pause arrived, the evidence that an id-less pause there may be the learner's.
   * The breakpoint's file and the given one are compared as one form of their paths ({@link canonicalFsPath}: the real path, without letter case on macOS and Windows), because the editor names a breakpoint's file as the learner opened the folder (through a symbolic link, `/tmp` for `/private/tmp`, or in other letter case) while the declared source is the real file the run resolved.
   * Called by {@link isAtBoundPlace} and {@link isOwnedBreakpointPauseAlone} for an id-less pause, with the lines from the declared to the paused one, since the debugger moves a breakpoint of the learner on the declared line as it moved the stop; and by {@link learnerStandsInForStop}.
   * @param pause - The pause, with the learner's breakpoints as they stood when it arrived.
   * @param file - The declared source.
   * @param line - The declared one-based line.
   * @param lastLine - The last line that counts; the declared one when left out.
   * @returns `true` when one of the learner's breakpoints lay on such a line of that file.
   * @example this.learnerHeldBreakpointAt(pause, '/private/tmp/repo/src/slug.ts', 3) // => true while the learner's breakpoint on /tmp/repo/src/slug.ts:3 was enabled as the pause arrived
   */
  private learnerHeldBreakpointAt(
    pause: Pick<NativePause, 'learnerBreakpoints'>,
    file: string,
    line: OneBasedLine,
    lastLine: OneBasedLine = line,
  ): boolean {
    const declaredFile = canonicalFsPath(file)
    // Only a breakpoint on such a line is resolved: the line is compared first.
    return (pause.learnerBreakpoints ?? []).some(
      (place) =>
        place.line >= line &&
        place.line <= lastLine &&
        canonicalFsPath(place.file) === declaredFile,
    )
  }

  /**
   * Journals a Bun pause outside the cited test as `node-test.stop-outside-test`, once for each record it makes: the stop, the tests Bun had entered and whether Codebook resumed the pause.
   * Why it exists: a hook that runs the declared line in a loop pauses there again and again with the same record, and a record of each pause would spend the run's events (the service keeps a run's first 10,000) and push the learner's later events out of what the agent reads (Cycle 0156 /gstack-ship pass 2, red team).
   * Called by {@link stopInsideCitedTest} for each Bun pause outside the cited test, by {@link classifyHoldPause} for a pause at the first stop's place before the hold's release that a breakpoint or step of the learner made too, and for one the run's own breakpoint alone made by {@link resumeReleasedAtPause} or {@link settleOwnHoldPause}.
   * @param outsidePause - The record: the stop's index, the tests Bun had entered and whether Codebook resumed the pause; on `node-native` also the window's phase, and why a pause that ran while the cited test ran does not count.
   * @returns `true` when it journaled the record now; `false` for a repeat of a record journaled already, whose pause the caller lets keep no records of its own when Codebook resumes it ({@link forgetPauseRecords}).
   * @example
   * this.recordStopOutsideTest({ index: 0, testsEntered: 0, resumed: true }) // => true: journals it
   * this.recordStopOutsideTest({ index: 0, testsEntered: 0, resumed: true }) // => false: journals nothing, the hook paused there again
   */
  private recordStopOutsideTest(outsidePause: {
    index: number
    testsEntered: BunTestWindow['testsEntered']
    resumed: boolean
    phase?: NodeNativeTestWindowPhase
    reason?: string
  }): boolean {
    const key = `${outsidePause.index}:${outsidePause.testsEntered}:${outsidePause.resumed}:${outsidePause.phase ?? ''}:${outsidePause.reason ?? ''}`
    // A record the run journaled already says the same.
    if (this.journaledOutsidePauses.has(key)) return false
    this.journaledOutsidePauses.add(key)
    this.record('node-test.stop-outside-test', outsidePause)
    return true
  }

  /**
   * Tells whether a pause still holds its session as Codebook read it: it is the session's latest `stopped` event, no resume or step of it waits for the adapter's answer or was accepted, no `continued` event came, and the session did not end ({@link PausedSessions.has}).
   * Why it exists: a pause is judged across awaited reads (its stack, a Bun test's window), during which the learner can continue it and reach another pause on the same thread, which a Continue sent with that thread would resume. Called by {@link stopInsideCitedTest} once a Bun pause's window was read, before the answer makes the stop or changes the run's attribution, and right before it resumes a pause outside the cited test, by {@link resumeReleasedAtPause} right before its Continue, by {@link currentPauseTop} once a look's stack read ended, by {@link stopStackOf} once the read of a stop's call stack failed, and by {@link ownHoldPause} and {@link checkedWithCallers}.
   * @param pause - The pause that was read.
   * @returns `true` while the pause is current, also again once the adapter refused a resume of it; `false` once a later pause of its session arrived, while a resume or step of it waits for its answer, once one was accepted or a `continued` event came, and once its session ended.
   * @example this.isCurrentPause(pause) // => false once the learner continued the pause and their own breakpoint paused the thread again
   */
  private isCurrentPause(pause: NativePause): boolean {
    return (
      this.pausedSessions.has(pause.sessionId) &&
      this.stops.findLast((stop) => stop.sessionId === pause.sessionId) ===
        pause
    )
  }

  /**
   * Tells the wait for a declared stop whether to look again at a pause that was no longer current once its stack, or a Bun pause's test window, was read ({@link isCurrentPause}): yes while the pause still holds the test and a resume or step of it waits for the adapter's answer, which the adapter may refuse, leaving the test paused where it was; no once a newer pause replaced it, or its pause or session ended.
   * Why it exists: the wait looks at each pause once, so a pause it passed over while the learner's Continue of it waited for its answer held the test with nobody looking at it once the adapter refused that Continue: a declared stop never captured, or a hook's pause neither resumed nor reported (crf#11).
   * Called by {@link stopInsideCitedTest} for a pause that was not current once its window was read, by {@link examinePause} for one that was not current once its stack, or its callers, were read, and by {@link resumeReleasedAtPause}.
   * @param pause - The pause that was read.
   * @returns {@link LOOK_AT_PAUSE_AGAIN} while a resume or step of the pause waits for its answer; `undefined` for a pause that no longer holds the test.
   * @example this.lookAgainWhileResumeAwaited(pause) // => 'look-at-pause-again' while the learner's Continue of the pause waits for the adapter's answer
   */
  private lookAgainWhileResumeAwaited(
    pause: NativePause,
  ): typeof LOOK_AT_PAUSE_AGAIN | undefined {
    // Still the session's latest pause, and not ended: only a request to run on that waits for its answer made it not current.
    return this.holdsTest(pause) ? LOOK_AT_PAUSE_AGAIN : undefined
  }

  /**
   * Tells whether a pause still holds its session's test: it is the session's latest `stopped` event and its pause has not ended, also while a resume or step of it waits for the adapter's answer, which may refuse it ({@link PausedSessions.remainsPaused}); unlike {@link isCurrentPause}, which answers `false` from such a request on.
   * Called by {@link lookAgainWhileResumeAwaited} and {@link settleOwnHoldPause}.
   * @param pause - The pause.
   * @returns `false` once a later pause of its session arrived, the adapter accepted a resume or step of it or announced that the test runs on, or its session ended.
   * @example this.holdsTest(pause) // => true while the learner's Continue of the pause waits for the adapter's answer
   */
  private holdsTest(pause: NativePause): boolean {
    return (
      this.pausedSessions.remainsPaused(pause.sessionId) &&
      this.stops.findLast((stop) => stop.sessionId === pause.sessionId) ===
        pause
    )
  }

  /**
   * Journals the `node-test.stop-outside-test` of the run's own pause before a Bun test's release ({@link unrecordedOwnPause}) with `resumed: false` once it no longer holds the test ({@link holdsTest}) and Codebook did not resume it: the learner continued it, a newer pause replaced it, or its session ended while the run still waited; nothing while it still holds the test, also while a Continue of the learner's waits for an answer that may refuse it. A run that ends while the pause still holds the test (a refusal before or at the release, or a Stop, which ends the waits before their next look) journals no record of it.
   * Why it exists: the waits before the release and for a stop look only at the session's latest pause, so such a pause that the learner continued before a look examined it, before the release or before the stop's wait began, had no record although the run counts it as a stop that paused outside the cited test ({@link bunEarlyExitText}) (Cycle 0157 /gstack-ship pass 2).
   * Called at each look of the wait before the release ({@link prepareFirstBunStop}) and once it ended, at each look of the stop's wait ({@link captureStop}) and when it ends, by {@link classifyHoldPause} before it keeps a newer such pause, and by {@link resumeReleasedAtPause} for a pause the learner continued.
   * @example this.settleOwnHoldPause() // journals { index: 0, testsEntered: 0, resumed: false } once the learner continued the timer's pause at slug.ts:3:3
   */
  private settleOwnHoldPause(): void {
    const pause = this.unrecordedOwnPause
    // None waits for its record, or it still holds the test, which Codebook may still resume.
    if (pause === undefined || this.holdsTest(pause)) return
    this.unrecordedOwnPause = undefined
    this.recordStopOutsideTest({
      index: 0,
      testsEntered: HELD_BUN_TEST_WINDOW.testsEntered,
      resumed: false,
    })
  }

  /**
   * Journals a pause Codebook did not make as `node-test.learner-paused`, with the place of its paused frame, so the agent asks the learner to continue it in the native debugger; Codebook never resumes it.
   * Called by {@link captureStop} for a pause before a declared stop, by {@link reportLoadPause} for a pause while a Bun test loads, and by {@link classifyHoldPause} for a pause before a Bun test's release.
   * @param index - The declared stop the run waits for.
   * @param pause - The pause.
   * @param pausedFrame - Its top frame, when the adapter named one; events leave the editor, so a place outside the repository is named by its file name only.
   * @example this.recordLearnerPause(0, pause, { id: 1, name: 'lower', line: 2, column: 3, source: { path: '/repo/src/lower.ts' } }) // records path 'src/lower.ts'
   */
  private recordLearnerPause(
    index: number,
    pause: NativePause,
    pausedFrame: DebugProtocol.StackFrame | undefined,
  ): void {
    const pausedPath = pausedFrame?.source?.path
    const repositoryPath =
      pausedPath === undefined
        ? undefined
        : relative(this.launch!.workspace, pausedPath)
    this.record('node-test.learner-paused', {
      index,
      path:
        pausedPath === undefined
          ? null
          : repositoryPath &&
              !repositoryPath.startsWith('..') &&
              !isAbsolute(repositoryPath)
            ? repositoryPath
            : basename(pausedPath),
      line: pausedFrame?.line ?? null,
      column: pausedFrame?.column ?? null,
      reason: pause.reason,
    })
  }

  /**
   * Restores this run's output tab after the native debugger opened its console, unless the run was aborted: a stop began its release, which disposes the tab, or the learner closed the tab, which aborts the run. The stop or result just observed stands without the reveal (EN5); called by {@link captureStop} and {@link completeOwned}.
   * @example this.revealOutput()
   */
  private revealOutput(): void {
    if (!this.abort.signal.aborted) this.outputTerminal?.reveal()
  }

  /**
   * Continues only the accepted paused session and waits for the real test command outcome; the last continuation {@link StudyService.continue} makes.
   * The process's exit facts are kept when the test runner's report cannot confirm the cited test (EN5): a non-zero exit or a signal already says the test did not pass, so it is returned with the report's problem beside it; an exit 0 rejects, so nothing claims a pass the report did not confirm.
   * A Bun run's exit 0 whose report shows the cited test failed is kept with the report's verdict beside it, so its `node-test.result` event and its history read failed with exit code 0; a Vitest run's rejects instead, since its header 2 history cannot hold that verdict.
   * @returns The exit code or signal, the bounded output, the elapsed time, `reportFailure` for a failing exit whose report could not confirm the cited test, and `reportStatus: 'failed'` for a Bun run's exit 0 whose report shows the cited test failed.
   * @throws When there is no final accepted pause, the pause was resumed, the run was cancelled (also while the adapter has not answered the continue, which is otherwise bounded by {@link ACTIVE_TIMEOUT_MS}), an exit 0 has no report that confirms the cited test, or a Vitest run's exit 0 has a report that shows the cited test failed.
   * @example
   * const result = await run.complete() // => { exitCode: 0, signal: null, output: '…', elapsedMs: 3120 }
   * const failed = await bunRun.complete() // => { exitCode: 0, signal: null, output: ' 0 pass\n 1 fail\n', elapsedMs: 2210, reportStatus: 'failed' }
   */
  complete(): ReturnType<NodeTestRuntime['complete']> {
    const completing = this.completeOwned()
    this.completing = completing.catch(() => undefined)
    return completing
  }

  /**
   * Returns the active run handles required for {@link completeOwned}, throwing if the run is not paused at its final declared stop.
   * Called by {@link completeOwned}.
   *
   * @returns The accepted stop, bound session, owned process, and launch.
   * @throws When the run has no final accepted pause or cannot complete.
   * @example const ready = this.requireFinalCompletionState()
   */
  private requireFinalCompletionState(): {
    stop: NodeTestSourceStop
    bound: BoundNodeTestSession
    owned: Awaited<ReturnType<typeof launchNodeTest>>
    launch: PreparedOwnedTestLaunch
  } {
    const stop = this.acceptedStop
    const bound = this.bound
    const owned = this.owned
    const launch = this.launch
    if (
      !stop ||
      !bound ||
      !owned ||
      !launch ||
      this.releaseBegun ||
      this.advancing ||
      this.hasNextStop()
    )
      throw new Error('Node test has no final owned source pause to continue.')
    return { stop, bound, owned, launch }
  }

  /**
   * Combines the finished process exit facts with the runner's report verification outcome, throwing on an unconfirmed exit 0 or a Vitest exit-0 failure.
   * Called by {@link completeOwned}.
   *
   * @param launch - Sealed launch command.
   * @param result - Process exit facts and output tail.
   * @param report - Verified report status or refusal message.
   * @returns Optional `reportStatus: 'failed'` for header v3/v4 runs that exited 0 despite a failing report.
   * @throws When an exit 0 has no confirming report, or a Vitest run reported failed on exit 0.
   * @example this.resolveCompletionReportStatus(launch, result, report)
   */
  private resolveCompletionReportStatus(
    launch: PreparedOwnedTestLaunch,
    result: { exitCode: number | null; signal: NodeJS.Signals | null },
    report: { status?: SingleTestResult; failure?: string },
  ): 'failed' | undefined {
    const exitPassed = result.exitCode === 0 && result.signal === null
    if (exitPassed && report.failure !== undefined)
      throw new Error(report.failure)
    const reportStatus =
      exitPassed && report.status === 'failed' ? 'failed' : undefined
    // Vitest histories (header 2) cannot store reportStatus beside exit 0; those of the other runners keep both facts.
    if (
      reportStatus === 'failed' &&
      launch.runner !== 'bun-test' &&
      !('windowToken' in launch)
    )
      throw new Error(
        'Vitest reported that the cited test failed despite process exit code 0; the run cannot be marked successful.',
      )
    return reportStatus
  }

  /**
   * Does the work of {@link complete}, which keeps it while it runs so a release waits for it before it removes the report.
   * @returns What {@link complete} returns.
   * @example await this.completeOwned()
   */
  private async completeOwned(): ReturnType<NodeTestRuntime['complete']> {
    const { stop, bound, owned, launch } = this.requireFinalCompletionState()
    this.abort.signal.throwIfAborted()
    await this.assertAcceptedPause(stop, 'the final continuation')
    const signal = AbortSignal.any([
      this.abort.signal,
      AbortSignal.timeout(NODE_TEST_ATTACH_TIMEOUT_MS),
    ])
    // A declared line inside a loop or shared helper would otherwise pause the finishing test with nobody to resume it.
    await this.breakpoint?.retire(bound.session, signal)
    // A stale continuation would otherwise resume whichever later pause the learner reached during retirement.
    await this.assertAcceptedPause(stop, 'the final continuation')
    await this.resumeToEnd(bound.session, owned, stop.threadId)
    // The attach timeout bounds only the retirement above; the remaining tests may run until cancellation or the run deadline.
    const result = await owned.result(this.abort.signal)
    const elapsedMs = owned.elapsedMs()
    const report = await this.verifyResult(
      launch,
      result.output,
      elapsedMs,
    ).then(
      (status) => ({ status, failure: undefined }),
      (error: unknown) => ({
        status: undefined,
        failure: thrownMessage(error),
      }),
    )
    const reportStatus = this.resolveCompletionReportStatus(
      launch,
      result,
      report,
    )
    this.record('node-test.result', {
      exitCode: result.exitCode,
      signal: result.signal,
      elapsedMs,
      output: result.output,
      ...(reportStatus === undefined ? {} : { reportStatus }),
    })
    this.revealOutput()
    return {
      ...result,
      elapsedMs,
      ...(report.failure === undefined
        ? {}
        : { reportFailure: report.failure }),
      ...(reportStatus === undefined ? {} : { reportStatus }),
      ...this.stopsNotReachedSinceLastStop(),
    }
  }

  /**
   * Waits for the owned test process to exit after a refused final `continue`; on `node-native`, probes and detaches on a sticky or newly arriving disconnect notice even though `remainsPaused` stays true after a refused `continue`.
   * Called by {@link resumeToEnd}.
   *
   * @param owned - Running test process handle.
   * @returns Exit status when the process exits within {@link NODE_TEST_EXIT_GRACE_MS}, or `undefined`.
   * @example const exit = await this.waitForExitAfterRefusedContinue(owned)
   */
  private async waitForExitAfterRefusedContinue(
    owned: Awaited<ReturnType<typeof launchNodeTest>>,
  ): Promise<Awaited<ReturnType<typeof owned.waitForExit>>> {
    if (!this.isFollowedNodeRun)
      return owned.waitForExit(NODE_TEST_EXIT_GRACE_MS)
    this.awaitingRefusedFinalContinueExit = true
    try {
      if (this.sawDisconnectNotice)
        await this.detachForDebuggerDisconnectNotice()
      if (this.abort.signal.aborted) return undefined
      return await owned.waitForExit(NODE_TEST_EXIT_GRACE_MS)
    } finally {
      this.awaitingRefusedFinalContinueExit = false
    }
  }

  /**
   * Sends the final Continue. A Continue the adapter refused although the test process ended is taken for an accepted one, for a Vitest run as for a Bun run, and journaled as `node-test.final-continue-refused` with the adapter's words: a test that ends right after its last stop can let its process exit before the debugger answers the resume, and js-debug then refuses the Continue ("Unable to resume", about 7 of 100 runs of a short test on Bun 1.4.5), although the test ran to its end and wrote its report (Cycle 0157, review round; the event: /gstack-ship pass 1).
   * Called by {@link completeOwned}. A release waits for this continuation before it removes the report, so an unanswered Continue must not outlive the run's cancellation.
   * A Stop while the exit is awaited ends the process itself, so that exit shows no run on: the refusal then stands, unjournaled (Cycle 0157 /gstack-ship pass 2).
   * @param session - The bound session, paused at the accepted stop.
   * @param owned - The test process.
   * @param threadId - The thread the accepted stop paused.
   * @throws The refusal, or the end of the wait for its answer, while the test process still runs {@link NODE_TEST_EXIT_GRACE_MS} later, or once the run was cancelled before or during that wait; the run's cancellation.
   * @example await this.resumeToEnd(bound.session, owned, stop.threadId) // resolves once the adapter accepted the Continue, or refused it because the process ended (journaled with reason 'Unable to resume')
   */
  private async resumeToEnd(
    session: vscode.DebugSession,
    owned: Awaited<ReturnType<typeof launchNodeTest>>,
    threadId: DebugThreadId,
  ): Promise<void> {
    try {
      await awaitResponse(
        session.customRequest('continue', { threadId }),
        'the final continuation',
        this.abort.signal,
      )
    } catch (error) {
      // The process's end shows that it ran on, whatever the adapter answered; a cancelled run ends here.
      if (this.abort.signal.aborted) throw error
      const exit = await this.waitForExitAfterRefusedContinue(owned)
      // A Stop during that wait ended the process itself, which shows no run on.
      if (!exit || this.abort.signal.aborted) throw error
      // The run's events keep the refusal it took for an accepted Continue.
      this.record('node-test.final-continue-refused', {
        reason: thrownMessage(error),
        elapsedMs: owned.elapsedMs(),
      })
    }
  }

  /**
   * Reads the test runner's own report of the run once its process ended: Vitest's JSON report ({@link verifyVitestTestResult}) or Bun's JUnit report ({@link verifyBunTestResult}), each of which must show exactly the cited test executed in the cited file. A Bun report that does is checked against the attempts of the cited test too ({@link bunTestRanAgainRefusal}): it shows only the last attempt's result.
   * Why it exists: a stop and an exit code cannot show which test ran: module loading can reach the stop while the runner skips the cited test, and a Bun title pattern can match two tests. Called by {@link completeOwned}, and by {@link explainEarlyExit} for a Bun test that ended before a declared stop.
   * @param launch - The sealed command, whose report location, folders and cited test are read.
   * @param output - The run's captured output, which Bun's reader reads beside its report.
   * @param resultElapsedMs - The time of the test's exit, for a read at the test's end ({@link completeOwned}): a Bun run's refusal is journaled at it, since the result entry that follows carries it; without it, at the time the read ends.
   * @returns `passed` or `failed`, as the report says, also for a Bun run whose test Bun ran more than once, which keeps its stops attributed to no test as {@link reportRefusal} instead.
   * @throws The report's problem: missing, too large, or showing no test or more than one; the first such problem is also kept as {@link reportRefusal}, unless the run was stopped by then (a stopped run keeps its stops citable, F3). Whatever refusal the read leaves kept, thrown or kept beside a status, a Bun run journals for the history at once ({@link journalStopsUnattributed}).
   * @example await this.verifyResult(launch, 'Ran 1 test across 1 file.', 3120) // => 'passed'
   */
  /**
   * Dispatches post-exit report verification for Bun, Node native (`node --test`), or Vitest.
   * Called by {@link verifyResult}.
   *
   * @param launch - Sealed test launch.
   * @param output - Captured process output.
   * @returns `'passed'` or `'failed'`.
   * @example await this.verifyRunnerReport(launch, output)
   */
  private async verifyRunnerReport(
    launch: PreparedOwnedTestLaunch,
    output: string,
  ): Promise<SingleTestResult> {
    if (launch.runner === 'bun-test') {
      const status = await verifyBunTestResult({
        reportFile: launch.report.file,
        workingFolder: launch.workingFolder,
        testFile: launch.testFile,
        citedFile: this.configuration.testFile,
        testTitles: launch.testTitles,
        output,
        workingFolderHasBunfig: launch.execution.workingFolderHasBunfig,
      })
      const ranAgain = await this.bunTestRanAgainRefusal(launch)
      if (ranAgain === undefined) this.refusedAfterSecondTest = undefined
      else if (!this.abort.signal.aborted) this.refusedByReport ??= ranAgain
      return status
    }
    if ('windowToken' in launch)
      return verifyNodeNativeTestResult({
        runner: launch.runner,
        reportFile: launch.report.file,
        testFile: launch.testFile,
        citedFile: this.configuration.testFile,
        testTitles: launch.testTitles,
      })
    return verifyVitestTestResult(
      launch.report.file,
      launch.testFile,
      launch.testTitles,
    )
  }

  private async verifyResult(
    launch: PreparedOwnedTestLaunch,
    output: string,
    resultElapsedMs?: number,
  ): Promise<SingleTestResult> {
    const refusalBefore = this.refusedByReport
    try {
      return await this.verifyRunnerReport(launch, output)
    } catch (error) {
      // The report could not confirm that exactly the cited test ran, so no stop of the run is known to be the cited test's (F3); a run stopped meanwhile keeps its stops citable.
      if (!this.abort.signal.aborted)
        this.refusedByReport ??= thrownMessage(error)
      throw error
    } finally {
      if (
        this.refusedByReport !== undefined &&
        this.refusedByReport !== refusalBefore
      )
        this.journalStopsUnattributed(
          this.refusedByReport,
          resultElapsedMs ?? this.owned?.elapsedMs() ?? 0,
        )
    }
  }

  /**
   * Words why no stop of a Bun run is attributed to the cited test although Bun's report confirmed it: Bun ran the test more than once (its `retry` or `repeats` option), the count of its attempts, which the test bootstrap writes once the tests ended, could not be read, or the bootstrap wrote its marker of an `onTestFinished` callback it registered apart instead ({@link BUN_TEST_CALLBACK_APART_MARKER}).
   * Why it exists: Bun reruns a retried test in the same process and reports one test case with its last attempt's result. A replay of an earlier attempt's values beside that result would claim a run that never happened (Cycle 0156 /gstack-ship pass 3, native adversarial review), and what an earlier attempt left behind can reach a stop in the last attempt, where nothing tells it from that attempt's own work (Cycle 0157, review round). Bun ends a callback registered apart where Bun alone could wait for its `done` and time the test out, so the report's pass may be no result Bun alone gives (Cycle 0157 /gstack-ship pass 3, Codex structured review).
   * Called by {@link verifyResult} once Bun's report confirmed the cited test.
   * @param launch - The sealed `bun test` command, whose private report folder holds the count.
   * @returns The sentence: {@link bunTestCallbackApartText} for the marker, else {@link bunTestRanAgainText}; `undefined` when Bun ran the test once, and when no stop paused with its window read inside the cited test (an unread window withdrew the run's stops already).
   * @example
   * await this.bunTestRanAgainRefusal(launch) // => "Bun ran the cited test of test/slug.test.ts 2 times (…), …" after a retry
   * await this.bunTestRanAgainRefusal(launch) // => "Codebook registered an onTestFinished callback that the cited test of test/slug.test.ts registered in another timer's work, … (…), …" beside the marker
   */
  private async bunTestRanAgainRefusal(
    launch: PreparedBunTestLaunch,
  ): Promise<string | undefined> {
    // No stop paused with its window read inside the cited test, so there is none to withdraw (an unread window withdrew the run's stops already).
    if (this.capturedStopAttempts.length === 0) return undefined
    const counted = await readBunTestEntries(bunTestEntriesFileOf(launch))
    // The bootstrap registered a callback of the test apart: the report's result is unconfirmed whatever the attempts.
    if (counted === BUN_TEST_CALLBACK_APART_MARKER)
      return bunTestCallbackApartText(this.configuration.testFile)
    // A count below a stop's attempt is no count of this run's attempts.
    const attempts = this.capturedStopAttempts.every(
      (attempt) => counted !== undefined && attempt <= counted,
    )
      ? counted
      : undefined
    return attempts === 1
      ? undefined
      : bunTestRanAgainText(this.configuration.testFile, attempts)
  }

  /**
   * Gives the sentence the run's test report refused the cited test with, once a result check at the run's end ({@link verifyResult}) could not confirm that exactly the cited test ran: a title pattern that ran no test or several, another test or file, a failed hook, a describe that threw, or no readable report; for a Bun run whose report confirmed the cited test, also that Bun ran it more than once ({@link bunTestRanAgainRefusal}). Otherwise a Bun run gives its own withdrawal ({@link withdrawalBeforeReport}): from a pause at a declared stop read after Bun had entered a second test on until the report decides, and from a pause whose test window it could not read on whatever the report says.
   * Why it exists: a stop names no test, and Bun has no listing, so a pattern that matches two tests runs both while the stops are recorded; {@link StudyService.sealNodeHistory} attributes a Bun test history's stops to no test with this sentence (F3), also when the learner saves at a pause before the report exists.
   * @returns The report's sentence, else the second-test sentence while the report is unread, else the unread window's sentence; `undefined` while none refused the run (also when the report confirmed the cited test, whatever its result, and when the run was stopped before a check refused it).
   * @example run.reportRefusal // => 'The title pattern matched 2 tests in test/slug.test.ts: ["slug a","b"], ["slug","a b"]; Codebook requires exactly the cited test.'
   */
  get reportRefusal(): string | undefined {
    return this.refusedByReport ?? this.withdrawalBeforeReport
  }

  /**
   * Gives the sentence with which a Bun run withdrew its stops' attribution at run time, before Bun's report could: a pause at a declared stop read after Bun had entered a second test ({@link refusedAfterSecondTest}), else one whose test window could not be read ({@link refusedUnconfirmedWindow}).
   * Called by {@link captureStop}, which journals it with each stop captured once it stands, and by {@link reportRefusal}.
   * @returns The sentence; `undefined` while the run withdrew nothing (also for every Vitest run).
   * @example this.withdrawalBeforeReport // => "Bun had entered 2 tests of test/slug.test.ts when declared stop 1 paused (…), so before Bun's report no stop of the run can be attributed to the cited test; Codebook requires exactly the cited test."
   */
  private get withdrawalBeforeReport(): string | undefined {
    return this.refusedAfterSecondTest ?? this.refusedUnconfirmedWindow
  }

  /** Cancels the run and releases only its tracked native sessions, breakpoint and process group. @example await run.stop() */
  async stop(): Promise<void> {
    // Record the earliest active stop deadline before aborting so prepare() unwind time counts toward the same 10 s terminal-release budget.
    const deadlineAtMs = performance.now() + NODE_SERVER_STOP_DEADLINE_MS
    this.activeStopCalls += 1
    this.stopDeadlineAtMs = Math.min(
      this.stopDeadlineAtMs ?? deadlineAtMs,
      deadlineAtMs,
    )
    try {
      this.abort.abort()
      await this.preparation?.catch(() => undefined)
      await this.release()
    } finally {
      this.activeStopCalls -= 1
      if (this.activeStopCalls === 0) this.stopDeadlineAtMs = undefined
    }
  }

  /**
   * Names the likely cause when the owned test process ended before a declared stop: for the first stop most often a test Vitest skipped, for a later one a stop on a line the test ran before the previous stop and does not run again after it.
   *
   * Called by {@link prepare} when preparation fails before its first stop was reached, and by {@link advance} when the continuation fails after Codebook asked the test to run on and before the next stop was reached. Cancellation and a test that still runs keep their original error.
   *
   * @param error - The failure of the preparation or the continuation.
   * @param stopNumber - The one-based number of the declared stop the test did not reach.
   * @returns The original error, or one that states the exit, the stop it did not reach and when that stop is reached (for stop 1 only when the test runs its line, for a later stop only when it runs after the previous stop): a Vitest test's points to `testTitles`, a Bun test's names its report's problem or why on Bun ({@link bunEarlyExitText}).
   * @example
   * ```ts
   * await this.explainEarlyExit(new Error('Owned Node debugger session terminated or was cancelled.'), 2)
   * // => Error('Owned Node test exited with code 0 before declared stop 2. A declared stop is reached only when ...')
   * ```
   */
  /**
   * Builds the runner-specific early-exit explanation sentence for {@link explainEarlyExit}.
   * Called once the owned test process exited before reaching `stopNumber`.
   *
   * @param exit - Observed process exit code/signal.
   * @param stopNumber - One-based declared stop number not reached.
   * @returns Explanation sentence naming the report problem or unreached/outside-test cause.
   * @example await this.earlyExitMessageFor({ exitCode: 0, signal: null }, 1)
   */
  private earlyExitMessageFor(
    exit: { exitCode: number | null; signal: NodeJS.Signals | null },
    stopNumber: StopNumber,
  ): Promise<string> {
    if (this.runsOnBun)
      return this.reportedEarlyExitText(
        exit,
        stopNumber,
        BUN_TEST_OUTSIDE_TEST_STOP_TEXT,
        BUN_TEST_LOAD_TIME_STOP_TEXT,
      )
    if (this.followedRunner)
      return this.reportedEarlyExitText(
        exit,
        stopNumber,
        followedTestOutsideStopText(this.followedRunner),
        followedTestUnreachedStopText(this.followedRunner),
      )
    const outsideDetail = this.stopsPausedOutsideTest.has(stopNumber - 1)
      ? ' The declared stop paused only outside the cited test body (for example in a hook or while the test module loaded), never inside the cited test.'
      : ''
    return Promise.resolve(
      `${earlyExitSentence(exit, stopNumber)} ${stopReachClause(stopNumber)}; its output is in the Codebook test output.${outsideDetail} If Vitest skipped the cited test, check that testTitles names it exactly; see codebook://help/node-test.`,
    )
  }

  /**
   * Selects the runner-specific recovery text attached to a pre-first-stop `RUNTIME_FAILED` {@link StudyError}.
   * Called by {@link explainEarlyExit}.
   *
   * @returns Recovery sentence naming Bun, Node's built-in test runner, or Vitest.
   * @example this.earlyExitRecovery()
   */
  private earlyExitRecovery(): string {
    if (this.runsOnBun) return NODE_TEST_BUN_FAILED_RECOVERY
    if ('readFiles' in this.plan)
      return packageTestFailedRecovery(this.plan.runner)
    if (this.isFollowedNodeRun) return NODE_TEST_NODE_NATIVE_FAILED_RECOVERY
    return NODE_TEST_VITEST_FAILED_RECOVERY
  }

  private async explainEarlyExit(
    error: unknown,
    stopNumber: StopNumber,
  ): Promise<unknown> {
    if (this.abort.signal.aborted || !this.owned) return error
    // A still-attached session means the process is alive, so this failure has another cause.
    if (this.bound && this.active.has(this.bound.session.id)) return error
    const exit = await this.owned.waitForExit(NODE_TEST_EXIT_GRACE_MS)
    // A stop during that wait began the release, which may remove the report before a read now starts; the read starts only while the run goes on, and the release then waits for it.
    if (!exit || this.abort.signal.aborted) return error
    const message = await this.earlyExitMessageFor(exit, stopNumber)
    // Before the first stop nothing was recorded, so the run ends with a test-run recovery; a later stop keeps the general one.
    return stopNumber === 1
      ? new StudyError(
          'RUNTIME_FAILED',
          message,
          // The exit sentence first, then what the run had failed with, so the cause shows more than the message does.
          `${message} Original error: ${thrownMessage(error)}`,
          this.earlyExitRecovery(),
          error,
        )
      : new Error(message, { cause: error })
  }

  /**
   * Words why a Bun or `node-native` test ended before a declared stop, reading the runner's report before release removes it; a release that a stop begins meanwhile waits for this read ({@link readingEarlyExitReport}).
   * Called by {@link earlyExitMessageFor}.
   *
   * @param exit - How the process ended.
   * @param stopNumber - The one-based number of the declared stop the test did not reach.
   * @param outsideStopText - Runner-specific sentence when the stop paused only outside the cited test.
   * @param unreachedStopText - Runner-specific sentence when the stop never paused.
   * @returns Actionable early-exit explanation.
   * @example await this.reportedEarlyExitText({ exitCode: 0, signal: null }, 1, followedTestOutsideStopText('jest'), followedTestUnreachedStopText('jest'))
   */
  private async reportedEarlyExitText(
    exit: { exitCode: number | null; signal: NodeJS.Signals | null },
    stopNumber: StopNumber,
    outsideStopText: string,
    unreachedStopText: string,
  ): Promise<string> {
    const reading = this.verifyResult(this.launch!, this.owned!.output()).then(
      () => undefined,
      (failure: unknown) => thrownMessage(failure),
    )
    // Kept before the read is awaited, so a stop that lands during it removes the report only once it ended.
    this.readingEarlyExitReport = reading
    const reportProblem = await reading
    // A report that shows the cited test did not run alone names the cause before anything else.
    if (reportProblem !== undefined)
      return `${earlyExitSentence(exit, stopNumber)} ${reportProblem} Its output is in the Codebook test output; see codebook://help/node-test.`
    // A pause that ran while the cited test ran, but could not be told from other work, names that instead.
    const detail =
      this.timingDoubts.get(stopNumber - 1) ??
      (this.stopsPausedOutsideTest.has(stopNumber - 1)
        ? outsideStopText
        : unreachedStopText)
    return `${earlyExitSentence(exit, stopNumber)} ${stopReachClause(stopNumber)}; its output is in the Codebook test output. ${detail} See codebook://help/node-test.`
  }

  private owner(session: vscode.DebugSession): boolean {
    return isDebugSessionOfRun(session, this.name)
  }

  private assertActive(sessionId: DebugSessionId): void {
    if (this.abort.signal.aborted || !this.active.has(sessionId))
      throw new Error(
        'Owned Node debugger session terminated or was cancelled.',
      )
  }

  /**
   * Refuses a Codebook continuation once the learner resumed, stepped or reached a later pause after {@link acceptedStop} was captured.
   * {@link advance} and {@link complete} call it before and after breakpoint retirement, so a stale continue never resumes an unaccepted pause.
   * js-debug re-announces an unchanged pause (`continued`, then `stopped`) when it refreshes the stack, for example after Toggle Skipping this File;
   * such a pause is adopted only when no client resume preceded it and the paused top frame is still the accepted position.
   * @param stop - The accepted stop being continued.
   * @param purpose - What the continuation was for, named in the refusal.
   * @throws When the session ended, the pause was resumed, or a different pause replaced it.
   * @example
   * ```ts
   * await this.assertAcceptedPause(stop, 'the final continuation') // throws after a manual Continue in the native debugger
   * ```
   */
  private async assertAcceptedPause(
    stop: NodeTestSourceStop,
    purpose: string,
  ): Promise<void> {
    this.assertActive(stop.sessionId)
    const refusal = new Error(
      `Owned Node source pause was resumed before ${purpose}.`,
    )
    const sessionPauses = () =>
      this.stops.filter((candidate) => candidate.sessionId === stop.sessionId)
    const pauses = sessionPauses(),
      accepted = this.acceptedPause
        ? pauses.lastIndexOf(this.acceptedPause)
        : -1
    if (!this.pausedSessions.has(stop.sessionId) || accepted < 0) throw refusal
    const laterPauses = pauses.slice(accepted + 1),
      latestPause = laterPauses.at(-1)
    if (!latestPause) return
    // A client resume or step always precedes a genuinely different pause; a stack refresh has none.
    if (
      laterPauses.some(
        (pause) => pause.afterClientResume || pause.threadId !== stop.threadId,
      )
    )
      throw refusal
    const trace = (await awaitResponse(
      this.bound!.session.customRequest('stackTrace', {
        threadId: stop.threadId,
        startFrame: 0,
        levels: 1,
      }),
      'the paused frame',
      this.abort.signal,
    )) as DebugProtocol.StackTraceResponse['body']
    const pausedFrame = trace.stackFrames[0]
    this.assertActive(stop.sessionId)
    // Anything else that resumed the thread, such as another inspector client, leaves a different frame or a newer event.
    const unchanged =
      pausedFrame?.source?.path === stop.frame.source?.path &&
      pausedFrame?.line === stop.frame.line &&
      pausedFrame?.column === stop.frame.column
    if (
      !unchanged ||
      !this.pausedSessions.has(stop.sessionId) ||
      sessionPauses().at(-1) !== latestPause
    )
      throw refusal
    this.record('node-test.pause-refreshed', {
      sessionId: stop.sessionId,
      threadId: stop.threadId,
      line: stop.frame.line,
      column: stop.frame.column,
    })
    this.acceptedPause = latestPause
  }

  /**
   * Releases everything the run owns, one release at a time; called by {@link stop}, and by {@link prepare} and {@link advance} when they fail.
   * A release under way is shared by every caller. One that failed is not kept: the next call runs it again, as the owned process's own close does, so that the service's next stop can release the run once the cause is gone; a kept rejection would leave the run unreleased for good, and every `codebook_start` would answer BUSY until a reload.
   * @throws What {@link releaseOwned} throws; the next call tries again.
   * @example await this.release()
   */
  private async release(): Promise<void> {
    this.releaseBegun = true
    this.sawDisconnectNotice = false
    const attempt = (this.cleanup ??= this.releaseOwned())
    try {
      await attempt
    } catch (error) {
      // Only this failed attempt is dropped; a newer one that a later call started stays shared.
      if (this.cleanup === attempt) this.cleanup = undefined
      throw error
    }
  }

  /** Leaves {@link outputTerminal} to the window when it shows the test's output, or disposes it if open, clearing the handle only on success so a throwing native close remains retryable on the next `stop()`. */
  private disposeOutputTerminalForRetry(): unknown {
    if (!this.outputTerminal) return undefined
    if (this.leaveOutputToWindow?.()) {
      this.outputTerminal = undefined
      this.releaseOutputTerminalPlace = undefined
      return undefined
    }
    try {
      this.outputTerminal.dispose()
      this.outputTerminal = undefined
      return undefined
    } catch (error) {
      return error
    }
  }

  /** Computes remaining terminal-release budget using the earlier of an active {@link stop} deadline and the 10 s bound from `fallbackStartedAtMs`, so joining an in-flight cleanup never extends it. */
  private remainingTerminalReleaseMs(fallbackStartedAtMs: number): number {
    const fallbackDeadlineAtMs =
      fallbackStartedAtMs + NODE_SERVER_STOP_DEADLINE_MS
    const deadlineAtMs = Math.min(
      this.stopDeadlineAtMs ?? fallbackDeadlineAtMs,
      fallbackDeadlineAtMs,
    )
    return Math.max(0, deadlineAtMs - performance.now())
  }

  /** Releases the owned output terminal's column within the remaining stop deadline once `disposeOutputTerminalForRetry()` succeeded. */
  private async releaseOutputTerminalPlaceIfDisposed(
    startedAtMs: number,
    terminalFailure: unknown,
  ): Promise<void> {
    if (terminalFailure || !this.releaseOutputTerminalPlace) return
    const releaseTerminalPlace = this.releaseOutputTerminalPlace
    this.releaseOutputTerminalPlace = undefined
    await releaseTerminalPlace({
      timeoutMs: this.remainingTerminalReleaseMs(startedAtMs),
    })
  }

  /**
   * Stops the run's debug sessions and releases its CDP connection, breakpoint, output terminal, test process group, every Vitest listing that was not released and private report folder; the body of {@link release}, run again after a failure, so each step is one that can be repeated.
   * A run again stops no session that has ended, and stops one that started after the failure: the run hears of ended and of new sessions until a release has succeeded, and an ended one leaves `active`, a new one joins it. VS Code (1.120 to 1.142) stops an ended session that its debug model still lists without a refusal, but refuses one it no longer lists with "debug session not found", and it drops an ended session, and only an ended one, when a newer session of its name starts: a retry that stopped such a session again would fail for good, and every `codebook_start` would answer BUSY until a reload.
   * @throws The first debug session stop that failed, else the failure of the process release, terminal close, or report folder's removal.
   * @example await this.releaseOwned()
   */
  private async releaseOwned(): Promise<void> {
    const startedAtMs = performance.now()
    this.abort.abort()
    this.bound?.cdp.close()
    this.breakpoint?.remove()
    const terminalFailure = this.disposeOutputTerminalForRetry()
    const results = await Promise.allSettled(
      [...this.active.values()].map((session) =>
        vscode.debug.stopDebugging(session),
      ),
    )
    let processFailure: unknown
    try {
      await this.owned?.close()
    } catch (error) {
      processFailure = error
    }
    await this.releaseOutputTerminalPlaceIfDisposed(
      startedAtMs,
      terminalFailure,
    )
    // A listing that may still run is the run's to release: while one cannot be confirmed as ended the release fails, so the next stop tries it again and no next run starts beside it.
    if (!processFailure)
      await releaseRunnerListings(this.unreleasedListings).catch(
        (error: unknown) => {
          processFailure = error
        },
      )
    // The private report is evidence only until the result check, or the read after a Bun test ended early; nothing else reads it. A check or read under way finishes reading first (EN5, F3).
    await this.completing
    await this.readingEarlyExitReport
    if (this.launch)
      await rm(this.launch.report.directory, {
        recursive: true,
        force: true,
      }).catch((error: unknown) => {
        processFailure ??= error
      })
    const failure = results.find((result) => result.status === 'rejected')
    if (failure?.status === 'rejected') throw failure.reason
    if (processFailure) throw processFailure
    if (terminalFailure) throw terminalFailure
    // Only a release that succeeded stops hearing of sessions: until then a session that ends leaves `active`, and one that starts joins it (a test process that outlived a failed release can start a child session), so a retry stops what is running and no more.
    this.tracker.dispose()
    this.termination.dispose()
  }
}
