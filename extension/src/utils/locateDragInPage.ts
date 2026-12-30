import type { locateClickCentre } from './locateClickCentre'

/** A point of the page's visible part, in its own pixels. */
export type PagePoint = { x: number; y: number }

/** Where a drag begins and ends, or why it cannot be made on the page as it stands. */
export type DragPlaces =
  | { ready: true; start: PagePoint; end: PagePoint }
  | {
      ready: false
      /** `not-seen-at-once`: no scrolling brings both ends into sight; any other reason is {@link locateClickCentre}'s, about the end named by `about`. */
      reason: string
      about: 'start' | 'end'
      /** The middle of each element where it stands, and the size of the visible part, for the sentence that names both places. */
      start: PagePoint
      end: PagePoint
      view: { width: number; height: number }
    }

/**
 * In-page function that finds where a drag takes hold of one element and lets it go on another: both have to be reached by the pointer without a scroll between them.
 *
 * Why it exists: a drag cannot scroll on its way, so the page is scrolled before it, and an end that is covered or out of sight is refused while nothing was sent.
 * Sent by {@link prepareExtensionGesture} into an isolated world of the page; it must stay self-contained because it is serialized with `toString()`.
 * @param from - The element to take hold of.
 * @param to - The element to let go on.
 * @param locate - {@link locateClickCentre}, which says where the pointer reaches an element.
 * @returns The two places, or the reason and where both elements stand.
 * @example locateDragInPage(tea, bread, locateClickCentre) // => { ready: true, start: { x: 80, y: 40 }, end: { x: 80, y: 90 } }
 */
export function locateDragInPage(
  from: Element,
  to: Element,
  locate: typeof locateClickCentre,
): DragPlaces {
  const middleOf = (element: Element): PagePoint => {
    const box = element.getBoundingClientRect()
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
  }
  const refused = (reason: string, about: 'start' | 'end'): DragPlaces => ({
    ready: false,
    reason,
    about,
    start: middleOf(from),
    end: middleOf(to),
    view: { width: innerWidth, height: innerHeight },
  })
  const taken = locate.call(from)
  if (!taken.ready) return refused(taken.reason, 'start')
  let end = locate.call(to, true)
  let isEndReached = end.ready
  // The end is brought into sight by the shortest way first, which may leave it under a bar at the edge, then into the middle.
  for (const block of ['nearest', 'center'] as const) {
    if (end.ready) break
    to.scrollIntoView({ block, inline: block, behavior: 'instant' })
    end = locate.call(to, true)
    isEndReached ||= end.ready
    // The start went out of sight on the way: the other scroll may keep both.
    if (end.ready && !locate.call(from, true).ready)
      end = { ready: false, reason: 'not-seen-at-once' }
  }
  const start = locate.call(from, true)
  if (end.ready && start.ready)
    return {
      ready: true,
      start: { x: start.x, y: start.y },
      end: { x: end.x, y: end.y },
    }
  return refused(
    isEndReached || end.ready ? 'not-seen-at-once' : end.reason,
    'end',
  )
}
