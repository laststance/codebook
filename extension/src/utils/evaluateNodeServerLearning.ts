import type { StopIndex } from '../domainTypes'
import type { NodeServerHistoryEntry } from '../nodeServerHistorySchemas'

import {
  attemptStateAt,
  latestAttemptOf,
  readRequestAttempts,
} from './readRequestAttempts'

/** A recorded entry that a step can explain, and the journal sequences a step may cite for it. */
export type LearningNeed<Part> = { part: Part; satisfiedBy: number[] }

/** A reached declared stop, named by its first recorded hit. */
export type StopLearningPart = {
  type: 'stop'
  sequence: number
  declaredStopIndex: StopIndex
  hit: number
}

/**
 * Lists one entry per reached declared stop; a step that cites any recorded hit of it explains it.
 * @param entries - The journal's entries.
 * @returns The stops in the order of their first hit.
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
 * Says whether an explanation is saved, and which recorded entries no step of it cites.
 *
 * Why the second is only a list: whoever explains chooses what needs a step. When a replay read as partial because of an entry without one, chats wrote steps that said nothing.
 * @param needs - The entries a step can explain.
 * @param citedSequences - The sequences the saved material cites; `undefined` before any material was saved.
 * @returns The coverage, and the entries without a step in journal order.
 * @example settleLearningNeeds([], new Set()) // => { coverage: 'saved', missing: [] }
 */
export function settleLearningNeeds<Part extends { sequence: number }>(
  needs: ReadonlyArray<LearningNeed<Part>>,
  citedSequences: ReadonlySet<number> | undefined,
): { coverage: NodeServerLearningCoverage; missing: Part[] } {
  const missing = needs
    .filter(
      ({ satisfiedBy }) =>
        !satisfiedBy.some((sequence) => citedSequences?.has(sequence)),
    )
    .map(({ part }) => part)
    .sort((left, right) => left.sequence - right.sequence)
  return { coverage: citedSequences ? 'saved' : 'none', missing }
}

/** An entry of a server history that no step cites, with its declared stop and hit for a stop. */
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

/** Whether the chat saved an explanation of a history: `none` before the first one, then `saved`. How many entries it cites decides nothing. */
export type NodeServerLearningCoverage = 'none' | 'saved'

/**
 * Lists one entry per request of a history that names them: a step explains a request at its answer or failure, or where it was sent.
 * Called by {@link evaluateNodeServerLearning}, which uses them for a history of several requests only.
 * @param entries - The journal's entries.
 * @returns The entries in the order the requests were sent; a request that never left is none.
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
            // The answer comes later than the request and shows what became of it.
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
 * Says whether a server history has an explanation, and lists what no step of it cites: the request (or, when no request was made, the sign-in), each reached declared stop and the response or failure. Of a history with several requests it lists each request once: at its answer or failure, or where it was sent.
 * Called by the store when it summarizes a server history, by Save and by the MCP resources; the answers cap `missing` with {@link capMissingList}.
 * @param entries - The journal's entries.
 * @param citedSequences - The sequences the saved material cites; `undefined` before any material was saved.
 * @returns The coverage, and the entries without a step in journal order.
 * @example evaluateNodeServerLearning(entries, new Set([1, 3, 6])) // => { coverage: 'saved', missing: [] }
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
    // A history with no request (a failed sign-in, or a run that ended after signing in) begins with the sign-in.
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
