import type {
  ExtensionHistoryEntry,
  ExtensionHistoryEntryOf,
  ExtensionHistoryHeader,
  ExtensionHistoryOperationKind,
  ExtensionOperationOutcome,
  ExtensionPauseCloseReason,
} from '../chromeExtensionHistorySchemas'
import type {
  OneBasedLine,
  OperationNumber,
  StopNumber,
  StudyId,
} from '../domainTypes'
import type { HistorySummaryStatus } from '../historyStorageDescriptor'

import { declaredLineIfMoved } from './declaredLineIfMoved'
import { extensionCaptureHasSource } from './extensionCaptureHasSource'
import type { ExtensionRequestsFact } from './extensionRequestsFact'
import type { ServedRequestFact } from './servedRequestFact'

/** The frame a journal `frame` entry describes: the blob's hash and size, and when it was received on the run clock. */
type ExtensionReplayFrame = {
  /** The journal sequence of the `frame` entry, the key a lazily loaded blob is cached under. */
  sequence: number
  kind: 'stream' | 'pin'
  hash: string
  byteLength: number
  width: number
  height: number
  /** When the frame was received; its place on the timeline. */
  capturedAtMs: number
  /** Optional host-page document generation (format 3). */
  documentGeneration?: number
}

/** One recorded pause: a stop the run accepted, with what its journal holds of it. */
export type ExtensionReplayPause = {
  pauseId: string
  /** The declared stop number, counted from 1. */
  stopIndex: StopNumber
  context: string
  openSequence: number
  openMs: number
  /** Absent for a pause the history never saw close (an interrupted history). */
  closeSequence?: number
  closeMs?: number
  /** Where the stop executed: the capture's, else the declared stop's, else a marker for a stop the header does not declare. */
  path: string
  line: OneBasedLine
  /** The line it was declared on, only where the debugger put it on a later line of its statement. */
  declaredLine?: OneBasedLine
  /** The pause's capture, absent when the run never completed it. */
  capture?: ExtensionHistoryEntryOf<'capture'>
  /** The screenshot taken at this pause, when the live run pinned one. */
  pin?: ExtensionReplayFrame
  /** The last stream frame received at or before the pause opened. */
  precedingStream?: ExtensionReplayFrame
  /** What the extension had sent in this operation up to the pause (format 5). */
  requests?: ExtensionRequestsFact
  /** Which request of the extension its own server was answering at the pause (format 6); a stop of the server alone has it. */
  servesRequest?: ServedRequestFact
  /** Whether the capture holds a debugger snapshot with a top frame. */
  hasSnapshot: boolean
  /** Whether the top frame's source text matches the capture's path, line and hash (the proof a stop's source is the executed one). */
  hasSource: boolean
  /** Optional host-page document generation (format 3). */
  documentGeneration?: number
}

/** One operation that the run performed, as its journal holds it. */
export type ExtensionReplayOperation = {
  /** Its number in the declaration, counted from 1. */
  index: OperationNumber
  kind: ExtensionHistoryOperationKind
  /** The declared title, as it was kept. */
  title: string
  /** Its journal sequence and its moment: right before its first input was sent. */
  sequence: number
  beganMs: number
  /** Whether its work was done or failed; `pending` for one that nobody saw end. */
  state: ExtensionOperationOutcome | 'pending'
}

/** An event of the replay's timeline: what moves the playhead. A `capture` and a `pin` are not events; they belong to their pause, and an operation's end belongs to its operation. */
export type ExtensionReplayEvent = {
  sequence: number
  /** Its place on the timeline in milliseconds of the run clock; a stream frame's is when it was received. */
  timeMs: number
  type: 'pause-open' | 'pause-close' | 'frame' | 'operation' | 'result'
  pauseId?: string
  /** What began at an `operation` event. */
  operation?: ExtensionReplayOperation
  frame?: ExtensionReplayFrame
  /** Why the pause closed, on a `pause-close` event. */
  closeReason?: ExtensionPauseCloseReason
  /** The host page's document of a `result` or an `operation` event, on a `content-script` surface. */
  documentGeneration?: number
}

/** What the Application pane shows of a moment: the pause's pinned frame, a stream frame (with how far before the stop or the operation it was received, at one), or nothing recorded. */
export type ExtensionMomentFrame =
  | { state: 'pinned'; frame: ExtensionReplayFrame }
  | {
      state: 'stream'
      frame: ExtensionReplayFrame
      beforeStopMs?: number
      beforeOperationMs?: number
    }
  | { state: 'none' }

/** The replay at one event: the selected stop (the most recently opened pause still open) and the frame to show. */
export type ExtensionReplayMoment = {
  event: ExtensionReplayEvent
  stop?: ExtensionReplayPause
  frame: ExtensionMomentFrame
}

/** An extension history read once into what a replay asks of it. Holds data only: no Chrome, debugger or file handle. */
export type ExtensionReplayModel = {
  studyId: StudyId
  header: ExtensionHistoryHeader
  status: HistorySummaryStatus
  reason?: string
  /** The timeline in order: by run-clock time, equal times by journal sequence. */
  events: readonly ExtensionReplayEvent[]
  /** The moment at each event, parallel to {@link events}. */
  moments: readonly ExtensionReplayMoment[]
  /** The position of each event in {@link events}, by journal sequence. */
  indexBySequence: ReadonlyMap<number, number>
  pauses: ReadonlyMap<string, ExtensionReplayPause>
  /** The operations in the order in which they began; none in a history of an earlier format. */
  operations: readonly ExtensionReplayOperation[]
  /** The recorded result, when the journal holds one. */
  result?: ExtensionHistoryEntryOf<'result'>
  /** The time the timeline ends: the last event's. */
  endedAtMs: number
}

/** The pauses, the operations, the unsorted timeline events and the result a journal holds; filled by {@link collectExtensionReplay}. */
type CollectedExtensionReplay = {
  pauses: Map<string, ExtensionReplayPause>
  operations: ExtensionReplayOperation[]
  events: ExtensionReplayEvent[]
  result?: ExtensionHistoryEntryOf<'result'>
}

/**
 * Records a `pause-open` entry as a pause and as a timeline event; a stop the header does not declare keeps a marker place.
 * @param collected - What the pass holds so far.
 * @param header - The history's header, for the stop's declared place.
 * @param entry - The entry.
 * @example openExtensionPause(collected, header, entry)
 */
function openExtensionPause(
  collected: CollectedExtensionReplay,
  header: ExtensionHistoryHeader,
  entry: ExtensionHistoryEntryOf<'pause-open'>,
): void {
  const declared = header.declaredStops.find(
    (stop) => stop.index === entry.stopIndex,
  )
  collected.pauses.set(entry.pauseId, {
    pauseId: entry.pauseId,
    stopIndex: entry.stopIndex,
    context: entry.context,
    openSequence: entry.sequence,
    openMs: entry.elapsedMs,
    path: declared?.path ?? '(not declared)',
    line: declared?.line ?? 1,
    hasSnapshot: false,
    hasSource: false,
    ...(entry.documentGeneration === undefined
      ? {}
      : { documentGeneration: entry.documentGeneration }),
  })
  collected.events.push({
    sequence: entry.sequence,
    timeMs: entry.elapsedMs,
    type: 'pause-open',
    pauseId: entry.pauseId,
  })
}

/**
 * Attaches a `capture` entry to its pause: the executed place, whether it holds a snapshot and whether its source is proven. A capture of a pause the journal never opened, or a second one, belongs to no stop and is skipped.
 * @param collected - What the pass holds so far.
 * @param entry - The entry.
 * @example captureExtensionPause(collected, entry)
 */
function captureExtensionPause(
  collected: CollectedExtensionReplay,
  entry: ExtensionHistoryEntryOf<'capture'>,
): void {
  const pause = collected.pauses.get(entry.pauseId)
  if (!pause || pause.capture) return
  pause.capture = entry
  pause.path = entry.path
  // Until now the pause held the declared line, which stays known where the debugger moved the stop.
  const { declaredLine } = declaredLineIfMoved(pause, entry)
  if (declaredLine !== undefined) pause.declaredLine = declaredLine
  pause.line = entry.line
  pause.hasSnapshot = entry.debuggerSnapshot.frames.length > 0
  pause.hasSource = extensionCaptureHasSource(entry)
}

/**
 * Closes a pause at a `pause-close` entry and records the close as a timeline event.
 * @param collected - What the pass holds so far.
 * @param entry - The entry.
 * @example closeExtensionPause(collected, entry)
 */
function closeExtensionPause(
  collected: CollectedExtensionReplay,
  entry: ExtensionHistoryEntryOf<'pause-close'>,
): void {
  const pause = collected.pauses.get(entry.pauseId)
  // A close journaled after the fact stands where the pause left the debugger, not where the entry was appended.
  const endedMs = entry.endedAtMs ?? entry.elapsedMs
  if (pause && pause.closeSequence === undefined) {
    pause.closeSequence = entry.sequence
    pause.closeMs = endedMs
    if (entry.requests) pause.requests = entry.requests
    if (entry.servesRequest) pause.servesRequest = entry.servesRequest
  }
  collected.events.push({
    sequence: entry.sequence,
    timeMs: endedMs,
    type: 'pause-close',
    pauseId: entry.pauseId,
    closeReason: entry.reason,
  })
}

/**
 * Records a `frame` entry: a pin joins the pause it names (a second pin is ignored); a stream frame is a timeline event at the time it was received.
 * @param collected - What the pass holds so far.
 * @param entry - The entry.
 * @example collectExtensionFrame(collected, entry)
 */
function collectExtensionFrame(
  collected: CollectedExtensionReplay,
  entry: ExtensionHistoryEntryOf<'frame'>,
): void {
  const frame: ExtensionReplayFrame = {
    sequence: entry.sequence,
    kind: entry.kind,
    hash: entry.hash,
    byteLength: entry.byteLength,
    width: entry.width,
    height: entry.height,
    capturedAtMs: entry.capturedAtMs,
    ...(entry.documentGeneration === undefined
      ? {}
      : { documentGeneration: entry.documentGeneration }),
  }
  if (entry.kind === 'pin') {
    const pause = entry.pauseId
      ? collected.pauses.get(entry.pauseId)
      : undefined
    if (pause && !pause.pin) pause.pin = frame
    return
  }
  collected.events.push({
    sequence: entry.sequence,
    timeMs: entry.capturedAtMs,
    type: 'frame',
    frame,
  })
}

/**
 * Records an `operation` entry as a timeline event at the moment before its first input.
 * It ends no pause: one can open while Codebook wakes the service worker for the operation, and still stand when its input is sent. A pause that was over by then has its end in the journal before the operation ({@link ExtensionHistoryPauseTracker.settleUndecided}).
 * @param collected - What the pass holds so far.
 * @param entry - The entry.
 * @example collectExtensionOperation(collected, entry)
 */
function collectExtensionOperation(
  collected: CollectedExtensionReplay,
  entry: ExtensionHistoryEntryOf<'operation'>,
): void {
  const { sequence, elapsedMs, index, kind, title, documentGeneration } = entry
  const operation: ExtensionReplayOperation = {
    index,
    kind,
    title,
    sequence,
    beganMs: elapsedMs,
    state: 'pending',
  }
  collected.operations.push(operation)
  collected.events.push({
    sequence,
    timeMs: elapsedMs,
    type: 'operation',
    operation,
    ...(documentGeneration === undefined ? {} : { documentGeneration }),
  })
}

/** Records a `result` entry, the first of a journal, as the replay's result and as a timeline event. */
function collectExtensionResult(
  collected: CollectedExtensionReplay,
  entry: ExtensionHistoryEntryOf<'result'>,
): void {
  if (collected.result) return
  collected.result = entry
  collected.events.push({
    sequence: entry.sequence,
    timeMs: entry.elapsedMs,
    type: 'result',
    ...(entry.documentGeneration === undefined
      ? {}
      : { documentGeneration: entry.documentGeneration }),
  })
}

/** Adds one journal entry to what a replay shows, by its type. */
function collectExtensionEntry(
  collected: CollectedExtensionReplay,
  header: ExtensionHistoryHeader,
  entry: ExtensionHistoryEntry,
): void {
  switch (entry.type) {
    case 'pause-open':
      return openExtensionPause(collected, header, entry)
    case 'capture':
      return captureExtensionPause(collected, entry)
    case 'pause-close':
      return closeExtensionPause(collected, entry)
    case 'frame':
      return collectExtensionFrame(collected, entry)
    case 'operation':
      return collectExtensionOperation(collected, entry)
    case 'operation-end': {
      // The journal's rules let an end follow its own beginning alone.
      const operation = collected.operations.at(-1)
      if (!operation) return
      operation.state = entry.outcome
      operation.title = entry.title ?? operation.title
      return
    }
    case 'result':
      return collectExtensionResult(collected, entry)
  }
}

/**
 * Reads the frames, pauses, operations and results of a journal in one pass; the first step of {@link buildExtensionReplayModel}.
 * @param header - The history's header, for a stop's declared place.
 * @param entries - The verified entries in journal order.
 * @returns The pauses by id, the operations, the timeline events unsorted and the recorded result.
 * @example const { pauses, events } = collectExtensionReplay(header, entries)
 */
function collectExtensionReplay(
  header: ExtensionHistoryHeader,
  entries: readonly ExtensionHistoryEntry[],
): CollectedExtensionReplay {
  const collected: CollectedExtensionReplay = {
    pauses: new Map(),
    operations: [],
    events: [],
  }
  for (const entry of entries) collectExtensionEntry(collected, header, entry)
  return collected
}

/** Returns the optional format-3 document generation associated with a timeline event. */
function eventDocumentGeneration(
  event: ExtensionReplayEvent,
  pauses: ReadonlyMap<string, ExtensionReplayPause>,
): number | undefined {
  if (event.type === 'frame') return event.frame?.documentGeneration
  if (event.type === 'result' || event.type === 'operation')
    return event.documentGeneration
  return event.pauseId
    ? pauses.get(event.pauseId)?.documentGeneration
    : undefined
}

/** Tracks the latest same-document stream frame across ordered timeline events so pre-reload frames never leak into post-reload moments. */
type DocumentStreamState = {
  currentDocumentGeneration?: number
  lastStream?: ExtensionReplayFrame
}

/** Advances document generation when a `pause-open`, an operation or the result stands in a newer document, discarding any previous-document stream frame. */
function advancePauseDocumentGeneration(
  state: DocumentStreamState,
  docGen: number | undefined,
): void {
  if (docGen === undefined) return
  const current = state.currentDocumentGeneration
  if (current !== undefined && docGen <= current) return
  state.currentDocumentGeneration = docGen
  if (state.lastStream?.documentGeneration !== docGen)
    state.lastStream = undefined
}

/** Updates `lastStream` from a stream frame only when it is not older than (or missing) the current document generation. */
function advanceFrameDocumentGeneration(
  state: DocumentStreamState,
  frame: ExtensionReplayFrame,
): void {
  const frameGen = frame.documentGeneration
  const current = state.currentDocumentGeneration
  if (current !== undefined && (frameGen === undefined || frameGen < current))
    return
  if (frameGen !== undefined && (current === undefined || frameGen > current))
    state.currentDocumentGeneration = frameGen
  state.lastStream = frame
}

/** Advances the document stream state for one timeline event without allowing stale previous-document frames to survive or overwrite a newer document generation. */
function advanceDocumentStream(
  state: DocumentStreamState,
  event: ExtensionReplayEvent,
  pause: ExtensionReplayPause | undefined,
): void {
  if (event.type === 'pause-open')
    return advancePauseDocumentGeneration(state, pause?.documentGeneration)
  if (event.type === 'result' || event.type === 'operation')
    return advancePauseDocumentGeneration(state, event.documentGeneration)
  if (event.type === 'frame' && event.frame)
    advanceFrameDocumentGeneration(state, event.frame)
}

/**
 * Derives the moment at each event of an ordered timeline: the selected stop is the most recently opened pause still open (a pause opened inside another shows from its open to its close, then the outer one again; between a close and the next open there is no stop), and the frame is the stop's pinned frame, else the last stream frame at or before the stop's open with its distance, else nothing; between stops the last stream frame so far plays.
 * @param events - The timeline in order.
 * @param pauses - The pauses by id; each gains its `precedingStream` here.
 * @returns One moment per event.
 * @example deriveExtensionMoments(events, pauses)[0]?.frame.state // => 'none' before any frame
 */
/** Evicts any open pauses belonging to an earlier document generation so post-reload events never inherit a pre-reload stop or frame. */
function evictPreviousDocumentPauses(
  open: ExtensionReplayPause[],
  currentDocumentGeneration: number | undefined,
): void {
  if (currentDocumentGeneration === undefined) return
  for (let i = open.length - 1; i >= 0; i -= 1) {
    const gen = open[i]?.documentGeneration
    if (gen !== undefined && gen < currentDocumentGeneration) open.splice(i, 1)
  }
}

function deriveExtensionMoments(
  events: readonly ExtensionReplayEvent[],
  pauses: ReadonlyMap<string, ExtensionReplayPause>,
): ExtensionReplayMoment[] {
  const open: ExtensionReplayPause[] = []
  const streamState: DocumentStreamState = {}
  return events.map((event): ExtensionReplayMoment => {
    const pause = event.pauseId ? pauses.get(event.pauseId) : undefined
    advanceDocumentStream(streamState, event, pause)
    evictPreviousDocumentPauses(open, streamState.currentDocumentGeneration)
    trackOpenPause(event.type, pause, open, streamState.lastStream)
    const stop = open.at(-1)
    return {
      event,
      ...(stop ? { stop } : {}),
      frame:
        event.type === 'operation'
          ? frameBeforeOperation(event, streamState.lastStream)
          : frameOfMoment(stop, streamState.lastStream),
    }
  })
}

/**
 * Chooses the frame an operation shows: the last one of its document that came before it, with the distance, else nothing.
 * @param event - The operation's event.
 * @param lastStream - The last stream frame at or before it. {@link advanceDocumentStream} has let go of an earlier document's; one of a later document can be there when it was drawn before the operation of the old one was written down.
 * @returns The frame choice.
 * @example frameBeforeOperation({ timeMs: 900, … }, { capturedAtMs: 700, … }) // => { state: 'stream', frame, beforeOperationMs: 200 }
 */
function frameBeforeOperation(
  { timeMs, documentGeneration }: ExtensionReplayEvent,
  lastStream: ExtensionReplayFrame | undefined,
): ExtensionMomentFrame {
  const isOfLaterDocument =
    documentGeneration !== undefined &&
    (lastStream?.documentGeneration ?? documentGeneration) > documentGeneration
  if (!lastStream || isOfLaterDocument) return { state: 'none' }
  return {
    state: 'stream',
    frame: lastStream,
    beforeOperationMs: Math.max(0, timeMs - lastStream.capturedAtMs),
  }
}

/**
 * Keeps the list of open pauses in step with one timeline event: a pause that opens joins it with the stream frame received before it, and a pause that closes leaves it; called by {@link deriveExtensionMoments} for each event.
 * @param type - The event's type.
 * @param pause - The event's pause, absent for a frame, an operation or the result.
 * @param open - The pauses open before the event, most recently opened last; changed in place.
 * @param lastStream - The last stream frame received before the event.
 * @example trackOpenPause('pause-open', pause, open, frame) // open now ends with pause
 */
function trackOpenPause(
  type: ExtensionReplayEvent['type'],
  pause: ExtensionReplayPause | undefined,
  open: ExtensionReplayPause[],
  lastStream: ExtensionReplayFrame | undefined,
): void {
  if (!pause) return
  if (type === 'pause-open') {
    // Only pair a preceding stream frame when it belongs to the exact same document generation (both `undefined` in formats 1–2; exact match in format 3).
    const sameDocument =
      lastStream !== undefined &&
      pause.documentGeneration === lastStream.documentGeneration
    pause.precedingStream = sameDocument ? lastStream : undefined
    open.push(pause)
    return
  }
  // A close ends the latest opening of that pause; a close of a pause that is not open changes nothing.
  if (type === 'pause-close') {
    const at = open.lastIndexOf(pause)
    if (at >= 0) open.splice(at, 1)
  }
}

/**
 * Chooses the frame a moment shows: at a stop its pinned frame, else the last stream frame at or before the stop's open (with the distance), else nothing; with no stop the last stream frame received so far.
 * @param stop - The selected stop, if any.
 * @param lastStream - The last stream frame at or before the event.
 * @returns The frame choice.
 * @example frameOfMoment(undefined, undefined) // => { state: 'none' }
 */
function frameOfMoment(
  stop: ExtensionReplayPause | undefined,
  lastStream: ExtensionReplayFrame | undefined,
): ExtensionMomentFrame {
  if (stop) {
    if (stop.pin) return { state: 'pinned', frame: stop.pin }
    return stop.precedingStream
      ? {
          state: 'stream',
          frame: stop.precedingStream,
          beforeStopMs: Math.max(
            0,
            stop.openMs - stop.precedingStream.capturedAtMs,
          ),
        }
      : { state: 'none' }
  }
  return lastStream ? { state: 'stream', frame: lastStream } : { state: 'none' }
}

/**
 * Reads a verified chrome-extension history once into a {@link ExtensionReplayModel}: the ordered timeline of operations, pauses, frames and the result, and the moment at each event.
 * Times are the host's run clock, never Chrome's; a frame stands where it was received, not where its entry was appended, and equal times keep journal order.
 * Called once per opened history by {@link adaptExtensionReplay}.
 * @param history - The history as the store reads it.
 * @returns The model.
 * @example const model = buildExtensionReplayModel(await store.read(studyId))
 */
export function buildExtensionReplayModel(history: {
  header: ExtensionHistoryHeader
  entries: readonly ExtensionHistoryEntry[]
  status: ExtensionReplayModel['status']
  reason?: string
}): ExtensionReplayModel {
  const { pauses, operations, events, result } = collectExtensionReplay(
    history.header,
    history.entries,
  )
  // Total-order key `(timeMs, docGen ?? +Infinity, sequence)` guarantees strict weak ordering (transitivity) even when dated events and undated results share a timestamp.
  const ordered = [...events].sort((left, right) => {
    const byTime = left.timeMs - right.timeMs
    if (byTime !== 0) return byTime
    const leftGen =
      eventDocumentGeneration(left, pauses) ?? Number.POSITIVE_INFINITY
    const rightGen =
      eventDocumentGeneration(right, pauses) ?? Number.POSITIVE_INFINITY
    if (leftGen !== rightGen) return leftGen - rightGen
    return left.sequence - right.sequence
  })
  return {
    studyId: history.header.studyId,
    header: history.header,
    status: history.status,
    ...(history.reason === undefined ? {} : { reason: history.reason }),
    events: ordered,
    moments: deriveExtensionMoments(ordered, pauses),
    indexBySequence: new Map(
      ordered.map((event, position) => [event.sequence, position]),
    ),
    pauses,
    operations,
    ...(result ? { result } : {}),
    endedAtMs: ordered.at(-1)?.timeMs ?? 0,
  }
}

/**
 * Finds the event a saved playhead restores: the event itself, or for a sequence that names a journal entry that is no event (a capture or a pin) the event with the greatest sequence below it; a playhead before every event, or none, restores the opening moment.
 * @param model - The replay model.
 * @param sequence - The saved reader position's journal sequence.
 * @returns The event to restore; `undefined` for a history with no event.
 * @example restoreExtensionPlayhead(model, 7)?.sequence // => 6 when sequence 7 is a capture after the pause-open at 6
 */
export function restoreExtensionPlayhead(
  model: ExtensionReplayModel,
  sequence: number,
): ExtensionReplayEvent | undefined {
  const exact = model.indexBySequence.get(sequence)
  if (exact !== undefined) return model.events[exact]
  const earlier = model.events
    .filter((event) => event.sequence < sequence)
    .reduce<ExtensionReplayEvent | undefined>(
      (best, event) => (!best || event.sequence > best.sequence ? event : best),
      undefined,
    )
  return earlier ?? openingExtensionEvent(model)
}

/**
 * Finds the moment a replay opens at when nothing was saved: its first recorded stop, else its first operation, else its first event.
 * @param model - The replay model.
 * @returns The opening event; `undefined` for a history with no event.
 * @example openingExtensionEvent(model)?.type // => 'pause-open'
 */
export function openingExtensionEvent(
  model: ExtensionReplayModel,
): ExtensionReplayEvent | undefined {
  return (
    model.events.find((event) => event.type === 'pause-open') ??
    model.events.find((event) => event.type === 'operation') ??
    model.events[0]
  )
}
