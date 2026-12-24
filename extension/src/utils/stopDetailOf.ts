import {
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
  STOP_ANSWER_LONG_TEXT,
  STOP_ANSWER_MAX_FRAMES,
  STOP_ANSWER_MAX_LIMITATIONS,
  STOP_ANSWER_MAX_LOCALS,
  STOP_ANSWER_READING,
  STOP_ANSWER_TEXT_LIMIT_CHARS,
  STOP_SNAPSHOT_READING,
} from '../constants'
import { StudyError } from '../errors'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'

/** Repeats a recorded text whole, or says where it stands when it is too long for a stop's first answer; it never cuts one ({@link STOP_ANSWER_TEXT_LIMIT_CHARS}). @example shortTextOf('setSignal') // => 'setSignal' */
function shortTextOf(text: string): string {
  return text.length > STOP_ANSWER_TEXT_LIMIT_CHARS
    ? STOP_ANSWER_LONG_TEXT
    : text
}

/** Names one stack frame by its function, its file and its line; a frame whose place the debugger did not record has no path. @example frameNameOf(frame) // => { name: 'setSignal', path: 'src/core.ts', line: 2365 } */
function frameNameOf(frame: ReplayDebugSnapshot['frames'][number]) {
  const path =
    frame.source?.name ??
    frame.recordedLocation?.path ??
    frame.recordedLocation?.name
  return {
    name: shortTextOf(frame.name),
    ...(path === undefined ? {} : { path: shortTextOf(path) }),
    line: frame.line,
  }
}

/**
 * Names the locals the debugger recorded for the stopped frame, without their values.
 * @param snapshot - A masked debugger snapshot.
 * @returns The names in the debugger's order, and `moreLocals` when the answer or the recording left some out, so a missing name is not read as a missing variable.
 * @example localNamesOf(snapshot) // => { locals: ['currentValue', 'el', 'v'] }
 */
function localNamesOf(snapshot: ReplayDebugSnapshot) {
  const scopes = snapshot.frames[0]?.scopes ?? []
  const names = scopes.flatMap((scope) =>
    scope.variables.flatMap((index) => snapshot.variables[index]?.name ?? []),
  )
  // A scope the replay never copies (the globals) is no loss; any other reason means that the recording lacks locals.
  const isRecordingCut = scopes.some(
    (scope) =>
      scope.unavailable !== undefined &&
      scope.unavailable !== REPLAY_SCOPE_NOT_CAPTURED_TEXT,
  )
  return {
    locals: names.slice(0, STOP_ANSWER_MAX_LOCALS).map(shortTextOf),
    ...(isRecordingCut || names.length > STOP_ANSWER_MAX_LOCALS
      ? { moreLocals: true as const }
      : {}),
  }
}

/** Counts what a bounded list of a stop's first answer left out, under the name given; nothing when it holds all. @example leftOut('moreFrames', 9, 8) // => { moreFrames: 1 } */
function leftOut(name: string, total: number, limit: number) {
  return total > limit ? { [name]: total - limit } : {}
}

/**
 * Answers one entry of a run: a recorded stop by its facts and names alone, or, at the address its first answer gives, by its whole recorded state.
 *
 * Why it exists: a debugger snapshot holds the whole executed file and dozens of variables, so a chat read 29 pages for a stop whose three declared facts answered the question. Called by {@link readNodeStopResource} for a paused test's stop and by the detail resources of the saved histories ({@link readTestEntryDetail}, {@link readNodeRunHistoryResource}, {@link readExtensionHistoryResource}).
 * @param entry - The stop, or another entry of the history, whose facts and debugger snapshot were masked already; the first answer repeats only what this entry holds, and the pager masks the learner's secrets in it as in the whole state.
 * @param uri - The address of the entry's first answer.
 * @param wantsSnapshot - Whether the address of the whole state was read.
 * @returns The address its pages belong to, and as `value`
 * - A stop's first answer: its other fields, `frames`, `locals`, `limitations`, `debuggerSnapshotUri` and when to read it
 * - A stop's whole state: the entry, its snapshot's values before its frames and their source text
 * - An entry without a snapshot (output, a result): the entry as it is
 * @throws `NOT_FOUND` for the whole state of an entry that has none.
 * @example
 * stopDetailOf(stop, 'codebook://node-history/a_b/events/3', true).uri // => 'codebook://node-history/a_b/events/3/debugger-snapshot'
 */
export function stopDetailOf<
  Entry extends { debuggerSnapshot?: ReplayDebugSnapshot; sequence?: number },
>(
  entry: Entry,
  uri: string,
  wantsSnapshot: boolean,
): { uri: string; value: object } {
  const { debuggerSnapshot, ...facts } = entry
  if (!debuggerSnapshot) {
    if (wantsSnapshot)
      throw new StudyError(
        'NOT_FOUND',
        `This entry is no stop and has no debugger snapshot. Read ${uri}.`,
      )
    return { uri, value: entry }
  }
  const { frames, limitations } = debuggerSnapshot
  const debuggerSnapshotUri = `${uri}/debugger-snapshot`
  if (wantsSnapshot) {
    const { frames: _frames, ...values } = debuggerSnapshot
    return {
      uri: debuggerSnapshotUri,
      value: {
        reading: STOP_SNAPSHOT_READING,
        ...facts,
        debuggerSnapshot: { ...values, frames },
      },
    }
  }
  const value = {
    ...facts,
    frames: frames.slice(0, STOP_ANSWER_MAX_FRAMES).map(frameNameOf),
    ...leftOut('moreFrames', frames.length, STOP_ANSWER_MAX_FRAMES),
    ...localNamesOf(debuggerSnapshot),
    limitations: limitations
      .slice(0, STOP_ANSWER_MAX_LIMITATIONS)
      .map(shortTextOf),
    ...leftOut(
      'moreLimitations',
      limitations.length,
      STOP_ANSWER_MAX_LIMITATIONS,
    ),
    debuggerSnapshotUri,
    reading: STOP_ANSWER_READING,
  }
  return { uri, value }
}
