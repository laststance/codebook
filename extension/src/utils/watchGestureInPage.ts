/** What the page got of a gesture, as {@link watchGestureInPage} noted it. */
export type GestureEvent = {
  name: string
  /** Whether the event went to the element that the gesture began on, or to something in it. */
  isOnStart: boolean
  /** Whether it went to the declared target, or to something in it. */
  isOnTarget: boolean
  /** Whether a listener of the page kept the browser from what it does by itself. */
  isPrevented: boolean
  /** The element that got it, by its tag and its id or first class, as `li#tea`. */
  element: string
}

/** Where a drag's target stands against the place it is let go at. */
export type GestureTargetPlace = 'there' | 'moved' | 'gone'

/** The watch over one gesture; it lives in the page until {@link GestureWatch.end}. */
interface GestureWatch {
  /** What was noted until now. */
  read(): GestureEvent[]
  /** Looks at the target by the very element that was found before the gesture, never by its selector. */
  targetPlace(x: number, y: number): GestureTargetPlace
  /** Takes the listeners away and tells what was noted. */
  end(): GestureEvent[]
}

/**
 * In-page function that notes which events of a gesture reach the page, and on which element, until it is told to end.
 *
 * Why it exists: Chrome answers an input whatever the page made of it. Whether the page got a `drop`, and where, only the page itself can tell, and Codebook never says that something happened which the page did not get.
 * Sent by {@link prepareExtensionGesture} into an isolated world, where the page's code neither sees it nor changes what it calls; it must stay self-contained because it is serialized with `toString()`.
 * It listens at the window in the capturing phase, before every listener of the page but those that stand at the window already: one of these that calls `stopImmediatePropagation` keeps an event from it, so an event that it does not know is told as not seen, never as not sent.
 * It hears `dragend` on the dragged element as well: a page that takes the element away, as a list that draws itself anew in `drop`, gets that event there alone.
 * @param from - The element that the gesture begins on.
 * @param to - The target of a drag; `undefined` for a right click.
 * @param names - The events to note.
 * @returns The watch.
 * @example watchGestureInPage(tea, bread, ['dragstart', 'drop']).read() // => [{ name: 'drop', isOnStart: false, isOnTarget: true, isPrevented: true, element: 'b' }]
 */
export function watchGestureInPage(
  from: Element,
  to: Element | undefined,
  names: readonly string[],
): GestureWatch {
  const noted: { event: Event; path: EventTarget[] }[] = []
  let dragged: EventTarget | undefined
  const note = (event: Event): void => {
    // An event that a script of the page made is none of the gesture's; one that passes the window and the dragged element is noted once.
    if (!event.isTrusted || noted.some((known) => known.event === event)) return
    // The path is known only while the event is on its way.
    const path = event.composedPath()
    noted.push({ event, path })
    if (event.type !== 'dragstart') return
    dragged = path[0]
    dragged?.addEventListener('dragend', note, true)
  }
  for (const name of names) addEventListener(name, note, true)
  const nameOf = (target: EventTarget | undefined): string => {
    if (!(target instanceof Element)) return 'the page itself'
    const [firstClass] = target.classList
    const mark = target.id
      ? `#${target.id}`
      : firstClass
        ? `.${firstClass}`
        : ''
    return target.localName + mark
  }
  const read = (): GestureEvent[] =>
    noted.map(({ event, path }) => ({
      name: event.type,
      isOnStart: path.includes(from),
      isOnTarget: to !== undefined && path.includes(to),
      // Read late: the page's listeners run after this one.
      isPrevented: event.defaultPrevented,
      element: nameOf(path[0]),
    }))
  return {
    read,
    targetPlace(x, y) {
      if (!to?.isConnected) return 'gone'
      const isThere = Array.from(to.getClientRects()).some(
        (box) =>
          box.left <= x && x <= box.right && box.top <= y && y <= box.bottom,
      )
      return isThere ? 'there' : 'moved'
    },
    end() {
      for (const name of names) removeEventListener(name, note, true)
      dragged?.removeEventListener('dragend', note, true)
      return read()
    },
  }
}
