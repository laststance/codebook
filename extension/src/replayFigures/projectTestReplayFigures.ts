import type { NodeTestHistoryIndex } from '../nodeTestHistorySchemas'
import { positionLine } from '../utils/projectNodeTestSection'

import { projectReplayFigures } from './projectReplayFigures'
import type { SavedFigure } from './resolveExplainer'

type ReplayEvent = NodeTestHistoryIndex['entries'][number]

/**
 * Projects the figures of a test replay, whose events the Study workspace holds as they are; a server, script, Rust, Swift, Bash or Extension replay has a model of its own ({@link projectServerReplayViews}, {@link projectExtensionReplayViews}).
 * Called by the Study workspace for each Study message while a test replay is shown.
 * @param figures - The figures saved with the replay's explanation.
 * @param events - The replay's events as its surfaces show them.
 * @param selected - The selected event.
 * @param isPending - Whether the replay is on its way to another event.
 * @returns What {@link projectReplayFigures} returns.
 * @example projectTestReplayFigures(figures, history.entries, history.entries[2], false).nodeHistoryFigures?.states[0]?.now // => 'At row 1 of 3'
 */
export function projectTestReplayFigures(
  figures: readonly SavedFigure[] | undefined,
  events: readonly ReplayEvent[],
  selected: ReplayEvent | undefined,
  isPending: boolean,
): ReturnType<typeof projectReplayFigures> {
  const stopCount = events.filter(({ type }) => type === 'stop').length
  return projectReplayFigures(figures, {
    events,
    wordsOf: (sequence) => {
      const event = events.find((one) => one.sequence === sequence)
      return event && positionLine(event, stopCount, false)
    },
    selected: selected?.sequence,
    shownStop: selected?.type === 'stop' ? selected.sequence : undefined,
    isPending,
  })
}
