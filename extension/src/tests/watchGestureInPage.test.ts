import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { watchGestureInPage } from '../utils/watchGestureInPage'

type Listener = (event: Record<string, unknown>) => void

/** Keeps the listeners of the window or of one element. */
class FakeTarget {
  private readonly heard = new Map<string, Set<Listener>>()

  addEventListener(name: string, listener: Listener): void {
    this.heard.set(name, (this.heard.get(name) ?? new Set()).add(listener))
  }

  removeEventListener(name: string, listener: Listener): void {
    this.heard.get(name)?.delete(listener)
  }

  hear(event: Record<string, unknown>): void {
    for (const listener of this.heard.get(String(event.type)) ?? [])
      listener(event)
  }
}

/** One element of the made-up page. */
class FakeElement extends FakeTarget {
  isConnected = true
  box = { left: 20, right: 220, top: 100, bottom: 140 }

  constructor(
    readonly localName: string,
    readonly id = '',
    readonly classList: string[] = [],
  ) {
    super()
  }

  getClientRects(): unknown[] {
    return [this.box]
  }
}

/**
 * Makes a window whose events go to it first and then to the element, as those of a browser do; an element that was taken away gets its event alone.
 * @param context - The test; the replaced globals come back at its end.
 * @returns What sends an event to an element.
 */
function fakeWindow(context: TestContext) {
  const page = new FakeTarget()
  const replaced = {
    Element: FakeElement,
    addEventListener: page.addEventListener.bind(page),
    removeEventListener: page.removeEventListener.bind(page),
  }
  const originals = Object.keys(replaced).map(
    (name) =>
      [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  )
  context.after(() => {
    for (const [name, original] of originals)
      if (original) Object.defineProperty(globalThis, name, original)
      else Reflect.deleteProperty(globalThis, name)
  })
  Object.assign(globalThis, replaced)
  return (
    type: string,
    path: unknown[],
    more: { isTrusted?: boolean } = {},
  ) => {
    let isOnItsWay = true
    const [target] = path
    const event: Record<string, unknown> = {
      type,
      isTrusted: true,
      defaultPrevented: false,
      // A browser knows the path only while the event is on its way.
      composedPath: () => (isOnItsWay ? path : []),
      ...more,
    }
    const isOnPage = !(target instanceof FakeElement) || target.isConnected
    if (isOnPage) page.hear(event)
    if (target instanceof FakeElement) target.hear(event)
    isOnItsWay = false
    return event
  }
}

/** Begins the watch over made-up elements. */
const watchOver = (
  from: FakeElement,
  to: FakeElement | undefined,
  names: readonly string[],
) =>
  watchGestureInPage(
    from as unknown as Element,
    to as unknown as Element | undefined,
    names,
  )

const DRAG_EVENTS = ['dragstart', 'drop', 'dragend', 'pointerup']

// Value: protects=the end of a drag is known also of a page that takes the dragged element away in drop, as a list that draws itself anew: its dragend reaches that element alone, and the learner is told what the page read there; fails_when=the end is not seen, or is counted twice where the element stays; no_claim=Chrome's own order (extensionGestureRealChrome)
test('the end of a drag is noted once, whether the dragged element is still on the page or not', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const [stays, goes, bread] = [
    new FakeElement('li', 'tea'),
    new FakeElement('li', 'milk'),
    new FakeElement('li', 'bread'),
  ]
  const overStaying = watchOver(stays, bread, DRAG_EVENTS)
  const overGoing = watchOver(goes, bread, DRAG_EVENTS)

  // Act
  send('dragstart', [stays])
  send('dragend', [stays])
  const ofStaying = overStaying.end()
  send('dragstart', [goes])
  goes.isConnected = false
  send('dragend', [goes])
  const ofGoing = overGoing.end().filter(({ element }) => element === 'li#milk')

  // Assert
  assert.deepEqual(
    [ofStaying, ofGoing].map((events) => events.map(({ name }) => name)),
    [
      ['dragstart', 'dragend'],
      ['dragstart', 'dragend'],
    ],
  )
})

// Value: protects=what the learner reads of a gesture is what the page got of it: on which element, and whether the page kept the browser from its own answer; fails_when=an event is told of the wrong element, a listener that prevents it afterwards is missed, or an event that a script of the page made counts as the gesture's; no_claim=the sentences (extensionGesture)
test('each event is noted with the element that got it and with what the page made of it', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const list = new FakeElement('ul', '', ['shelf', 'wide'])
  const tea = new FakeElement('li', 'tea')
  const bread = new FakeElement('li', 'bread')
  const label = new FakeElement('b')
  const watch = watchOver(tea, bread, DRAG_EVENTS)

  // Act
  const start = send('dragstart', [tea, list])
  start.defaultPrevented = true
  send('drop', [label, bread, list])
  send('drop', [bread, list], { isTrusted: false })
  send('pointerup', [list])
  send('pointerup', [{}])

  // Assert
  assert.deepEqual(watch.read(), [
    {
      name: 'dragstart',
      isOnStart: true,
      isOnTarget: false,
      isPrevented: true,
      element: 'li#tea',
    },
    {
      name: 'drop',
      isOnStart: false,
      isOnTarget: true,
      isPrevented: false,
      element: 'b',
    },
    {
      name: 'pointerup',
      isOnStart: false,
      isOnTarget: false,
      isPrevented: false,
      element: 'ul.shelf',
    },
    {
      name: 'pointerup',
      isOnStart: false,
      isOnTarget: false,
      isPrevented: false,
      element: 'the page itself',
    },
  ])
})

// Value: protects=a later drag of the page, by the learner or by another operation, is not written to this one, and nothing of Codebook stays in the page; fails_when=a listener is left at the window or at the dragged element; no_claim=the isolated world
test('nothing is noted once the watch has ended', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const tea = new FakeElement('li', 'tea')
  const watch = watchOver(tea, undefined, DRAG_EVENTS)
  send('dragstart', [tea])

  // Act
  watch.end()
  send('drop', [tea])
  tea.isConnected = false
  send('dragend', [tea])

  // Assert
  assert.deepEqual(
    watch.read().map(({ name }) => name),
    ['dragstart'],
  )
})

// Value: protects=a drag is let go where its target stands, moved or not, and never where the page has put something else in its place; fails_when=a target that is gone reads as there, or one that made room as gone; no_claim=what the drag does with the answer (extensionGesture)
test('the target of a drag reads as there, moved or gone, by the very element that was found', (context) => {
  // Arrange
  fakeWindow(context)
  const bread = new FakeElement('li', 'bread')
  const watch = watchOver(new FakeElement('li', 'tea'), bread, DRAG_EVENTS)
  const middle = [120, 120] as const

  // Act
  const before = watch.targetPlace(...middle)
  bread.box = { left: 20, right: 220, top: 150, bottom: 190 }
  const afterItMadeRoom = watch.targetPlace(...middle)
  bread.isConnected = false
  const afterItWasReplaced = watch.targetPlace(...middle)

  // Assert
  assert.deepEqual(
    [before, afterItMadeRoom, afterItWasReplaced],
    ['there', 'moved', 'gone'],
  )
})
