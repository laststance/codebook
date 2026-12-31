import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'

import type {
  ServerReplayEvent,
  ServerReplayModel,
} from './buildServerReplayModel'
import { declaredLineIfMoved } from './declaredLineIfMoved'
import { findServerReplayTerminal } from './findServerReplayTerminal'
import {
  indexNodeTestOutput,
  stripOutputEntries,
  type NodeTestOutputIndex,
} from './indexNodeTestOutput'
import { nodeRunReplayTraits } from './nodeRunReplayWords'
import { stripTerminalControls } from './stripTerminalControls'
import { toTestShapedFacts } from './toTestShapedFacts'

type TestShapedEntry = NodeTestHistoryIndex['entries'][number]

/**
 * A server replay as the Study workspace presents it: the replay model, an in-memory test-shaped history that the workspace's select, supersede and commit order moves over unchanged, the same two with every text free of terminal controls for display, and the output read once.
 * Made once per opened history by {@link adaptServerReplay}; it holds data only, so a replay never reaches the launcher or the HTTP sender.
 */
export type ServerReplayPresentation = {
  /** The model as the store read it; the host verifies a stop against it. */
  model: ServerReplayModel
  /** The model with every recorded text free of terminal and bidirectional controls; the surfaces print it. */
  shownModel: ServerReplayModel
  /** The learner events as test-shaped entries (stop, output, and `result` for the request, the response and the failure); read by the workspace's shared selection path. */
  history: NodeTestHistoryIndex
  /** The same entries as the surfaces print them. */
  shown: NodeTestHistoryIndex
  /** The shown output read once ({@link indexNodeTestOutput}); Node inspector notices fold into a muted count except in a Rust test replay. */
  outputIndex: NodeTestOutputIndex
  /** Why the capture is partial or interrupted, every reason, for the replay's capture-reason line. */
  captureReasons: readonly string[]
  /** The reason, in a replay's words, that the history was recorded with no response; absent when it holds none (a recorded answer, or only a partial reason about stops or writing). */
  noResponseReason?: string
  /** Why each request of a history of several has no response, by its number. */
  requestReasons?: ReadonlyMap<number, string>
}

/**
 * Removes terminal and bidirectional controls from every recorded text of a server replay that a surface prints, as the test replay does for its own: output is read as one stream per channel, and a request path, a response body, a failure code and a stop's path, frame name and data set each lose them. Hashes, lines, columns, snapshots and counts are untouched.
 * @param model - The replay model as the store read it.
 * @returns A model whose events print safely; the input is not changed.
 * @example sanitizeServerReplayModel(model).events[1] // => { type: 'output', text: 'ok\n', … } for a recorded 'o\u202Ek\n'
 */
function sanitizeServerReplayModel(
  model: ServerReplayModel,
): ServerReplayModel {
  const shownOutput = stripOutputEntries(model.events)
  const events = model.events.map((event) =>
    sanitizeServerReplayEvent(event, shownOutput),
  )
  const terminal = findServerReplayTerminal(events)
  return {
    ...model,
    events,
    attempts: model.attempts.map((attempt) =>
      attempt.head?.contentType
        ? {
            ...attempt,
            head: {
              ...attempt.head,
              contentType: stripTerminalControls(attempt.head.contentType),
            },
          }
        : attempt,
    ),
    ...(terminal ? { terminal } : {}),
    // The line names a path the script loaded; the pane prints it, so it loses terminal controls like every recorded text.
    ...(model.libraryLine === undefined
      ? {}
      : { libraryLine: stripTerminalControls(model.libraryLine) }),
  }
}

/**
 * Removes terminal and bidirectional controls from one recorded event of a server or script replay; called by {@link sanitizeServerReplayModel} for each event.
 * @param event - The recorded event.
 * @param shownOutput - Each output event's text as {@link stripOutputEntries} read its channel, by sequence.
 * @returns The event with every printed text stripped; hashes, lines, columns, snapshots and counts untouched.
 * @example sanitizeServerReplayEvent({ type: 'request', path: '/a\u202E', … }, shown) // => { type: 'request', path: '/a', … }
 */
function sanitizeServerReplayEvent(
  event: ServerReplayEvent,
  shownOutput: ReadonlyMap<number, string>,
): ServerReplayEvent {
  switch (event.type) {
    case 'output':
      return { ...event, text: shownOutput.get(event.sequence)! }
    case 'request':
      return sanitizeRequestEvent(event)
    case 'sign-in':
      return {
        ...event,
        path: stripTerminalControls(event.path),
        ...(event.code === undefined
          ? {}
          : { code: stripTerminalControls(event.code) }),
      }
    case 'request-withdrawn':
      return { ...event, code: stripTerminalControls(event.code) }
    case 'stop':
      return sanitizeStopEvent(event)
    case 'response':
      return sanitizeResponseEvent(event)
    case 'request-failed':
      return {
        ...event,
        code: stripTerminalControls(event.code),
        message: stripTerminalControls(event.message),
      }
    case 'end':
      return sanitizeEndEvent(event)
  }
}

/**
 * Strips a recorded stop's printed texts: its file, its function and, for a PHP test, its data set; called by {@link sanitizeServerReplayEvent}.
 * @param event - The recorded stop.
 * @returns The stop with them stripped; its snapshot is stripped where the debugger shows it.
 * @example sanitizeStopEvent({ type: 'stop', dataSet: '"a\u202Eb"', … }) // => { type: 'stop', dataSet: '"ab"', … }
 */
function sanitizeStopEvent(
  event: Extract<ServerReplayEvent, { type: 'stop' }>,
): ServerReplayEvent {
  const { source, frame } = event
  return {
    ...event,
    source: { ...source, path: stripTerminalControls(source.path) },
    frame: { name: stripTerminalControls(frame.name) },
    ...('dataSet' in event && event.dataSet !== undefined
      ? { dataSet: stripTerminalControls(event.dataSet) }
      : {}),
  }
}

/**
 * Strips a recorded request's printed texts: its path and the values it took from earlier answers; called by {@link sanitizeServerReplayEvent}.
 * @param event - The recorded request.
 * @returns The request with both stripped.
 * @example sanitizeRequestEvent({ type: 'request', path: '/a\u202E', … }) // => { type: 'request', path: '/a', … }
 */
function sanitizeRequestEvent(
  event: Extract<ServerReplayEvent, { type: 'request' }>,
): ServerReplayEvent {
  return {
    ...event,
    path: stripTerminalControls(event.path),
    ...(event.carriedValues
      ? {
          carriedValues: event.carriedValues.map((carried) => ({
            ...carried,
            field: stripTerminalControls(carried.field),
            value: stripTerminalControls(carried.value),
          })),
        }
      : {}),
  }
}

/**
 * Strips a recorded response's printed texts; called by {@link sanitizeServerReplayEvent}.
 * @param event - The recorded response.
 * @returns The response with its content type, body and location stripped, `null` kept as `null`.
 * @example sanitizeResponseEvent({ type: 'response', body: 'ok\u202E', contentType: null, location: null, … }) // => { …, body: 'ok' }
 */
function sanitizeResponseEvent(
  event: Extract<ServerReplayEvent, { type: 'response' }>,
): ServerReplayEvent {
  return {
    ...event,
    contentType:
      event.contentType === null
        ? null
        : stripTerminalControls(event.contentType),
    body: stripTerminalControls(event.body),
    location:
      event.location === null ? null : stripTerminalControls(event.location),
  }
}

/**
 * Strips a run end's printed texts: a script end's signal and the reason its exit code is unknown, a Rust test end's verdict reason (its failure holds known words only); called by {@link sanitizeServerReplayEvent}.
 * @param event - The recorded end of a script or Rust test run; a Rust end is the one that lists `stopsNotReached`.
 * @returns The end with those texts stripped; fields it lacks stay absent.
 * @example sanitizeEndEvent({ type: 'end', kind: 'signal', signal: 'SIGTERM', … }) // => same end
 */
function sanitizeEndEvent(
  event: Extract<ServerReplayEvent, { type: 'end' }>,
): ServerReplayEvent {
  if ('stopsNotReached' in event)
    return 'verdict' in event && event.verdict?.reason
      ? {
          ...event,
          verdict: {
            ...event.verdict,
            reason: stripTerminalControls(event.verdict.reason),
          },
        }
      : event
  return {
    ...event,
    ...(event.signal ? { signal: stripTerminalControls(event.signal) } : {}),
    ...(event.exitUnknown
      ? { exitUnknown: stripTerminalControls(event.exitUnknown) }
      : {}),
  }
}

/**
 * Maps a model's learner events onto the entry types the workspace's replay path knows: a stop keeps its snapshot and position, an output keeps its channel and text, and the request, the withdrawal, the response and the failure are non-stop moments (`result` entries with no exit code), which every surface treats as the 4A moments they are.
 * Called by {@link adaptServerReplay} for the stored model and for the shown one.
 * @param model - The replay model.
 * @returns The test-shaped history: a minimal header (study id, creation time and the first declared stop's file for the placeholder slot's name), the entries, the status.
 * @example toTestShapedHistory(model).entries.map((entry) => entry.type) // => ['result', 'stop', 'output', 'result']
 */
function toTestShapedHistory(model: ServerReplayModel): NodeTestHistoryIndex {
  let outputSequence = 0
  const entries = model.events.map((event): TestShapedEntry => {
    const base = { sequence: event.sequence, elapsedMs: event.elapsedMs }
    if (event.type === 'output')
      return {
        type: 'output',
        ...base,
        outputSequence: ++outputSequence,
        channel: event.channel,
        text: event.text,
      }
    if (event.type === 'stop')
      return {
        type: 'stop',
        ...base,
        index: event.declaredStopIndex,
        source: event.source,
        ...declaredLineIfMoved(
          model.header.declaredStops[event.declaredStopIndex],
          event.source,
        ),
        frame: {
          name: event.frame.name,
          line: event.source.line,
          column: event.source.column,
        },
        facts: toTestShapedFacts(event.facts),
        debuggerSnapshot: event.debuggerSnapshot,
      }
    return {
      type: 'result',
      ...base,
      exitCode: null,
      signal: null,
      outputTail: '',
    }
  })
  const { header } = model
  // The one place a server replay is dressed as a test history: only the fields the shared path reads exist.
  return {
    header: {
      workspaceKey: header.workspaceKey,
      studyId: header.studyId,
      instanceId: header.instanceId,
      runId: header.runId,
      createdAt: header.createdAt,
      configuration: {
        testFile: stripTerminalControls(
          header.declaredStops[0]?.path ?? nodeRunReplayTraits(model).subject,
        ),
      },
    },
    entries,
    status: model.status,
  } as unknown as NodeTestHistoryIndex
}

/**
 * Presents a server replay model through the workspace's test replay path: the test-shaped history the selection moves over, its display copy with controls stripped, the model's own display copy and the output read once.
 * Called once per opened server history by the Study workspace.
 * @param model - The replay model {@link buildServerReplayModel} made.
 * @param captureReasons - Every reason the capture is partial or interrupted, worded.
 * @param answers - The worded no-response reason among them, when the history has one, and that of each request of a history of several.
 * @returns The presentation.
 * @example const replay = adaptServerReplay(model, []); replay.history.entries[0]?.type // => 'result' for the request
 */
export function adaptServerReplay(
  model: ServerReplayModel,
  captureReasons: readonly string[],
  answers: Pick<
    ServerReplayPresentation,
    'noResponseReason' | 'requestReasons'
  > = {},
): ServerReplayPresentation {
  const shownModel = sanitizeServerReplayModel(model)
  const shown = toTestShapedHistory(shownModel)
  return {
    model,
    shownModel,
    history: toTestShapedHistory(model),
    shown,
    // A Rust test's standard error that reads like a Node inspector notice is the test's own, so its replay shows it.
    outputIndex: indexNodeTestOutput(
      shown.entries,
      nodeRunReplayTraits(model).foldsNodeInspectorLines,
    ),
    captureReasons,
    ...answers,
  }
}
