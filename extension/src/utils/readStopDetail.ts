import {
  REPLAY_SCOPE_NOT_CAPTURED_TEXT,
  STOP_ANSWER_BOUNDED_READING,
  STOP_ANSWER_LEFT_OUT_READING,
  STOP_ANSWER_LIST_LIMITS,
  STOP_ANSWER_LONG_TEXT,
  STOP_ANSWER_POSITION_TEXT_LIMITS_CHARS,
  STOP_ANSWER_READING,
  STOP_ANSWER_TEXT_LIMIT_CHARS,
  STOP_SNAPSHOT_READING,
} from '../constants'
import { StudyError } from '../errors'
import type { ReplayDebugSnapshot } from '../replayDebugSchemas'
import type { ResourceContent } from '../resources'

import type { HistoryJsonPager } from './readLearningMaterialResource'

/** A stop's facts as a test keeps them (a list) or as the other profiles do (a record by `<mode>:<path>`). */
type StopFacts =
  | readonly { path: string; mode: string; display: string }[]
  | Readonly<Record<string, unknown>>

/** An entry of a run as {@link readStopDetail} takes it: a stop has a debugger snapshot, any other entry has none. */
type DetailedEntry = {
  debuggerSnapshot?: ReplayDebugSnapshot
  facts?: StopFacts
  frame?: { name: string }
  unavailable?: readonly unknown[]
  sequence?: number
}

/** How many names of each list one form of a stop's first answer holds. */
type ListLimits = (typeof STOP_ANSWER_LIST_LIMITS)[number]

/** Repeats a recorded text whole, or says where it stands when it is too long for a stop's first answer; it never cuts one ({@link STOP_ANSWER_TEXT_LIMIT_CHARS}). @example shortTextOf('setSignal') // => 'setSignal' */
function shortTextOf(text: string): string {
  return text.length > STOP_ANSWER_TEXT_LIMIT_CHARS
    ? STOP_ANSWER_LONG_TEXT
    : text
}

/**
 * Names one stack frame by its function, its place and whether its executed source was verified.
 * @param frame - A recorded frame.
 * @returns The name and the line, with
 * - `path`: the file, relative to the repository
 * - `fileName`: only the bare name of a file outside the repository, which no repository file is to be taken for
 * - `sourceUnavailable`: why the executed source of the frame was not verified
 * @example frameNameOf(frame) // => { name: 'setSignal', path: 'src/core.ts', line: 2365 }
 */
function frameNameOf(frame: ReplayDebugSnapshot['frames'][number]) {
  const path = frame.source?.name ?? frame.recordedLocation?.path
  const fileName = frame.recordedLocation?.name
  return {
    name: shortTextOf(frame.name),
    ...(path === undefined
      ? fileName !== undefined && { fileName: shortTextOf(fileName) }
      : { path: shortTextOf(path) }),
    line: frame.line,
    ...(frame.sourceUnavailable !== undefined && {
      sourceUnavailable: shortTextOf(frame.sourceUnavailable),
    }),
  }
}

/** Counts what a bounded list of a stop's first answer left out, under the name given; nothing when it holds all. @example leftOut('moreFrames', 9, 8) // => { moreFrames: 1 } */
function leftOut(name: string, total: number, limit: number) {
  return total > limit ? { [name]: total - limit } : {}
}

/**
 * Names the locals the debugger recorded for the stopped frame, without their values.
 * @param snapshot - A masked debugger snapshot.
 * @param limit - The most names to give.
 * @returns The names in the debugger's order; `moreLocals`, how many names the answer left out; and `localsIncomplete`, why the recording itself lacks locals (its scopes could not be read, or a limit was reached), so a missing name is not read as a missing variable.
 * @example localNamesOf(snapshot, 40) // => { locals: ['currentValue', 'el', 'v'] }
 */
function localNamesOf(snapshot: ReplayDebugSnapshot, limit: number) {
  const [stopped] = snapshot.frames
  const scopes = stopped?.scopes ?? []
  const names = scopes.flatMap((scope) =>
    scope.variables.flatMap((index) => snapshot.variables[index]?.name ?? []),
  )
  // A scope the replay never copies (the globals) is no loss; any other reason, the frame's own included, means that the recording lacks locals.
  const reasons = new Set(
    [stopped?.unavailable, ...scopes.map((scope) => scope.unavailable)].filter(
      (reason) =>
        reason !== undefined && reason !== REPLAY_SCOPE_NOT_CAPTURED_TEXT,
    ),
  )
  return {
    locals: names.slice(0, limit).map(shortTextOf),
    ...leftOut('moreLocals', names.length, limit),
    ...(reasons.size > 0 && {
      localsIncomplete: [...reasons].flatMap((reason) =>
        reason === undefined ? [] : shortTextOf(reason),
      ),
    }),
  }
}

/** The part of a paged answer that says how much of its resource it holds. */
type PageExtent = { complete: boolean; content: string; totalBytes: number }

/** Reads how much of its resource a paged answer holds; `undefined` for an answer without pages. @example pageExtentOf(pageJson('codebook://x/y', { a: 1 }))?.complete // => true */
function pageExtentOf(resource: ResourceContent): PageExtent | undefined {
  return 'text' in resource ? JSON.parse(resource.text) : undefined
}

/** Measures the bytes a value takes on a page, masked and escaped as the pager writes it; one longer than a page counts as longer than any that fits. The address is the stop's own, because the pager refuses one that a learner's secret is part of. @example writtenBytesOf(readJsonPage, uri, 'あ"') // => 9 */
function writtenBytesOf(
  pageJson: HistoryJsonPager,
  uri: string,
  value: unknown,
): number {
  const page = pageExtentOf(pageJson(uri, value))
  if (!page) return 0
  const escapes =
    Buffer.byteLength(JSON.stringify(page.content)) -
    Buffer.byteLength(page.content)
  return page.totalBytes + escapes
}

/**
 * Names every fact as `<mode>:<path>`, the one whose value saves the page the most bytes first, so the answer leaves out as few as it can.
 * @param pageJson - The pager, which says what a fact takes once it is masked and escaped.
 * @param uri - The address the answer is read at.
 * @param facts - The stop's facts.
 * @returns The names in the order in which the facts are left out.
 * @example factNamesBySaving(readJsonPage, uri, [{ path: 'v', mode: 'value', display: '1' }]) // => ['value:v']
 */
function factNamesBySaving(
  pageJson: HistoryJsonPager,
  uri: string,
  facts: StopFacts,
): string[] {
  const savings = Array.isArray(facts)
    ? facts.map((fact) => {
        const name = `${fact.mode}:${fact.path}`
        // The whole entry goes, and its name comes into the answer.
        const saving =
          writtenBytesOf(pageJson, uri, fact) -
          writtenBytesOf(pageJson, uri, name)
        return { name, saving }
      })
    : Object.entries(facts).map(([name, value]) => ({
        name,
        // The name stands in the answer either way, as the value's key or among those left out.
        saving: writtenBytesOf(pageJson, uri, value),
      }))
  return savings
    .sort((one, other) => other.saving - one.saving)
    .map(({ name }) => name)
}

/** Gives the facts without those named, in the shape they came in. @example factsWithout({ 'value:a': '1', 'value:b': '2' }, ['value:a']) // => { 'value:b': '2' } */
function factsWithout(facts: StopFacts, names: readonly string[]): StopFacts {
  return Array.isArray(facts)
    ? facts.filter((fact) => !names.includes(`${fact.mode}:${fact.path}`))
    : Object.fromEntries(
        Object.entries(facts).filter(([name]) => !names.includes(name)),
      )
}

/**
 * Builds one form of a stop's first answer.
 * @param entry - The stop, masked.
 * @param snapshot - Its debugger snapshot.
 * @param debuggerSnapshotUri - The address of its whole state.
 * @param limits - How many names of each list this form holds.
 * @param factsLeftOut - The facts this form leaves out and names instead.
 * @returns The address of the whole state and when to read it first, then the stop's own fields (the name of its frame as {@link shortTextOf} gives it, so a long name takes no fact's place), its facts and the names.
 */
function firstAnswerOf(
  entry: DetailedEntry,
  snapshot: ReplayDebugSnapshot,
  debuggerSnapshotUri: string,
  limits: ListLimits,
  factsLeftOut: readonly string[],
): object {
  const { debuggerSnapshot: _snapshot, facts, ...position } = entry
  const { frames, limitations } = snapshot
  return {
    // The address comes first, so it stands on the first page whatever follows it.
    debuggerSnapshotUri,
    reading:
      factsLeftOut.length > 0
        ? STOP_ANSWER_LEFT_OUT_READING
        : STOP_ANSWER_READING,
    ...position,
    ...(position.frame && {
      frame: { ...position.frame, name: shortTextOf(position.frame.name) },
    }),
    ...(facts && { facts: factsWithout(facts, factsLeftOut) }),
    ...(factsLeftOut.length > 0 && { factsLeftOut }),
    frames: frames.slice(0, limits.frames).map(frameNameOf),
    ...leftOut('moreFrames', frames.length, limits.frames),
    ...localNamesOf(snapshot, limits.locals),
    limitations: limitations.slice(0, limits.limitations).map(shortTextOf),
    ...leftOut('moreLimitations', limitations.length, limits.limitations),
  }
}

/** Replaces every text of a value longer than the limit by where it stands, but for Codebook's own addresses. @example withShortTexts({ line: 3, path: 'あ'.repeat(400) }, 320) // => { line: 3, path: '(long text: see debuggerSnapshotUri)' } */
function withShortTexts(value: unknown, limitChars: number): unknown {
  if (typeof value === 'string')
    return value.length > limitChars && !value.startsWith('codebook://')
      ? STOP_ANSWER_LONG_TEXT
      : value
  if (Array.isArray(value))
    return value.map((member) => withShortTexts(member, limitChars))
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value).map(([name, member]) => [
      name,
      withShortTexts(member, limitChars),
    ]),
  )
}

/**
 * Builds the form a stop takes when even its position is too long for a page: every list is counted, and every long text says where it stands.
 * @param entry - The stop, masked.
 * @param debuggerSnapshotUri - The address of its whole state, which holds all that this form leaves out.
 * @param limitChars - The longest text this form repeats.
 * @returns The address, when to read it, the position in short texts and the counts.
 */
function boundedAnswerOf(
  entry: DetailedEntry,
  debuggerSnapshotUri: string,
  limitChars: number,
): object {
  const { debuggerSnapshot, facts = [], unavailable = [], ...position } = entry
  return {
    debuggerSnapshotUri,
    reading: STOP_ANSWER_BOUNDED_READING,
    ...Object.fromEntries(
      Object.entries(position).map(([name, member]) => [
        name,
        withShortTexts(member, limitChars),
      ]),
    ),
    moreFacts: Object.keys(facts).length,
    moreUnavailable: unavailable.length,
    moreFrames: debuggerSnapshot?.frames.length,
  }
}

/**
 * Lists the forms of a stop's first answer from the fullest to the shortest: fewer names first, then the longest facts left out one after another, each named, and at last a position in short texts with counts alone.
 * @param pageJson - The pager, which says which fact takes the most of a page.
 * @param entry - The stop, masked.
 * @param snapshot - Its debugger snapshot.
 * @param uri - The address the answer is read at, which the pager is asked with.
 * @param debuggerSnapshotUri - The address of its whole state.
 * @returns The forms, built one at a time as they are asked for.
 */
function* firstAnswersOf(
  pageJson: HistoryJsonPager,
  entry: DetailedEntry,
  snapshot: ReplayDebugSnapshot,
  uri: string,
  debuggerSnapshotUri: string,
): Generator<object> {
  for (const limits of STOP_ANSWER_LIST_LIMITS)
    yield firstAnswerOf(entry, snapshot, debuggerSnapshotUri, limits, [])
  const shortest = STOP_ANSWER_LIST_LIMITS.at(-1)!
  const names = factNamesBySaving(pageJson, uri, entry.facts ?? [])
  for (let count = 1; count <= names.length; count++)
    yield firstAnswerOf(
      entry,
      snapshot,
      debuggerSnapshotUri,
      shortest,
      names.slice(0, count),
    )
  for (const limitChars of STOP_ANSWER_POSITION_TEXT_LIMITS_CHARS)
    yield boundedAnswerOf(entry, debuggerSnapshotUri, limitChars)
}

/**
 * Answers one entry of a run: a recorded stop by its facts and names alone, in one page, or, at the address its first answer gives, by its whole recorded state.
 *
 * Why it exists: a debugger snapshot holds the whole executed file and dozens of variables, so a chat read 29 pages for a stop whose three declared facts answered the question. Called by {@link readNodeStopResource} for a paused test's stop and by the detail resources of the saved histories ({@link readTestEntryDetail}, {@link readNodeRunHistoryResource}, {@link readExtensionHistoryResource}).
 * The pager itself says whether a form fits, so the learner's secrets it masks, which can make a text longer, count too.
 * @param pageJson - The pager of the resource, which masks the learner's secrets.
 * @param entry - The stop, or another entry of the history, whose facts and debugger snapshot were masked already.
 * @param uri - The address of the entry's first answer.
 * @param wantsSnapshot - Whether the address of the whole state was read.
 * @param page - The page cursor, absent for the first page.
 * @returns The first or requested page of
 * - a stop's first answer: `debuggerSnapshotUri`, when to read it, its position, `facts` (a fact too long for the page is named in `factsLeftOut`), `frames`, `locals` and `limitations`; a stop whose position alone is too long gives that in short texts and counts the rest
 * - a stop's whole state: the entry, its snapshot's values before its frames and their source text
 * - an entry without a snapshot (output, a result): the entry as it is
 * @throws `NOT_FOUND` for the whole state of an entry that has none.
 * @example
 * readStopDetail(pageJson, stop, 'codebook://node-history/a_b/events/3', false, undefined) // the stop's facts, and where its whole state stands
 */
export function readStopDetail<Entry extends DetailedEntry>(
  pageJson: HistoryJsonPager,
  entry: Entry,
  uri: string,
  wantsSnapshot: boolean,
  page: string | undefined,
): ResourceContent {
  const { debuggerSnapshot, ...fields } = entry
  if (!debuggerSnapshot) {
    if (wantsSnapshot)
      throw new StudyError(
        'NOT_FOUND',
        `This entry is no stop and has no debugger snapshot. Read ${uri}.`,
      )
    return pageJson(uri, entry, page)
  }
  const debuggerSnapshotUri = `${uri}/debugger-snapshot`
  if (wantsSnapshot) {
    const { frames, ...values } = debuggerSnapshot
    return pageJson(
      debuggerSnapshotUri,
      {
        reading: STOP_SNAPSHOT_READING,
        ...fields,
        debuggerSnapshot: { ...values, frames },
      },
      page,
    )
  }
  let answer: object = {}
  for (answer of firstAnswersOf(
    pageJson,
    entry,
    debuggerSnapshot,
    uri,
    debuggerSnapshotUri,
  ))
    if (pageExtentOf(pageJson(uri, answer))?.complete !== false) break
  return pageJson(uri, answer, page)
}
