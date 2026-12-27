import {
  NODE_TEST_HISTORY_LIMIT_BYTES,
  NODE_TEST_HISTORY_MAX_ENTRIES,
  NODE_TEST_HISTORY_SEAL_LIMIT_BYTES,
  NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION,
  NODE_TEST_HISTORY_VERSION,
} from './constants'
import type { StopIndex, StudyId } from './domainTypes'
import type {
  HistorySealStatus,
  HistoryWriterRules,
} from './historyStorageDescriptor'
import { HistoryJournalWriter } from './nodeHistoryJournalWriter'
import {
  nodeTestHistoryEntrySchema,
  nodeTestHistorySealSchema,
  type NodeTestHistoryEntry,
  type NodeTestHistoryHeader,
  type NodeTestHistorySeal,
} from './nodeTestHistorySchemas'
import type { NodeTestHistoryTypes } from './nodeTestHistoryTypes'
import { NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION } from './nodeTestNativeConstants'
import type {
  NodeTestSourceStop,
  NodeTestStopNotReached,
} from './ownedNodeTestRun'
import { sha256 } from './runtimeSupport/utils/sha256'
import { cutHistoryReason } from './utils/cutHistoryReason'
import { declaredStopsPassedAt } from './utils/declaredStopsPassedAt'
import { isReportAttributedNodeTestAdapter } from './utils/isReportAttributedNodeTestAdapter'
import type { NodeTestOutputEvent } from './utils/launchNodeTest'
import type { NodeLearningNeeds } from './utils/listMissingNodeExplanations'
import {
  nodeTestResultKind,
  type NodeTestResultFacts,
} from './utils/nodeTestResultKind'

/**
 * Gives the lowest history header version whose readers know an entry, or `undefined` for one every version knows.
 * Called by {@link NodeTestWriterRules.headerFor} before an entry is written.
 * @param entry - The entry about to be written.
 * @returns 7 for one that names a stop the run went on without, 6 for a stop with an attribution or a timeout of its own, else `undefined`.
 * @example headerVersionNeededBy({ type: 'stop', attribution: 'timing', ... }) // => 6
 */
function headerVersionNeededBy(
  entry: NodeTestHistoryEntry,
):
  | typeof NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION
  | typeof NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION
  | undefined {
  if (
    (entry.type === 'stop' || entry.type === 'result') &&
    entry.stopsNotReached !== undefined
  )
    return NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION
  return entry.type === 'stop' &&
    (entry.attribution !== undefined || entry.ownTimeout !== undefined)
    ? NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION
    : undefined
}

/** The node-test profile's writer rules: declared stops in order, then one result, time never going back; holds the state of one writer. */
class NodeTestWriterRules implements HistoryWriterRules<NodeTestHistoryTypes> {
  readonly journalLimitBytes = NODE_TEST_HISTORY_LIMIT_BYTES
  readonly maxEntries = NODE_TEST_HISTORY_MAX_ENTRIES
  readonly sealLimitBytes = NODE_TEST_HISTORY_SEAL_LIMIT_BYTES
  private lastElapsedMs = 0
  private stopCount = 0
  /** How many declared stops the entries passed: the captured ones and those named as not reached ({@link declaredStopsPassedAt}). */
  private passedStops = 0
  private resultWritten = false
  private resultPassed = false
  /** The journal sequence of each stop entry confirmed, in stop order, and of the result entry. */
  readonly stopSequences: number[] = []
  resultSequence?: number
  /** The report's sentence once {@link NodeTestHistoryWriter.markStopsUnattributed} named one: Codebook could not attribute the run's stops to the cited test (its test report could not confirm that exactly the cited test ran, or the run withdrew the attribution for good at a pause), so the seal attributes the stops to no test. */
  unattributedStopsReason?: string

  constructor(private readonly header: NodeTestHistoryHeader) {}

  /** The number of stops the declaration asks for: its first plus the additional ones. */
  private get declaredStopCount(): number {
    return 1 + (this.header.configuration.additionalStops?.length ?? 0)
  }

  parseEntry(value: unknown): NodeTestHistoryEntry {
    return nodeTestHistoryEntrySchema.parse(value)
  }

  /**
   * Raises the header before the first entry older builds do not know: to {@link NODE_TEST_HISTORY_STOPS_NOT_REACHED_HEADER_VERSION} for one that names a stop the run went on without, else to {@link NODE_TEST_HISTORY_ADDED_FACTS_HEADER_VERSION} for a stop with an added field.
   * An older Codebook then skips the history instead of failing on it, and a history without such an entry keeps its header. A header is only ever raised.
   */
  headerFor(
    entry: NodeTestHistoryEntry,
    header: NodeTestHistoryHeader,
  ): NodeTestHistoryHeader | undefined {
    const needed = headerVersionNeededBy(entry)
    return needed !== undefined && header.version < needed
      ? { ...header, version: needed }
      : undefined
  }

  check(entry: NodeTestHistoryEntry): void {
    if (entry.elapsedMs < this.lastElapsedMs)
      throw new Error('Node history time moved backward.')
    const passedStops = declaredStopsPassedAt(entry, this.passedStops)
    if (this.resultWritten || passedStops === undefined)
      throw new Error(
        'Node history source stops or terminal result are missing or reordered.',
      )
    if (entry.type === 'result' && passedStops !== this.declaredStopCount)
      throw new Error('Node history result arrived before every declared stop.')
  }

  commit(entry: NodeTestHistoryEntry): void {
    this.lastElapsedMs = entry.elapsedMs
    this.passedStops =
      declaredStopsPassedAt(entry, this.passedStops) ?? this.passedStops
    if (entry.type === 'stop') {
      this.stopCount++
      this.stopSequences.push(entry.sequence)
    }
    if (entry.type === 'result') {
      this.resultWritten = true
      // A report's failed verdict beside exit code 0 is no pass either.
      this.resultPassed = nodeTestResultKind(entry) === 'passed'
      this.resultSequence = entry.sequence
    }
  }

  holdsNothingToReplay(entryCount: number): boolean {
    return entryCount === 0
  }

  assertSealable(status: HistorySealStatus, failed: boolean): void {
    // Stops that no test owns are no complete evidence of the cited test, whatever its result.
    if (
      status === 'complete' &&
      (failed ||
        !this.resultPassed ||
        this.stopCount !== this.declaredStopCount ||
        this.unattributedStopsReason !== undefined)
    )
      throw new Error(
        'Node history cannot be marked complete without every ordered stop and an observed passing result.',
      )
  }

  buildSeal(input: {
    studyId: StudyId
    status: HistorySealStatus
    reason?: string
    journal: Buffer
    entryCount: number
    endedAt: string
  }): NodeTestHistorySeal {
    return nodeTestHistorySealSchema.parse({
      version: NODE_TEST_HISTORY_VERSION,
      studyId: input.studyId,
      entryCount: input.entryCount,
      journalBytes: input.journal.byteLength,
      journalHash: sha256(input.journal),
      status: input.status,
      endedAt: input.endedAt,
      reason: input.reason,
      // A history without a stop has nothing to attribute, so only one with a stop carries the mark.
      unattributedStops:
        this.unattributedStopsReason !== undefined && this.stopCount > 0
          ? { reason: this.unattributedStopsReason }
          : undefined,
    })
  }
}

/**
 * Gives the entry field that names the declared stops the run went on without since the captured stop before it; absent when there is none, so the entry stays one an older reader knows.
 * Called by {@link NodeTestHistoryWriter.appendStop} and {@link NodeTestHistoryWriter.appendResult}.
 * @param observed - What the run observed next: a captured stop, or its result.
 * @returns `{ stopsNotReached }` with each stop's index and its reason, cut to a reason's bound; an empty object without one.
 * @example stopsNotReachedOf({ stopsNotReached: [{ declaredIndex: 1, stop: 'src/slug.ts:9', reason: 'The debugger could not place …' }] }) // => { stopsNotReached: [{ declaredIndex: 1, reason: 'The debugger could not place …' }] }
 */
function stopsNotReachedOf(observed: {
  stopsNotReached?: readonly NodeTestStopNotReached[]
}): { stopsNotReached?: { declaredIndex: StopIndex; reason: string }[] } {
  if (!observed.stopsNotReached?.length) return {}
  return {
    stopsNotReached: observed.stopsNotReached.map(
      ({ declaredIndex, reason }) => ({
        declaredIndex,
        reason: cutHistoryReason(reason),
      }),
    ),
  }
}

type NodeTestHistoryEntryInput = NodeTestHistoryEntry extends infer Entry
  ? Entry extends NodeTestHistoryEntry
    ? Omit<Entry, 'sequence'>
    : never
  : never

/** Serializes fsynced journal appends so output and debugger stops keep one verified timeline. The first failed entry ends that timeline; the verified prefix can still be sealed as partial. @example await writer.appendOutput(output) */
export class NodeTestHistoryWriter extends HistoryJournalWriter<NodeTestHistoryTypes> {
  private readonly testRules: NodeTestWriterRules

  constructor(
    directory: string,
    header: NodeTestHistoryHeader,
    onClosed: () => void,
  ) {
    const rules = new NodeTestWriterRules(header)
    super(directory, header, onClosed, rules)
    this.testRules = rules
  }

  /** Queues one stdout/stderr receipt in stamp order; the promise settles when it is durable. @example await writer.appendOutput(event) */
  appendOutput(event: NodeTestOutputEvent): Promise<void> {
    return this.appendTestEntry({
      type: 'output',
      elapsedMs: event.elapsedMs,
      outputSequence: event.sequence,
      channel: event.channel,
      text: event.text,
    })
  }

  /** Persists only the declared source, required facts and bounded historical debugger snapshot, with a Bun run's withdrawal of its stops' attribution when the stop carries one ({@link NodeTestSourceStop.unattributed}), so the journal keeps it before the seal and after a crash. @example await writer.appendStop(stop) */
  appendStop(stop: NodeTestSourceStop): Promise<void> {
    return this.appendTestEntry({
      type: 'stop',
      elapsedMs: stop.elapsedMs,
      index: stop.index,
      source: {
        path: stop.source.path,
        hash: stop.source.hash,
        line: stop.frame.line,
        column: stop.frame.column,
      },
      frame: {
        name: stop.frame.name,
        line: stop.frame.line,
        column: stop.frame.column,
      },
      facts: stop.facts,
      debuggerSnapshot: stop.debuggerSnapshot,
      // Written only when the run withdrew its stops' attribution, so a stop without it keeps the entry an older reader knows.
      ...(stop.unattributed === undefined
        ? {}
        : { unattributed: { reason: cutHistoryReason(stop.unattributed) } }),
      // Written only for a stop that holds them, for the same reason; they raise the header ({@link NodeTestWriterRules.headerFor}).
      ...(stop.attribution === undefined
        ? {}
        : { attribution: stop.attribution }),
      ...(stop.ownTimeout === undefined ? {} : { ownTimeout: stop.ownTimeout }),
      ...stopsNotReachedOf(stop),
    })
  }

  /**
   * Records the actual process exit and bounded final output tail, with the test report's failed verdict when the report showed the cited test failed although the process exited with code 0 (a Bun test run's), so the history reads failed beside that exit code; called by {@link StudyService.completeNodeTest} with the final continuation's result.
   * @param result - The run's result.
   * @param elapsedMs - When the result arrived.
   * @returns Settles once the entry is durable.
   * @example await writer.appendResult({ exitCode: 0, signal: null, output: ' 0 pass\n 1 fail\n', reportStatus: 'failed' }, 40)
   */
  appendResult(
    result: {
      exitCode: number | null
      signal: NodeJS.Signals | null
      output: string
      reportStatus?: NodeTestResultFacts['reportStatus']
      stopsNotReached?: readonly NodeTestStopNotReached[]
    },
    elapsedMs: number,
  ): Promise<void> {
    return this.appendTestEntry({
      type: 'result',
      elapsedMs,
      exitCode: result.exitCode,
      signal: result.signal,
      outputTail: result.output,
      // Written only when the report gave it, so a result without it keeps the entry an older reader knows.
      ...(result.reportStatus ? { reportStatus: result.reportStatus } : {}),
      ...stopsNotReachedOf(result),
    })
  }

  /**
   * Journals, as soon as a Bun test run sees it, that the run withdrew its stops' attribution to the cited test (a test window it could not read, a second test Bun entered, or Bun's report that refused the cited test), in a storage-only `stops-unattributed` entry, so a save or a read before the seal, and a journal recovered after the window closed, refuse every stop of the run also when no stop is captured after it (Cycle 0156 /gstack-ship pass 3); once sealed, the seal decides alone ({@link markStopsUnattributed}).
   * Called by {@link StudyService} for the run's `node-test.stops-unattributed` event.
   * @param reason - The run's sentence, already sanitized; it is cut to a reason's bound.
   * @param elapsedMs - When the run saw it, on the run's clock: no earlier than the entries queued before it, and, for a report read at the test's end, the time of the result that follows it.
   * @returns Settles once the entry is durable.
   * @throws Rejects when the history is no Bun test history (header 3): an older Codebook reads a Vitest journal strictly, so the entry would make that history unreadable there; and as any append rejects (the seal began, an earlier entry failed, a limit).
   * @example await writer.appendStopsUnattributed("Bun had entered 2 tests of test/slug.test.ts when declared stop 2 paused (…); Codebook requires exactly the cited test.", 812)
   */
  appendStopsUnattributed(reason: string, elapsedMs: number): Promise<void> {
    // A Vitest journal keeps the entries an older Codebook reads; Bun and node-native journals support unattributed stop marks.
    if (!isReportAttributedNodeTestAdapter(this.header.configuration.adapter))
      return Promise.reject(
        new Error(
          'Only a Bun or Node-native test history (header 3, 4 or 5) attributes its stops to no test.',
        ),
      )
    return this.appendTestEntry({
      type: 'stops-unattributed',
      elapsedMs,
      reason: cutHistoryReason(reason),
    })
  }

  /**
   * Marks, for the seal, that no stop of this run is the cited test's observation: the run's test report could not confirm that exactly the cited test ran (two tests matched its title pattern, another test or file ran, a hook failed, a describe threw, or no readable report came), so the seal attributes the stops to no test and names the report's sentence (F3).
   * Called by {@link StudyService.sealNodeHistory} right before the seal of a Bun or Node-native test run whose report refused the cited test; a history with no stop has nothing to attribute, so its seal carries no mark.
   * @param reason - The report's sentence, already sanitized; it is cut to a seal reason's bound.
   * @throws When the history is neither a Bun test history (header 3) nor a Node-native test history (header 4 or 5): an older Codebook reads a Vitest history's seal strictly, so the mark would make that history unreadable there.
   * @example writer.markStopsUnattributed('The title pattern matched 2 tests in test/slug.test.ts: ["slug a","b"], ["slug","a b"]; Codebook requires exactly the cited test.')
   */
  markStopsUnattributed(reason: string): void {
    if (!isReportAttributedNodeTestAdapter(this.header.configuration.adapter))
      throw new Error(
        'Only a Bun or Node-native test history (header 3, 4 or 5) attributes its stops to no test.',
      )
    this.testRules.unattributedStopsReason = cutHistoryReason(reason)
  }

  /**
   * Tells whether {@link markStopsUnattributed} attributed this run's stops to no test, so a learning material that cites one no longer counts; read by {@link StudyService.sealNodeHistory}, which counts the run's coverage as the store reads it (F3).
   * @example writer.stopsUnattributed // => true once a refused Bun run's stops were marked
   */
  get stopsUnattributed(): boolean {
    return this.testRules.unattributedStopsReason !== undefined
  }

  /**
   * Gives what the sealed journal asks a learning material to explain, from the sequences this writer assigned, so {@link StudyService} caches the run's learning coverage at the seal without reading the journal again (EN2).
   * @returns The sequence of each stop entry in stop order (none once {@link markStopsUnattributed} attributed them to no test: no step may cite such a stop, F3), and of the result entry when one was written.
   * @example writer.learningNeeds() // => { stopSequences: [2, 5], resultSequence: 7 }
   */
  learningNeeds(): NodeLearningNeeds {
    return {
      stopSequences:
        this.testRules.unattributedStopsReason === undefined
          ? [...this.testRules.stopSequences]
          : [],
      ...(this.testRules.resultSequence === undefined
        ? {}
        : { resultSequence: this.testRules.resultSequence }),
    }
  }

  /**
   * Queues a test entry; the typed door to the generic append, through which every entry of a test history is written. Every entry but an output can change what a learning material may cite (a stop can carry the run's withdrawal of its stops' attribution, F3), so it is written in the history's publication turn ({@link HistoryJournalWriter.append}).
   * @param input - The entry without its sequence.
   * @returns Settles when the entry is durable.
   * @example await this.appendTestEntry({ type: 'output', elapsedMs: 1, outputSequence: 1, channel: 'stdout', text: 'ready' })
   */
  private appendTestEntry(input: NodeTestHistoryEntryInput): Promise<void> {
    // Only an output never changes what a learning material may cite.
    return this.append(input, input.type !== 'output')
  }
}
