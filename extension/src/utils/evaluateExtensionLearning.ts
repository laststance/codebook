import type { ExtensionHistoryEntry } from '../chromeExtensionHistorySchemas'
import type { StopNumber } from '../domainTypes'

import {
  settleLearningNeeds,
  type LearningNeed,
  type NodeServerLearningCoverage,
} from './evaluateNodeServerLearning'

/** An entry of an extension history that no step cites: the captured stop (by its capture's sequence, with its declared stop and context) or the result. */
export type ExtensionLearningPart =
  | { type: 'result'; sequence: number }
  | {
      type: 'stop'
      sequence: number
      stopIndex: StopNumber
      context: string
    }

/** Whether the chat saved an explanation of an extension history; the same values as a server history's. */
export type ExtensionLearningCoverage = NodeServerLearningCoverage

/**
 * Says whether a chrome-extension history has an explanation, and lists the captured pauses and the result that no step of it cites. A step explains a pause at its capture or at its `pause-open`.
 * Called by the extension descriptor when it summarizes a history, so the store, Save and the run resource read one verdict.
 * @param entries - The journal's entries.
 * @param citedSequences - The sequences the saved material cites; `undefined` before any material was saved.
 * @returns The coverage, and the entries without a step in journal order.
 * @example evaluateExtensionLearning(entries, new Set([3, 6])) // => { coverage: 'saved', missing: [] }
 */
export function evaluateExtensionLearning(
  entries: readonly ExtensionHistoryEntry[],
  citedSequences: ReadonlySet<number> | undefined,
): { coverage: ExtensionLearningCoverage; missing: ExtensionLearningPart[] } {
  const needs: Array<LearningNeed<ExtensionLearningPart>> = []
  const opened = new Map(
    entries
      .filter((entry) => entry.type === 'pause-open')
      .map((entry) => [entry.pauseId, entry]),
  )
  for (const entry of entries) {
    if (entry.type !== 'capture') continue
    const pause = opened.get(entry.pauseId)
    // A capture whose pause the journal never opened cannot be explained; the journal rules refuse such a journal.
    if (!pause) continue
    needs.push({
      part: {
        type: 'stop',
        sequence: entry.sequence,
        stopIndex: pause.stopIndex,
        context: pause.context,
      },
      satisfiedBy: [entry.sequence, pause.sequence],
    })
  }
  const result = entries.find((entry) => entry.type === 'result')
  if (result)
    needs.push({
      part: { type: 'result', sequence: result.sequence },
      satisfiedBy: [result.sequence],
    })
  return settleLearningNeeds(needs, citedSequences)
}
