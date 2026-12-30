import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'

import { isFrameAtPoint } from '../utils/isFrameAtPoint'

/** Something of a made-up page, with what an open shadow root of it shows at the place. */
type Shown = { localName: string; shadowRoot?: ReturnType<typeof rootOf> }

/** A document or a shadow root that shows one element at every place. */
const rootOf = (shown: Shown | null) => ({ elementFromPoint: () => shown })

/** Asks for one place of a page that shows the element there; the document of Node comes back at the end of the test. */
function isFrameOver(context: TestContext, shown: Shown | null): boolean {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  context.after(() => {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  Reflect.set(globalThis, 'document', rootOf(shown))
  return isFrameAtPoint(80, 120)
}

// Value: protects=a gesture that ends in a frame is told as unseen, and one on the page itself never is; fails_when=a frame is taken for an element of the page, or an element for a frame; no_claim=a frame below something else (it gets nothing)
test('a frame is told from an element of the page, and from a place without any', (context) => {
  // Act
  const answers = [
    isFrameOver(context, { localName: 'iframe' }),
    isFrameOver(context, { localName: 'div' }),
    isFrameOver(context, null),
  ]

  // Assert
  assert.deepEqual(answers, [true, false, false])
})

// Value: protects=a frame that a content script draws in its open shadow root is seen too; fails_when=the host of the root is taken for what stands there; no_claim=closed roots
test('a frame in an open shadow root is found below its host', (context) => {
  // Arrange: the inner host shows nothing deeper, and names itself, as a browser does.
  const innerHost: Shown = { localName: 'app-panel' }
  innerHost.shadowRoot = rootOf(innerHost)

  // Act
  const answers = [
    isFrameOver(context, {
      localName: 'app-root',
      shadowRoot: rootOf({ localName: 'iframe' }),
    }),
    isFrameOver(context, {
      localName: 'app-root',
      shadowRoot: rootOf(innerHost),
    }),
  ]

  // Assert
  assert.deepEqual(answers, [true, false])
})
