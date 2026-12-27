import type {
  BashScriptHistoryEntry,
  BashScriptHistoryHeader,
} from '../bashScriptHistorySchemas'
import {
  NODE_SERVER_HISTORY_MAX_STOPS,
  RECORDING_STOPS_AND_VALUES_API,
} from '../constants'
import {
  nodeScriptHeaderSupportsLibrary,
  type NodeScriptHistoryEntry,
  type NodeScriptHistoryHeader,
  type NodeScriptHistoryLibrary,
} from '../nodeScriptHistorySchemas'
import type {
  NodeServerHistoryEntry,
  NodeServerHistoryHeader,
} from '../nodeServerHistorySchemas'
import type {
  PhpTestHistoryEntry,
  PhpTestHistoryHeader,
} from '../phpTestHistorySchemas'
import type {
  RustBinHistoryEntry,
  RustBinHistoryHeader,
} from '../rustBinHistorySchemas'
import type {
  RustTestHistoryEntry,
  RustTestHistoryHeader,
} from '../rustTestHistorySchemas'
import type {
  SwiftTestHistoryEntry,
  SwiftTestHistoryHeader,
} from '../swiftTestHistorySchemas'

import {
  headerFormatHasSignIn,
  headerFormatIsOfApi172,
  headerNamesRequests,
} from './nodeServerHistoryHeaderFormat'
import { canBecome, type RequestAttemptState } from './requestAttemptState'

/** One request of a journal that names them: the state of its latest attempt, and whether its answer or failure is recorded. An answer that was still open is recorded and leaves the state at `headers`. */
type NamedRequestProgress = Readonly<{
  state: RequestAttemptState
  hasOutcome: boolean
}>

/** What the node-server journal's ordering rules have accepted so far; the writer, the incremental scan and the full read each hold one and call {@link acceptNodeServerEntry}, so all three accept the same journals. */
export type NodeServerJournalProgress = {
  entryCount: number
  lastElapsedMs: number
  /** The attempt number of the latest `request` entry; the next one must be this plus one. */
  lastAttempt: number
  /** The attempt whose window is open: `request` seen, no withdrawal and no terminal entry yet. */
  openAttempt?: number
  /** Whether the open attempt has its `request-sent` mark. */
  openAttemptSent: boolean
  /** Whether the journal holds its one `sign-in` entry (only a format 3 history may, before any request). */
  hasSignIn: boolean
  /** Whether a `response` or `request-failed` entry closed the run's request for good; in a journal that names requests, whether every opened one is closed. */
  hasTerminal: boolean
  /** Where each declared request of a journal that names them stands, by its number; a withdrawn attempt leaves its request as if it had not been opened. */
  requests: Map<number, NamedRequestProgress>
  stopCount: number
  /** How many hits each declared stop index has so far. */
  hitsByStop: Map<number, number>
  /** The generations of the stops no `stop-held` entry has told the hold of yet. */
  untoldHolds: Set<number>
  /** The `(path, hash)` pairs a `source` entry already holds. */
  sources: Set<string>
  hasOutputTruncated: boolean
  hasEnd: boolean
  /** Whether a format 2 node-script journal holds its one `library.prepared` entry. */
  hasLibraryPrepared: boolean
  /** Whether a format 2 node-script journal holds its one `library.observed` entry. */
  hasLibraryObserved: boolean
  /** Whether a rust-test journal holds its one `target` entry: what Cargo resolved, written before the test is launched. */
  hasRustTarget: boolean
  /** Whether a node-script or rust-test journal holds an observed result: output, or an `end` the run itself reached (a script's exit, signal or limit; a Rust test's exit), as opposed to the `stopped` end a seal derives when the run gave none. */
  hasObservedResult: boolean
}

/**
 * Starts a node-server journal's progress, with nothing accepted yet.
 * @returns A progress at the journal's beginning.
 * @example newNodeServerJournalProgress().entryCount // => 0
 */
export function newNodeServerJournalProgress(): NodeServerJournalProgress {
  return {
    entryCount: 0,
    lastElapsedMs: 0,
    lastAttempt: 0,
    openAttemptSent: false,
    hasSignIn: false,
    hasTerminal: false,
    requests: new Map<number, NamedRequestProgress>(),
    stopCount: 0,
    hitsByStop: new Map<number, number>(),
    untoldHolds: new Set<number>(),
    sources: new Set<string>(),
    hasOutputTruncated: false,
    hasEnd: false,
    hasLibraryPrepared: false,
    hasLibraryObserved: false,
    hasRustTarget: false,
    hasObservedResult: false,
  }
}

/**
 * Copies a progress so a rule can be tried on the copy; the writer's `check` validates on a copy and applies the entry to its own progress only once the line is durable.
 * @param progress - The progress to copy.
 * @returns An independent progress with the same state.
 * @example const trial = cloneNodeServerJournalProgress(progress)
 */
export function cloneNodeServerJournalProgress(
  progress: NodeServerJournalProgress,
): NodeServerJournalProgress {
  return {
    ...progress,
    requests: new Map(progress.requests),
    hitsByStop: new Map(progress.hitsByStop),
    untoldHolds: new Set(progress.untoldHolds),
    sources: new Set(progress.sources),
  }
}

/**
 * Names a source by its path and hash, the identity under which a `source` entry is written once.
 * @param path - The repository-relative path.
 * @param hash - The SHA-256 of the file's text.
 * @returns The key a progress keeps.
 * @example nodeServerSourceKey('src/a.ts', 'ab') // => 'src/a.ts\u0000ab'
 */
export function nodeServerSourceKey(path: string, hash: string): string {
  return `${path}\u0000${hash}`
}

/**
 * Applies the node-server journal's ordering rules to the next entry: consecutive sequences, time that never goes back, at most one open request attempt, stops only while an attempt is open and after their `source` exists, at most 16 stops, one terminal entry that closes the request, and `end` last. A journal whose header names requests ({@link headerNamesRequests}) holds up to eight of them: each is opened after the one before it was sent, closed once by its own terminal entry, and named by every stop. One whose format tells holds ({@link headerFormatIsOfApi172}) says once for a stop how long it held the server. Called for each entry by the node-server writer before it writes, by {@link advanceRecordingScan} while another window records, and by the store's full read.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `declaredStopIndex`.
 * @throws When the entry breaks an ordering rule; `progress` is left as it was.
 * @example acceptNodeServerEntry(progress, requestEntry, header) // progress.openAttempt => 1
 */
export function acceptNodeServerEntry(
  progress: NodeServerJournalProgress,
  entry: NodeServerHistoryEntry,
  header: RuleHeader,
): void {
  acceptOrderedEntry(progress, entry, SERVER_SUBJECT, () =>
    applyEntryRule(progress, entry, header),
  )
}

/**
 * Applies the node-script journal's ordering rules to the next entry: consecutive sequences, time that never goes back, stops only at declared stops after their `source` exists and within the stop limit, `library.prepared` once and before any script entry, `library.observed` once and after it (both only in a format 2 history), and `end` last. A script has no request, so a stop needs no open window. The writer, the incremental scan and the full read each call it, so all three accept the same journals.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `declaredStopIndex` and whose format allows the library entries.
 * @throws When the entry breaks an ordering rule; `progress` is left as it was.
 * @example acceptNodeScriptEntry(progress, stopEntry, header) // progress.stopCount => 1
 */
export function acceptNodeScriptEntry(
  progress: NodeServerJournalProgress,
  entry: NodeScriptHistoryEntry,
  header: Pick<NodeScriptHistoryHeader, 'declaredStops'> &
    Partial<Pick<NodeScriptHistoryHeader, 'formatVersion'>> & {
      library?: NodeScriptHistoryLibrary
    },
): void {
  acceptOrderedEntry(progress, entry, SCRIPT_SUBJECT, () => {
    // The table is keyed by type, so each entry meets exactly its own rule; the lookup is the one place the union is narrowed.
    const rule = SCRIPT_ENTRY_RULES[entry.type] as (
      progress: NodeServerJournalProgress,
      entry: NodeScriptHistoryEntry,
      header: RuleHeader,
    ) => void
    rule(progress, entry, header)
  })
}

/**
 * Applies the rust-test journal's ordering rules to the next entry: consecutive sequences, time that never goes back, `target` once and before any source, stop or output, stops only at declared stops after their `source` exists and within the stop limit, and `end` last. A Rust test has no request, so a stop needs no open window. The writer, the incremental scan and the full read each call it, so all three accept the same journals.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `declaredStopIndex`.
 * @throws When the entry breaks an ordering rule; `progress` is left as it was.
 * @example acceptRustTestEntry(progress, targetEntry, header) // progress.hasRustTarget => true
 */
export function acceptRustTestEntry(
  progress: NodeServerJournalProgress,
  entry: RustTestHistoryEntry,
  header: Pick<RustTestHistoryHeader, 'declaredStops'>,
): void {
  acceptOrderedEntry(progress, entry, RUST_TEST_SUBJECT, () => {
    const rule = RUST_TEST_ENTRY_RULES[entry.type] as (
      progress: NodeServerJournalProgress,
      entry: RustTestHistoryEntry,
      header: RuleHeader,
    ) => void
    rule(progress, entry, header)
  })
}

/**
 * Applies the `rust-bin` journal's ordering rules to the next entry: consecutive sequences, monotonic time, `target` once before any source/stop/output, stops at declared stops after their `source` and within the stop limit, and `end` last.
 * Called by `RustBinHistoryWriter`, incremental scan, and full read.
 *
 * @param progress - Verified prefix progress; updated only when the entry is accepted.
 * @param entry - Next parsed `rust-bin` journal entry.
 * @param header - History header bounding `declaredStopIndex`.
 * @throws When the entry breaks an ordering rule.
 * @example acceptRustBinEntry(progress, targetEntry, header) // progress.hasRustTarget => true
 */
export function acceptRustBinEntry(
  progress: NodeServerJournalProgress,
  entry: RustBinHistoryEntry,
  header: Pick<RustBinHistoryHeader, 'declaredStops'>,
): void {
  acceptOrderedEntry(progress, entry, RUST_BIN_SUBJECT, () => {
    const rule = RUST_BIN_ENTRY_RULES[entry.type] as (
      progress: NodeServerJournalProgress,
      entry: RustBinHistoryEntry,
      header: RuleHeader,
    ) => void
    rule(progress, entry, header)
  })
}

/**
 * Applies the swift-test journal's ordering rules to the next entry, the same as a rust-test journal's.
 * Called by {@link SwiftTestHistoryWriter}, the incremental scan and the full read.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `declaredStopIndex`.
 * @throws When the entry breaks an ordering rule.
 * @example acceptSwiftTestEntry(progress, targetEntry, header) // progress.hasRustTarget => true
 */
export function acceptSwiftTestEntry(
  progress: NodeServerJournalProgress,
  entry: SwiftTestHistoryEntry,
  header: Pick<SwiftTestHistoryHeader, 'declaredStops'>,
): void {
  acceptOrderedEntry(progress, entry, SWIFT_TEST_SUBJECT, () => {
    const rule = SWIFT_TEST_ENTRY_RULES[entry.type] as (
      progress: NodeServerJournalProgress,
      entry: SwiftTestHistoryEntry,
      header: RuleHeader,
    ) => void
    rule(progress, entry, header)
  })
}

/**
 * Applies the bash-script journal's ordering rules to the next entry, the same as a rust-test journal's.
 * Called by {@link BashScriptHistoryWriter}, the incremental scan and the full read.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `declaredStopIndex`.
 * @throws When the entry breaks an ordering rule.
 * @example acceptBashScriptEntry(progress, targetEntry, header) // progress.hasRustTarget => true
 */
export function acceptBashScriptEntry(
  progress: NodeServerJournalProgress,
  entry: BashScriptHistoryEntry,
  header: Pick<BashScriptHistoryHeader, 'declaredStops'>,
): void {
  acceptOrderedEntry(progress, entry, BASH_SCRIPT_SUBJECT, () => {
    const rule = BASH_SCRIPT_ENTRY_RULES[entry.type] as (
      progress: NodeServerJournalProgress,
      entry: BashScriptHistoryEntry,
      header: RuleHeader,
    ) => void
    rule(progress, entry, header)
  })
}

/**
 * Applies the php-test journal's ordering rules to the next entry, the same as a rust-test journal's.
 * Called by {@link PhpTestHistoryWriter}, the incremental scan and the full read.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `declaredStopIndex`.
 * @throws When the entry breaks an ordering rule.
 * @example acceptPhpTestEntry(progress, targetEntry, header) // progress.hasRustTarget => true
 */
export function acceptPhpTestEntry(
  progress: NodeServerJournalProgress,
  entry: PhpTestHistoryEntry,
  header: Pick<PhpTestHistoryHeader, 'declaredStops'>,
): void {
  acceptOrderedEntry(progress, entry, PHP_TEST_SUBJECT, () => {
    const rule = PHP_TEST_ENTRY_RULES[entry.type] as (
      progress: NodeServerJournalProgress,
      entry: PhpTestHistoryEntry,
      header: RuleHeader,
    ) => void
    rule(progress, entry, header)
  })
}

const SERVER_SUBJECT = 'Node server history'
const SCRIPT_SUBJECT = 'Node script history'
const RUST_TEST_SUBJECT = 'Rust test history'
const RUST_BIN_SUBJECT = 'Rust binary history'
const SWIFT_TEST_SUBJECT = 'Swift test history'
const BASH_SCRIPT_SUBJECT = 'Bash script history'
const PHP_TEST_SUBJECT = 'PHP test history'

/** The checks every profile shares before an entry's own rule: nothing after `end`, consecutive sequences, time that never goes back; then the entry's rule, then the progress moves on. */
function acceptOrderedEntry(
  progress: NodeServerJournalProgress,
  entry: { sequence: number; elapsedMs: number },
  subject: string,
  applyRule: () => void,
): void {
  if (progress.hasEnd) throw new Error(`${subject} has an entry after its end.`)
  if (entry.sequence !== progress.entryCount + 1)
    throw new Error(`${subject} sequence is not consecutive.`)
  if (entry.elapsedMs < progress.lastElapsedMs)
    throw new Error(`${subject} time moved backward.`)
  applyRule()
  progress.lastElapsedMs = entry.elapsedMs
  progress.entryCount++
}

type EntryOfType<Type extends NodeServerHistoryEntry['type']> = Extract<
  NodeServerHistoryEntry,
  { type: Type }
>
type RuleHeader = Pick<NodeServerHistoryHeader, 'declaredStops'> & {
  formatVersion?: number
  library?: NodeScriptHistoryLibrary
  /** The declaration of a server history, whose requests a journal that names them may open, with the values each may take. */
  configuration?: Parameters<typeof headerNamesRequests>[0]['configuration'] & {
    additionalRequests?: readonly { carries?: TakenValues | undefined }[]
  }
}

/** The plain values of earlier answers a request declares. */
type TakenValues = { values?: readonly TakenValue[] | undefined }

/** Where a plain value of an earlier answer stands: the request and the property. */
type TakenValue = { request: number; field: string }

/** The rule of an `output` entry: nothing follows an output cut. */
const acceptOutput = (
  progress: NodeServerJournalProgress,
  subject: string,
): void => {
  if (progress.hasOutputTruncated)
    throw new Error(`${subject} output follows its truncation.`)
}

/** The rule of an `output-truncated` entry: the cut is recorded once. */
const acceptOutputTruncated = (
  progress: NodeServerJournalProgress,
  subject: string,
): void => {
  if (progress.hasOutputTruncated)
    throw new Error(`${subject} truncates its output twice.`)
  progress.hasOutputTruncated = true
}

/** The rule of a `source` entry: each `(path, hash)` is written once. */
const acceptSource = (
  progress: NodeServerJournalProgress,
  entry: { path: string; hash: string },
  subject: string,
): void => {
  const key = nodeServerSourceKey(entry.path, entry.hash)
  if (progress.sources.has(key))
    throw new Error(`${subject} repeats a source entry.`)
  progress.sources.add(key)
}

/** One rule per entry type: checks the entry against the progress and records what it establishes. */
const ENTRY_RULES: {
  [Type in NodeServerHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: EntryOfType<Type>,
    header: RuleHeader,
  ) => void
} = {
  output: (progress) => acceptOutput(progress, SERVER_SUBJECT),
  'output-truncated': (progress) =>
    acceptOutputTruncated(progress, SERVER_SUBJECT),
  'sign-in': (progress, entry, header) => {
    if (!headerFormatHasSignIn(header.formatVersion))
      throw new Error('Node server history signs in without a format 3 header.')
    if (progress.hasSignIn)
      throw new Error('Node server history signs in twice.')
    if (progress.lastAttempt > 0)
      throw new Error('Node server history signs in after its request.')
    progress.hasSignIn = true
    // A failed sign-in is the request's terminal entry: no request follows it.
    if (entry.outcome === 'failed') closeRequest(progress)
  },
  request: (progress, entry, header) => {
    // A format 3 history signed in first; its request follows the sign-in.
    if (headerFormatHasSignIn(header.formatVersion) && !progress.hasSignIn)
      throw new Error('Node server history opens a request before its sign-in.')
    if (progress.hasTerminal || progress.openAttempt !== undefined)
      throw new Error(
        'Node server history opens a request while one is open or finished.',
      )
    if (entry.attempt !== progress.lastAttempt + 1)
      throw new Error('Node server history request attempts are not counted.')
    progress.lastAttempt = entry.attempt
    progress.openAttempt = entry.attempt
    progress.openAttemptSent = false
  },
  'request-withdrawn': (progress, entry) => {
    if (progress.openAttempt !== entry.attempt || progress.openAttemptSent)
      throw new Error('Node server history withdraws no open, unsent request.')
    progress.openAttempt = undefined
  },
  'request-sent': (progress, entry) => {
    if (progress.openAttempt !== entry.attempt || progress.openAttemptSent)
      throw new Error('Node server history marks no open request as sent.')
    progress.openAttemptSent = true
  },
  source: (progress, entry) => acceptSource(progress, entry, SERVER_SUBJECT),
  stop: (progress, entry, header) => {
    if (progress.openAttempt === undefined || progress.hasTerminal)
      throw new Error('Node server history stops outside an open request.')
    acceptCountedStop(progress, entry, header, SERVER_SUBJECT)
  },
  // A hold may end after the request's own end: work the answer left behind reaches stops too.
  'stop-held': (progress, { generation }) => {
    if (!progress.untoldHolds.delete(generation))
      throw new Error('Node server history tells the hold of no standing stop.')
  },
  'response-started': () => {
    throw new Error('Node server history starts an answer it cannot name.')
  },
  response: (progress) => {
    if (progress.openAttempt === undefined || !progress.openAttemptSent)
      throw new Error('Node server history answers a request never sent.')
    closeRequest(progress)
  },
  'request-failed': (progress) => {
    if (progress.hasTerminal || progress.lastAttempt === 0)
      throw new Error('Node server history fails a request never opened.')
    closeRequest(progress)
  },
  end: (progress) => {
    progress.hasEnd = true
  },
}

/** The rules of a journal that names requests, in place of {@link ENTRY_RULES} for the entries that belong to one. */
const NAMED_ENTRY_RULES: typeof ENTRY_RULES = {
  ...ENTRY_RULES,
  request: (progress, entry, header) => {
    if (headerFormatHasSignIn(header.formatVersion) && !progress.hasSignIn)
      throw new Error('Node server history opens a request before its sign-in.')
    const { requestNumber = 0 } = entry
    if (
      !isNextRequest(progress, requestNumber, header) ||
      isClosedBySignIn(progress)
    )
      throw new Error('Node server history opens a request out of its order.')
    if (entry.attempt !== progress.lastAttempt + 1)
      throw new Error('Node server history request attempts are not counted.')
    refuseUndeclaredValues(entry, header)
    progress.lastAttempt = entry.attempt
    progress.openAttempt = entry.attempt
    progress.openAttemptSent = false
    progress.requests.set(requestNumber, {
      state: 'prepared',
      hasOutcome: false,
    })
    progress.hasTerminal = false
  },
  'request-withdrawn': (progress, entry) => {
    const opened = openedRequestOf(progress, entry.attempt)
    if (opened === undefined)
      throw new Error('Node server history withdraws no open, unsent request.')
    progress.openAttempt = undefined
    progress.requests.delete(opened)
    progress.hasTerminal = areAllClosed(progress)
  },
  'request-sent': (progress, entry) => {
    const opened = openedRequestOf(progress, entry.attempt)
    if (opened === undefined)
      throw new Error('Node server history marks no open request as sent.')
    progress.openAttemptSent = true
    moveNamedRequest(progress, opened, 'written')
  },
  stop: (progress, entry, header) => {
    // A hit names its request, or the requests that were out; work of an answered request may still reach a stop.
    const named =
      entry.requestNumber === undefined
        ? (entry.openRequests ?? [])
        : [entry.requestNumber]
    if (
      entry.attribution === undefined ||
      named.length === 0 ||
      named.some((requestNumber) => !progress.requests.has(requestNumber))
    )
      throw new Error('Node server history stops outside its requests.')
    acceptCountedStop(progress, entry, header, SERVER_SUBJECT)
  },
  'response-started': (progress, { requestNumber }) =>
    moveNamedRequest(progress, requestNumber, 'headers'),
  response: (progress, { requestNumber = 0, stillOpen }) => {
    const known = progress.requests.get(requestNumber)
    // An answer that is still open is the last word on its request, but the request is not over.
    if (stillOpen && known?.state === 'headers' && !known.hasOutcome)
      progress.requests.set(requestNumber, { ...known, hasOutcome: true })
    else if (stillOpen)
      throw new Error('Node server history keeps an answer open that is none.')
    else moveNamedRequest(progress, requestNumber, 'ended')
    progress.hasTerminal = areAllClosed(progress)
  },
  'request-failed': (progress, { requestNumber = 0 }) => {
    moveNamedRequest(progress, requestNumber, 'broken')
    progress.hasTerminal = areAllClosed(progress)
  },
}

/**
 * Moves a named request to the state an entry tells, by the table the live run follows ({@link canBecome}).
 * Called by {@link NAMED_ENTRY_RULES}.
 * @throws When the request was never opened, has its outcome, or cannot go there from where it stands.
 */
function moveNamedRequest(
  progress: NodeServerJournalProgress,
  requestNumber: number,
  state: RequestAttemptState,
): void {
  const known = progress.requests.get(requestNumber)
  if (!known || known.hasOutcome || !canBecome(known.state, state))
    throw new Error(
      `Node server history says ${state} of a request that is ${known?.state ?? 'not opened'}.`,
    )
  progress.requests.set(requestNumber, {
    state,
    hasOutcome: state === 'ended' || state === 'broken',
  })
}

/** Says whether a declared request may open now: one after the other, each once the one before it left or failed, whether or not that one was answered. */
function isNextRequest(
  progress: NodeServerJournalProgress,
  requestNumber: number,
  header: RuleHeader,
): boolean {
  const declaredCount =
    1 + (header.configuration?.additionalRequests?.length ?? 0)
  return (
    requestNumber === progress.requests.size + 1 &&
    requestNumber <= declaredCount &&
    [...progress.requests.values()].every(({ state }) => state !== 'prepared')
  )
}

/**
 * Refuses a request entry that names other values of earlier answers than its request declares.
 *
 * Why it exists: the replay says of such an entry which answer a value came from, and only the declaration says that the run could take it there; a changed file must not make it claim more. Called by {@link NAMED_ENTRY_RULES} for each request; a request that went out without its values names none.
 * @param entry - The request entry.
 * @param header - The history's header, whose declaration names the values.
 * @throws When the entry's values are not the declared ones, each once and in their order.
 * @example refuseUndeclaredValues({ …, requestNumber: 2, carriedValues: [{ request: 1, field: 'id', value: '42' }] }, header) // passes when request 2 declares the id of request 1
 */
function refuseUndeclaredValues(
  { requestNumber = 1, carriedValues }: EntryOfType<'request'>,
  { configuration }: RuleHeader,
): void {
  if (!carriedValues) return
  // The first declared request is no additional one, so request 2 is the first of these.
  const declared =
    configuration?.additionalRequests?.[requestNumber - 2]?.carries?.values
  const placesOf = (values: readonly TakenValue[] = []): string =>
    JSON.stringify(values.map(({ request, field }) => [request, field]))
  if (placesOf(carriedValues) !== placesOf(declared))
    throw new Error(
      'Node server history takes a value its request does not declare.',
    )
}

/** Says whether a failed sign-in closed the story before any request. */
function isClosedBySignIn(progress: NodeServerJournalProgress): boolean {
  return progress.hasTerminal && progress.requests.size === 0
}

/** The number of the request whose window is open and whose bytes have not left, when `attempt` is that window's. */
function openedRequestOf(
  progress: NodeServerJournalProgress,
  attempt: number,
): number | undefined {
  if (progress.openAttempt !== attempt) return undefined
  return [...progress.requests].find(
    ([, { state }]) => state === 'prepared',
  )?.[0]
}

/** Says whether at least one request was opened and each has its answer or failure. */
function areAllClosed(progress: NodeServerJournalProgress): boolean {
  const states = [...progress.requests.values()]
  return states.length > 0 && states.every(({ hasOutcome }) => hasOutcome)
}

/** Refuses an entry that names a request in a journal whose format names none, so an older format never carries a field an older version refuses. */
function refuseNamedRequest(entry: NodeServerHistoryEntry): void {
  if (
    'requestNumber' in entry ||
    'openRequests' in entry ||
    'headers' in entry ||
    'stillOpen' in entry ||
    'carried' in entry ||
    'carriedValues' in entry ||
    'attribution' in entry
  )
    throw new Error(
      'Node server history names a request without a format 8 header.',
    )
}

/** Refuses an entry that says how long a stop held the server, or which value a request took of an earlier answer, in a journal whose format has neither, for the same reason as {@link refuseNamedRequest}. */
function refuseApi172Fact(entry: NodeServerHistoryEntry): void {
  if (
    entry.type === 'stop-held' ||
    'heldMs' in entry ||
    'carriedValues' in entry
  )
    throw new Error(
      `Node server history holds a fact of API ${RECORDING_STOPS_AND_VALUES_API} without a format 10 header.`,
    )
}

/** Checks the rule of one entry type and records what it establishes; the per-type half of {@link acceptNodeServerEntry}. */
function applyEntryRule(
  progress: NodeServerJournalProgress,
  entry: NodeServerHistoryEntry,
  header: RuleHeader,
): void {
  const namesRequests = headerNamesRequests(header)
  if (!namesRequests) refuseNamedRequest(entry)
  if (!headerFormatIsOfApi172(header.formatVersion)) refuseApi172Fact(entry)
  const rules = namesRequests ? NAMED_ENTRY_RULES : ENTRY_RULES
  // The table is keyed by type, so each entry meets exactly its own rule; the lookup is the one place the union is narrowed.
  const rule = rules[entry.type] as (
    progress: NodeServerJournalProgress,
    entry: NodeServerHistoryEntry,
    header: RuleHeader,
  ) => void
  rule(progress, entry, header)
}

/**
 * The four evidence rules of a journal that an `end` closes and no request window bounds (a script's or a Rust test's): output and its cut count as an observed result, each source is written once, and a stop needs its declared stop, its hit count and its earlier `source`.
 * Called once per profile table, so the script and the Rust test journals share one copy of these rules.
 * @param subject - The profile's words for the history in a refusal.
 * @returns The `output`, `output-truncated`, `source` and `stop` rules.
 * @example const RULES = { ...endClosedEvidenceRules('Rust test history'), end: … }
 */
function endClosedEvidenceRules(subject: string): {
  output: (progress: NodeServerJournalProgress) => void
  'output-truncated': (progress: NodeServerJournalProgress) => void
  source: (
    progress: NodeServerJournalProgress,
    entry: EntryOfType<'source'>,
  ) => void
  stop: (
    progress: NodeServerJournalProgress,
    entry: EntryOfType<'stop'>,
    header: RuleHeader,
  ) => void
} {
  return {
    output: (progress): void => {
      acceptOutput(progress, subject)
      progress.hasObservedResult = true
    },
    'output-truncated': (progress): void => {
      acceptOutputTruncated(progress, subject)
      progress.hasObservedResult = true
    },
    source: (progress, entry): void => acceptSource(progress, entry, subject),
    stop: (progress, entry, header): void =>
      acceptCountedStop(progress, entry, header, subject),
  }
}

/** The rules for the script journal: the shared output, source and stop rules (a stop needs no request window) and an `end` that closes the journal. */
const SCRIPT_ENTRY_RULES: {
  [Type in NodeScriptHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: Extract<NodeScriptHistoryEntry, { type: Type }>,
    header: RuleHeader,
  ) => void
} = {
  ...endClosedEvidenceRules(SCRIPT_SUBJECT),
  'library.prepared': (progress, _entry, header) => {
    if (!nodeScriptHeaderSupportsLibrary(header))
      throw new Error(
        'Node script history prepares a library without a format 2 or format 3 library header.',
      )
    if (progress.hasLibraryPrepared)
      throw new Error('Node script history prepares its library twice.')
    // The build and pack come before the script starts, so nothing of the script precedes them.
    if (
      progress.sources.size > 0 ||
      progress.stopCount > 0 ||
      progress.hasObservedResult
    )
      throw new Error(
        'Node script history prepares its library after the script began.',
      )
    progress.hasLibraryPrepared = true
  },
  'library.observed': (progress, _entry, header) => {
    if (!nodeScriptHeaderSupportsLibrary(header))
      throw new Error(
        'Node script history observes a library without a format 2 or format 3 library header.',
      )
    if (!progress.hasLibraryPrepared)
      throw new Error(
        'Node script history observes a library it never prepared.',
      )
    if (progress.hasLibraryObserved)
      throw new Error('Node script history observes its library twice.')
    progress.hasLibraryObserved = true
  },
  end: (progress, entry) => {
    progress.hasEnd = true
    // A `stopped` end is what a seal derives for a run that gave none; the run's own exit, signal or limit is an observed result.
    if (entry.kind !== 'stopped') progress.hasObservedResult = true
  },
}

/** Verifies a Rust `end` entry's `stopsReached` and `stopsNotReached` lists stay within declared stops, do not duplicate or overlap, and do not claim a stop unreached after a recorded `stop` hit. */
function assertConsistentRustEndStops(
  progress: NodeServerJournalProgress,
  entry: {
    stopsReached: readonly number[]
    stopsNotReached: readonly number[]
  },
  header: RuleHeader,
  subject: string,
): void {
  const stopCount = header.declaredStops.length
  const reached = new Set<number>()
  for (const index of entry.stopsReached) {
    if (index >= stopCount)
      throw new Error(`${subject} end names an undeclared reached stop.`)
    if (reached.has(index))
      throw new Error(`${subject} end lists a reached stop twice.`)
    reached.add(index)
  }
  const notReached = new Set<number>()
  for (const index of entry.stopsNotReached) {
    if (index >= stopCount)
      throw new Error(`${subject} end names an undeclared unreached stop.`)
    if (notReached.has(index))
      throw new Error(`${subject} end lists an unreached stop twice.`)
    if (reached.has(index))
      throw new Error(
        `${subject} end marks the same stop as both reached and not reached.`,
      )
    if ((progress.hitsByStop.get(index) ?? 0) > 0)
      throw new Error(
        `${subject} end marks a stop with recorded hits as not reached.`,
      )
    notReached.add(index)
  }
}

/** Shared target + end rules for the journals of runs under a debugger of Codebook's (`rust-test`, `rust-bin`, `swift-test`, `bash-script` and `php-test`). */
function rustEndClosedEntryRules(
  subject: string,
  runNoun: 'test' | 'binary' | 'script',
) {
  return {
    ...endClosedEvidenceRules(subject),
    target: (progress: NodeServerJournalProgress): void => {
      if (progress.hasRustTarget)
        throw new Error(`${subject} records its target twice.`)
      if (
        progress.sources.size > 0 ||
        progress.stopCount > 0 ||
        progress.hasObservedResult
      )
        throw new Error(
          `${subject} records its target after the ${runNoun} began.`,
        )
      progress.hasRustTarget = true
    },
    end: (
      progress: NodeServerJournalProgress,
      entry: {
        kind: 'exited' | 'stopped' | 'failed'
        stopsReached: readonly number[]
        stopsNotReached: readonly number[]
      },
      header: RuleHeader,
    ): void => {
      assertConsistentRustEndStops(progress, entry, header, subject)
      progress.hasEnd = true
      // Only the process's own natural exit counts as an observed result.
      if (entry.kind === 'exited') progress.hasObservedResult = true
    },
  }
}

/** The rules for the rust-test journal: the shared output, source and stop rules, one `target` before anything the test did, and an `end` that closes the journal. */
const RUST_TEST_ENTRY_RULES: {
  [Type in RustTestHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: Extract<RustTestHistoryEntry, { type: Type }>,
    header: RuleHeader,
  ) => void
} = rustEndClosedEntryRules(RUST_TEST_SUBJECT, 'test')

/** The rules for the `rust-bin` journal: shared output, source and stop rules, one `target` before anything the binary did, and one closing `end`. */
const RUST_BIN_ENTRY_RULES: {
  [Type in RustBinHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: Extract<RustBinHistoryEntry, { type: Type }>,
    header: RuleHeader,
  ) => void
} = rustEndClosedEntryRules(RUST_BIN_SUBJECT, 'binary')

/** The rules for the swift-test journal: those of a rust-test journal. */
const SWIFT_TEST_ENTRY_RULES: {
  [Type in SwiftTestHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: Extract<SwiftTestHistoryEntry, { type: Type }>,
    header: RuleHeader,
  ) => void
} = rustEndClosedEntryRules(SWIFT_TEST_SUBJECT, 'test')

/** The rules for the bash-script journal: those of a rust-test journal. */
const BASH_SCRIPT_ENTRY_RULES: {
  [Type in BashScriptHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: Extract<BashScriptHistoryEntry, { type: Type }>,
    header: RuleHeader,
  ) => void
} = rustEndClosedEntryRules(BASH_SCRIPT_SUBJECT, 'script')

/** The rules for the php-test journal: those of a rust-test journal. */
const PHP_TEST_ENTRY_RULES: {
  [Type in PhpTestHistoryEntry['type']]: (
    progress: NodeServerJournalProgress,
    entry: Extract<PhpTestHistoryEntry, { type: Type }>,
    header: RuleHeader,
  ) => void
} = rustEndClosedEntryRules(PHP_TEST_SUBJECT, 'test')

/** Checks one `stop` entry against the declared stops, the stop limit, the hit count and its `source` entry, and counts it. */
function acceptCountedStop(
  progress: NodeServerJournalProgress,
  entry: EntryOfType<'stop'>,
  header: RuleHeader,
  subject: string,
): void {
  if (entry.declaredStopIndex >= header.declaredStops.length)
    throw new Error(`${subject} stops at an undeclared stop.`)
  if (progress.stopCount >= NODE_SERVER_HISTORY_MAX_STOPS)
    throw new Error(`${subject} exceeds its stop limit.`)
  const hits = progress.hitsByStop.get(entry.declaredStopIndex) ?? 0
  if (entry.hit !== hits + 1)
    throw new Error(`${subject} stop hits are not counted.`)
  if (
    !progress.sources.has(
      nodeServerSourceKey(entry.source.path, entry.source.hash),
    )
  )
    throw new Error(`${subject} stop has no earlier source entry.`)
  progress.hitsByStop.set(entry.declaredStopIndex, entry.hit)
  progress.untoldHolds.add(entry.generation)
  progress.stopCount++
}

/** Closes the run's request for good after its terminal entry. */
function closeRequest(progress: NodeServerJournalProgress): void {
  progress.hasTerminal = true
  progress.openAttempt = undefined
  progress.openAttemptSent = false
}
