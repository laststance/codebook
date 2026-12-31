import type { GestureEvent, GestureTargetPlace } from './watchGestureInPage'

/** What the page got of a right click or a drag, as the watch in the page noted it. */
export type GestureFindings = {
  /** The events in the order in which they came. */
  events: readonly GestureEvent[]
  /** For a drag: the event that ends it, by the way it went. */
  endsWith?: 'drop' | 'pointerup'
  /** For a drag: where the target lay right before the drag was let go, by its own box and not by what stands topmost there. */
  targetPlace?: GestureTargetPlace
  /** For a drag: whether the page had put another element in the target's place by then, which the target's selector names now. */
  isTargetDrawnAnew?: boolean
  /** Whether the place of a right click, or the one where a drag is let go, lies in a frame: its events never reach the page around it. */
  isOverFrame?: boolean
  /** For a drag of the browser: whether the page got its `dragend` only after a stop in `drop` was continued. */
  isDragendLate?: boolean
}

/** Names the element that got an event. */
type ShownElement = (event: GestureEvent) => string

/** Said of an event that the watch did not see, which is not the same as one that never came. */
const MAY_BE_STOPPED =
  'The page may have stopped the event before others could see it.'

/** Said of a gesture that ended in a frame, whose events the page around it never gets. */
const UNSEEN_FRAME =
  'a frame of the page, and Codebook cannot see inside it: what the frame got is not known.'

/** Says what a right click did not reach; the `contextmenu` alone counts, since the release can land on the menu that has just opened. */
function rightClickFinding(
  { events, isOverFrame }: GestureFindings,
  shown: ShownElement,
): string | undefined {
  const event = events.find(({ name }) => name === 'contextmenu')
  if (event === undefined)
    return isOverFrame
      ? `the right button was pressed over ${UNSEEN_FRAME}`
      : `the right button was pressed, but Codebook saw no contextmenu event on the page. ${MAY_BE_STOPPED}`
  return event.isOnStart
    ? undefined
    : `the right click went to ${shown(event)}, not to the declared element.`
}

/** Says that a drag took hold of another element than the declared one: as the pointer comes over it, a page can lay something on top or move it away. */
function dragHoldFinding(
  events: readonly GestureEvent[],
  shown: ShownElement,
): string | undefined {
  const event = events.find(
    ({ name, isOnStart }) =>
      ['pointerdown', 'dragstart'].includes(name) && !isOnStart,
  )
  return (
    event &&
    `the page got its ${event.name} on ${shown(event)}, not on the element that was to be dragged.`
  )
}

/** Said of a target that is still on the page, but no longer where the drag ends. */
const MADE_ROOM =
  'the target had moved away from there while the page answered the drag'

/** Says that nobody saw the page get the end of a drag, and what that can mean. */
function unseenEndFinding({
  endsWith,
  targetPlace,
  isTargetDrawnAnew,
  isOverFrame,
}: GestureFindings): string {
  if (isOverFrame) return `the drag was let go over ${UNSEEN_FRAME}`
  if (endsWith === 'pointerup')
    return `the drag was let go at its target, but Codebook saw no pointerup event on the page. ${MAY_BE_STOPPED}`
  const unseenDrop =
    'the drag was let go at its target, but Codebook saw no drop event on the page: a page gets none where it does not accept the drop'
  // A page that draws anew at each move takes the target away once more as the browser asks it right before the drop.
  if (isTargetDrawnAnew)
    return `${unseenDrop}, or where it takes the target away in that moment, which alone gets the event then.`
  return targetPlace === 'moved'
    ? `${unseenDrop}, and ${MADE_ROOM}.`
    : `${unseenDrop}.`
}

/** Says where a drag ended, when it did not end on its target. */
function dragEndFinding(
  findings: GestureFindings,
  shown: ShownElement,
): string | undefined {
  const { events, endsWith, targetPlace } = findings
  const event = events.findLast(({ name }) => name === endsWith)
  const hasMoved = targetPlace === 'moved'
  if (event === undefined) return unseenEndFinding(findings)
  if (event.isOnTarget) return undefined
  // A pointer drag is judged by where the target lies: the dragged element holds the pointer in many lists, or a preview goes with it, and either gets the release by the page's own wish.
  if (endsWith === 'pointerup' && !hasMoved) return undefined
  const got = `the page got its ${event.name} on ${shown(event)}, not on the target`
  return hasMoved
    ? `the drag was let go where its target had stood, and ${got}: ${MADE_ROOM}.`
    : `the drag was let go over its target, and ${got}.`
}

/** Says that a page which got the drop was not seen to get the end of its drag, by which many lists put themselves in order again. */
function unseenDragendFinding(
  events: readonly GestureEvent[],
): string | undefined {
  const names = events.map(({ name }) => name)
  return names.includes('drop') && !names.includes('dragend')
    ? `Codebook saw no dragend event on the page after the drop. ${MAY_BE_STOPPED}`
    : undefined
}

/** Says why a drag that the browser could have made went by the pointer. */
function dragWayFinding(events: readonly GestureEvent[]): string | undefined {
  return events.some(
    ({ name, isPrevented }) => name === 'dragstart' && isPrevented,
  )
    ? 'the page did not let the browser drag (it prevented dragstart), so Codebook went on with the pointer alone, as a hand does.'
    : undefined
}

/**
 * Says, for the learner, what the page did not get of a right click or a drag, or got in another way than it was declared.
 *
 * Why it exists: what a page makes of a gesture is often the very question, so none of this ends the run, and it is never told as done what the page did not get.
 * Called by {@link prepareExtensionGesture} once the gesture's last input was answered.
 * @param what - Names the action, as `Operation 2 (Move Tea)`; the text begins with it.
 * @param findings - What the watch noted; `undefined` when the page could not be asked any more.
 * @param shown - Names the element of an event without what nobody may read.
 * @returns One text for the gesture; `undefined` for one that went as declared.
 * @example describeGestureFindings('Operation 1 (Open the menu)', { events: [] }, shown) // => 'Operation 1 (Open the menu): the right button was pressed, but Codebook saw no contextmenu event …'
 */
export function describeGestureFindings(
  what: string,
  findings: GestureFindings | undefined,
  shown: ShownElement,
): string | undefined {
  if (findings === undefined)
    return `${what} was sent whole, but Codebook could not see what the page got of it: the page changed or stopped answering meanwhile.`
  const found = (
    findings.endsWith === undefined
      ? [rightClickFinding(findings, shown)]
      : [
          dragHoldFinding(findings.events, shown),
          dragWayFinding(findings.events),
          findings.isTargetDrawnAnew
            ? 'the page drew the target anew while it answered the drag, so Codebook let go on the element that its selector names now.'
            : undefined,
          dragEndFinding(findings, shown),
          unseenDragendFinding(findings.events),
          findings.isDragendLate
            ? 'a stop stood in drop, so the page got dragend only afterwards, and with dropEffect none, as if nothing had been dropped.'
            : undefined,
        ]
  ).filter((finding) => finding !== undefined)
  if (found.length === 0) return undefined
  return `${what}: ${found.join(' Then ')}`
}
