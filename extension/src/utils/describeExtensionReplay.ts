import type {
  ExtensionHistoryOperationKind,
  ExtensionPauseCloseReason,
} from '../chromeExtensionHistorySchemas'
import type { ExtensionHistorySummary } from '../chromeExtensionHistoryTypes'

import type {
  ExtensionMomentFrame,
  ExtensionReplayEvent,
  ExtensionReplayModel,
  ExtensionReplayMoment,
  ExtensionReplayOperation,
  ExtensionReplayPause,
} from './buildExtensionReplayModel'
import { describeExtensionObservedChange } from './describeExtensionObservedChange'
import { NODE_TEST_REPLAY_TEXT } from './describeNodeTestReplay'
import type { ReplayMomentPlace } from './describeReplayMoment'
import { extensionContextLabel } from './extensionContextLabel'
import { formatEventSeconds } from './formatEventSeconds'
import { stripTerminalControls } from './stripTerminalControls'

/**
 * The fixed words of an Extension replay's surfaces: the test replay's keys (so a surface swaps catalogs by profile) with the extension's own words for the frame, the stops and the understanding. Part of the chrome-extension UI adapter; the storage layer never imports it.
 */
export const NODE_EXTENSION_REPLAY_TEXT = {
  ...NODE_TEST_REPLAY_TEXT,
  loading: 'Loading the recorded extension frame…',
  nothingYet: 'No extension frame recorded up to this moment.',
  noEntries: 'No extension frame recorded.',
  endedEarly: 'Recording ended before the extension run finished.',
  applicationFooter:
    'Recorded extension frame. Reading it does not run Chrome or the extension.',
  heading: 'Extension replay',
  noStepForResult: 'No saved explanation for the result.',
  outputPointer:
    'The recorded extension frame at this moment is in the Application pane.',
  showRecordedOutput: 'Show recorded frame',
  noMaterial:
    'No learning summary was saved for this Extension replay. The chat can save one with codebook_explain_node_history.',
  playingStatus: 'Extension replay playing',
  pausedStatus: 'Extension replay paused',
  noSelection: 'Select an event to move through the recorded extension run.',
  chooseReplay:
    'Choose an Extension replay from Saved studies to step through its frames and debugger stops.',
  noReplay: 'No Extension replay has been saved in this workspace.',
  eventOutput: 'Frame',
  eventResult: 'Result',
  understanding: 'I understand this extension run',
  understandingNote:
    'Only your explicit choice is saved; a recorded frame never marks understanding.',
  recordedTime: 'recorded extension time',
  noRecordedTime: 'No recorded extension time selected',
  playLabel: 'Play Extension replay',
  pauseLabel: 'Pause Extension replay',
  sequenceLabel: 'Extension replay learning sequence',
  /** Why Open answers an Extension replay another window is still recording. */
  stillRecording:
    'This Extension replay is still being recorded. It opens once the recording is sealed or interrupted.',
  /** The label before what the extension sent. */
  requestsLabel: 'Requests: ',
  /** A stop of a history that keeps requests, without its own. */
  requestsNotRecorded: 'not recorded at this moment.',
  /** The Application pane's frame region when the moment has no frame to show. */
  noFrame: 'No recorded frame at this moment',
  /** What the summary counts of a run in which nothing paused. */
  noStopPaused: 'no stop paused',
} as const

/** What an operation of each kind is called, with the words of a page's replay where that has the kind too. */
export const EXTENSION_OPERATION_WORDS: Record<
  ExtensionHistoryOperationKind,
  string
> = {
  click: 'click',
  dblclick: 'double click',
  text: 'text',
  choose: 'choose',
  press: 'press',
  reload: 'reload of the page',
  contextmenu: 'right click',
  drag: 'drag',
  toolbar: "the extension's button",
}

/** How an operation ended, where it was not done. */
const OPERATION_STATE_WORDS: Record<ExtensionReplayOperation['state'], string> =
  {
    done: '',
    failed: 'failed',
    pending: 'did not finish',
  }

/**
 * Names an operation as every surface of an Extension replay does, with its end only where it was not done.
 * @param operation - The operation.
 * @returns `Operation <n> · <title>`, with ` · failed` or ` · did not finish`.
 * @example describeExtensionOperation({ index: 2, title: 'Save', state: 'done', … }) // => 'Operation 2 · Save'
 */
function describeExtensionOperation({
  index,
  title,
  state,
}: Pick<ExtensionReplayOperation, 'index' | 'title' | 'state'>): string {
  return [
    `Operation ${index}`,
    stripTerminalControls(title),
    OPERATION_STATE_WORDS[state],
  ]
    .filter(Boolean)
    .join(' · ')
}

/**
 * Words the caption under the timeline while an operation is the shown moment: which one, how it ended where that is not well, and which picture stands beside it, as a page's replay says it.
 * Called by {@link projectExtensionReplayViews}.
 * @param moment - The moment at the selected event.
 * @returns The caption; `undefined` at any other moment.
 * @example describeOperationCaption(moment) // => 'Operation 2 · Save · showing the last frame before it was sent'
 */
export function describeOperationCaption({
  event: { operation },
  frame,
}: Pick<ExtensionReplayMoment, 'event' | 'frame'>): string | undefined {
  if (!operation) return undefined
  const picture =
    frame.state === 'none'
      ? 'no frame was recorded before it was sent'
      : 'showing the last frame before it was sent'
  return `${describeExtensionOperation(operation)} · ${picture}`
}

/** The words of one event in the Study pane's event list. */
type ExtensionReplayEventRow = { heading: string; body: string }

/**
 * Words what a stop's journal lacks, for the debugger thread and the locator; empty for a complete stop.
 * @param stop - The pause.
 * @returns ` · source not recorded`, ` · source and values not recorded`; empty when both are recorded.
 * @example describeExtensionStopGap({ hasSnapshot: true, hasSource: false }) // => ' · source not recorded'
 */
export function describeExtensionStopGap(
  stop: Pick<ExtensionReplayPause, 'hasSnapshot' | 'hasSource'>,
): string {
  if (stop.hasSnapshot && stop.hasSource) return ''
  return stop.hasSnapshot
    ? ' · source not recorded'
    : ' · source and values not recorded'
}

/**
 * Words the thread of a stop, the label the replay debugger shows: `Recorded page stop <n> · <path>:<line>` with what is missing named, so a partial stop never reads like a moment without a stop.
 * @param stop - The pause.
 * @returns The thread label.
 * @example describeExtensionThread(stop) // => 'Recorded service worker stop 2 · worker.js:2'
 */
export function describeExtensionThread(
  stop: Pick<
    ExtensionReplayPause,
    'context' | 'stopIndex' | 'path' | 'line' | 'hasSnapshot' | 'hasSource'
  >,
): string {
  return `Recorded ${extensionContextLabel(stop.context)} stop ${stop.stopIndex} · ${stripTerminalControls(stop.path)}:${stop.line}${describeExtensionStopGap(stop)}`
}

/**
 * Words the label under the Application pane's frame: recorded, and for a stop or an operation whose frame was received earlier how long before it.
 * @param frame - What the moment shows.
 * @returns The label; the no-frame state for a moment with nothing recorded.
 * @example describeExtensionFrameLabel({ state: 'stream', frame, beforeStopMs: 1_234 }) // => 'Recorded frame from 1.2 s before this stop'
 */
export function describeExtensionFrameLabel(
  frame: ExtensionMomentFrame,
): string {
  if (frame.state === 'none') return NODE_EXTENSION_REPLAY_TEXT.noFrame
  if (frame.state === 'pinned') return 'Recorded frame captured at this stop'
  const { beforeStopMs, beforeOperationMs } = frame
  const beforeMs = beforeStopMs ?? beforeOperationMs
  if (beforeMs === undefined) return 'Recorded frame'
  const what = beforeStopMs === undefined ? 'operation' : 'stop'
  return `Recorded frame from ${(beforeMs / 1_000).toFixed(1)} s before this ${what}`
}

/** Upper-cases the first letter of a phrase. @example capitalize('page stop 1') // => 'Page stop 1' */
function capitalize(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`
}

/**
 * Words how a pause ended, so only a real continue reads as continued; called by {@link describeExtensionPosition}.
 * @param reason - The journal's close reason; absent reads as a continue.
 * @returns `continued`, `service worker lost`, `surface closed`, `API server ended` or `run ended while paused`.
 * @example describeExtensionCloseReason('worker-lost') // => 'service worker lost'
 */
function describeExtensionCloseReason(
  reason: ExtensionPauseCloseReason | undefined,
): string {
  switch (reason) {
    case 'worker-lost':
      return 'service worker lost'
    case 'surface-lost':
      return 'surface closed'
    case 'run-ended':
      return 'run ended while paused'
    case 'server-ended':
      return 'API server ended'
    case 'continue':
    case undefined:
      return 'continued'
  }
}

/**
 * Words an event's locator for the Study section and the event list heading.
 * @param event - The event.
 * @param model - The replay model, for a stop's number and the result.
 * @returns `<Context> stop <n> · <t> s`, `<Context> stop <n> continued · <t> s` (or `run ended while paused`, `service worker lost`, `surface closed`, `API server ended`), `Frame · <t> s`, `Operation <n> · <title> · <t> s` or `Result · <outcome> · <t> s`.
 * @example describeExtensionPosition(event, model) // => 'Page stop 1 · 0.42 s'
 */
export function describeExtensionPosition(
  event: ExtensionReplayEvent,
  model: Pick<ExtensionReplayModel, 'pauses' | 'result'>,
): string {
  const time = `${formatEventSeconds(event.timeMs)} s`
  const pause = event.pauseId ? model.pauses.get(event.pauseId) : undefined
  const stop = pause
    ? `${extensionContextLabel(pause.context)} stop ${pause.stopIndex}`
    : 'stop'
  switch (event.type) {
    case 'pause-open':
      return `${capitalize(stop)} · ${time}`
    case 'pause-close':
      return `${capitalize(stop)} ${describeExtensionCloseReason(event.closeReason)} · ${time}`
    case 'frame':
      return `${NODE_EXTENSION_REPLAY_TEXT.eventOutput} · ${time}`
    case 'operation':
      return event.operation
        ? `${describeExtensionOperation(event.operation)} · ${time}`
        : `Operation · ${time}`
    case 'result':
      return `${NODE_EXTENSION_REPLAY_TEXT.eventResult} · ${model.result?.outcome ?? 'unavailable'} · ${time}`
  }
}

/**
 * Names where an Extension replay stands, for the strip of controls: inside a stop, whose values the debugger keeps over the frames in between, or at a frame, an operation or the result outside every stop. Called by {@link projectExtensionReplayViews}'s section.
 * @param moment - The moment at the selected event.
 * @param model - The replay model, for the number of declared stops.
 * @returns The stop by its context and number, as a missing moment where its source or its values were not recorded, as the summary says too; else the event's name, and a missing moment for the end of a stop.
 * @example placeOfExtensionMoment(moment, model) // => { kind: 'state', name: 'page stop 1 of 2' }
 */
export function placeOfExtensionMoment(
  { event, stop }: Pick<ExtensionReplayMoment, 'event' | 'stop'>,
  model: Pick<ExtensionReplayModel, 'header'>,
): ReplayMomentPlace {
  if (stop)
    return {
      kind: describeExtensionStopGap(stop) ? 'missing' : 'state',
      name: `${extensionContextLabel(stop.context)} stop ${stop.stopIndex} of ${model.header.declaredStops.length}`,
    }
  if (event.type === 'frame') return { kind: 'event', name: 'recorded frame' }
  if (event.operation)
    return { kind: 'event', name: `operation ${event.operation.index}` }
  return event.type === 'result'
    ? { kind: 'event', name: 'recorded result' }
    : { kind: 'missing', name: 'this moment' }
}

/**
 * Words the action of a learning step that leads to an event, for the step's button in the summary.
 * @param event - The event the step's reference leads to.
 * @param model - The replay model, for a stop's number and context.
 * @returns `Inspect page stop 1 · 0.42 s` for a stop, `Go to operation 2 · Save` for an operation, `Inspect result · 1.20 s` for the result, `Inspect frame · 0.30 s` otherwise.
 * @example describeExtensionStepAction(event, model) // => 'Inspect page stop 1 · 0.42 s'
 */
export function describeExtensionStepAction(
  event: ExtensionReplayEvent,
  model: Pick<ExtensionReplayModel, 'pauses'>,
): string {
  const time = `${formatEventSeconds(event.timeMs)} s`
  const pause = event.pauseId ? model.pauses.get(event.pauseId) : undefined
  if (pause)
    return `Inspect ${extensionContextLabel(pause.context)} stop ${pause.stopIndex} · ${time}`
  if (event.operation)
    return `Go to operation ${event.operation.index} · ${stripTerminalControls(event.operation.title)}`
  return `Inspect ${event.type === 'result' ? 'result' : 'frame'} · ${time}`
}

/** Words what an operation did for its row in the event list, and what is known of its end. @example describeOperationRow(operation) // => 'Right click' */
function describeOperationRow({
  kind,
  state,
}: ExtensionReplayOperation): string {
  const what = capitalize(EXTENSION_OPERATION_WORDS[kind])
  if (state === 'done') return what
  return state === 'failed'
    ? `${what}. Codebook could not carry it out to its end.`
    : `${what}. Its end was not observed.`
}

/**
 * Words one event of the Study pane's event list: its heading and its body.
 * @param event - The event.
 * @param model - The replay model.
 * @returns The heading and the body.
 * @example describeExtensionEventRow(event, model) // => { heading: 'Page stop 1 · 0.42 s', body: 'popup.js:2' }
 */
export function describeExtensionEventRow(
  event: ExtensionReplayEvent,
  model: Pick<ExtensionReplayModel, 'pauses' | 'result'>,
): ExtensionReplayEventRow {
  const heading = describeExtensionPosition(event, model)
  const pause = event.pauseId ? model.pauses.get(event.pauseId) : undefined
  if (event.type === 'pause-open' && pause)
    return {
      heading,
      body: `${stripTerminalControls(pause.path)}:${pause.line}${describeExtensionStopGap(pause)}`,
    }
  if (event.type === 'frame' && event.frame)
    return { heading, body: `${event.frame.width} × ${event.frame.height} px` }
  if (event.operation)
    return { heading, body: describeOperationRow(event.operation) }
  if (event.type === 'result')
    return { heading, body: describeExtensionObservedChange(model.result) }
  return { heading, body: '' }
}

/**
 * Words the capture state of a history for the replay header and the Saved studies row.
 * @param summary - The history's summary.
 * @returns `recording`, `capture complete`, `capture partial`, `capture interrupted` or `unavailable`.
 * @example describeExtensionCaptureState(summary) // => 'capture complete'
 */
function describeExtensionCaptureState(
  summary: Pick<ExtensionHistorySummary, 'status' | 'verification'>,
): string {
  if (summary.verification === 'unavailable') return 'unavailable'
  return summary.status === 'recording'
    ? 'recording'
    : `capture ${summary.status}`
}

/**
 * Words a Saved studies row for an Extension replay: the question, the extension, the surface and the capture state; a history that cannot be opened names its reason.
 * @param summary - The history's summary.
 * @returns The row's outcome text.
 * @example describeExtensionReplayRow(summary) // => 'Why does Save fail? · Extension replay · Bookmark Notes 1.2.0 · popup · capture complete'
 * @example describeExtensionReplayRow({ ...summary, stopCount: 0 }) // => '… · popup · no stop paused · capture partial'
 */
export function describeExtensionReplayRow(
  summary: ExtensionHistorySummary,
): string {
  const state =
    summary.verification === 'unavailable'
      ? `unavailable${summary.reason ? `: ${summary.reason}` : ''}`
      : describeExtensionCaptureState(summary)
  // A run that is over and in which nothing paused has its operations to show, and says so before it is opened.
  const hasNoStop =
    summary.verification === 'verified' &&
    summary.status !== 'recording' &&
    summary.stopCount === 0
  return [
    summary.title ?? summary.question,
    NODE_EXTENSION_REPLAY_TEXT.heading,
    `${summary.extensionName} ${summary.extensionVersion}`,
    summary.surfaceKind,
    ...(hasNoStop ? [NODE_EXTENSION_REPLAY_TEXT.noStopPaused] : []),
    state,
  ].join(' · ')
}
