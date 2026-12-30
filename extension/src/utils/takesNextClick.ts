import type { ChromeExtensionView } from '../runtime'

/**
 * Says whether an extension run waits for its next declared click: it is ready, nothing is paused or under way, and a click is left.
 *
 * Why it exists: a continuation ends there, so that the chat sends the next click at once; after the last click the run reads its result by itself. Called by {@link StudyService} at every turn of a continuation's wait.
 * @example takesNextClick(run.view()) // => true once the opening has ended
 */
export function takesNextClick({
  phase,
  procedure,
}: Pick<ChromeExtensionView, 'phase' | 'procedure'>): boolean {
  return (
    phase === 'ready' &&
    procedure.clickInFlight === undefined &&
    procedure.clickWorkPending !== true &&
    procedure.clicksPerformed < procedure.clicksDeclared
  )
}
