import type {
  ExtensionHistoryEntry,
  ExtensionHistoryEntryOf,
  ExtensionHistoryHeader,
} from '../chromeExtensionHistorySchemas'
import { CHROME_EXTENSION_HISTORY_HEADER_FORMATS } from '../constants'
import type { OperationNumber, StopNumber } from '../domainTypes'

import { extensionHistoryHolds } from './extensionHistoryHolds'

/** One pause as the rules track it: its declared stop, whether it is still open, and whether it has its capture and its pin. */
type ExtensionJournalPause = {
  stopIndex: StopNumber
  /** The context, target URL and worker generation the pause opened with: what a capture's citation must match. */
  context: string
  targetUrl: string
  workerGeneration: number
  isOpen: boolean
  /** The run-clock time the pause opened: a close dated by `endedAtMs` is never earlier. */
  openedMs: number
  /** The host page's document generation when the pause opened; a `content-script` surface only. */
  documentGeneration?: number
  isCaptured: boolean
  isPinned: boolean
}

/** What the extension journal's ordering rules have accepted so far; the writer, the incremental scan and the full read each hold one and call {@link acceptExtensionHistoryEntry}, so all three accept the same journals. */
export type ExtensionJournalProgress = {
  entryCount: number
  lastElapsedMs: number
  /** The run-clock time of the latest `frame`; frames keep their order. */
  lastFrameCapturedMs: number
  /** Highest `documentGeneration` seen on stream frames; never moves backward. */
  lastStreamDocumentGeneration: number
  /** Each pause by id: the declared stop it opened, whether it is still open, and whether it has its capture and its pin. */
  pauses: Map<string, ExtensionJournalPause>
  /** The number of the latest operation that began, 0 before the first; they are numbered from 1 without a gap. */
  operationCount: number
  /** Whether that operation ended without being carried out, so that the same one may begin again. */
  mayRepeatOperation: boolean
  /** The operation that began and has not ended yet. */
  openOperation?: OperationNumber
  hasResult: boolean
}

/**
 * Starts an extension journal's progress, with nothing accepted yet.
 * @returns A progress at the journal's beginning.
 * @example newExtensionJournalProgress().entryCount // => 0
 */
export function newExtensionJournalProgress(): ExtensionJournalProgress {
  return {
    entryCount: 0,
    lastElapsedMs: 0,
    lastFrameCapturedMs: 0,
    lastStreamDocumentGeneration: 0,
    pauses: new Map(),
    operationCount: 0,
    mayRepeatOperation: false,
    hasResult: false,
  }
}

/**
 * Copies a progress so a rule can be tried on the copy; the writer's `check` validates on a copy and applies the entry to its own progress only once the line is durable.
 * @param progress - The progress to copy.
 * @returns An independent progress with the same state.
 * @example const trial = cloneExtensionJournalProgress(progress)
 */
export function cloneExtensionJournalProgress(
  progress: ExtensionJournalProgress,
): ExtensionJournalProgress {
  return {
    ...progress,
    pauses: new Map(
      [...progress.pauses].map(([id, pause]) => [id, { ...pause }]),
    ),
  }
}

/**
 * Applies the extension journal's ordering rules to the next entry: consecutive sequences, time that never goes back, a pause opened once and for a declared stop, its capture and pin at most once, a close of an open pause, frames in capture order, operations numbered from 1 one after another with at most one end each (a failed one may begin again), none of them behind the result, and at most one result. A `capture` may follow a `pause-close` (the asynchronous capture can finish after the pause ended).
 * Called for each entry by the writer before it writes, by the incremental scan while another window records, and by the store's full read.
 * @param progress - What the entries before this one established; updated only when the entry is accepted.
 * @param entry - The next parsed entry.
 * @param header - The history's header, whose declared stops bound `stopIndex`.
 * @throws When the entry breaks an ordering rule; `progress` is left as it was.
 * @example acceptExtensionHistoryEntry(progress, pauseOpenEntry, header) // progress.pauses.size => 1
 */
type ExtensionRuleHeader = Pick<
  ExtensionHistoryHeader,
  'declaredStops' | 'apiServer'
> &
  Partial<Pick<ExtensionHistoryHeader, 'formatVersion' | 'surface'>>

/** Whether a header holds what a later format added; a header without a number is no stored one, and its rules are the order alone. */
function lacks(
  header: ExtensionRuleHeader,
  addition: Parameters<typeof extensionHistoryHolds>[0],
): boolean {
  const { formatVersion, apiServer } = header
  return (
    formatVersion !== undefined &&
    !extensionHistoryHolds(addition, { formatVersion, apiServer })
  )
}

/** Whether the run's page can be reloaded, so its pauses and frames name the document they belong to: a `content-script` surface, which format 3 is made for and format 4 may hold. */
function hasDocumentGenerations(header: ExtensionRuleHeader): boolean {
  return (
    header.formatVersion ===
      CHROME_EXTENSION_HISTORY_HEADER_FORMATS.contentScript ||
    header.surface?.kind === 'content-script'
  )
}

/** Validates that `documentGeneration` stands where the header's surface has one and nowhere else. */
function checkDocumentGeneration(
  header: ExtensionRuleHeader,
  documentGeneration: number | undefined,
  isRequired: boolean,
): void {
  if (header.formatVersion === undefined) return
  const isRecorded = hasDocumentGenerations(header)
  if (!isRecorded && documentGeneration !== undefined)
    throw new Error(
      'Chrome extension history records documentGeneration without a content-script surface.',
    )
  if (isRecorded && isRequired && documentGeneration === undefined)
    throw new Error(
      'Chrome extension history of a content-script surface requires documentGeneration.',
    )
}

/** Refuses in formats 1 to 4 what format 5 added, whose readers would refuse the whole history. */
function checkOperationFields(
  header: ExtensionRuleHeader,
  entry: ExtensionHistoryEntry,
): void {
  if (
    lacks(header, 'operations') &&
    ('requests' in entry || 'stopsMissed' in entry)
  )
    throw new Error(
      'Chrome extension history names requests or missed stops in a format that has none.',
    )
}

/** Whether an entry says something of the extension's own server. */
function tellsOfServer(entry: ExtensionHistoryEntry): boolean {
  if (entry.type === 'pause-close')
    return entry.servesRequest !== undefined || entry.reason === 'server-ended'
  return (
    entry.type === 'result' &&
    (entry.serverEnded !== undefined ||
      entry.stopsMissed?.some(({ reason }) => reason === 'server-ended') ===
        true)
  )
}

/** Refuses what is said of the extension's own server in formats 1 to 5, and in a later history whose header names no server. */
function checkServerFields(
  header: ExtensionRuleHeader,
  entry: ExtensionHistoryEntry,
): void {
  if (lacks(header, 'server') && tellsOfServer(entry))
    throw new Error(
      "Chrome extension history tells of the extension's own server in a history that has none.",
    )
}

/** Refuses in formats 1 to 6 what format 7 added: the operations, and what the controls made of them. */
function checkOperationEntries(
  header: ExtensionRuleHeader,
  entry: ExtensionHistoryEntry,
): void {
  if (
    lacks(header, 'operationEntries') &&
    (entry.type === 'operation' ||
      entry.type === 'operation-end' ||
      'valueNotes' in entry)
  )
    throw new Error(
      'Chrome extension history names an operation in a format that has none.',
    )
}

export function acceptExtensionHistoryEntry(
  progress: ExtensionJournalProgress,
  entry: ExtensionHistoryEntry,
  header: ExtensionRuleHeader,
): void {
  if (entry.sequence !== progress.entryCount + 1)
    throw new Error('Chrome extension history sequence is not consecutive.')
  if (entry.elapsedMs < progress.lastElapsedMs)
    throw new Error('Chrome extension history time moved backward.')
  checkOperationFields(header, entry)
  checkServerFields(header, entry)
  checkOperationEntries(header, entry)
  applyEntryRule(progress, entry, header)
  progress.lastElapsedMs = entry.elapsedMs
  progress.entryCount++
}

/** Finds the pause an entry names or refuses the entry. */
function pauseOf(
  progress: ExtensionJournalProgress,
  pauseId: string,
): ExtensionJournalPause {
  const pause = progress.pauses.get(pauseId)
  if (!pause)
    throw new Error('Chrome extension history names a pause it never opened.')
  return pause
}

/** Applies the `pause-open` rule: opened once, for a declared stop whose context matches. */
function applyPauseOpenRule(
  progress: ExtensionJournalProgress,
  entry: Extract<ExtensionHistoryEntry, { type: 'pause-open' }>,
  header: ExtensionRuleHeader,
): void {
  checkDocumentGeneration(header, entry.documentGeneration, true)
  if (progress.pauses.has(entry.pauseId))
    throw new Error('Chrome extension history opens a pause twice.')
  const declared = header.declaredStops.find(
    (stop) => stop.index === entry.stopIndex,
  )
  if (!declared)
    throw new Error('Chrome extension history opens an undeclared stop.')
  if (declared.context !== entry.context)
    throw new Error(
      'Chrome extension history opens a stop in another context than declared.',
    )
  progress.pauses.set(entry.pauseId, {
    stopIndex: entry.stopIndex,
    context: entry.context,
    targetUrl: entry.targetUrl,
    workerGeneration: entry.workerGeneration,
    isOpen: true,
    openedMs: entry.elapsedMs,
    ...(entry.documentGeneration === undefined
      ? {}
      : { documentGeneration: entry.documentGeneration }),
    isCaptured: false,
    isPinned: false,
  })
}

/** Applies the `pause-close` rule: closes an open pause once, dated within its open time and entry time. */
function applyPauseCloseRule(
  progress: ExtensionJournalProgress,
  entry: Extract<ExtensionHistoryEntry, { type: 'pause-close' }>,
): void {
  const pause = pauseOf(progress, entry.pauseId)
  if (!pause.isOpen)
    throw new Error('Chrome extension history closes a pause twice.')
  if (
    entry.endedAtMs !== undefined &&
    (entry.endedAtMs > entry.elapsedMs || entry.endedAtMs < pause.openedMs)
  )
    throw new Error(
      'Chrome extension history dates a pause end outside its open time and its entry.',
    )
  pause.isOpen = false
}

/** The kinds of operation that one kind of surface alone takes, or that one kind of surface never takes. */
function takesOperation(
  surface: ExtensionHistoryHeader['surface']['kind'],
  kind: ExtensionHistoryEntryOf<'operation'>['kind'],
): boolean {
  // Only the page that Codebook serves is loaded again, and the extension's button would close the popup that it opened.
  if (kind === 'reload') return surface === 'content-script'
  return kind !== 'toolbar' || surface !== 'popup'
}

/** Applies the `operation` rule: the next number (or the same one again, where a run was still ready after it failed), on a surface that takes its kind, while no operation is under way and before the result. */
function applyOperationRule(
  progress: ExtensionJournalProgress,
  entry: ExtensionHistoryEntryOf<'operation'>,
  header: ExtensionRuleHeader,
): void {
  checkDocumentGeneration(header, entry.documentGeneration, true)
  if (progress.hasResult)
    throw new Error(
      'Chrome extension history begins an operation after its result.',
    )
  if (progress.openOperation !== undefined)
    throw new Error(
      'Chrome extension history begins an operation inside another.',
    )
  const isRepeated =
    progress.mayRepeatOperation && entry.index === progress.operationCount
  if (!isRepeated && entry.index !== progress.operationCount + 1)
    throw new Error('Chrome extension history operations are not consecutive.')
  if (header.surface && !takesOperation(header.surface.kind, entry.kind))
    throw new Error(
      'Chrome extension history names an operation that its surface does not take.',
    )
  progress.operationCount = entry.index
  progress.openOperation = entry.index
  progress.mayRepeatOperation = false
}

/** Applies the `operation-end` rule: it ends the operation that is under way, once and before the result. */
function applyOperationEndRule(
  progress: ExtensionJournalProgress,
  entry: ExtensionHistoryEntryOf<'operation-end'>,
): void {
  if (progress.hasResult)
    throw new Error(
      'Chrome extension history ends an operation after its result.',
    )
  if (entry.index !== progress.openOperation)
    throw new Error(
      'Chrome extension history ends an operation that is not under way.',
    )
  progress.openOperation = undefined
  progress.mayRepeatOperation = entry.outcome === 'failed'
}

/** The rule of each entry type: checks it against the progress and records what it establishes. */
function applyEntryRule(
  progress: ExtensionJournalProgress,
  entry: ExtensionHistoryEntry,
  header: ExtensionRuleHeader,
): void {
  switch (entry.type) {
    case 'pause-open':
      applyPauseOpenRule(progress, entry, header)
      return
    case 'capture': {
      const pause = pauseOf(progress, entry.pauseId)
      if (pause.isCaptured)
        throw new Error('Chrome extension history captures a pause twice.')
      pause.isCaptured = true
      return
    }
    case 'pause-close':
      applyPauseCloseRule(progress, entry)
      return
    case 'frame':
      applyFrameRule(progress, entry, header)
      return
    case 'operation':
      applyOperationRule(progress, entry, header)
      return
    case 'operation-end':
      applyOperationEndRule(progress, entry)
      return
    case 'result':
      checkDocumentGeneration(header, entry.documentGeneration, false)
      if (progress.hasResult)
        throw new Error('Chrome extension history has two results.')
      progress.hasResult = true
  }
}

/** Validates pin-frame rules (names an opened pause once, matching its `documentGeneration` when it has one). */
function applyPinFrameRule(
  progress: ExtensionJournalProgress,
  entry: Extract<ExtensionHistoryEntry, { type: 'frame' }>,
  header: ExtensionRuleHeader,
): void {
  if (entry.pauseId === undefined)
    throw new Error('Chrome extension history pin names no pause.')
  const pause = pauseOf(progress, entry.pauseId)
  // A second pin for one pause is a duplicate the writer drops before it reaches the journal.
  if (pause.isPinned)
    throw new Error('Chrome extension history pins a pause twice.')
  if (
    hasDocumentGenerations(header) &&
    pause.documentGeneration !== undefined &&
    entry.documentGeneration !== pause.documentGeneration
  )
    throw new Error(
      'Chrome extension history pin documentGeneration does not match its pause.',
    )
  pause.isPinned = true
}

/** The frame rule: a pin names a pause and is that pause's only pin, and frames keep their capture order on the run clock. */
function applyFrameRule(
  progress: ExtensionJournalProgress,
  entry: Extract<ExtensionHistoryEntry, { type: 'frame' }>,
  header: ExtensionRuleHeader,
): void {
  checkDocumentGeneration(header, entry.documentGeneration, true)
  if (entry.capturedAtMs > entry.elapsedMs)
    throw new Error('Chrome extension history frame is dated after its entry.')
  if (entry.capturedAtMs < progress.lastFrameCapturedMs)
    throw new Error('Chrome extension history frames moved backward.')
  if (entry.kind === 'pin') {
    applyPinFrameRule(progress, entry, header)
  } else {
    if (entry.pauseId !== undefined)
      throw new Error('Chrome extension history stream frame names a pause.')
    if (entry.documentGeneration !== undefined) {
      if (entry.documentGeneration < progress.lastStreamDocumentGeneration)
        throw new Error(
          'Chrome extension history stream documentGeneration moved backward.',
        )
      progress.lastStreamDocumentGeneration = entry.documentGeneration
    }
  }
  progress.lastFrameCapturedMs = entry.capturedAtMs
}
