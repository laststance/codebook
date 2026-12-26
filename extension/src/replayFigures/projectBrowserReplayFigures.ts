import type { PlaybackBundle, PlaybackController } from '../playbackController'

import {
  projectReplayFigures,
  type FigureTimeline,
} from './projectReplayFigures'

/** What the shared playhead of a browser recording says about itself ({@link PlaybackController.state}). */
type BrowserPlayhead = Pick<
  ReturnType<PlaybackController['state']>,
  'presentedMs' | 'requestedMs' | 'readiness' | 'cleared'
>

/**
 * Says whether the replay left the shown moment for another one. Play asks for the next moment many times a second, also inside one recorded pause, where everything shown stays: the figure stays there too.
 * Called by {@link projectBrowserReplayFigures}.
 * @example isOnItsWay({ readiness: 'loading', cleared: false }) // => false for a tick of Play inside a pause
 */
const isOnItsWay = ({
  readiness,
  cleared,
}: Pick<BrowserPlayhead, 'readiness' | 'cleared'>): boolean =>
  readiness === 'loading' ? cleared : readiness !== 'ready'

/**
 * Finds the stop whose recorded state the replay shows at its position: inside the stop's own recorded pause, or at the very moment of a stop whose pause has no recorded end. The source stays on screen for longer than that, and a figure must not say that its values do.
 * Called by {@link projectBrowserReplayFigures}.
 * @returns The time of the stop, or undefined in a gap.
 * @example shownStopOf(bundle) // => 1250.5
 */
function shownStopOf({
  projection,
}: Pick<PlaybackBundle, 'projection'>): number | undefined {
  const { observation, positionMs } = projection
  if (!observation) return undefined
  const isShown =
    projection.debugger !== undefined || observation.elapsedMs === positionMs
  return isShown ? observation.elapsedMs : undefined
}
/** Lines up a recording's stops and its position by time, each time once, as the events the figures' states are read from. Called by {@link projectBrowserReplayFigures}. @example eventsOf([500, 900], 700) // => [{ sequence: 500 }, { sequence: 700 }, { sequence: 900 }] */
const eventsOf = (
  stopsMs: readonly number[],
  standsAt: number | undefined,
): FigureTimeline['events'] =>
  [...new Set([...stopsMs, ...(standsAt === undefined ? [] : [standsAt])])]
    .sort((one, other) => one - other)
    .map((sequence) => ({ sequence }))

/**
 * Projects the figures of a browser recording, whose playhead is a time and no event: each stop stands at its recorded millisecond, and pressing one seeks there.
 * Called by the Study workspace for each Study message.
 * @param isShown - Whether a browser recording is what the Study shows.
 * @param bundle - The presented moment with the figures read beside its study.
 * @param playhead - The playback's state.
 * @returns What {@link projectReplayFigures} returns; nothing while no browser recording with figures is shown.
 * @example projectBrowserReplayFigures(true, bundle, playback.state()).replayFigures?.states[0]?.now // => 'At row 1 of 3'
 */
export function projectBrowserReplayFigures(
  isShown: boolean,
  bundle: PlaybackBundle | undefined,
  playhead: BrowserPlayhead | undefined,
): ReturnType<typeof projectReplayFigures> {
  if (!isShown || !bundle || !playhead) return {}
  const { presentedMs, requestedMs = presentedMs } = playhead
  const stopsMs = (bundle.context?.study.observations ?? []).map(
    ({ elapsedMs }) => elapsedMs,
  )
  const isPending = isOnItsWay(playhead)
  // The figures stand at the time the replay is going to, as those of every other replay, so a second press of Next is not lost.
  const standsAt = isPending ? requestedMs : presentedMs
  const requestedStop = stopsMs.find((elapsedMs) => elapsedMs === requestedMs)
  return projectReplayFigures(bundle.figures, {
    events: eventsOf(stopsMs, standsAt),
    selected: standsAt,
    shownStop: isPending ? requestedStop : shownStopOf(bundle),
    isPending,
  })
}
