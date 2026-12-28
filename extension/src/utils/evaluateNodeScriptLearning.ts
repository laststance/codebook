import type { StopIndex } from '../domainTypes'

import {
  settleLearningNeeds,
  stopLearningNeeds,
  type LearningNeed,
  type NodeServerLearningCoverage,
  type StopLearningPart,
} from './evaluateNodeServerLearning'

/** An entry of a script or rust-test history that no step cites: a reached declared stop, or the end. */
export type NodeScriptLearningPart =
  StopLearningPart | { type: 'end'; sequence: number }

/**
 * Says whether a script or rust-test history has an explanation, and lists the reached declared stops and the end that no step of it cites.
 * Called by the store when it summarizes a script or rust-test history, by Save and by the MCP resources; the answers cap `missing` with {@link capMissingList}.
 * @param entries - The journal's entries; only their type, sequence and a stop's declared index and hit are read.
 * @param citedSequences - The sequences the saved material cites; `undefined` before any material was saved.
 * @returns The coverage, and the entries without a step in journal order.
 * @example evaluateNodeScriptLearning(entries, new Set([2, 5])) // => { coverage: 'saved', missing: [] }
 */
export function evaluateNodeScriptLearning(
  entries: ReadonlyArray<{
    type: string
    sequence: number
    declaredStopIndex?: StopIndex
    hit?: number
  }>,
  citedSequences: ReadonlySet<number> | undefined,
): { coverage: NodeServerLearningCoverage; missing: NodeScriptLearningPart[] } {
  const needs: Array<LearningNeed<NodeScriptLearningPart>> =
    stopLearningNeeds(entries)
  const end = entries.find((entry) => entry.type === 'end')
  if (end)
    needs.push({
      part: { type: 'end', sequence: end.sequence },
      satisfiedBy: [end.sequence],
    })
  return settleLearningNeeds(needs, citedSequences)
}
