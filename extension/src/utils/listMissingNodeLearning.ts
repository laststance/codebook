import type {
  NodeTestHistoryIndex,
  NodeTestLearningMaterialContent,
} from '../nodeTestHistorySchemas'

import { journaledStopWithdrawal } from './journaledStopWithdrawal'
import {
  listMissingNodeExplanations,
  type NodeLearningCoverage,
  type NodeLearningExplanationPart,
  type NodeLearningNeeds,
} from './listMissingNodeExplanations'
import { nodeStopSourceMatches } from './nodeStopSourceMatches'

/** Recorded evidence a test replay lacks, which no explanation can add: stops the cited test owns (a Bun test run whose report could not confirm that exactly the cited test ran attributes its stops to no test, with the report's sentence as `reason`, and so does one that withdrew them at run time, with its own sentence), the debugger state of stop `stop` (one-based), or the complete execution up to its result. */
export type NodeLearningCapturePart =
  | { kind: 'stop-attribution'; reason: string }
  | { kind: 'stop-state'; stop: number }
  | { kind: 'execution' }

/** Any part a test replay's Save can name as missing, an explanation or a capture. */
export type NodeLearningPart =
  NodeLearningExplanationPart | NodeLearningCapturePart

/**
 * Gives the sentence with which a test history attributes its stops to no test: its seal's once it is sealed, which decides alone, else what its journal withdrew them with ({@link journaledStopWithdrawal}), the rule its citations follow too (F3, Cycle 0156 /gstack-ship pass 3).
 * Called by {@link needsOfHistory} and {@link listMissingNodeLearning}, so a summary asks no step for a stop its save refuses, and by {@link readTestEntryDetail}, so the stop's own detail says the same.
 * @param history - The verified history: its entries, and its seal when it is sealed.
 * @returns The sentence; `undefined` while every stop is the cited test's.
 * @example stopWithdrawalOf({ entries: [stopEntry, { type: 'stops-unattributed', reason: 'Bun had entered 2 tests of …', … }] }) // => 'Bun had entered 2 tests of …'
 */
export function stopWithdrawalOf(
  history: Pick<NodeTestHistoryIndex, 'entries' | 'seal'>,
): string | undefined {
  return history.seal
    ? history.seal.unattributedStops?.reason
    : journaledStopWithdrawal(history.entries)
}

/**
 * Reads what a test history's journal asks its learning material to explain; the needs {@link listMissingNodeExplanations} checks.
 * @param history - The verified history: its entries, and its seal when it is sealed.
 * @returns The journal sequence of each stop in stop order (none when the history attributes the stops to no test, by its seal or before it by its journal: no step may cite such a stop), and of the result entry when there is one.
 * @example
 * needsOfHistory(history) // => { stopSequences: [2, 5], resultSequence: 7 }
 */
function needsOfHistory(
  history: Pick<NodeTestHistoryIndex, 'entries' | 'seal'>,
): NodeLearningNeeds {
  const result = history.entries.find((entry) => entry.type === 'result')
  return {
    stopSequences:
      stopWithdrawalOf(history) === undefined
        ? history.entries
            .filter((entry) => entry.type === 'stop')
            .map((entry) => entry.sequence)
        : [],
    ...(result ? { resultSequence: result.sequence } : {}),
  }
}

/**
 * Lists what a read test replay lacks, as structured parts every surface words through {@link describeNodeLearningPart}: the explanations its material lacks and the recorded evidence its journal lacks; called by {@link NodeTestHistoryStore} when it reads a history's summary, which Saved studies, the history resource and {@link NodeLearningSave} (after the seal) then read. It imports neither the service nor the workspace, so both can call it.
 * Capture gaps never ask the chat for an explanation: stops the history attributes to no test (their run's report could not confirm that exactly the cited test ran, F3, or before the seal the Bun run withdrew them in its journal: {@link stopWithdrawalOf}), a stop whose debugger state is empty or whose captured source does not verify ({@link nodeStopSourceMatches}), and a history that ended (sealed partial or interrupted) before its result.
 * @param history - The verified history: its status, entries and seal.
 * @param material - The saved material's content; `undefined` before the first save.
 * @returns `explanations` and `capture` in the String catalog's order, the explanation coverage (`none`, `partial` or `complete`) and the `needs` they were counted against.
 * @example
 * listMissingNodeLearning(sealedPassingHistory, undefined)
 * // => { explanations: [{ kind: 'summary' }, { kind: 'stop', stop: 1 }, { kind: 'result' }], capture: [], coverage: 'none', needs: { stopSequences: [2], resultSequence: 3 } }
 * listMissingNodeLearning(historyCutBeforeItsResult, explainingMaterial)
 * // => { explanations: [], capture: [{ kind: 'execution' }], coverage: 'complete', needs: { stopSequences: [2] } }
 */
export function listMissingNodeLearning(
  history: Pick<NodeTestHistoryIndex, 'entries' | 'status' | 'seal'>,
  material: NodeTestLearningMaterialContent | undefined,
): {
  explanations: NodeLearningExplanationPart[]
  capture: NodeLearningCapturePart[]
  coverage: NodeLearningCoverage
  needs: NodeLearningNeeds
} {
  const needs = needsOfHistory(history)
  const { missing, coverage } = listMissingNodeExplanations(needs, material)
  const capture: NodeLearningCapturePart[] = []
  const unattributed = stopWithdrawalOf(history)
  // No recorded stop is the cited test's observation; only a new run whose report confirms the cited test records one.
  if (unattributed !== undefined)
    capture.push({ kind: 'stop-attribution', reason: unattributed })
  const stops = history.entries.filter((entry) => entry.type === 'stop')
  // A stop without frames, or whose captured source does not verify, cannot be shown in the replay debugger.
  for (const [index, stop] of stops.entries())
    if (!stop.debuggerSnapshot.frames.length || !nodeStopSourceMatches(stop))
      capture.push({ kind: 'stop-state', stop: index + 1 })
  // A history that ended before its result lacks the rest of the execution; a sealed failing run has its result.
  if (
    (history.status === 'partial' || history.status === 'interrupted') &&
    needs.resultSequence === undefined
  )
    capture.push({ kind: 'execution' })
  return { explanations: missing, capture, coverage, needs }
}
