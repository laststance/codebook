import type { StopIndex } from '../domainTypes'
import type { NodeServerHistoryEntry } from '../nodeServerHistorySchemas'

import {
  attemptStateAt,
  latestAttemptOf,
  readRequestAttempts,
} from './readRequestAttempts'

/** One citation a node run's learning material still owes, and the journal sequences that would satisfy it. */
export type LearningNeed<Part> = { part: Part; satisfiedBy: number[] }

/** A stop citation a learning material owes: the first recorded hit of a reached declared stop. */
export type StopLearningPart = {
  type: 'stop'
  sequence: number
  declaredStopIndex: StopIndex
  hit: number
}

/**
 * Lists one need per reached declared stop: the material must cite at least one recorded hit of it.
 * @param entries - The journal's entries.
 * @returns The stop needs in declared-stop order of first hit.
 * @example stopLearningNeeds(entries)[0]?.part.declaredStopIndex // => 0
 */
export function stopLearningNeeds(
  entries: ReadonlyArray<{
    type: string
    sequence: number
    declaredStopIndex?: StopIndex
    hit?: number
  }>,
): Array<LearningNeed<StopLearningPart>> {
  const hitsByStop = new Map<number, Array<{ sequence: number; hit: number }>>()
  for (const { type, sequence, declaredStopIndex, hit } of entries)
    if (type === 'stop' && declaredStopIndex !== undefined && hit !== undefined)
      hitsByStop.set(declaredStopIndex, [
        ...(hitsByStop.get(declaredStopIndex) ?? []),
        { sequence, hit },
      ])
  return [...hitsByStop].map(([declaredStopIndex, hits]) => ({
    part: {
      type: 'stop',
      sequence: hits[0]!.sequence,
      declaredStopIndex,
      hit: hits[0]!.hit,
    },
    satisfiedBy: hits.map((hit) => hit.sequence),
  }))
}

/**
 * Decides the verdict of a set of needs against the sequences the saved material cites: `none` when needs exist and none is cited, `complete` when all are, else `partial`.
 * @param needs - Every citation the material owes.
 * @param citedSequences - The sequences the saved material cites; `undefined` before any material was saved.
 * @returns The coverage and every citation still owed, in journal order.
 * @example settleLearningNeeds([], undefined) // => { coverage: 'complete', missing: [] }
 */
export function settleLearningNeeds<Part extends { sequence: number }>(
  needs: ReadonlyArray<LearningNeed<Part>>,
  citedSequences: ReadonlySet<number> | undefined,
): { coverage: NodeServerLearningCoverage; missing: Part[] } {
  const unmet = needs.filter(
    ({ satisfiedBy }) =>
      !satisfiedBy.some((sequence) => citedSequences?.has(sequence)),
  )
  const missing = unmet
    .map(({ part }) => part)
    .sort((left, right) => left.sequence - right.sequence)
  if (needs.length > 0 && unmet.length === needs.length)
    return { coverage: 'none', missing }
  return { coverage: missing.length === 0 ? 'complete' : 'partial', missing }
}

/** One citation a server history's learning material still owes: the entry a step should cite, with its declared stop and hit for a stop. */
export type NodeServerLearningPart =
  | {
      type: 'sign-in' | 'request' | 'response' | 'request-failed'
      sequence: number
    }
  | {
      type: 'stop'
      sequence: number
      declaredStopIndex: StopIndex
      hit: number
    }

/** How much of a server history the chat's material explains: `none` before any needed entry is cited, `complete` when every need is, else `partial`. */
export type NodeServerLearningCoverage = 'none' | 'partial' | 'complete'

/**
 * Lists one need per request of a history that names them: a step explains a request at its answer or failure, or where it was sent.
 * Called by {@link evaluateNodeServerLearning}, which uses them for a history of several requests only.
 * @param entries - The journal's entries.
 * @returns The needs in the order the requests were sent; a request that never left owes nothing.
 * @example severalRequestNeeds(entries).map(({ part }) => part.type) // => ['response', 'response']
 */
function severalRequestNeeds(
  entries: readonly NodeServerHistoryEntry[],
): Array<LearningNeed<NodeServerLearningPart>> {
  const attempts = readRequestAttempts(entries)
  return attempts.flatMap((attempt) => {
    // A request that was refused and sent again is explained at the attempt that left.
    if (latestAttemptOf(attempts, attempt.requestNumber) !== attempt) return []
    const state = attemptStateAt(attempt)
    if (state === 'prepared' || state === 'withdrawn') return []
    const { outcomeAt } = attempt
    const { sequence } = attempt.opened
    const need: LearningNeed<NodeServerLearningPart> =
      outcomeAt === undefined
        ? { part: { type: 'request', sequence }, satisfiedBy: [sequence] }
        : {
            // The answer comes later than the request and is what the step should show.
            part: {
              type: state === 'broken' ? 'request-failed' : 'response',
              sequence: outcomeAt,
            },
            satisfiedBy: [sequence, outcomeAt],
          }
    return [need]
  })
}

/**
 * Decides the learning-complete verdict of a server history: the material cites the request (or, when no request was made, the sign-in), at least one recorded hit of every reached declared stop and the recorded terminal entry; further hits and output are optional, and `source` and `end` are never required. A history of several requests owes one citation for each of them instead: its answer or failure, or the request itself.
 * Called by the store when it summarizes a server history, by Save and by the MCP resources; the answers cap `missing` with {@link capMissingList}.
 * @param entries - The journal's entries.
 * @param citedSequences - The sequences the saved material cites; `undefined` before any material was saved.
 * @returns The coverage and every citation still owed, in journal order.
 * @example evaluateNodeServerLearning(entries, new Set([1, 3, 6])) // => { coverage: 'complete', missing: [] }
 */
export function evaluateNodeServerLearning(
  entries: readonly NodeServerHistoryEntry[],
  citedSequences: ReadonlySet<number> | undefined,
): { coverage: NodeServerLearningCoverage; missing: NodeServerLearningPart[] } {
  const several = severalRequestNeeds(entries)
  if (several.length > 1)
    return settleLearningNeeds(
      [...several, ...stopLearningNeeds(entries)],
      citedSequences,
    )
  const needs: Array<LearningNeed<NodeServerLearningPart>> = []
  const request = entries.findLast((entry) => entry.type === 'request')
  if (request)
    needs.push({
      part: { type: 'request', sequence: request.sequence },
      satisfiedBy: [request.sequence],
    })
  else {
    // A history with no request (a failed sign-in, or a run that ended after signing in) still owes one explanation, citing the sign-in.
    const signIn = entries.find((entry) => entry.type === 'sign-in')
    if (signIn)
      needs.push({
        part: { type: 'sign-in', sequence: signIn.sequence },
        satisfiedBy: [signIn.sequence],
      })
  }
  needs.push(...stopLearningNeeds(entries))
  const terminal = entries.find(
    (entry) => entry.type === 'response' || entry.type === 'request-failed',
  )
  if (
    terminal &&
    (terminal.type === 'response' || terminal.type === 'request-failed')
  )
    needs.push({
      part: { type: terminal.type, sequence: terminal.sequence },
      satisfiedBy: [terminal.sequence],
    })
  return settleLearningNeeds(needs, citedSequences)
}
