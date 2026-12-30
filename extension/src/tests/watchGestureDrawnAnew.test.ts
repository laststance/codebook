// The watch over a gesture where the page puts other elements in the place of the declared ones; what it notes otherwise stands in the tests of the real Chrome (extensionGestureRealChrome).
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { watchGestureInPage } from '../utils/watchGestureInPage'

/** One element of the made-up page; its selector is its id. */
class FakeElement {
  isConnected = true
  readonly classList: string[] = []

  constructor(
    readonly localName: string,
    readonly id: string,
    readonly top = 0,
  ) {}

  /** How many elements of the page this one's selector names. */
  sameNamed = 1

  matches(selector: string): boolean {
    return selector === `#${this.id}`
  }

  getRootNode() {
    return {
      querySelectorAll: () => Array.from({ length: this.sameNamed }),
    }
  }

  /** 200 pixels wide and 40 high. */
  getClientRects() {
    return [{ left: 20, right: 220, top: this.top, bottom: this.top + 40 }]
  }

  /** An event that goes to the element of the real page would find it on the way; this one only listens. */
  addEventListener(): void {}
  removeEventListener(): void {}
}

/** Makes a window that hands each event to the watch, with the elements on its way. @returns What sends an event. */
function fakeWindow(context: TestContext) {
  const heard = new Map<string, (event: Record<string, unknown>) => void>()
  const replaced = {
    Element: FakeElement,
    addEventListener: (
      name: string,
      listener: (event: Record<string, unknown>) => void,
    ) => heard.set(name, listener),
    removeEventListener: (name: string) => heard.delete(name),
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
  return (type: string, path: FakeElement[]): void =>
    heard.get(type)?.({
      type,
      isTrusted: true,
      defaultPrevented: false,
      composedPath: () => path,
    })
}

/** Begins the watch over a drag from Tea to Bread. */
const watchDrag = (tea: FakeElement, bread: FakeElement) =>
  watchGestureInPage(
    tea as unknown as Element,
    bread as unknown as Element,
    ['pointerdown', 'dragstart', 'drop'],
    { from: '#tea', to: '#bread' },
  )

// Value: protects=a list that draws its rows anew as the pointer comes, or at each move over it, is not told as if another row had been dragged or had got the drop; fails_when=a row that stands for the declared one reads as another; no_claim=whether the page then does what the learner asks
test('an element that the page has drawn anew counts as the declared one', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const [tea, bread] = [
    new FakeElement('li', 'tea'),
    new FakeElement('li', 'bread'),
  ]
  const watch = watchDrag(tea, bread)

  // Act
  tea.isConnected = false
  send('pointerdown', [new FakeElement('li', 'tea')])
  bread.isConnected = false
  send('drop', [new FakeElement('li', 'bread')])

  // Assert
  assert.deepEqual(
    watch.end().map(({ name, isOnStart, isOnTarget }) => ({
      name,
      isOnStart,
      isOnTarget,
    })),
    [
      { name: 'pointerdown', isOnStart: true, isOnTarget: false },
      { name: 'drop', isOnStart: false, isOnTarget: true },
    ],
  )
})

// Value: protects=a row that the page replaced by two of the same selector is not told as the declared one: nobody can say which it was; fails_when=any element that the selector names counts once the declared one is gone; no_claim=a selector that names two elements at the start (refused, extensionGestureRealChrome)
test('one of two elements that share the selector of the declared one does not count as it', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const tea = new FakeElement('li', 'tea')
  const watch = watchDrag(tea, new FakeElement('li', 'bread'))
  const cover = new FakeElement('div', 'tea')
  cover.sameNamed = 2

  // Act
  tea.isConnected = false
  send('pointerdown', [cover])

  // Assert
  assert.deepEqual(
    watch.end().map(({ element, isOnStart }) => ({ element, isOnStart })),
    [{ element: 'div#tea', isOnStart: false }],
  )
})

// Value: protects=something that lies over the declared element, or stands where it was, is never taken for it: the learner reads what was dragged instead; fails_when=a second element of the same selector counts while the declared one is still on the page, or any element does once it is gone; no_claim=which sentence tells it (extensionGestureRealChrome)
test('another element is not the declared one, whether that one still stands or not', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const [tea, bread] = [
    new FakeElement('li', 'tea'),
    new FakeElement('li', 'bread'),
  ]
  const watch = watchDrag(tea, bread)

  // Act
  send('pointerdown', [new FakeElement('li', 'tea')])
  tea.isConnected = false
  send('dragstart', [new FakeElement('div', 'cover')])

  // Assert
  assert.deepEqual(
    watch.end().map(({ element, isOnStart }) => ({ element, isOnStart })),
    [
      { element: 'li#tea', isOnStart: false },
      { element: 'div#cover', isOnStart: false },
    ],
  )
})

// Value: protects=a row that is dragged by its handle is no other element: the browser drags the row, as the page means it; fails_when=each drag by a handle is told as a wrong one; no_claim=a row whose handle was not pressed
test('a row that goes with the handle that was pressed counts as dragged from there', (context) => {
  // Arrange
  const send = fakeWindow(context)
  const [handle, row, other] = [
    new FakeElement('span', 'tea'),
    new FakeElement('li', 'row'),
    new FakeElement('li', 'other'),
  ]
  const watch = watchDrag(handle, new FakeElement('li', 'bread'))

  // Act
  send('pointerdown', [handle, row])
  send('dragstart', [row])
  send('dragstart', [other])

  // Assert
  assert.deepEqual(
    watch.end().map(({ element, isOnStart }) => ({ element, isOnStart })),
    [
      { element: 'span#tea', isOnStart: true },
      { element: 'li#row', isOnStart: true },
      { element: 'li#other', isOnStart: false },
    ],
  )
})

// Value: protects=a drag is let go on what was put in the target's place only where that stands: the caller learns of the new element what it learns of the old one; fails_when=the old element answers for the new one; no_claim=how the new one is found (extensionGesture)
test('the element in the place of the target is asked for by itself', (context) => {
  // Arrange
  fakeWindow(context)
  const bread = new FakeElement('li', 'bread', 100)
  const watch = watchDrag(new FakeElement('li', 'tea'), bread)
  const placeOf = (element: FakeElement) =>
    watch.targetPlace(120, 120, element as unknown as Element)

  // Act
  bread.isConnected = false
  const places = [
    watch.targetPlace(120, 120),
    placeOf(new FakeElement('li', 'bread', 100)),
    placeOf(new FakeElement('li', 'bread', 300)),
  ]

  // Assert
  assert.deepEqual(places, ['gone', 'there', 'moved'])
})
