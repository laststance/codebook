import assert from 'node:assert/strict'
import { test } from 'node:test'

import { locateClickCentre } from '../utils/locateClickCentre'
import { locateDragInPage, type DragPlaces } from '../utils/locateDragInPage'

/** The visible part of the made-up page. */
const VIEW = { width: 400, height: 300 }
const PAGE_HEIGHT_PX = 2_000

/** Something on the page: where its upper edge lies from the page's own top. Each is 200 pixels wide and 40 high. */
type Placed = { top: number }

/**
 * Runs the in-page function over a made-up page that scrolls as a browser does.
 * @param page.tea - The element to drag.
 * @param page.bread - The element to let it go on.
 * @param page.cover - An element that lies over what is at its place and scrolls with the page.
 * @param page.barHeight - The height of a bar at the lower edge that stays there while the page scrolls.
 * @returns What the caller gets.
 */
function dragOver(page: {
  tea: Placed
  bread: Placed
  cover?: Placed
  barHeight?: number
}): DragPlaces {
  let scrollY = 0
  const scrollTo = (y: number): void => {
    scrollY = Math.min(Math.max(y, 0), PAGE_HEIGHT_PX - VIEW.height)
  }
  const elementAt = ({ top }: Placed) => {
    const box = () => ({ x: 20, y: top - scrollY, width: 200, height: 40 })
    const element = {
      isConnected: true,
      contains: () => false,
      getBoundingClientRect: box,
      getClientRects: () => [box()],
      scrollIntoView({ block }: { block: 'nearest' | 'center' }): void {
        if (block === 'center') scrollTo(top + 20 - VIEW.height / 2)
        else if (top < scrollY) scrollTo(top)
        else if (top + 40 > scrollY + VIEW.height)
          scrollTo(top + 40 - VIEW.height)
      },
      isAt: (y: number) => box().y <= y && y <= box().y + 40,
    }
    return element
  }
  const tea = elementAt(page.tea)
  const bread = elementAt(page.bread)
  // What stands first lies on top.
  const layers = [...(page.cover ? [elementAt(page.cover)] : []), tea, bread]
  const bar = { parentNode: null }
  const body = { parentNode: null }
  const replaced = {
    document: {
      elementFromPoint: (_x: number, y: number) => {
        if (y < 0 || y > VIEW.height) return null
        if (y > VIEW.height - (page.barHeight ?? 0)) return bar
        return layers.find((layer) => layer.isAt(y)) ?? body
      },
    },
    innerWidth: VIEW.width,
    innerHeight: VIEW.height,
  }
  const originals = Object.keys(replaced).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  Object.assign(globalThis, replaced)
  try {
    return locateDragInPage(
      tea as unknown as Element,
      bread as unknown as Element,
      locateClickCentre,
    )
  } finally {
    for (const [name, original] of originals)
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
  }
}

// Value: protects=a drag between two entries that both stand in sight begins and ends in their middle; fails_when=the page is scrolled for it, or a place is another one; no_claim=real layout (extensionGestureRealChrome)
test('a drag between two elements in sight goes from the middle of one to the middle of the other', () => {
  // Act
  const places = dragOver({ tea: { top: 100 }, bread: { top: 200 } })

  // Assert
  assert.deepEqual(places, {
    ready: true,
    start: { x: 120, y: 120 },
    end: { x: 120, y: 220 },
  })
})

// Value: protects=a target just below the visible part can be dragged to: the page goes there by the shortest way, and the start is measured where it stands then; fails_when=the drag is refused, or begins where the start stood before the scroll; no_claim=real scrolling
test('a target just out of sight is brought in by a short scroll, and the start is measured after it', () => {
  // Act
  const places = dragOver({ tea: { top: 400 }, bread: { top: 560 } })

  // Assert
  assert.deepEqual(places, {
    ready: true,
    start: { x: 120, y: 120 },
    end: { x: 120, y: 280 },
  })
})

// Value: protects=a page with a bar at its lower edge does not keep a drag from its target: what the short scroll leaves under the bar is brought into the middle; fails_when=the drag is refused as covered; no_claim=bars that cover the middle
test('a target that the short scroll leaves under a bar is brought into the middle', () => {
  // Act
  const places = dragOver({
    tea: { top: 500 },
    bread: { top: 640 },
    barHeight: 40,
  })

  // Assert
  assert.deepEqual(places, {
    ready: true,
    start: { x: 120, y: 10 },
    end: { x: 120, y: 150 },
  })
})

// Value: protects=two elements that stand in sight together at one scroll alone, with a bar at the lower edge, can be dragged; fails_when=the drag is refused because the middle takes the start out of sight; no_claim=bars at the upper edge
test('a scroll between the shortest one and the middle is found when only that keeps both in sight', () => {
  // Act: at the shortest scroll the bar covers the target, in the middle the start is gone.
  const places = dragOver({
    tea: { top: 100 },
    bread: { top: 260 },
    barHeight: 40,
  })

  // Assert
  assert.deepEqual(places, {
    ready: true,
    start: { x: 120, y: 20 },
    end: { x: 120, y: 180 },
  })
})

// Value: protects=a drag over more than a screen is refused with what the chat needs to choose nearer elements: both places and how much the page shows; fails_when=it is made from a place out of sight, or the refusal says that something covers the target; no_claim=the sentence (extensionGesture)
test('two elements that no scroll shows at once are refused with both places and the size of the visible part', () => {
  // Act
  const places = dragOver({ tea: { top: 400 }, bread: { top: 900 } })

  // Assert
  assert.deepEqual(places, {
    ready: false,
    reason: 'not-seen-at-once',
    about: 'end',
    start: { x: 120, y: -350 },
    end: { x: 120, y: 150 },
    view: { width: 400, height: 300 },
  })
})

// Value: protects=a chat whose drag meets something that lies over one of its ends reads which end that is; fails_when=the drag takes hold of the cover, lets go on it, or the refusal names the other end; no_claim=what covers it
test('a covered end is refused, and the answer names which of the two it is', () => {
  // Act
  const overStart = dragOver({
    tea: { top: 100 },
    bread: { top: 200 },
    cover: { top: 100 },
  })
  const overEnd = dragOver({
    tea: { top: 100 },
    bread: { top: 200 },
    cover: { top: 200 },
  })

  // Assert
  assert.deepEqual(
    [overStart, overEnd].map((places) =>
      places.ready ? 'ready' : `${places.reason} at the ${places.about}`,
    ),
    ['element-obscured at the start', 'element-obscured at the end'],
  )
})
