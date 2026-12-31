import { ACTIVE_TIMEOUT_MS, MILLISECONDS_PER_SECOND } from '../constants'
import type { OperationNumber, Participant, StopIndex } from '../domainTypes'
import type { OwnedRepositoryBreakpoint } from '../ownedRepositoryBreakpoint'
import type { RetainedRepositoryConfiguration } from '../repositoryConfigSchemas'
import type { StopNotReached } from '../runtime'
import type { ModuleStop, StopMark } from '../utils/configuredBrowserRunHelpers'
import { moduleNotLoadedReason } from '../utils/moduleNotLoadedReason'
import { otherPageCopyNote } from '../utils/otherCopyNote'
import { lateArmingNote } from '../utils/stopTurnRules'

import type { StopBinding } from './stopBinding'

/** Why a stop was not reached, as the chat and the saved study read it. */
export type StopExplanation = Pick<StopNotReached, 'reason' | 'serverRender'>

/** A declared stop the run can go on without once its wait is over ({@link StopNotReached}), with what releases it. */
export interface UnreachedStop {
  declaredIndex: StopIndex
  participant: Participant
  /** `<path>:<line>` as declared. */
  place: string
  /** The stop's own breakpoint; absent for a later stop of the operation that was never armed, and for a stop in PHP. */
  breakpoint: OwnedRepositoryBreakpoint | undefined
  /** The mark of a stop in PHP: retiring it is all it takes, since PHP's debugger holds the breakpoint and no page or Node process knows of it. */
  mark?: StopMark
  /** The stop on the same line that this one waited for; absent once it had a breakpoint of its own. */
  waitsBehind: StopIndex | undefined
  /** Says why the stop was not reached, given the stops the run goes on without. Asked once the release is settled, since a stop that comes late changes what is true of the others. */
  explain: (givenUp: ReadonlySet<StopIndex>) => StopExplanation
}

/** What a deadline knew of a stop in a module, read before the release takes the breakpoint and what the debugger said of it away. */
export interface MissedStopFacts {
  /** `<path>:<line>` as declared. */
  place: string
  /** The operation the stop was declared after. */
  index: OperationNumber
  /** The place of the stop of that operation that was continued last, from which the time that has passed counts. */
  continuedPlace: string | undefined
  /** The place of the stop on the same line that this one waited for. */
  earlierPlace: string | undefined
  /** Where the debugger had moved the breakpoint to. */
  moved: ReturnType<StopBinding['movedPlace']>
  /** What the debugger had said of a server stop's breakpoint. */
  registration: ReturnType<StopBinding['unboundServerRegistration']>
}

/**
 * Says what the run knows about a stop its operation did not reach; it claims only the time in which the stop was watched, never that the line cannot run.
 * Called by {@link ConfiguredBrowserRun} for a stop that had a breakpoint of its own.
 * @param stop - The stop.
 * @param facts - What was known when the time had passed.
 * @param scriptUrls - The addresses the page announced, by script.
 * @returns One or two sentences.
 * @example missedStopReason(stop, facts, scriptUrls) // => 'Declared stop src/item-row.tsx:8 was not reached in the 20 s after operation 3 was accepted.'
 */
export function missedStopReason(
  stop: ModuleStop,
  { place, index, continuedPlace, moved, registration }: MissedStopFacts,
  scriptUrls: ReadonlyMap<string, string>,
): string {
  const seconds = ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND,
    lateNote = lateArmingNote(stop),
    since =
      continuedPlace === undefined
        ? `after operation ${index} was accepted`
        : `after the pause at ${continuedPlace} was continued${lateNote ? '' : `, nor earlier in operation ${index}`}`,
    opening = `Declared stop ${place} was not reached in the ${seconds} s ${since}.${lateNote}${otherPageCopyNote(stop, scriptUrls)}`
  if (moved)
    return `${opening} Its breakpoint stood at ${moved.line}:${moved.column}.`
  // Without a verified breakpoint the missing pause says nothing about the line.
  return !registration || registration.status === 'bound'
    ? opening
    : `${opening} The debugger had not verified its breakpoint (${registration.status}), so this does not show whether the line ran.`
}

/**
 * Says why no breakpoint of a stop stood while its operation ran, so that nothing is claimed about its line.
 * Called by {@link ConfiguredBrowserRun} for a stop that was never armed.
 * @param stop - The stop.
 * @param facts - What was known when the time had passed.
 * @param configuration - The run's configuration, which decides whether the stop may be declared for the server.
 * @returns One or two sentences.
 * @example unwatchedStopReason(stop, facts, configuration) // => 'Declared stop src/cart.ts:9 (stop 3 of 3) was not watched: declared stop src/cart.ts:9 (stop 1 of 3) on the same line comes first, and it was not reached.'
 */
export function unwatchedStopReason(
  { script, declaredIndex }: Pick<ModuleStop, 'script' | 'declaredIndex'>,
  { place, index, earlierPlace }: MissedStopFacts,
  configuration: RetainedRepositoryConfiguration,
): string {
  if (earlierPlace !== undefined)
    return `Declared stop ${place} was not watched: declared stop ${earlierPlace} on the same line comes first, and it was not reached.`
  return script
    ? `Declared stop ${place} was not watched: the page loaded its file only after operation ${index} was sent, when no breakpoint could stand there yet. This does not show whether the line ran.`
    : moduleNotLoadedReason(
        { place, declaredIndex },
        configuration,
        `when operation ${index} was sent`,
      )
}
