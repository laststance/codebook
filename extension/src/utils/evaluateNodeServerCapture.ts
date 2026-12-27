import {
  NODE_SERVER_HISTORY_REASON_CODES as CODES,
  NODE_SERVER_REQUEST_CAPTURE_LIMIT,
  VALUE_NOT_SET_REASON,
} from '../constants'
import type { StopIndex, StopNumber } from '../domainTypes'
import type {
  NodeServerHistoryEntry,
  NodeServerHistoryHeader,
  NodeServerSealReason,
  NodeServerSourceEntry,
  NodeServerStopEntry,
} from '../nodeServerHistorySchemas'

import { cutSealReasonPath } from './cutSealReasonPath'
import { isPresentableServerStop } from './isPresentableServerStop'
import { hadItsTurn, readRequestAttempts } from './readRequestAttempts'
import { recordedRequestLine } from './recordedRequestLine'

/** The codes of the reasons every node run profile shares for stops, snapshots, sources, values, appends, size, capture budget and output; a profile names its own so its history never shows another profile's codes. */
type NodeRunSharedReasonCodes = Readonly<
  Record<
    | 'stopNotReached'
    | 'snapshotMissing'
    | 'sourceUnavailable'
    | 'valueUnavailable'
    | 'appendFailed'
    | 'sizeLimit'
    | 'captureBudgetExhausted'
    | 'outputTruncated',
    string
  >
>

/** What only the writer knows when it seals: the failed append, the bounds it reached and the run's capture budget. */
export type NodeServerCaptureFacts = {
  /** The first failed append: the entry before the gap and the failure's cause (already without private paths). */
  appendFailure?: { lastEntry: string; cause: string }
  sizeLimitReached?: boolean
  captureBudgetExhausted?: boolean
  /** Whether the journal is read as an interrupted history: no seal and no writer, so the missing `end` means the recording stopped without one. */
  interrupted?: boolean
}

/**
 * Words an entry the way a reason names the last good entry of a broken history.
 * @param entry - The entry.
 * @returns `stop 2 (entry 14)`, `the request (entry 3)`, `the response (entry 9)` or `output (entry 5)`.
 * @example describeLastNodeServerEntry(stopEntry) // => 'stop 2 (entry 14)'
 */
export function describeLastNodeServerEntry(entry: {
  type: string
  sequence: number
  declaredStopIndex?: StopIndex
}): string {
  const where = `(entry ${entry.sequence})`
  if (entry.type === 'stop' && entry.declaredStopIndex !== undefined)
    return `stop ${entry.declaredStopIndex + 1} ${where}`
  if (entry.type === 'request') return `the request ${where}`
  if (entry.type === 'response') return `the response ${where}`
  return `${entry.type} ${where}`
}

/** Words how a closed server exited: `exit code 1` or `signal SIGTERM`. */
function describeExit(
  end: Extract<NodeServerHistoryEntry, { type: 'end' }>,
): string {
  if (end.signal) return `signal ${end.signal}`
  return end.exitCode === undefined || end.exitCode === null
    ? 'exit code unknown'
    : `exit code ${end.exitCode}`
}

/**
 * The reasons the declared requests of a history lack their answers: for one request the reason of {@link noResponseReason}, for several one reason per request that was not sent or has no response, naming it.
 * Called by {@link evaluateNodeServerCapture}. A response that was still open is a recorded answer: a stream has no end to wait for.
 * @param configuration - The history's declaration.
 * @param entries - The journal's entries.
 * @param interrupted - Whether the recording stopped without a seal.
 * @returns The reasons in the order of the declaration.
 * @example answerReasons(configuration, entries, false)[0]?.text // => 'Request 2 (GET /): No response was recorded: the request failed with REQUEST_TIMEOUT.'
 */
function answerReasons(
  configuration: NodeServerHistoryHeader['configuration'],
  entries: readonly NodeServerHistoryEntry[],
  interrupted: boolean,
): NodeServerSealReason[] {
  const { request, additionalRequests } = configuration
  if (additionalRequests === undefined) {
    const reason = noResponseReason(entries, interrupted)
    return reason ? [reason] : []
  }
  const attempts = readRequestAttempts(entries)
  return [request, ...additionalRequests].flatMap((declared, index) => {
    const number = index + 1
    const name = `Request ${number} (${recordedRequestLine(entries, number, declared)})`
    // An entry that names another request says nothing about this one.
    const own = entries.filter(
      (entry) =>
        !('requestNumber' in entry) ||
        entry.requestNumber === undefined ||
        entry.requestNumber === number,
    )
    if (!hadItsTurn(attempts, number))
      return [unsentReason({ number, name }, entries)]
    const reason = noResponseReason(own, interrupted)
    return reason
      ? [
          {
            ...reason,
            params: { ...reason.params, request: number },
            text: `${name}: ${reason.text}`,
          },
        ]
      : []
  })
}

/** The "No response was recorded" reason of a history with no terminal entry, or the request-failure one. */
function noResponseReason(
  entries: readonly NodeServerHistoryEntry[],
  interrupted: boolean,
): NodeServerSealReason | undefined {
  if (entries.some((entry) => entry.type === 'response')) return undefined
  const failed = entries.find((entry) => entry.type === 'request-failed')
  if (failed)
    return {
      code: CODES.noResponseRequestFailed,
      params: { code: failed.code },
      text: `No response was recorded: the request failed with ${failed.code}.`,
    }
  // A failed sign-in is the request's terminal entry: the declared request was never sent.
  const signIn = failedSignInOf(entries)
  if (signIn)
    return {
      code: CODES.noResponseRequestFailed,
      params: { code: signIn.code },
      text: `No response was recorded: the sign-in failed with ${signIn.code}, so the request was not sent.`,
    }
  const earlyEnd = describeEarlyEnd(entries)
  if (earlyEnd)
    return {
      code: earlyEnd.code,
      params: earlyEnd.params,
      text: `No response was recorded: ${earlyEnd.words}${earlyEnd.code === CODES.noResponseExited ? ' before it answered' : ''}.`,
    }
  if (entries.some((entry) => entry.type === 'end'))
    return {
      code: CODES.noResponseStopped,
      params: {},
      text: 'No response was recorded: the run was stopped before the server answered.',
    }
  // An interrupted history ended with no answer and no `end`; a history whose append failed says why in the append reason instead.
  return interrupted
    ? {
        code: CODES.noResponseStopped,
        params: { interrupted: 'true' },
        text: 'No response was recorded: the recording ended before the server answered.',
      }
    : undefined
}

/**
 * Says why a server run ended by itself: its server exited, or the run failed.
 *
 * Why it exists: a request without an answer, and one that was never sent, are explained by that end, in the seal's reasons and in the replay's status line. Called by {@link evaluateNodeServerCapture} and {@link buildServerReplayModel}.
 * @param entries - The journal's entries.
 * @returns The reason's code, its parameters and its words; `undefined` for a run that was stopped, or whose recording has no end.
 * @example describeEarlyEnd(entries)?.words // => 'the server exited (exit code 1)'
 */
export function describeEarlyEnd(
  entries: readonly NodeServerHistoryEntry[],
):
  | (Pick<NodeServerSealReason, 'code' | 'params'> & { words: string })
  | undefined {
  const end = entries.find((entry) => entry.type === 'end')
  if (!end || end.reason === 'stopped') return undefined
  if (end.reason === 'closed')
    return {
      code: CODES.noResponseExited,
      params: { exit: describeExit(end) },
      words: `the server exited (${describeExit(end)})`,
    }
  const failure = end.code ?? 'an unknown failure'
  return {
    code: CODES.noResponseRunFailed,
    params: { code: failure },
    words: `the run failed with ${failure}`,
  }
}

/** Finds the failed sign-in of a history, after which no request of the run is sent. */
function failedSignInOf(
  entries: readonly NodeServerHistoryEntry[],
): { code: string } | undefined {
  const failed = entries.find(
    (entry) => entry.type === 'sign-in' && entry.outcome === 'failed',
  )
  return failed?.type === 'sign-in'
    ? { code: failed.code ?? 'SIGN_IN_FAILED' }
    : undefined
}

/**
 * The reason a declared request of several was never sent: the sign-in before it failed, the server or the run ended first, or the run was stopped.
 * Called by {@link answerReasons}.
 * @param request - The request's number and its name in the reason.
 * @param entries - The journal's entries.
 * @returns The reason, by the code whose advice fits.
 * @example unsentReason({ number: 2, name: 'Request 2 (GET /)' }, entries).text // => 'Request 2 (GET /) was not sent: the server exited (exit code 1) first.'
 */
function unsentReason(
  request: { number: number; name: string },
  entries: readonly NodeServerHistoryEntry[],
): NodeServerSealReason {
  const signIn = failedSignInOf(entries)
  if (signIn)
    return {
      code: CODES.noResponseRequestFailed,
      params: { code: signIn.code, request: request.number },
      text: `${request.name} was not sent: the sign-in failed with ${signIn.code}.`,
    }
  const earlyEnd = describeEarlyEnd(entries)
  return earlyEnd
    ? {
        code: earlyEnd.code,
        params: { ...earlyEnd.params, request: request.number },
        text: `${request.name} was not sent: ${earlyEnd.words} first.`,
      }
    : {
        code: CODES.requestNotSent,
        params: { request: request.number },
        text: `${request.name} was not sent.`,
      }
}

/**
 * Lists the declared stops with no recorded hit as seal reasons, in declared order.
 * @param header - The history's header (the declared stops).
 * @param stops - The stop entries the journal holds.
 * @param reasonOf - Words the reason of one unreached declared stop from its 0-based index.
 * @returns One reason per unreached declared stop.
 * @example unreachedStopReasons(header, [], (index) => ({ code: 'X', params: {}, text: `Stop ${index + 1}.` })) // => [{ code: 'X', … }]
 */
export function unreachedStopReasons(
  header: Pick<NodeServerHistoryHeader, 'declaredStops'>,
  stops: readonly NodeServerStopEntry[],
  reasonOf: (declaredStopIndex: StopIndex) => NodeServerSealReason,
): NodeServerSealReason[] {
  const reached = new Set(stops.map((stop) => stop.declaredStopIndex))
  return header.declaredStops.flatMap((_declared, index) =>
    reached.has(index) ? [] : [reasonOf(index)],
  )
}

/**
 * The reason of a declared stop the run never reached.
 * @param index - The 0-based declared stop index.
 * @param codes - The profile's codes; the node-server ones by default.
 * @returns The reason.
 * @example stopNotReachedReason(1).params // => { stop: 2 }
 */
export function stopNotReachedReason(
  index: number,
  codes: NodeRunSharedReasonCodes = CODES,
): NodeServerSealReason {
  return {
    code: codes.stopNotReached,
    params: { stop: index + 1 },
    text: `Declared stop ${index + 1} was not reached.`,
  }
}

/** Words why a required inspection of a stop has no value: it was not set there, or it could not be read. */
function valueUnavailableText(
  { reason }: NodeServerStopEntry['unavailable'][number],
  path: string,
  stopNumber: StopNumber,
): string {
  return reason === VALUE_NOT_SET_REASON
    ? `${path} was not set at stop ${stopNumber}.`
    : `${path} at stop ${stopNumber} could not be read.`
}

/**
 * The reasons of the stops a history holds: unpresentable snapshots, executed sources that were not stored and unreadable values.
 * @param stops - The stop entries.
 * @param sources - The source entries.
 * @param codes - The profile's codes; the node-server ones by default.
 * @param scopeValuesNotSaved - Whether the run's policy saves no scope values (a Bun run), so a stop with no read scope can still be presentable.
 * @returns The reasons, in stop order.
 * @example capturedStopReasons([], [], CODES, true) // => []
 */
export function capturedStopReasons(
  stops: readonly NodeServerStopEntry[],
  sources: readonly NodeServerSourceEntry[],
  codes: NodeRunSharedReasonCodes = CODES,
  scopeValuesNotSaved = false,
): NodeServerSealReason[] {
  const reasons: NodeServerSealReason[] = []
  const reportedSnapshots = new Set<number>()
  const reportedSources = new Set<number>()
  for (const stop of stops) {
    const number = stop.declaredStopIndex + 1
    if (
      !isPresentableServerStop(stop, scopeValuesNotSaved) &&
      !reportedSnapshots.has(stop.declaredStopIndex)
    ) {
      reportedSnapshots.add(stop.declaredStopIndex)
      reasons.push({
        code: codes.snapshotMissing,
        params: { stop: number, hit: stop.hit },
        text: `The debugger state at stop ${number} was not recorded.`,
      })
    }
    // The replay must show the source that executed: a stop whose top-frame text was not stored is not a complete capture.
    const unstored = sources.find(
      (source) =>
        source.path === stop.source.path &&
        source.hash === stop.source.hash &&
        source.sourceUnavailable !== undefined,
    )
    if (
      unstored?.sourceUnavailable &&
      !reportedSources.has(stop.declaredStopIndex)
    ) {
      reportedSources.add(stop.declaredStopIndex)
      reasons.push({
        code: codes.sourceUnavailable,
        params: { stop: number, reason: unstored.sourceUnavailable },
        text: `The source at stop ${number} was not recorded (${unstored.sourceUnavailable}).`,
      })
    }
    for (const value of stop.unavailable) {
      const path = cutSealReasonPath(value.path)
      reasons.push({
        code: codes.valueUnavailable,
        params: { path, stop: number, hit: stop.hit },
        text: valueUnavailableText(value, path, number),
      })
    }
  }
  return reasons
}

/**
 * Decides what a node-server history lacks, as structured reasons in the plan's table order; the one evaluator behind the seal, the live cache, the library, Save and MCP, so capture completeness is never computed twice.
 * A 4xx or 5xx response is a complete capture; a status is never a reason. The list is uncut: answers cap it with {@link capMissingList}.
 * @param header - The history's header (the declared stops).
 * @param entries - The journal's entries as written (stored snapshots, top-frame text by hash).
 * @param facts - What only the writer knows when it seals.
 * @returns Every reason that holds, empty for a complete capture.
 * @example evaluateNodeServerCapture(header, entries, {}) // => []
 */
export function evaluateNodeServerCapture(
  header: Pick<NodeServerHistoryHeader, 'declaredStops' | 'configuration'>,
  entries: readonly NodeServerHistoryEntry[],
  facts: NodeServerCaptureFacts = {},
): NodeServerSealReason[] {
  const reasons: NodeServerSealReason[] = []
  reasons.push(
    ...answerReasons(
      header.configuration,
      entries,
      facts.interrupted === true && !facts.appendFailure,
    ),
  )
  const stops = entries.filter((entry) => entry.type === 'stop')
  reasons.push(
    ...unreachedStopReasons(header, stops, stopNotReachedReason),
    ...capturedStopReasons(
      stops,
      entries.filter((entry) => entry.type === 'source'),
      CODES,
      // A Bun run's policy saves no scope values, so its stops have no read scope by design.
      header.configuration.loader === 'bun',
    ),
    ...closingReasons(
      facts,
      entries.some((entry) => entry.type === 'output-truncated'),
    ),
  )
  return reasons
}

/**
 * The reasons only the writer's seal and the bounds know, shared by every node run profile: the failed append, the size limit, the spent capture budget and the cut output.
 * @param facts - What the writer knows when it seals.
 * @param outputTruncated - Whether the journal holds an `output-truncated` entry.
 * @param codes - The profile's codes; the node-server ones by default.
 * @returns The reasons that hold, in the table's order.
 * @example closingReasons({ sizeLimitReached: true }, false)[0]?.code // => 'SERVER_HISTORY_SIZE_LIMIT'
 */
export function closingReasons(
  facts: NodeServerCaptureFacts,
  outputTruncated: boolean,
  codes: NodeRunSharedReasonCodes = CODES,
): NodeServerSealReason[] {
  const reasons: NodeServerSealReason[] = []
  if (facts.appendFailure)
    reasons.push({
      code: codes.appendFailed,
      params: facts.appendFailure,
      text: `The history could not be written after ${facts.appendFailure.lastEntry}: ${facts.appendFailure.cause}.`,
    })
  if (facts.sizeLimitReached)
    reasons.push({
      code: codes.sizeLimit,
      params: {},
      text: 'The history reached its size limit; later events were not recorded.',
    })
  if (facts.captureBudgetExhausted)
    reasons.push({
      code: codes.captureBudgetExhausted,
      params: { hits: NODE_SERVER_REQUEST_CAPTURE_LIMIT },
      text: `The capture budget (${NODE_SERVER_REQUEST_CAPTURE_LIMIT} stop hits) was used up; later hits were not recorded.`,
    })
  if (outputTruncated)
    reasons.push({
      code: codes.outputTruncated,
      params: {},
      text: 'The history cut its output at the output budget; later output was not recorded.',
    })
  return reasons
}
