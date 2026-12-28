import { NODE_SERVER_RESPONSE_SHOWN_BYTES } from '../constants'

import { accumulateNodeTestOutput } from './accumulateNodeTestOutput'
import type {
  ServerReplayEvent,
  ServerReplayModel,
} from './buildServerReplayModel'
import { describeCargoOptions } from './describeCargoOptions'
import {
  describeServerRequestClaim,
  describeServerResponseState,
  listByRequest,
  NODE_SERVER_REPLAY_TEXT,
} from './describeNodeServerReplay'
import { describeRunEndRegion } from './describeRunEnd'
import { formatEventSeconds } from './formatEventSeconds'
import { type NodeTestOutputIndex } from './indexNodeTestOutput'
import { isResponseStillOpen } from './isResponseStillOpen'
import {
  describeHold,
  describeLongHold,
  hasFailedAfterLongHold,
} from './longHold'
import { nodeRunProfileOf, nodeRunReplayTraits } from './nodeRunReplayWords'
import {
  leftOutLines,
  type NodeTestApplicationView,
} from './projectNodeTestApplication'
import {
  attemptStateAt,
  hadItsTurn,
  latestAttemptOf,
  type RecordedAttempt,
} from './readRequestAttempts'
import {
  carriedOf,
  declaredHeadersOf,
  declaredRequestsOf,
  hasSeveralRequests,
  openRequestsBeside,
  requestNumbersAt,
  responseHeadersOf,
  terminalOfRequest,
} from './serverReplayRequests'
import { stripTerminalControls } from './stripTerminalControls'

/** What the Application pane shows of a server replay at one moment: the fixed request region, the fixed response region, then the output log. It is the test replay's Application view with its server fields, so one document draws both. Every field is text, rendered as text and never as markup. */
type NodeServerApplicationView = NodeTestApplicationView & {
  profile: ServerReplayModel['header']['profile']
}

/** Gives the reason a request has no response, worded by the capture evaluator; `undefined` for one that has one, or a history that names none. */
type ReasonOf = (requestNumber: number) => string | undefined

/** Words the Application pane's first line and name: `Recorded server output`, or for a script or Rust test replay `Recorded script output` and `Recorded Rust test output`. */
function timeWords(
  elapsedMs: number | undefined,
  subject: ReturnType<typeof nodeRunReplayTraits>['subject'],
): string {
  return elapsedMs === undefined
    ? `Recorded ${subject} output`
    : `Recorded ${subject} output · ${formatEventSeconds(elapsedMs)} s`
}

/**
 * Words the end region of a script or Rust test replay for the selected moment, which takes the place of the response region: before the run's `end` the not-ended-yet line, at or after it how the run ended with the stops it never reached, and for a history that ended with no `end` the reason once the replay reaches its last event.
 * @param model - The script or Rust test replay model.
 * @param selected - The selected event.
 * @param words - The replay's own lines for an end not reached yet and an end never recorded.
 * @returns The region.
 * @example endRegion(model, selected, words).state // => 'Exited with code 0'
 */
function endRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  words: NonNullable<ReturnType<typeof nodeRunReplayTraits>['end']>,
): NonNullable<NodeServerApplicationView['response']> {
  const { terminal } = model
  if (terminal?.type === 'end' && selected.sequence >= terminal.sequence)
    return describeRunEndRegion(terminal, model.header.profile)
  const reachedLast = selected.sequence === model.events.at(-1)?.sequence
  return { state: terminal || !reachedLast ? words.notYet : words.notRecorded }
}

/**
 * Words the request the selected moment belongs to: its latest attempt opened at or before it, else the no-request-yet state while the history holds a request later.
 * Called by {@link requestRegion} for the one request of a moment.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param requestNumber - The request of the moment; 1 in a replay of one.
 * @returns The attempt's request line and its mark state.
 */
function oneRequestRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  requestNumber: number,
): NodeServerApplicationView['request'] {
  const attempt = latestAttemptOf(
    model.attempts,
    requestNumber,
    selected.sequence,
  )
  // Before the first request entry the request does not exist yet.
  if (!attempt)
    return latestAttemptOf(model.attempts, requestNumber)
      ? { line: NODE_SERVER_REPLAY_TEXT.noRequestYet, claim: '' }
      : undefined
  const line = `${requestLineOf(model, attempt)}${requestPlace(model, requestNumber)}`
  // The state counts only once the selected moment has reached it: a moment before the send mark or the withdrawal never shows that later outcome.
  const state = attemptStateAt(attempt, selected.sequence)
  // The request is opening, neither sent nor refused. Only an attempt that never got further (an interrupted history) reads unknown.
  if (state === 'prepared' && attempt.states.length > 1)
    return { line, claim: NODE_SERVER_REPLAY_TEXT.requestOpening }
  return {
    line,
    claim:
      describeServerRequestClaim({
        sent: wasWrittenAt(attempt, selected.sequence),
        ...withdrawalOf(model, attempt, state),
      }) + requestDetails(model, selected, attempt),
  }
}

/** Says whether an attempt's bytes had left at a moment, whatever became of it since. */
function wasWrittenAt(attempt: RecordedAttempt, sequence: number): boolean {
  return attempt.states.some(
    ({ state, from }) => state === 'written' && from <= sequence,
  )
}

/** Gives the code an attempt was refused or failed with before its first byte, once the moment reached it. */
function withdrawalOf(
  model: ServerReplayModel,
  attempt: RecordedAttempt,
  state: ReturnType<typeof attemptStateAt>,
): { withdrawnCode?: string } {
  if (state !== 'withdrawn' && state !== 'broken') return {}
  const last = attempt.states.at(-1)?.from
  const event = model.events.find(({ sequence }) => sequence === last)
  return event?.type === 'request-withdrawn' || event?.type === 'request-failed'
    ? { withdrawnCode: event.code }
    : {}
}

/** Finds the entry that opened an attempt. */
function openingOf(
  model: ServerReplayModel,
  attempt: RecordedAttempt | undefined,
): ServerReplayEvent | undefined {
  return model.events.find(
    ({ sequence }) => sequence === attempt?.opened.sequence,
  )
}

/** Words the request line of an attempt. @example requestLineOf(model, attempt) // => 'GET /events' */
function requestLineOf(
  model: ServerReplayModel,
  attempt: RecordedAttempt | undefined,
): string {
  const request = openingOf(model, attempt)
  return request?.type === 'request' ? `${request.method} ${request.path}` : ''
}

/**
 * Words the request region of the selected moment. For a stop that several requests may have reached it names every one of them, numbers first, so a long path never pushes one out of the region.
 * Called by {@link momentRegions}.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param requestNumbers - The requests of the moment ({@link requestNumbersAt}).
 * @returns The region; `undefined` for a history that opened no request.
 * @example requestRegion(model, ambiguousStop, [1, 2])?.line // => 'Request 1 or 2: GET /events or POST /messages'
 */
function requestRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  requestNumbers: readonly number[],
): NodeServerApplicationView['request'] {
  if (requestNumbers.length === 1)
    return oneRequestRegion(model, selected, requestNumbers[0]!)
  const lines = requestNumbers.map((requestNumber) =>
    requestLineOf(
      model,
      latestAttemptOf(model.attempts, requestNumber, selected.sequence),
    ),
  )
  return {
    line: `Request ${requestNumbers.join(' or ')}: ${lines.join(' or ')}`,
    claim: NODE_SERVER_REPLAY_TEXT.oneOfSeveral,
  }
}

/** Words a request's place among several. @example requestPlace(model, 2) // => ' · request 2 of 2' */
function requestPlace(model: ServerReplayModel, requestNumber: number): string {
  return hasSeveralRequests(model)
    ? ` · request ${requestNumber} of ${declaredRequestsOf(model).length}`
    : ''
}

/**
 * Words what a request met and carried beside its line: the other requests still open, what it took from earlier answers, and its declared headers.
 * Called by {@link oneRequestRegion}.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param attempt - The attempt of the moment.
 * @returns The details, each behind ` · `; nothing for one plain request.
 * @example requestDetails(model, selected, attempt) // => ' · request 1 still open · with the cookies of earlier answers · accept-language: xx'
 */
function requestDetails(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  attempt: RecordedAttempt,
): string {
  const { requestNumber } = attempt
  const details = [
    carriedOf(openingOf(model, attempt)),
    declaredHeadersOf(model, requestNumber),
  ].filter((detail) => detail !== undefined)
  return (
    openRequestsBeside(model, requestNumber, selected) +
    details.map((detail) => ` · ${detail}`).join('')
  )
}

/**
 * Words the answer of one request at the selected moment: before its headers the pre-response line, from then on its status, at or after its response also its body, for a failed request its code, and for a history that ended with no answer its reason once the replay reaches the end.
 * Called by {@link responseRegion}.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param reasonOf - The no-response reason of the request in a history that ended with no answer.
 * @param requestNumber - The request of the moment; 1 in a replay of one.
 * @returns The region.
 */
function oneResponseRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  reasonOf: ReasonOf,
  requestNumber: number,
): NonNullable<NodeServerApplicationView['response']> {
  const terminal = terminalOfRequest(model, requestNumber)
  const reached = isAtEndOfRequest(model, terminal, selected)
  if (terminal?.type === 'response' && reached)
    return recordedResponseRegion(terminal)
  const head = arrivingHeadAt(model, selected, requestNumber)
  if (head) return arrivingResponseRegion(head, terminal?.type === 'response')
  const failureCode =
    terminal?.type === 'request-failed' ? terminal.code : undefined
  return {
    state: describeMissingResponse(
      reached,
      failureCode,
      reasonOf(requestNumber),
    ),
  }
}

/** Whether the selected moment is at or after the end of a request; a history with no terminal entry reaches its end at its last event. Called by {@link oneResponseRegion}. */
function isAtEndOfRequest(
  model: ServerReplayModel,
  terminal: ServerReplayEvent | undefined,
  selected: ServerReplayEvent,
): boolean {
  return terminal
    ? selected.sequence >= terminal.sequence
    : selected.sequence === model.events.at(-1)?.sequence
}

/** Reads the status and headers of an answer that is arriving at the selected moment: they are known long before the event that holds the body of a stream. Called by {@link oneResponseRegion}. */
function arrivingHeadAt(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  requestNumber: number,
): RecordedAttempt['head'] {
  const attempt = latestAttemptOf(
    model.attempts,
    requestNumber,
    selected.sequence,
  )
  return attempt && attemptStateAt(attempt, selected.sequence) === 'headers'
    ? attempt.head
    : undefined
}

/** Words why a request shows no answer: it is still out, it failed, or the history ended without one. @example describeMissingResponse(true, 'REQUEST_FAILED', undefined) */
function describeMissingResponse(
  reached: boolean,
  failureCode: string | undefined,
  noResponseReason: string | undefined,
): string {
  return describeServerResponseState({
    reached,
    ...(failureCode ? { failureCode } : {}),
    ...(noResponseReason ? { noResponseReason } : {}),
  })
}

/** Names the program a Rust binary replay's header declares; an example says so, because it can have a binary's name. @example describeDeclaredProgram({ declaredExample: 'show', … }) // => 'example show' */
function describeDeclaredProgram(
  header: Extract<ServerReplayModel['header'], { profile: 'rust-bin' }>,
): string {
  return header.declaredExample === undefined
    ? (header.declaredBin ?? header.declaredPackage ?? header.cwd)
    : `example ${header.declaredExample}`
}

/**
 * Words a response between its headers and its end.
 * Called by {@link oneResponseRegion}.
 * @param head - Its status, type and headers.
 * @param isBodyRecorded - Whether a later event holds what arrived.
 * @returns The region.
 * @example arrivingResponseRegion({ status: 200, contentType: 'text/event-stream' }, true).state // => 'Response 200 · text/event-stream · still open'
 */
function arrivingResponseRegion(
  head: NonNullable<RecordedAttempt['head']>,
  isBodyRecorded: boolean,
): NonNullable<NodeServerApplicationView['response']> {
  const headers = responseHeadersOf(head)
  const body = isBodyRecorded
    ? NODE_SERVER_REPLAY_TEXT.bodyStillArriving
    : NODE_SERVER_REPLAY_TEXT.bodyNeverRecorded
  return {
    state: describeServerResponseState({
      reached: true,
      response: { ...head, stillOpen: true },
    }),
    note: headers === undefined ? body : `${headers} · ${body}`,
  }
}

/**
 * Words the response region of the selected moment. For a stop that several requests may have reached it says where each of them stood, and shows the body of none.
 * Called by {@link momentRegions}.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param reasonOf - The no-response reason of each request.
 * @param requestNumbers - The requests of the moment.
 * @returns The region.
 * @example responseRegion(model, ambiguousStop, undefined, [1, 2]).state // => 'Request 1: Response 200 · text/event-stream · still open; request 2: No response recorded yet at this moment.'
 */
function responseRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  reasonOf: ReasonOf,
  requestNumbers: readonly number[],
): NonNullable<NodeServerApplicationView['response']> {
  const regionOf = (requestNumber: number) =>
    oneResponseRegion(model, selected, reasonOf, requestNumber)
  return requestNumbers.length === 1
    ? regionOf(requestNumbers[0]!)
    : {
        state: listByRequest(
          requestNumbers,
          (requestNumber) => regionOf(requestNumber).state,
        ),
      }
}

/** Words how long stops held the server while the answered request was out, and what that means for one that failed after a long hold. The chat has the advice; the learner reads what happened. */
function recordedHoldOf(
  outcome: Extract<ServerReplayEvent, { type: 'response' }>,
): string | undefined {
  const { heldMs } = outcome
  if (heldMs === undefined) return undefined
  return hasFailedAfterLongHold(outcome)
    ? describeLongHold(heldMs, { hasHoldingStop: false })
    : `${describeHold(heldMs)}.`
}

/**
 * Words the response region at or after a recorded response: its status and type, its body, its recorded headers and whether the body is whole.
 * Called by {@link responseRegion}.
 * @param terminal - The recorded response.
 * @returns The region.
 * @example recordedResponseRegion(stream).state // => 'Response 200 · text/event-stream · still open'
 */
function recordedResponseRegion(
  terminal: Extract<ServerReplayEvent, { type: 'response' }>,
): NonNullable<NodeServerApplicationView['response']> {
  const shownBytes = Buffer.byteLength(terminal.body)
  const stillOpen = isResponseStillOpen(terminal)
  // Only a read cut or the shown-body bound cuts a body; redaction, control stripping and the binary note shorten it without a cut.
  const cut = terminal.readCut || shownBytes > NODE_SERVER_RESPONSE_SHOWN_BYTES
  const notes = [
    responseHeadersOf(terminal),
    ...(stillOpen
      ? [
          `The response had not ended when the run ended; ${terminal.bodyBytes} bytes had arrived.`,
        ]
      : terminal.bodyBytes === 0
        ? [NODE_SERVER_REPLAY_TEXT.emptyBody]
        : cut
          ? [`Body shown cut at ${shownBytes} bytes.`]
          : []),
    recordedHoldOf(terminal),
  ].filter((note) => note !== undefined)
  return {
    state: describeServerResponseState({
      reached: true,
      response: { ...terminal, stillOpen },
    }),
    ...(terminal.bodyBytes === 0 ? {} : { body: terminal.body }),
    ...(notes.length === 0 ? {} : { note: notes.join(' · ') }),
  }
}

/**
 * Words what the replay's header declares the run was: a server's request line, a script's entry file, a Bash script's path, or the name of a Rust, Swift or PHP test.
 * @param header - The replay model's header.
 * @returns `<METHOD> <path>`, the script's entry or the test's name, free of terminal controls.
 * @example describeDeclaredRun(model.header) // => 'POST /api/items'
 */
function describeDeclaredRun(header: ServerReplayModel['header']): string {
  switch (header.profile) {
    case 'node-script':
      return stripTerminalControls(header.entry)
    case 'bash-script':
      return stripTerminalControls(header.script)
    case 'rust-test':
    case 'swift-test':
    case 'php-test':
      return stripTerminalControls(header.testName)
    case 'rust-bin':
      return stripTerminalControls(describeDeclaredProgram(header))
    case 'node-server':
      return describeDeclaredServerRun(header)
  }
}

/**
 * Words a server run by its first request, how many more it declares and the variables its server started with.
 * Called by {@link describeDeclaredRun}.
 * @param header - The server history's header.
 * @returns `GET /`, `GET / and 1 more`, `GET / · LIMIT=1`, free of terminal controls.
 * @example describeDeclaredServerRun(header) // => 'GET /canvas and 1 more · LIMIT=1'
 */
function describeDeclaredServerRun(
  header: Extract<ServerReplayModel['header'], { profile: 'node-server' }>,
): string {
  const { additionalRequests, env } = header.configuration
  const variables = Object.entries(env ?? {}).map(
    ([name, value]) => `${name}=${value}`,
  )
  return stripTerminalControls(
    [
      `${header.declaredRequest.method} ${header.declaredRequest.path}${additionalRequests ? ` and ${additionalRequests.length} more` : ''}`,
      ...(variables.length === 0 ? [] : [variables.join(' ')]),
    ].join(' · '),
  )
}

/**
 * Words how a Rust run differs from its target's ordinary one, in the place of the request region: an example, which can have a binary's name, and the declared Cargo folder and features, under which the same test can end differently.
 * Called by {@link momentRegions}.
 * @param header - The replay model's header.
 * @returns The run and its Cargo options; `undefined` for every other run, whose pane has no such region.
 * @example rustRunRegion({ profile: 'rust-bin', declaredExample: 'show', cargoFolder: 'vendor/clay', … }) // => { line: 'example show', claim: 'Built in Cargo folder vendor/clay' }
 */
function rustRunRegion(
  header: ServerReplayModel['header'],
): NodeServerApplicationView['request'] {
  if (header.profile !== 'rust-test' && header.profile !== 'rust-bin')
    return undefined
  const options = describeCargoOptions(header)
  const isExample =
    header.profile === 'rust-bin' && header.declaredExample !== undefined
  if (!options && !isExample) return undefined
  return {
    line: describeDeclaredRun(header),
    claim: options ? stripTerminalControls(`Built ${options}`) : '',
  }
}

/**
 * Projects the two fixed regions of the Application pane for the selected moment: a server replay's request and response regions, or a script or Rust test replay's end region, which takes the place of the response region, with no request region but that of {@link rustRunRegion}.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param reasonOf - The no-response reason of each request of a server history.
 * @returns The `request` (a server's, or a Rust run's with Cargo options) and `response` fields of the view.
 * @example momentRegions(scriptModel, end, undefined).response.state // => 'Exited with code 0'
 */
function momentRegions(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  reasonOf: ReasonOf,
): Pick<NodeServerApplicationView, 'request' | 'response'> {
  // A replay with end words (a script's, a Rust test's) is closed by its end, which takes the response region's place.
  const endWords = nodeRunReplayTraits(model).end
  if (endWords) {
    const run = rustRunRegion(model.header)
    return {
      ...(run ? { request: run } : {}),
      response: endRegion(model, selected, endWords),
    }
  }
  const requestNumbers = requestNumbersAt(model, selected)
  const request = requestRegion(model, selected, requestNumbers)
  return {
    ...(request ? { request } : {}),
    response: responseRegion(model, selected, reasonOf, requestNumbers),
  }
}

/**
 * Words the line below the output at the last moment of a history: that it ended early, and for several requests which of them was never sent and why, since no event of the replay stands for such a one.
 * Called by {@link projectServerApplication}.
 * @param model - The replay model.
 * @param endedEarly - The profile's words for a history that ended with no answer.
 * @param requestReasons - Why each request has no response.
 * @param shown - The regions of the moment, whose own reason is not said twice.
 * @returns The `end` field; nothing when every request was sent and answered.
 * @example endLine(model, words.endedEarly, new Map([[2, 'Request 2 (GET /) was not sent: the server exited (exit code 1) first.']]), {}).end // => that sentence
 */
function endLine(
  model: ServerReplayModel,
  endedEarly: string,
  requestReasons: ReadonlyMap<number, string> | undefined,
  shown: Pick<NodeServerApplicationView, 'response'>,
): Pick<NodeServerApplicationView, 'end'> {
  const unsent = [...(requestReasons ?? [])].flatMap(
    ([requestNumber, reason]) =>
      hadItsTurn(model.attempts, requestNumber) ||
      reason === shown.response?.state
        ? []
        : [reason],
  )
  const lines = [...(model.endedBeforeAnswer ? [endedEarly] : []), ...unsent]
  return lines.length === 0 ? {} : { end: lines.join(' ') }
}

/**
 * Projects what the Application pane shows of a server replay at the selected moment: the request region, the response region and the output log up to the moment, reading the output with the test replay's window, follow and cut rules.
 * Called by the Study workspace for each Study message while a server replay is selected.
 * @param model - The replay model.
 * @param index - The replay's output read once ({@link indexNodeTestOutput} over the journal's output entries).
 * @param selected - The selected event, absent before one is selected.
 * @param options - `generation` supersedes older updates; `loading` shows the opening state; `leaving` names the surface alone while the selection goes elsewhere; `noResponseReason` is the no-response reason of a history that never answered, `requestReasons` that of each request of a history of several.
 * @returns The view.
 * @example projectServerApplication(model, index, model.events[0], { generation: 1 }).request?.claim // => 'Request sent by Codebook'
 */
export function projectServerApplication(
  model: ServerReplayModel,
  index: NodeTestOutputIndex,
  selected: ServerReplayEvent | undefined,
  options: {
    generation: number
    loading?: boolean
    leaving?: boolean
    noResponseReason?: string
    requestReasons?: ReadonlyMap<number, string>
  },
): NodeServerApplicationView {
  const { generation, loading = false, leaving = false } = options
  const { text: words, subject } = nodeRunReplayTraits(model)
  const profile = nodeRunProfileOf(model)
  if (loading || !selected)
    return {
      profile,
      test: '',
      generation,
      time: timeWords(undefined, subject),
      name: words.heading,
      lines: [],
      placeholder: loading
        ? words.loading
        : model.events.length
          ? words.nothingYet
          : words.noEntries,
    }
  const tail = accumulateNodeTestOutput(index, selected.sequence)
  const last = model.events.at(-1)
  const regions = momentRegions(model, selected, (requestNumber) =>
    hasSeveralRequests(model)
      ? options.requestReasons?.get(requestNumber)
      : options.noResponseReason,
  )
  return {
    profile,
    test: '',
    generation,
    time: timeWords(leaving ? undefined : selected.elapsedMs, subject),
    name: `${words.heading} · ${describeDeclaredRun(model.header)}`,
    ...regions,
    ...(leaving
      ? {}
      : {
          region: `Recorded ${subject} output up to ${formatEventSeconds(selected.elapsedMs)} s`,
        }),
    lines: tail.lines,
    ...leftOutLines(tail),
    ...(tail.hasOutput ? {} : { placeholder: words.nothingYet }),
    // A history that ended with no answer says so at its last event, while the recording is no longer being written.
    ...(model.status !== 'recording' && last?.sequence === selected.sequence
      ? endLine(model, words.endedEarly, options.requestReasons, regions)
      : {}),
  }
}
