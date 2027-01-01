import { ACTIVE_TIMEOUT_MS, MILLISECONDS_PER_SECOND } from '../constants'
import type { Participant, StopIndex } from '../domainTypes'
import type { OwnedRepositoryBreakpoint } from '../ownedRepositoryBreakpoint'

/** A stop of the entry load that did not pause yet, whether it was sealed before the browser opened or waits for its script. */
export type EntryStopAhead = {
  declaredIndex: StopIndex
  participant: Participant
  /** `<path>:<line>` as declared. */
  place: string
  /** Whether it stands in the server code of a page of the Pages Router, which has words of its own. */
  isPagesStop: boolean
  /** The stop's own breakpoint, once it was armed. */
  breakpoint?: OwnedRepositoryBreakpoint | undefined
  /** Tells what the run saw of it, as sentences, and whether they are the reason, so that nothing has to be guessed; absent for a stop that was sealed before. Asked for once the stop is missed, since the answer reads the source. */
  known?: () => { isExplained: boolean; words: readonly string[] }
}

/** What may be the cause where Codebook watched its own requests for the first run of the stop's file. */
const COVERED_CAUSES =
  'It may stand in a branch that this render did not take, the entry route may not import its module, or it may have run only while Codebook prepared the page (a module Next evaluated before the stop could be armed, a call by another module as that one loaded, or a cached result). To see it run, check that the entry route imports the module and that the line runs when the module loads, declare the stop on the line of that call, or declare it inside the component or function that runs on every render.'
/** What may be the cause where nobody watched for that, at the load of a page as after an operation. Read by {@link entryStopCauseWords} and by {@link ConfiguredBrowserRun}. */
export const SERVER_MISS_CAUSES =
  'It may stand in a branch that this render did not take, or it may have run only while Codebook prepared the page (code at module scope, or a cached result). To see it run, declare the stop inside the component or function that runs on every render.'

/**
 * Says why a server stop of the entry load may not have been reached: what the run saw of its line, else the possible causes.
 * Called by {@link ConfiguredBrowserRun} after the sentence that names the stop.
 * @param stop - The stop.
 * @param isCovered - Whether Codebook's own requests were watched for the first run of the stop's file.
 * @returns One or several sentences.
 * @example entryStopCauseWords({ …stop, known: () => ({ isExplained: true, words: ['Only client components ran the line, …'] }) }, false) // => 'Only client components ran the line, …'
 */
export function entryStopCauseWords(
  { known }: EntryStopAhead,
  isCovered: boolean,
): string {
  const { isExplained, words } = known?.() ?? { isExplained: false, words: [] }
  // Where the reason was seen, what might have been is no answer.
  return [
    ...words,
    ...(isExplained ? [] : [isCovered ? COVERED_CAUSES : SERVER_MISS_CAUSES]),
  ].join(' ')
}

/** What may be the cause for a stop of the page, and what to do to see its line run. */
const PAGE_MISS_CAUSES =
  'It may stand in a branch that was not taken. To see it run, move the stop to a line that runs while the page loads (code that runs on mount, such as an effect), or declare it with afterOperation 1 or more after an operation that runs it.'

/**
 * Words why a browser stop of the entry load was not reached, or the failure where the run cannot go on without it: a sentence without a code, since the public one for a stop that was not reached carries facts of a server.
 * Called by {@link EntryLoad} once the wait after the page's load is over.
 * @param stop - The browser stop that was not reached.
 * @param isAfterPause - Whether a stop was continued since the page had loaded, so that the time counts from there.
 * @returns The failure text.
 * @example entryBrowserStopNotReachedText(stop, false) // => 'The entry load reached no verified pause at the declared browser stop app/components/Posts.tsx:14 …'
 */
export function entryBrowserStopNotReachedText(
  { place, known }: EntryStopAhead,
  isAfterPause: boolean,
): string {
  const { isExplained, words } = known?.() ?? { isExplained: false, words: [] }
  return [
    `The entry load reached no verified pause at the declared browser stop ${place} within ${ACTIVE_TIMEOUT_MS / MILLISECONDS_PER_SECOND} s after ${isAfterPause ? 'the last pause ended' : 'the page finished loading'}.`,
    ...words,
    ...(isExplained ? [] : [PAGE_MISS_CAUSES]),
  ].join(' ')
}
