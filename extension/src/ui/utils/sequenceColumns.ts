/** How narrow a sequence diagram's columns may become, from {@link STUDY_UI_OPTIONS}. */
interface SequenceColumnLimits {
  /** Up to this many participants fit the pane without scrolling sideways. */
  fittedParticipants: number
  /** The narrowest column a fitted diagram gives a participant; a pane with less room scrolls. */
  minColumnPx: number
  /** The narrowest column of a diagram that scrolls sideways, where room costs nothing. */
  scrolledColumnPx: number
  /** The most of the pane one column of a scrolled diagram takes, so the first two participants are whole and the edge of the third shows that there is more. */
  scrolledShare: number
}

/**
 * Shares the width of the Learning summary's pane among the participants of a sequence diagram, so the diagram fits the pane; called by the Study pane's page as it draws a diagram and as the pane's width changes, and self-contained because the page receives it as source text.
 * The columns are equal unless a name needs more than its equal share: that name then takes what the others can spare, and names that ask for more than the pane has are held to one common width, where they wrap.
 * @param needsPx - What each participant's name needs to keep its words whole, in the diagram's order.
 * @param paneWidthPx - The width the diagram has.
 * @param limits - How narrow the columns may become.
 * @returns The width of each column in whole pixels: together no wider than the pane, or wider for a diagram that has to scroll.
 * @example
 * sequenceColumns([40, 40], 300, limits) // => [150, 150]
 * sequenceColumns([40, 180, 40], 300, limits) // => [60, 180, 60]
 */
export function sequenceColumns(
  needsPx: readonly number[],
  paneWidthPx: number,
  limits: SequenceColumnLimits,
): number[] {
  const count = needsPx.length,
    isRoomy = needsPx.reduce((sum, need) => sum + need, 0) <= paneWidthPx,
    canFit =
      count <= limits.fittedParticipants &&
      paneWidthPx >= count * limits.minColumnPx
  // Whole names and a sideways scroll serve many participants better than columns of a few letters.
  if (!isRoomy && !canFit)
    return needsPx.map((need) =>
      Math.floor(
        Math.min(
          Math.max(need, limits.scrolledColumnPx),
          paneWidthPx * limits.scrolledShare,
        ),
      ),
    )
  // With room to spare the widest needs are served first and the others share the rest; without it the smallest are.
  const inOrder = [...needsPx].sort((left, right) =>
    isRoomy ? right - left : left - right,
  )
  let restPx = paneWidthPx,
    openCount = count
  for (const need of inOrder) {
    const sharePx = restPx / openCount
    if (isRoomy ? need <= sharePx : need >= sharePx) break
    restPx -= need
    openCount--
  }
  const levelPx = restPx / Math.max(1, openCount)
  return needsPx.map((need) =>
    Math.floor(isRoomy ? Math.max(need, levelPx) : Math.min(need, levelPx)),
  )
}
