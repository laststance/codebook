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
  NODE_SERVER_REPLAY_TEXT,
} from './describeNodeServerReplay'
import { describeRunEndRegion } from './describeRunEnd'
import { formatEventSeconds } from './formatEventSeconds'
import { type NodeTestOutputIndex } from './indexNodeTestOutput'
import { nodeRunProfileOf, nodeRunReplayTraits } from './nodeRunReplayWords'
import {
  leftOutLines,
  type NodeTestApplicationView,
} from './projectNodeTestApplication'
import { stripTerminalControls } from './stripTerminalControls'

/** What the Application pane shows of a server replay at one moment: the fixed request region, the fixed response region, then the output log. It is the test replay's Application view with its server fields, so one document draws both. Every field is text, rendered as text and never as markup. */
type NodeServerApplicationView = NodeTestApplicationView & {
  profile: ServerReplayModel['header']['profile']
}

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
 * Finds the request attempt the selected moment belongs to: the latest attempt opened at or before it, else the no-request-yet state while the history holds a request later.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @returns The attempt's request line and its mark state.
 */
function requestRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
): NodeServerApplicationView['request'] {
  const opened = model.events.filter(
    (event): event is Extract<ServerReplayEvent, { type: 'request' }> =>
      event.type === 'request',
  )
  const request = opened.findLast(
    (event) => event.sequence <= selected.sequence,
  )
  // Before the first request entry the request does not exist yet.
  if (!request)
    return opened.length
      ? { line: NODE_SERVER_REPLAY_TEXT.noRequestYet, claim: '' }
      : undefined
  // The marks count only once the selected moment has reached them: a moment before the send mark or the withdrawal never shows that later outcome.
  const sentMark = model.attempts.find(
    (candidate) => candidate.attempt === request.attempt,
  )?.sentSequence
  const withdrawal = model.events.find(
    (
      event,
    ): event is Extract<ServerReplayEvent, { type: 'request-withdrawn' }> =>
      event.type === 'request-withdrawn' &&
      event.attempt === request.attempt &&
      event.sequence <= selected.sequence,
  )
  // The attempt's later withdrawal, wherever it lies: it is a mark the moment may not have reached yet.
  const laterWithdrawal = model.events.some(
    (event) =>
      event.type === 'request-withdrawn' && event.attempt === request.attempt,
  )
  // A moment before the attempt's own send mark and before its withdrawal: the request is opening, neither sent nor refused. Only an attempt with neither mark (an interrupted history) reads unknown.
  if (
    (sentMark !== undefined || laterWithdrawal) &&
    !(sentMark !== undefined && sentMark <= selected.sequence) &&
    !withdrawal
  )
    return {
      line: `${request.method} ${request.path}`,
      claim: NODE_SERVER_REPLAY_TEXT.requestOpening,
    }
  return {
    line: `${request.method} ${request.path}`,
    claim: describeServerRequestClaim({
      sent: sentMark !== undefined && sentMark <= selected.sequence,
      ...(withdrawal ? { withdrawnCode: withdrawal.code } : {}),
    }),
  }
}

/**
 * Words the response region for the selected moment: before the terminal entry the pre-response line, at or after a response its status, content type and body, for a failed request its code, and for a history that ended with no answer its reason once the replay reaches the end.
 * @param model - The replay model.
 * @param selected - The selected event.
 * @param noResponseReason - The no-response reason of a history that ended with no answer, worded by the capture evaluator.
 * @returns The region.
 */
function responseRegion(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  noResponseReason: string | undefined,
): NonNullable<NodeServerApplicationView['response']> {
  const { terminal } = model
  // A history with no terminal entry reaches its end at its last event.
  const reached = terminal
    ? selected.sequence >= terminal.sequence
    : selected.sequence === model.events.at(-1)?.sequence
  if (terminal?.type === 'response' && reached) {
    const shownBytes = Buffer.byteLength(terminal.body)
    // Only a read cut or the shown-body bound cuts a body; redaction, control stripping and the binary note shorten it without a cut.
    const cut =
      terminal.readCut || shownBytes > NODE_SERVER_RESPONSE_SHOWN_BYTES
    return {
      state: describeServerResponseState({ reached, response: terminal }),
      ...(terminal.bodyBytes === 0
        ? { note: NODE_SERVER_REPLAY_TEXT.emptyBody }
        : { body: terminal.body }),
      ...(cut && terminal.bodyBytes > 0
        ? { note: `Body shown cut at ${shownBytes} bytes.` }
        : {}),
    }
  }
  return {
    state: describeServerResponseState({
      reached,
      ...(terminal?.type === 'request-failed'
        ? { failureCode: terminal.code }
        : {}),
      ...(noResponseReason ? { noResponseReason } : {}),
    }),
  }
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
 * Words what the replay's header declares the run was: a server's request line, a script's entry file, a Bash script's path, or a Rust test's libtest path.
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
      return stripTerminalControls(header.testName)
    case 'rust-bin':
      return stripTerminalControls(describeDeclaredProgram(header))
    case 'node-server':
      return `${header.declaredRequest.method} ${stripTerminalControls(header.declaredRequest.path)}`
  }
}

/**
 * Words how a Rust run differs from its target's ordinary one, in the place of the request region: an example, which can have a binary's name, and the declared Cargo folder and features, under which the same test can end differently.
 * Called by {@link momentRegions}.
 * @param header - The replay model's header.
 * @returns The run and its Cargo options; `undefined` for every other run, whose pane has no such region.
 * @example rustRunRegion({ profile: 'rust-bin', declaredExample: 'show', cargoFolder: 'vendor/aube', … }) // => { line: 'example show', claim: 'Built in Cargo folder vendor/aube' }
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
 * @param noResponseReason - The no-response reason of a server history that never answered.
 * @returns The `request` (a server's, or a Rust run's with Cargo options) and `response` fields of the view.
 * @example momentRegions(scriptModel, end, undefined).response.state // => 'Exited with code 0'
 */
function momentRegions(
  model: ServerReplayModel,
  selected: ServerReplayEvent,
  noResponseReason: string | undefined,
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
  const request = requestRegion(model, selected)
  return {
    ...(request ? { request } : {}),
    response: responseRegion(model, selected, noResponseReason),
  }
}

/**
 * Projects what the Application pane shows of a server replay at the selected moment: the request region, the response region and the output log up to the moment, reading the output with the test replay's window, follow and cut rules.
 * Called by the Study workspace for each Study message while a server replay is selected.
 * @param model - The replay model.
 * @param index - The replay's output read once ({@link indexNodeTestOutput} over the journal's output entries).
 * @param selected - The selected event, absent before one is selected.
 * @param options - `generation` supersedes older updates; `loading` shows the opening state; `leaving` names the surface alone while the selection goes elsewhere; `noResponseReason` is the no-response reason of a history that never answered.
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
  const regions = momentRegions(model, selected, options.noResponseReason)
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
    ...(model.status !== 'recording' &&
    model.endedBeforeAnswer &&
    last?.sequence === selected.sequence
      ? { end: words.endedEarly }
      : {}),
  }
}
