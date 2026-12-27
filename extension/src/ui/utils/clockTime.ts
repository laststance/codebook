/**
 * Writes a time of a recording the way a video's controls do, for the readout beside the timeline: `0:18`. The exact seconds stand in the readout's tooltip and in the slider's spoken value.
 * Called by the Study pane's page, and self-contained because the page receives it as source text.
 * @param elapsedMs - The time since the recording began.
 * @param hasTenths - Whether the tenths of a second follow, for a replay so short that whole seconds would tell nothing: a test often ends within one.
 * @returns Minutes and seconds, with the hours in front from one hour on. A second counts once it is over, as in a video.
 * @example
 * clockTime(18_400) // => '0:18'
 * clockTime(420, true) // => '0:00.4'
 * clockTime(3_723_000) // => '1:02:03'
 */
export function clockTime(elapsedMs: number, hasTenths = false): string {
  const seconds = Math.floor(elapsedMs / 1_000),
    parts = [Math.floor(seconds / 60) % 60, seconds % 60],
    hours = Math.floor(seconds / 3_600)
  if (hours) parts.unshift(hours)
  const clock = parts
    .map((part, index) => (index ? String(part).padStart(2, '0') : part))
    .join(':')
  return hasTenths ? `${clock}.${Math.floor(elapsedMs / 100) % 10}` : clock
}
