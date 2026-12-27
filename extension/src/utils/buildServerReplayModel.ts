import type {
  BashScriptEndEntry,
  BashScriptHistoryEntry,
  BashScriptHistoryHeader,
} from '../bashScriptHistorySchemas'
import type { StopNumber, StudyId } from '../domainTypes'
import type { HistorySummaryStatus } from '../historyStorageDescriptor'
import type {
  NodeScriptEndEntry,
  NodeScriptHistoryEntry,
  NodeScriptHistoryHeader,
} from '../nodeScriptHistorySchemas'
import type {
  NodeServerHistoryEntry,
  NodeServerHistoryHeader,
  NodeServerStopEntry,
  NodeServerStopHold,
} from '../nodeServerHistorySchemas'
import type { NodeServerHistorySummary } from '../nodeServerHistoryTypes'
import type {
  PhpTestEndEntry,
  PhpTestHistoryEntry,
  PhpTestHistoryHeader,
  PhpTestStopEntry,
} from '../phpTestHistorySchemas'
import type {
  RustBinEndEntry,
  RustBinHistoryEntry,
  RustBinHistoryHeader,
} from '../rustBinHistorySchemas'
import type {
  RustTestEndEntry,
  RustTestHistoryEntry,
  RustTestHistoryHeader,
} from '../rustTestHistorySchemas'
import type {
  SwiftTestEndEntry,
  SwiftTestHistoryEntry,
  SwiftTestHistoryHeader,
} from '../swiftTestHistorySchemas'

import { describeLibraryCorrespondence } from './describeLibraryCorrespondence'
import { describeEarlyEnd } from './evaluateNodeServerCapture'
import { findServerReplayTerminal } from './findServerReplayTerminal'
import { maskSavedOutputEntries } from './maskSavedOutputEntries'
import { maskSavedServerHeader } from './maskSavedServerHeader'
import type { ReplayStepDirection } from './nodeHistoryStepTarget'
import {
  attemptStateAt,
  readRequestAttempts,
  type RecordedAttempt,
} from './readRequestAttempts'
import {
  rehydrateMaskedEntries,
  rehydrateNodeServerEntries,
} from './rehydrateServerStopSnapshot'
import { isAttemptOut } from './requestAttemptState'

/** The entries of a server journal a learner moves through: the sign-in, the request attempt and its withdrawal, output, a stop hit, the response and the request failure. `source` is storage only and a server's `end` ends the timeline, so neither is an event. A script or Rust test journal has no request or response: its `end` entry is the moment that takes their place, so it is an event there. */
export type ServerReplayEvent =
  | Exclude<
      NodeServerHistoryEntry,
      {
        type:
          | 'source'
          | 'end'
          | 'request-sent'
          | 'response-started'
          | 'stop-held'
          | 'output-truncated'
      }
    >
  | NodeScriptEndEntry
  | RustTestEndEntry
  | RustBinEndEntry
  | SwiftTestEndEntry
  | BashScriptEndEntry
  | PhpTestEndEntry
  | PhpTestStopEntry

/** A script journal as the store reads it, which {@link buildServerReplayModel} dresses in the same replay model as a server journal. */
type ScriptHistoryShape = {
  header: NodeScriptHistoryHeader
  entries: readonly NodeScriptHistoryEntry[]
}

/** A server journal as the store reads it. */
type ServerHistoryShape = {
  header: NodeServerHistoryHeader
  entries: readonly NodeServerHistoryEntry[]
}

/** A Rust test journal as the store reads it, which {@link buildServerReplayModel} dresses in the same replay model as a script journal. */
type RustTestHistoryShape = {
  header: RustTestHistoryHeader
  entries: readonly RustTestHistoryEntry[]
}

/** A Rust binary journal as the store reads it, dressed in the same replay model as a script/Rust test journal. */
type RustBinHistoryShape = {
  header: RustBinHistoryHeader
  entries: readonly RustBinHistoryEntry[]
}

/** A Swift test journal as the store reads it, dressed in the same replay model as a script/Rust test journal. */
type SwiftTestHistoryShape = {
  header: SwiftTestHistoryHeader
  entries: readonly SwiftTestHistoryEntry[]
}

/** A Bash script journal as the store reads it, dressed in the same replay model as a script/Rust test journal. */
type BashScriptHistoryShape = {
  header: BashScriptHistoryHeader
  entries: readonly BashScriptHistoryEntry[]
}

/** A PHP test journal as the store reads it, dressed in the same replay model as a script/Rust test journal. */
type PhpTestHistoryShape = {
  header: PhpTestHistoryHeader
  entries: readonly PhpTestHistoryEntry[]
}

/** The journal a replay model is built from: a server's, a script's, a Rust test's or a Rust binary's, told apart by its header's profile. */
type RunHistoryShape =
  | ServerHistoryShape
  | ScriptHistoryShape
  | RustTestHistoryShape
  | RustBinHistoryShape
  | SwiftTestHistoryShape
  | BashScriptHistoryShape
  | PhpTestHistoryShape

/** One entry of any journal a replay model is built from. */
type RunHistoryEntry =
  | NodeServerHistoryEntry
  | NodeScriptHistoryEntry
  | RustTestHistoryEntry
  | RustBinHistoryEntry
  | SwiftTestHistoryEntry
  | BashScriptHistoryEntry
  | PhpTestHistoryEntry

/** What the store's read adds to either journal: its status and its seal. */
type ReadHistoryExtras = {
  status: HistorySummaryStatus
  seal?: unknown
}

/** Says whether a run history is a server's, the one profile whose story ends at a response and whose `end` only ends the timeline. */
function isServerHistory(
  history: RunHistoryShape,
): history is ServerHistoryShape {
  return history.header.profile === 'node-server'
}

/** Says whether a run history is a script's, the one profile that may declare a library. */
function isScriptHistory(
  history: RunHistoryShape,
): history is ScriptHistoryShape {
  return history.header.profile === 'node-script'
}

/** Says whether a run history is a Rust test's. */
function isRustTestHistory(
  history: RunHistoryShape,
): history is RustTestHistoryShape {
  return history.header.profile === 'rust-test'
}

/** Says whether a run history is a Rust binary's. */
function isRustBinHistory(
  history: RunHistoryShape,
): history is RustBinHistoryShape {
  return history.header.profile === 'rust-bin'
}

/** Says whether a run history is a Swift test's. */
function isSwiftTestHistory(
  history: RunHistoryShape,
): history is SwiftTestHistoryShape {
  return history.header.profile === 'swift-test'
}

/** Says whether a run history is a Bash script's. */
function isBashScriptHistory(
  history: RunHistoryShape,
): history is BashScriptHistoryShape {
  return history.header.profile === 'bash-script'
}

/** Says whether a run history is a PHP test's. */
function isPhpTestHistory(
  history: RunHistoryShape,
): history is PhpTestHistoryShape {
  return history.header.profile === 'php-test'
}

/**
 * Reads a journal's entries as the replay shows them: a server journal's output masked, its request paths masked and its stops rehydrated; a script, Rust test or Rust binary journal's output masked and its stops rehydrated by the same two steps, as only the server's request paths need the third.
 * @param history - The verified history.
 * @returns The entries with masked output and rehydrated stop snapshots.
 * @example replayEntriesOf(history).find((entry) => entry.type === 'stop')?.debuggerSnapshot.frames[0]?.source?.text // => the stop's executed source
 */
function replayEntriesOf(history: RunHistoryShape): readonly RunHistoryEntry[] {
  if (isServerHistory(history))
    return rehydrateNodeServerEntries(history.entries)
  if (isRustTestHistory(history))
    return rehydrateMaskedEntries(maskSavedOutputEntries(history.entries))
  if (isRustBinHistory(history))
    return rehydrateMaskedEntries(maskSavedOutputEntries(history.entries))
  if (isSwiftTestHistory(history))
    return rehydrateMaskedEntries(maskSavedOutputEntries(history.entries))
  if (isBashScriptHistory(history))
    return rehydrateMaskedEntries(maskSavedOutputEntries(history.entries))
  if (isPhpTestHistory(history))
    return rehydrateMaskedEntries(maskSavedOutputEntries(history.entries))
  return rehydrateMaskedEntries(maskSavedOutputEntries(history.entries))
}

/** The three verdicts a replay states beside its events: sealed, capture complete, learning complete. */
type ServerReplayVerdicts = {
  saved: boolean
  captureComplete: boolean
  learningCoverage: NodeServerHistorySummary['learningCoverage']
}

/**
 * A server history read once into what a replay asks of it: the learner events in journal order, a lookup by sequence, the stops by number and hit with their rehydrated snapshots, when the recording ended and the three verdicts.
 * Built by {@link buildServerReplayModel}; the workspace's select, supersede and commit order moves over it unchanged. It holds data only: it imports no launcher and no HTTP sender, so a replay can never start the server or resend the request.
 */
export type ServerReplayModel = {
  studyId: StudyId
  header:
    | NodeServerHistoryHeader
    | NodeScriptHistoryHeader
    | RustTestHistoryHeader
    | RustBinHistoryHeader
    | SwiftTestHistoryHeader
    | BashScriptHistoryHeader
    | PhpTestHistoryHeader
  status: HistorySummaryStatus
  events: readonly ServerReplayEvent[]
  /** The position of each event in {@link events}, by journal sequence. */
  indexBySequence: ReadonlyMap<number, number>
  /** What became of each attempt to send a request, and from which moment on; empty for a replay of another profile. */
  attempts: readonly RecordedAttempt[]
  /** The recorded response or request failure, when the journal holds one. */
  terminal?: Extract<
    ServerReplayEvent,
    { type: 'response' | 'request-failed' | 'sign-in' | 'end' }
  >
  /** The time the recording ended: the `end` entry's, else the last event's; the timeline ends here. */
  endedAtMs: number
  /** Whether the journal ended with neither a response nor a request failure; in a history of several requests, whether one that was sent has neither. */
  endedBeforeAnswer: boolean
  /** Why a server run ended by itself, in words (`the server exited (exit code 1)`); absent for one that was stopped, and for every other profile. */
  earlyEnd?: string
  /** The declared stops hit more than once, by declared index. */
  repeatedStops: ReadonlySet<number>
  /** How long the server stood at each stop, by the stop's generation; empty for a history that tells none. */
  holds: ReadonlyMap<number, NodeServerStopHold>
  verdicts: ServerReplayVerdicts
  /** The line a Script replay shows under its title for a run that declared a library; absent for every other history. */
  libraryLine?: string
}

/**
 * Reads a verified server history once into a {@link ServerReplayModel}: every stop's snapshot is rehydrated from its `source` entry, the learner events keep their journal order (entries sharing one time stay in order), a late `end` after the terminal entry only moves the timeline's end, and the three verdicts come from the seal and the learning coverage the summary already counted.
 * Called once per opened history by the Study workspace.
 * @param history - The verified history as the store reads it.
 * @param verdicts - The verdicts of the history's summary.
 * @returns The model.
 * @example const model = buildServerReplayModel(await store.read(studyId), { saved: true, captureComplete: true, learningCoverage: 'complete' })
 */
export function buildServerReplayModel(
  history: ServerHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: NodeServerHistoryHeader }
export function buildServerReplayModel(
  history: ScriptHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: NodeScriptHistoryHeader }
export function buildServerReplayModel(
  history: RustTestHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: RustTestHistoryHeader }
export function buildServerReplayModel(
  history: RustBinHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: RustBinHistoryHeader }
export function buildServerReplayModel(
  history: SwiftTestHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: SwiftTestHistoryHeader }
export function buildServerReplayModel(
  history: BashScriptHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: BashScriptHistoryHeader }
export function buildServerReplayModel(
  history: PhpTestHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel & { header: PhpTestHistoryHeader }
export function buildServerReplayModel(
  history: RunHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel
export function buildServerReplayModel(
  history: RunHistoryShape & ReadHistoryExtras,
  verdicts: ServerReplayVerdicts,
): ServerReplayModel {
  const isServer = isServerHistory(history)
  const entries = replayEntriesOf(history)
  // A script's and a Rust test's `end` is the moment that closes the replay; a server's only ends its timeline.
  const events = entries.filter((entry) => isReplayEvent(entry, !isServer))
  // A failed sign-in is the request's terminal entry; a signed-in one is only the first step before the request.
  const terminal = findServerReplayTerminal(events)
  const attempts = isServer ? readRequestAttempts(entries) : []
  const end = entries.find((entry) => entry.type === 'end')
  return {
    studyId: history.header.studyId,
    // The header's declared request path is masked again: a history saved before `code` was masked kept the callback code in it, and the Application title reads it. A script or Rust test header declares no request.
    header: isServerHistory(history)
      ? maskSavedServerHeader(history.header)
      : history.header,
    status: history.status,
    events,
    indexBySequence: new Map(
      events.map((event, position) => [event.sequence, position]),
    ),
    attempts,
    ...(terminal ? { terminal } : {}),
    // The timeline ends at `end`; a journal with no `end` ends at its last event.
    endedAtMs: Math.max(end?.elapsedMs ?? 0, events.at(-1)?.elapsedMs ?? 0),
    endedBeforeAnswer: isServerHistory(history)
      ? lacksAnAnswer(history, attempts, terminal !== undefined)
      : terminal === undefined,
    ...(isServerHistory(history) ? earlyEndOf(history) : {}),
    repeatedStops: repeatedStopIndexes(events),
    holds: new Map(
      entries.flatMap((entry) =>
        entry.type === 'stop-held' ? [[entry.generation, entry] as const] : [],
      ),
    ),
    verdicts,
    ...(isScriptHistory(history) ? libraryLineOf(history) : {}),
  }
}

/**
 * Says whether a server history ended before every request it sent was answered or failed.
 * Called by {@link buildServerReplayModel}.
 * @param history - The history.
 * @param attempts - What became of its requests.
 * @param hasTerminal - Whether any request (or a failed sign-in) has its terminal entry.
 * @returns For one request, whether it has none; for several, whether one of them has none.
 */
function lacksAnAnswer(
  history: ServerHistoryShape,
  attempts: readonly RecordedAttempt[],
  hasTerminal: boolean,
): boolean {
  if (history.header.configuration.additionalRequests === undefined)
    return !hasTerminal
  return (
    !hasTerminal ||
    attempts.some(
      (attempt) =>
        isAttemptOut(attemptStateAt(attempt)) &&
        attempt.outcomeAt === undefined,
    )
  )
}

/** The model's `earlyEnd` field for a server history, empty for a run that was stopped. */
function earlyEndOf(history: ServerHistoryShape): { earlyEnd?: string } {
  const earlyEnd = describeEarlyEnd(history.entries)?.words
  return earlyEnd === undefined ? {} : { earlyEnd }
}

/** The model's `libraryLine` field for a script history, empty when the history declares no library or recorded no preparation. */
function libraryLineOf(history: ScriptHistoryShape): { libraryLine?: string } {
  const libraryLine = describeLibraryCorrespondence(
    history.header,
    history.entries,
  )
  return libraryLine === undefined ? {} : { libraryLine }
}

/** Finds the declared stops that were hit more than once. */
function repeatedStopIndexes(
  events: readonly ServerReplayEvent[],
): ReadonlySet<number> {
  const hits = new Map<number, number>()
  for (const event of events)
    if (event.type === 'stop')
      hits.set(
        event.declaredStopIndex,
        (hits.get(event.declaredStopIndex) ?? 0) + 1,
      )
  return new Set(
    [...hits].filter(([, count]) => count > 1).map(([index]) => index),
  )
}

/** The journal entries no learner steps to: a stored source text, how long a stop held (the stop itself says it), a send mark, the arrival of an answer's headers (the Application pane shows it from there on), the output-budget mark, what a script's library build made and loaded, and what Cargo resolved for a Rust test. */
const STORAGE_ONLY_ENTRY_TYPES: ReadonlySet<RunHistoryEntry['type']> = new Set([
  'source',
  'request-sent',
  'response-started',
  'stop-held',
  'output-truncated',
  'library.prepared',
  'library.observed',
  'target',
])

/** Says whether a journal entry is a learner event: the `end` of a replay it closes is one, a server's is not, and a storage-only entry never is. */
function isReplayEvent(
  entry: RunHistoryEntry,
  closedByEnd: boolean,
): entry is ServerReplayEvent {
  if (entry.type === 'end') return closedByEnd
  return !STORAGE_ONLY_ENTRY_TYPES.has(entry.type)
}

/**
 * Finds the event a saved playhead restores: the event itself, or for a sequence that names a storage-only entry (`source`, a send mark, `end`) the nearest earlier learner event; a playhead before every event, or none, restores the replay's opening moment.
 * @param model - The replay model.
 * @param sequence - The saved reader position's journal sequence.
 * @returns The event to restore, or the opening moment when no earlier event exists; `undefined` for a history with no events.
 * @example restoreServerPlayhead(model, 3)?.sequence // => 2 when sequence 3 is a source entry after the request at 2
 */
export function restoreServerPlayhead(
  model: ServerReplayModel,
  sequence: number,
): ServerReplayEvent | undefined {
  const exact = model.indexBySequence.get(sequence)
  if (exact !== undefined) return model.events[exact]
  const earlier = model.events.findLast((event) => event.sequence < sequence)
  return earlier ?? openingServerEvent(model)
}

/**
 * Finds the moment a replay opens at when nothing was saved: its first recorded stop, else its request, else its first event.
 * @param model - The replay model.
 * @returns The opening event, or `undefined` for a history with no events.
 * @example openingServerEvent(model)?.type // => 'stop'
 */
export function openingServerEvent(
  model: ServerReplayModel,
): ServerReplayEvent | undefined {
  return (
    model.events.find((event) => event.type === 'stop') ??
    model.events.find((event) => event.type === 'request') ??
    model.events[0]
  )
}

/**
 * Finds the previous or next recorded stop hit from a moment, in journal order, so Previous and Next stop visit every hit of a stop that was hit again.
 * @param model - The replay model.
 * @param sequence - The moment the learner is at.
 * @param direction - `next` for a later hit, `previous` for an earlier one.
 * @returns The stop event, or `undefined` when there is none in that direction.
 * @example neighbourServerStop(model, 1, 'next')?.hit // => 1
 */
export function neighbourServerStop(
  model: ServerReplayModel,
  sequence: number,
  direction: ReplayStepDirection,
): NodeServerStopEntry | undefined {
  const stops = model.events.filter(
    (event): event is NodeServerStopEntry => event.type === 'stop',
  )
  return direction === 'next'
    ? stops.find((stop) => stop.sequence > sequence)
    : stops.findLast((stop) => stop.sequence < sequence)
}

/**
 * Finds one recorded hit of a declared stop by its number and hit, the lookup a `Stop <n> · hit <k>` link and a saved reading position use.
 * @param model - The replay model.
 * @param stopNumber - The declared stop's number, counted from 1.
 * @param hit - The hit's number, counted from 1.
 * @returns The stop event, or `undefined` for a hit the journal does not hold.
 * @example findServerStop(model, 2, 3)?.sequence // => 14
 */
export function findServerStop(
  model: ServerReplayModel,
  stopNumber: StopNumber,
  hit: number,
): NodeServerStopEntry | undefined {
  return model.events.find(
    (event): event is NodeServerStopEntry =>
      event.type === 'stop' &&
      event.declaredStopIndex === stopNumber - 1 &&
      event.hit === hit,
  )
}
