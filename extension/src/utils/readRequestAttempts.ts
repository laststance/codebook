import { isResponseStillOpen } from './isResponseStillOpen'
import { isAttemptOut, type RequestAttemptState } from './requestAttemptState'

/** What {@link readRequestAttempts} reads of a journal's entries; every entry of a server history fits. */
type AttemptEntry = {
  type: string
  sequence: number
  elapsedMs: number
  attempt?: number
  requestNumber?: number | undefined
}

/** What an entry of type `response-started` or `response` says of the answer's beginning. */
type AnswerHead = {
  status: number
  contentType: string | null
  headers?: Record<string, string> | undefined
}

/** An entry of type `response`. */
type ResponseEntry = AttemptEntry &
  AnswerHead & {
    readCut: boolean
    bodyBytes: number
    body: string
    requestDurationMs: number
  }

/** One attempt to send a declared request, as a saved history tells it. */
export type RecordedAttempt = {
  attempt: number
  /** The request's number in the declaration; 1 in a history that names no requests. */
  requestNumber: number
  /** The sequence and time of its `request` entry. */
  opened: { sequence: number; elapsedMs: number }
  /** The states the attempt went through, in order, each with the journal sequence from which on it holds. */
  states: Array<{ state: RequestAttemptState; from: number }>
  /** The answer's status and headers, once they arrived. */
  head?: AnswerHead
  /** The sequence of its recorded answer (also of one still open when the run ended) or failure. */
  outcomeAt?: number
}

/** The state each entry type puts its attempt in; a response has its own rule, because an open one ends nothing. */
const STATE_OF_ENTRY: Readonly<Partial<Record<string, RequestAttemptState>>> = {
  'request-sent': 'written',
  'request-withdrawn': 'withdrawn',
  'response-started': 'headers',
  'request-failed': 'broken',
}

/**
 * Reads what became of each attempt to send a declared request from a server history's entries.
 *
 * Why it exists: the capture verdict, the owed citations, the summary and the replay all ask where a request stood; read once here, they cannot disagree. Called by {@link evaluateNodeServerCapture}, {@link evaluateNodeServerLearning}, {@link nodeServerStorageDescriptor} and {@link buildServerReplayModel}; the live run holds the same states in {@link RequestExchange}.
 * @param entries - The journal's entries in their order.
 * @returns The attempts in the order they were opened.
 * @example readRequestAttempts(entries)[0]?.states.map(({ state }) => state) // => ['prepared', 'written', 'headers', 'ended']
 */
export function readRequestAttempts(
  entries: readonly AttemptEntry[],
): RecordedAttempt[] {
  const attempts: RecordedAttempt[] = []
  for (const entry of entries) {
    if (entry.type === 'request')
      attempts.push({
        attempt: entry.attempt ?? attempts.length + 1,
        requestNumber: entry.requestNumber ?? 1,
        opened: { sequence: entry.sequence, elapsedMs: entry.elapsedMs },
        states: [{ state: 'prepared', from: entry.sequence }],
      })
    else if (isResponse(entry)) answerAttempt(attempts, entry, entries)
    else moveAttempt(attempts, entry)
  }
  return attempts
}

/** Finds the attempt an entry speaks of: by its attempt number, else the latest one of its request. */
function attemptOfEntry(
  attempts: readonly RecordedAttempt[],
  entry: AttemptEntry,
): RecordedAttempt | undefined {
  return entry.attempt === undefined
    ? latestAttemptOf(attempts, entry.requestNumber ?? 1)
    : attempts.find(({ attempt }) => attempt === entry.attempt)
}

/** Puts an attempt in the state its mark, its answer's headers or its failure tells. */
function moveAttempt(
  attempts: readonly RecordedAttempt[],
  entry: AttemptEntry,
): void {
  const state = STATE_OF_ENTRY[entry.type]
  const attempt = state && attemptOfEntry(attempts, entry)
  if (!attempt) return
  attempt.states.push({ state, from: entry.sequence })
  if (state === 'headers' && 'status' in entry)
    attempt.head = headOf(entry as AttemptEntry & AnswerHead)
  if (state === 'broken') attempt.outcomeAt = entry.sequence
}

/** Gives an attempt its recorded answer; one that was still open leaves it at its headers. */
function answerAttempt(
  attempts: readonly RecordedAttempt[],
  entry: ResponseEntry,
  entries: readonly AttemptEntry[],
): void {
  const attempt = attemptOfEntry(attempts, entry)
  if (!attempt) return
  attempt.head ??= headOf(entry)
  attempt.outcomeAt = entry.sequence
  if (!isResponseStillOpen(entry))
    attempt.states.push({ state: 'ended', from: entry.sequence })
  else if (attempt.states.at(-1)?.state !== 'headers')
    attempt.states.push({
      state: 'headers',
      from: headersSequence(attempt, entry, entries),
    })
}

/** Says whether an entry is a recorded response. */
function isResponse(entry: AttemptEntry): entry is ResponseEntry {
  return entry.type === 'response'
}

/** Keeps the status, the type and the headers of an answer. */
function headOf({ status, contentType, headers }: AnswerHead): AnswerHead {
  return { status, contentType, ...(headers ? { headers } : {}) }
}

/**
 * Finds the entry from which on the headers of an open response were there, in a history whose format has no entry for that moment: its duration counts to the headers.
 * @returns The first entry after the send mark at or behind that time, at the latest the response's own.
 */
function headersSequence(
  attempt: RecordedAttempt,
  response: ResponseEntry,
  entries: readonly AttemptEntry[],
): number {
  const written = attempt.states.at(-1)?.from ?? response.sequence
  const arrivedMs = attempt.opened.elapsedMs + response.requestDurationMs
  return (
    entries.find(
      ({ sequence, elapsedMs }) => sequence > written && elapsedMs >= arrivedMs,
    )?.sequence ?? response.sequence
  )
}

/**
 * Finds the latest attempt of a request that was opened up to a moment.
 * Called where a history is judged (its whole length) and by the replay for the selected moment.
 * @param attempts - The history's attempts.
 * @param requestNumber - The request.
 * @param sequence - The moment; the end of the history when left out.
 * @returns The attempt, or `undefined` when the request had not been opened.
 * @example latestAttemptOf(attempts, 2)?.attempt // => 3
 */
export function latestAttemptOf(
  attempts: readonly RecordedAttempt[],
  requestNumber: number,
  sequence: number = Number.POSITIVE_INFINITY,
): RecordedAttempt | undefined {
  return attempts.findLast(
    (attempt) =>
      attempt.requestNumber === requestNumber &&
      attempt.opened.sequence <= sequence,
  )
}

/**
 * Says where an attempt stood at a moment of the history.
 * Called with the latest attempt of a request ({@link latestAttemptOf}).
 * @param attempt - The attempt, if any.
 * @param sequence - The moment; the end of the history when left out.
 * @returns Its state, or `undefined` for no attempt.
 * @example attemptStateAt(attempt, 7) // => 'written'
 */
export function attemptStateAt(
  attempt: RecordedAttempt | undefined,
  sequence: number = Number.POSITIVE_INFINITY,
): RequestAttemptState | undefined {
  return attempt?.states.findLast(({ from }) => from <= sequence)?.state
}

/**
 * Says whether a declared request had its turn: it went out, or it failed with a code of its own before its first byte.
 * Called where a history of several requests words what became of each ({@link evaluateNodeServerCapture}, {@link describeServerAnswers}, {@link projectServerApplication}).
 * @param attempts - The history's attempts.
 * @param requestNumber - The request.
 * @returns `false` for one that was never opened, or whose last attempt was taken back before its first byte.
 * @example hadItsTurn(attempts, 2) // => false for a run that ended after its first request
 */
export function hadItsTurn(
  attempts: readonly RecordedAttempt[],
  requestNumber: number,
): boolean {
  const state = attemptStateAt(latestAttemptOf(attempts, requestNumber))
  return state !== undefined && state !== 'prepared' && state !== 'withdrawn'
}

/**
 * Lists the requests that were out at a moment: written, and neither answered to the end nor failed.
 * Called by the replay for what the shown request met.
 * @param attempts - The history's attempts.
 * @param sequence - The moment.
 * @returns The numbers, in the order the requests were opened.
 * @example requestsOutAt(attempts, 9) // => [1, 2]
 */
export function requestsOutAt(
  attempts: readonly RecordedAttempt[],
  sequence: number,
): number[] {
  return attempts
    .filter((attempt) => isAttemptOut(attemptStateAt(attempt, sequence)))
    .map(({ requestNumber }) => requestNumber)
}
