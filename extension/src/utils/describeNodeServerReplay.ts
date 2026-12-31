import type { StopNumber } from '../domainTypes'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'

import type {
  ServerReplayEvent,
  ServerReplayModel,
} from './buildServerReplayModel'
import { declaredLineIfMoved } from './declaredLineIfMoved'
import { declaredLineText } from './declaredLineText'
import { describeRecordedHold } from './describeRecordedHold'
import type { ReplayMomentPlace } from './describeReplayMoment'
import { describeRunEndHeadline, describeRunEndRegion } from './describeRunEnd'
import { formatEventSeconds } from './formatEventSeconds'
import { isResponseStillOpen } from './isResponseStillOpen'
import { hadItsTurn } from './readRequestAttempts'
import {
  carriedOf,
  declaredHeadersOf,
  declaredRequestsOf,
  hasSeveralRequests,
  requestSuffixOf,
  responseHeadersOf,
  terminalOfRequest,
} from './serverReplayRequests'
import { stripTerminalControls } from './stripTerminalControls'

/**
 * The fixed words of a server replay's surfaces: the server counterpart of `NODE_TEST_REPLAY_TEXT`, with the same keys (so a surface swaps catalogs by profile) and the server's own words for the request, the response and the understanding. Part of the node-server UI adapter: the storage layer never imports it.
 * The Study pane receives them through its options, as its client code imports nothing.
 */
export const NODE_SERVER_REPLAY_TEXT = {
  stderrMark: '[stderr] ',
  loading: 'Loading recorded server output…',
  nothingYet: 'No server output recorded up to this moment.',
  noEntries: 'No server output recorded.',
  endedEarly: 'Recording ended before the server answered.',
  loadingSuffix: ' · loading…',
  jumpToLatest: 'Jump to latest',
  applicationFooter:
    'Historical server request and output. Reading it does not resend the request or restart the server.',
  heading: 'Server replay',
  noStepForStop: 'No saved explanation for this stop.',
  noStepForResult: 'No saved explanation for the response.',
  notRecorded: 'Source and debugger not recorded at this moment.',
  unverifiedStop: 'Recorded source unavailable for this stop.',
  outputPointer:
    'Request, response and output up to this moment are in the Application pane.',
  applicationClosed: 'The Application pane is closed.',
  showRecordedOutput: 'Show recorded output',
  noMaterial:
    'No learning summary was saved for this server replay. The chat can save one with codebook_explain_node_history.',
  sameMoment: 'Same recorded moment',
  previousStop: 'Previous stop',
  nextStop: 'Next stop',
  previousEvent: 'Previous event',
  nextEvent: 'Next event',
  play: 'Play',
  pause: 'Pause',
  playingStatus: 'Server replay playing',
  pausedStatus: 'Server replay paused',
  showMore: 'Show more',
  showLess: 'Show less',
  eventsGroup: 'Event steps',
  stepHeading: 'Step',
  timelineLegend:
    'Ticks mark recorded stops; source and debugger are not recorded between them.',
  noSelection: 'Select an event to move through the recorded server history.',
  chooseReplay:
    'Choose a server replay from Saved studies to step through its request, output, debugger stops and response.',
  noReplay: 'No server replay has been saved in this workspace.',
  noLinkedEvent: 'No recorded event is linked to this step.',
  eventRequest: 'Request',
  eventOutput: 'Output',
  eventStop: 'Stop',
  eventResult: 'Response',
  /** The understanding checkbox's label. */
  understanding: 'I understand this server history',
  /** Labels the fixed request region of the Application pane when the request's bytes left. */
  requestSent: 'Request sent by Codebook',
  /** The moment the request window opened, before its send mark: the bytes have not been handed to the socket yet. */
  requestOpening: 'Request opened by Codebook; not sent yet at this moment.',
  /** The fixed request region before the request entry. */
  noRequestYet: 'No request recorded yet at this moment.',
  /** The fixed response region before the response entry. */
  noResponseYet: 'No response recorded yet at this moment.',
  emptyBody: 'Response body is empty.',
  /** Follows the state line of a response that had not ended. */
  stillOpen: ' · still open',
  /** A moment after the headers of a response arrived and before the event that holds its body. */
  bodyStillArriving:
    'The body was still arriving at this moment. The response event holds what arrived.',
  /** The same moment of a response whose connection broke, or whose recording ended. */
  bodyNeverRecorded:
    'The body was still arriving at this moment. What arrived was not recorded.',
  /** A stop that several requests may have reached: their numbers stand before it. */
  oneOfSeveral: 'Codebook cannot tell which of them reached this stop.',
  /** Why Open answers a server replay another window is still recording. */
  stillRecording:
    'This server replay is still being recorded in another window. It opens once the recording is sealed or interrupted.',
  /** Names the scrolling block of the recorded response body for a screen reader. */
  responseBodyLabel: 'Recorded response body',
  /** Names the slider, the readout, Play and Pause for a screen reader, and words the note under the understanding checkbox. */
  recordedTime: 'recorded server time',
  noRecordedTime: 'No recorded server time selected',
  playLabel: 'Play server replay',
  pauseLabel: 'Pause server replay',
  understandingNote:
    'Only your explicit choice is saved; a response never marks understanding.',
  /** The label of the sequence diagram's group. */
  sequenceLabel: 'Server replay learning sequence',
} as const

/**
 * Words the request region of the Application pane: the request line with the claim the replay may make about it.
 * @param input - The request line, and what the journal recorded about the attempt's send and refusal.
 * @returns `Request sent by Codebook` only when the bytes were handed to the socket, else `Request not sent: <code>` (the refusal's code, or `unknown`).
 * @example describeServerRequestClaim({ sent: true }) // => 'Request sent by Codebook'
 */
export function describeServerRequestClaim(input: {
  sent: boolean
  withdrawnCode?: string
}): string {
  return input.sent
    ? NODE_SERVER_REPLAY_TEXT.requestSent
    : `Request not sent: ${input.withdrawnCode ?? 'unknown'}`
}

/**
 * Words the line a server replay shows when the history's summary could not be read at open, so the learning verdict is unknown rather than "explanation not saved".
 * Called by the Study workspace when it opens a server history whose summary failed.
 * @param cause - The failure, already sanitized of private paths.
 * @returns One line that names the cause.
 * @example describeServerSummaryFailure('journal unreadable') // => 'Learning status of this server replay could not be read: journal unreadable'
 */
export function describeServerSummaryFailure(cause: string): string {
  return `Learning status of this server replay could not be read: ${cause}`
}

/**
 * Words the response region of the Application pane for the selected moment.
 * @param input - What the history recorded and whether the selected moment reached it: `response` the recorded answer, `failure` the request's failure code, `reason` the first partial reason of a history that ended with neither.
 * @returns One line: the pre-response line, `Response <status> · <content type>`, `Request failed: <code>` or `No response was recorded: <reason>` (the reason already starts with that phrase when the evaluator worded it, so it is not repeated).
 * @example describeServerResponseState({ reached: true, response: { status: 404, contentType: 'text/plain' } }) // => 'Response 404 · text/plain'
 */
export function describeServerResponseState(input: {
  reached: boolean
  response?: {
    status: number
    contentType: string | null
    /** Whether it had not ended when it was recorded. */
    stillOpen?: boolean
  }
  failureCode?: string
  noResponseReason?: string
}): string {
  if (!input.reached) return NODE_SERVER_REPLAY_TEXT.noResponseYet
  if (input.response)
    return `Response ${input.response.status} · ${input.response.contentType ?? 'no content type'}${input.response.stillOpen ? NODE_SERVER_REPLAY_TEXT.stillOpen : ''}`
  if (input.failureCode) return `Request failed: ${input.failureCode}`
  return (
    input.noResponseReason ??
    'No response was recorded: the history ended before the server answered.'
  )
}

/**
 * Words a stop's place in the replay: `Stop <n>` for the first hit and `Stop <n> · hit <k>` for a later one of a stop that was hit again.
 * @param stopNumber - The declared stop's number, counted from 1.
 * @param hit - The hit's number, counted from 1.
 * @param hitMoreThanOnce - Whether the declared stop has more than one recorded hit.
 * @returns The words.
 * @example describeServerStop(2, 3, true) // => 'Stop 2 · hit 3'
 */
export function describeServerStop(
  stopNumber: StopNumber,
  hit: number,
  hitMoreThanOnce: boolean,
): string {
  return hitMoreThanOnce
    ? `Stop ${stopNumber} · hit ${hit}`
    : `Stop ${stopNumber}`
}

/** The fields of a node run's summary (server or script) that its saved row's status reads. */
type ReplayRowStatusSummary = Pick<
  NodeServerHistorySummary,
  | 'verification'
  | 'status'
  | 'reason'
  | 'captureMissing'
  | 'captureMissingCount'
  | 'captureComplete'
  | 'learningCoverage'
>

/** What a saved row words: the status after `Server replay · <request line> → <answer>` or `Script replay · <entry> → <end>`. */
export function describeServerRowStatus(
  summary: ReplayRowStatusSummary,
): string {
  if (summary.verification === 'unavailable') return 'Unavailable'
  if (summary.status === 'recording') return 'Recording'
  if (summary.status === 'interrupted')
    return `Interrupted: ${summary.captureMissing[0]?.text ?? summary.reason ?? 'the recording ended without a seal'}`
  if (!summary.captureComplete) {
    const [first] = summary.captureMissing
    const more = summary.captureMissingCount - 1
    return `Partial: ${first?.text ?? summary.reason ?? 'the capture is incomplete'}${more > 0 ? ` (+${more} more)` : ''}`
  }
  // Partial says what the recording lacks; what the explanation leaves out does not make the replay worse.
  return summary.learningCoverage === 'none'
    ? "Saved; the chat's explanation is not saved yet"
    : 'Saved'
}

/**
 * Words the answer of a history of one request for its Saved studies row.
 * Called by {@link describeServerReplayRow}.
 * @param summary - The history's summary.
 * @returns ` → <status>` (with `, still open` for a stream), ` → <code>`, the failed sign-in, ` → no response`, or nothing for a history still recorded or unread.
 * @example describeRowAnswer({ responseStatus: 200, responseStillOpen: true }) // => ' → 200, still open'
 */
function describeRowAnswer(summary: NodeServerHistorySummary): string {
  if (summary.responseStatus !== undefined)
    return ` → ${summary.responseStatus}${summary.responseStillOpen ? ', still open' : ''}`
  if (summary.requestFailureCode) return ` → ${summary.requestFailureCode}`
  if (summary.signInLine) return ` → ${summary.signInLine}`
  return summary.verification === 'verified' && summary.status !== 'recording'
    ? ' → no response'
    : ''
}

/**
 * Words one Saved studies row of a server history: it leads with the saved learning title (else the question), then `Server replay · <METHOD> <path> → <status>` (or `→ <code>`, or `→ Sign-in failed at <path> (<code>)` when no request followed a sign-in), then its status, so two replays of one route are told apart by what they explain.
 * Called by the Study workspace for each server history of the library and by the removal and open notices that name one.
 * @param summary - The history's summary as the library reads it.
 * @returns The row's outcome text.
 * @example describeServerReplayRow(summary) // => 'Creating an item · Server replay · POST /api/items → 201 · Saved'
 */
export function describeServerReplayRow(
  summary: NodeServerHistorySummary,
): string {
  const answer = describeRowAnswer(summary)
  // A run that answered after signing in keeps its sign-in line beside the answer; in a history of several requests no answer ever is the sign-in's.
  const hasOwnLine =
    summary.requests !== undefined ||
    (answer !== '' && !answer.includes(summary.signInLine ?? ''))
  const signedIn =
    summary.signInLine && hasOwnLine ? ` · ${summary.signInLine}` : ''
  // A history of several requests lists each with its own answer.
  const requests = summary.requests
    ? summary.requests
        .map((request) => `${request.requestLine} → ${request.answer}`)
        .join(' · ')
    : `${summary.requestLine}${answer}`
  return `${summary.title ?? summary.question} · Server replay · ${requests}${signedIn} · ${describeServerRowStatus(summary)}`
}

/** The line that says how long the server stood at a stop, for a history that tells it. */
function holdLinesOf(
  { generation }: Extract<ServerReplayEvent, { type: 'stop' }>,
  { holds }: Partial<Pick<ServerReplayModel, 'holds'>>,
): string[] {
  const hold = holds?.get(generation)
  return hold ? [describeRecordedHold(hold)] : []
}

/** The line that names the data set a PHP test's stop was reached in; none for a test without a data provider and for every other replay. */
function dataSetLinesOf(
  event: Extract<ServerReplayEvent, { type: 'stop' }>,
): string[] {
  return 'dataSet' in event && event.dataSet !== undefined
    ? [`Data set: ${event.dataSet}`]
    : []
}

/** Joins the texts that exist, one per line. @example joinLines(undefined, 'body') // => 'body' */
function joinLines(...texts: ReadonlyArray<string | undefined>): string {
  return texts.filter((text) => text !== undefined).join('\n')
}

/** The words of one event in the Study pane's event list: its heading and its body. */
type ServerReplayEventRow = { heading: string; body: string }

/**
 * Words a stop's place for the locator, the event list and the step actions: `Stop <n>` or `Stop <n> · hit <k>` for a stop hit more than once.
 * @param event - The stop event.
 * @param model - The replay model, which knows the declared stops hit more than once.
 * @returns The stop's words.
 * @example describeServerStopOf(stop, model) // => 'Stop 2 · hit 3'
 */
function describeServerStopOf(
  event: Extract<ServerReplayEvent, { type: 'stop' }>,
  model: Pick<ServerReplayModel, 'repeatedStops'>,
): string {
  return describeServerStop(
    event.declaredStopIndex + 1,
    event.hit,
    model.repeatedStops.has(event.declaredStopIndex),
  )
}

/** Words the head of a recorded response: `Response <status>`, and whether it had not ended. @example describeResponseHeadline(stream) // => 'Response 200 · still open' */
function describeResponseHeadline(
  event: Extract<ServerReplayEvent, { type: 'response' }>,
): string {
  return `${NODE_SERVER_REPLAY_TEXT.eventResult} ${event.status}${isResponseStillOpen(event) ? NODE_SERVER_REPLAY_TEXT.stillOpen : ''}`
}

/**
 * Words the heading of a recorded sign-in: `Signed in` or `Sign-in failed: <code>`; never a value, cookie or secret.
 * @param event - The recorded sign-in.
 * @returns The heading without its time.
 * @example describeSignInHeadline(failedEntry) // => 'Sign-in failed: SIGN_IN_REJECTED'
 */
function describeSignInHeadline(
  event: Extract<ServerReplayEvent, { type: 'sign-in' }>,
): string {
  return event.outcome === 'signed-in'
    ? 'Signed in'
    : `Sign-in failed: ${event.code ?? 'unknown'}`
}

/**
 * Words the body of a recorded sign-in: where, with which HTTP status and how long it took.
 * @param event - The recorded sign-in.
 * @returns `Signed in at <path> (HTTP <status>)` or `Sign-in failed at <path> (<code>)`, then the duration.
 * @example describeSignInBody(signedIn) // => 'Signed in at /login (HTTP 200) · 25 ms'
 */
function describeSignInBody(
  event: Extract<ServerReplayEvent, { type: 'sign-in' }>,
): string {
  const where =
    event.outcome === 'signed-in'
      ? `Signed in at ${event.path} (HTTP ${event.status ?? 'unknown'})`
      : `Sign-in failed at ${event.path} (${event.code ?? 'unknown'})`
  return `${where} · ${Math.round(event.durationMs)} ms`
}

/**
 * Words the Study section's locator of the selected event of a server replay.
 * @param event - The selected event.
 * @param model - The replay model.
 * @returns `Request · <t> s`, `Request not sent: <code> · <t> s`, `Output · <t> s`, `Stop <n> · hit <k> · <t> s`, `Response <status> · <t> s` or `Request failed: <code> · <t> s`.
 * @example describeServerPosition(response, model) // => 'Response 201 · 0.12 s'
 */
export function describeServerPosition(
  event: ServerReplayEvent,
  model: Pick<ServerReplayModel, 'repeatedStops'> &
    Partial<Pick<ServerReplayModel, 'header'>>,
): string {
  // In a replay of several requests every moment of one names it.
  const time = `${formatEventSeconds(event.elapsedMs)} s`
  const place = `${requestSuffixOf(event, model)} · ${time}`
  switch (event.type) {
    case 'sign-in':
      return `${describeSignInHeadline(event)} · ${time}`
    case 'request':
      return `${NODE_SERVER_REPLAY_TEXT.eventRequest}${place}`
    case 'request-withdrawn':
      return `Request not sent: ${event.code} · ${time}`
    case 'output':
      return `${NODE_SERVER_REPLAY_TEXT.eventOutput} · ${time}`
    case 'stop':
      return `${describeServerStopOf(event, model)}${place}`
    case 'response':
      return `${describeResponseHeadline(event)}${place}`
    case 'request-failed':
      return `Request failed: ${event.code}${place}`
    case 'end':
      return `${describeRunEndHeadline(event, model.header?.profile)} · ${time}`
  }
}

/** What the strip of controls calls each event that is no stop. */
const SERVER_EVENT_NAMES = {
  'sign-in': 'recorded sign-in',
  request: 'recorded request',
  'request-withdrawn': 'recorded request',
  output: 'recorded output',
  response: 'recorded response',
  'request-failed': 'recorded request failure',
  end: 'recorded end of the run',
} as const satisfies Record<Exclude<ServerReplayEvent['type'], 'stop'>, string>

/**
 * Names where a server, script, Rust, Swift, Bash or PHP replay stands, for the strip of controls; called by {@link projectServerSection}.
 * @param event - The selected event.
 * @param model - The replay model.
 * @param isUnverified - Whether the event is a stop whose recorded source is not shown.
 * @returns The stop by its declared number, which the summary gives it too, with its hit where it was reached more than once; else the event's name.
 * @example placeOfServerEvent(stop, model, false) // => { kind: 'state', name: 'stop 2 of 4' }
 */
export function placeOfServerEvent(
  event: ServerReplayEvent,
  model: Pick<ServerReplayModel, 'repeatedStops' | 'header'>,
  isUnverified: boolean,
): ReplayMomentPlace {
  const request = requestSuffixOf(event, model)
  if (event.type !== 'stop')
    return {
      kind: 'event',
      name: `${SERVER_EVENT_NAMES[event.type]}${request}`,
    }
  const number = event.declaredStopIndex + 1,
    hit = model.repeatedStops.has(event.declaredStopIndex)
      ? ` · hit ${event.hit}`
      : ''
  return {
    kind: isUnverified ? 'missing' : 'state',
    name: `stop ${number} of ${model.header.declaredStops.length}${hit}${request}`,
  }
}

/**
 * Words the action of a summary step that cites an event of a server replay.
 * @param event - The cited event.
 * @param model - The replay model.
 * @returns `Inspect stop <n> · hit <k> · <t> s`, `Show request · <t> s`, `Show output · <t> s`, `Show response · <t> s` and so on.
 * @example describeServerStepAction(stop, model) // => 'Inspect Stop 1 · 0.42 s'
 */
export function describeServerStepAction(
  event: ServerReplayEvent,
  model: Pick<ServerReplayModel, 'repeatedStops'> &
    Partial<Pick<ServerReplayModel, 'header'>>,
): string {
  const time = `${formatEventSeconds(event.elapsedMs)} s`
  const place = `${requestSuffixOf(event, model)} · ${time}`
  switch (event.type) {
    case 'stop':
      return `Inspect ${describeServerStopOf(event, model)}${place}`
    case 'sign-in':
      return `Show sign-in · ${time}`
    case 'request':
    case 'request-withdrawn':
      return `Show request${place}`
    case 'output':
      return `Show output · ${time}`
    case 'response':
      return `Show response${place}`
    case 'request-failed':
      return `Show request failure${place}`
    case 'end':
      return `Show end · ${time}`
  }
}

/**
 * Words the Study section's status line of a server replay: the answer, the capture and how many stops the chat explained.
 * @param input - The history's status, how it answered, and the stops counted and explained.
 * @returns `Server replay · recording`, or `<answer> · capture <status> · <k> of <m> stops explained`.
 * @example describeServerStudyStatus({ status: 'complete', answer: 'Response 201', stopCount: 2, explainedStopCount: 1 }) // => 'Response 201 · capture complete · 1 of 2 stops explained'
 */
export function describeServerStudyStatus(input: {
  status: ServerReplayModel['status']
  answer: string
  stopCount: number
  explainedStopCount: number
  /** The replay's heading, `Server replay` unless a script replay words it. */
  heading?: string
}): string {
  return input.status === 'recording'
    ? `${input.heading ?? NODE_SERVER_REPLAY_TEXT.heading} · recording`
    : `${input.answer} · capture ${input.status} · ${input.explainedStopCount} of ${input.stopCount} stops explained`
}

/** What a replay's status line says when its journal holds no answer, by profile: a script and a Rust test never have a response, so an interrupted one has no end or no result. */
const NO_ANSWER_WORDS: Record<ServerReplayModel['header']['profile'], string> =
  {
    'node-server': 'No response recorded',
    'node-script': 'No end recorded',
    'rust-test': 'No result recorded',
    'rust-bin': 'No exit recorded',
    'swift-test': 'No result recorded',
    'bash-script': 'No result recorded',
    'php-test': 'No result recorded',
  }

/**
 * Words how a server replay answered, for its status line and the response row of its event list.
 * @param terminal - The recorded response, request failure, or script or Rust test end, absent when the journal holds none.
 * @param profile - The replay's profile, which words a missing answer. Defaults to the server wording.
 * @returns `Response <status>`, `Request failed: <code>`, the run's end headline, or `No response recorded` (`No end recorded` for a script, `No result recorded` for a Rust test).
 * @example describeServerAnswer(model.terminal) // => 'Response 201'
 */
export function describeServerAnswer(
  terminal: ServerReplayModel['terminal'],
  profile: ServerReplayModel['header']['profile'] = 'node-server',
): string {
  if (terminal?.type === 'response') return describeResponseHeadline(terminal)
  // A script, Rust test, Rust binary, Swift test, Bash script or PHP test replay answers with how its run ended.
  if (terminal?.type === 'end') return describeRunEndHeadline(terminal, profile)
  if (terminal?.type === 'sign-in')
    return `Sign-in failed: ${terminal.code ?? 'unknown'}`
  if (terminal) return `Request failed: ${terminal.code}`
  return NO_ANSWER_WORDS[profile]
}

/**
 * Words how every request of a server replay was answered, for its status line.
 * Called by {@link projectServerSection}.
 * @param model - The replay model.
 * @returns For one request (and for every other profile) what {@link describeServerAnswer} says; for several, each request with its answer or that it was not sent, and why when the run ended by itself; after a failed sign-in that alone.
 * @example describeServerAnswers(model) // => 'Request 1: Response 200 · still open; request 2: Response 503'
 */
export function describeServerAnswers(model: ServerReplayModel): string {
  if (!hasSeveralRequests(model))
    return describeServerAnswer(model.terminal, model.header.profile)
  if (model.terminal?.type === 'sign-in')
    return `${describeServerAnswer(model.terminal)}, so no request was sent`
  return listByRequest(
    declaredRequestsOf(model).map((_request, index) => index + 1),
    (requestNumber) =>
      hadItsTurn(model.attempts, requestNumber)
        ? describeServerAnswer(terminalOfRequest(model, requestNumber))
        : `not sent${model.earlyEnd ? `, ${model.earlyEnd}` : ''}`,
  )
}

/**
 * Words one thing of several requests in one line, each behind its number.
 * Called by {@link describeServerAnswers} and, for a stop several requests may have reached, by {@link projectServerApplication}.
 * @param requestNumbers - The requests.
 * @param describe - Words the thing for one of them.
 * @returns The line.
 * @example listByRequest([1, 2], () => 'Response 200') // => 'Request 1: Response 200; request 2: Response 200'
 */
export function listByRequest(
  requestNumbers: readonly number[],
  describe: (requestNumber: number) => string,
): string {
  return requestNumbers
    .map(
      (requestNumber, index) =>
        `${index === 0 ? 'Request' : 'request'} ${requestNumber}: ${describe(requestNumber)}`,
    )
    .join('; ')
}

/**
 * Words the line a stop was declared on, where the debugger put it on a later line of its statement.
 * Called by {@link describeServerEventRow} for a stop's heading.
 * @param stop - The recorded stop.
 * @param model - The replay, whose header holds the declared stops.
 * @returns The words with a space before them; an empty text for a stop that stood where it was declared.
 * @example declaredLineOf(stopAtLine15, model) // => ' (declared on line 14)'
 */
function declaredLineOf(
  stop: Extract<ServerReplayEvent, { type: 'stop' }>,
  { header }: Partial<Pick<ServerReplayModel, 'header'>>,
): string {
  return declaredLineText(
    declaredLineIfMoved(
      header?.declaredStops[stop.declaredStopIndex],
      stop.source,
    ),
  )
}

/**
 * Words one event of the server replay's event list: its heading with the time, and its body (the request line, the output text, a stop's frame, data set and inspected values, the response's content type and body, the failure's message).
 * The event comes from the shown model, so every text is free of terminal controls already.
 * @param event - The event.
 * @param model - The replay model.
 * @returns The heading and the body.
 * @example describeServerEventRow(output, model) // => { heading: 'Output · stdout · 0.12 s', body: 'listening\n' }
 */
export function describeServerEventRow(
  event: ServerReplayEvent,
  model: Pick<ServerReplayModel, 'repeatedStops'> &
    Partial<Pick<ServerReplayModel, 'header' | 'holds'>>,
): ServerReplayEventRow {
  const time = `${formatEventSeconds(event.elapsedMs)} s`
  const place = `${requestSuffixOf(event, model)} · ${time}`
  switch (event.type) {
    case 'sign-in':
      return {
        heading: `${describeSignInHeadline(event)} · ${time}`,
        body: describeSignInBody(event),
      }
    case 'request':
      return {
        heading: `${NODE_SERVER_REPLAY_TEXT.eventRequest}${place}`,
        body: joinLines(
          `${event.method} ${event.path}`,
          carriedOf(event),
          declaredHeadersOf(model, event.requestNumber),
        ),
      }
    case 'request-withdrawn':
      return {
        heading: `Request not sent: ${event.code} · ${time}`,
        body: '',
      }
    case 'output':
      return {
        heading: `${NODE_SERVER_REPLAY_TEXT.eventOutput} · ${event.channel} · ${time}`,
        body: event.text,
      }
    case 'stop':
      return {
        heading: `${describeServerStopOf(event, model)} · ${event.source.path}:${event.source.line}:${event.source.column}${declaredLineOf(event, model)}${place}`,
        body: [
          event.frame.name,
          ...dataSetLinesOf(event),
          ...Object.entries(event.facts).map(([name, value]) =>
            stripTerminalControls(
              `${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`,
            ),
          ),
          ...holdLinesOf(event, model),
        ].join('\n'),
      }
    case 'response':
      return {
        heading: `${describeResponseHeadline(event)} · ${event.contentType ?? 'no content type'}${place}`,
        body: joinLines(responseHeadersOf(event), event.body),
      }
    case 'request-failed':
      return {
        heading: `Request failed: ${event.code}${place}`,
        body: event.message,
      }
    case 'end':
      return {
        heading: `${describeRunEndHeadline(event, model.header?.profile)} · ${time}`,
        body: describeRunEndRegion(event, model.header?.profile).note ?? '',
      }
  }
}
