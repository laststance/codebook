import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { amongShownElements } from '../utils/amongShownElements'
import { configuredDomExpression } from '../utils/configuredDomExpression'

import { closeRealChrome, openRealChromePage } from './utils/realChromePage'

after(closeRealChrome)

/** What Next 16 leaves in the document with Cache Components after a link was followed: the page before, hidden as React hides it, and the page the browser shows. */
const TWO_PAGES = `<!doctype html><html><body>
<main style="display: none !important;"><h1>Orders</h1><p class="note">Saved</p><button type="submit">Next</button></main>
<main><h1>New order</h1><p class="note">Waiting</p><button type="submit">Send</button></main>
<dialog style="display: none"><button type="reset">Close</button></dialog>
</body></html>`

/** Reads conditions and a click target as a run does. */
async function readingOf(
  page: NonNullable<Awaited<ReturnType<typeof openRealChromePage>>>,
  conditions: Parameters<typeof configuredDomExpression>[0],
  selector?: string,
): Promise<unknown> {
  const { result } = await page.cdp.request('Runtime.evaluate', {
    expression: amongShownElements(
      configuredDomExpression(conditions, selector),
    ),
    returnByValue: true,
  })
  return result.value
}

// Value: protects=an operation finds the one button on the screen in an application that keeps the pages before; fails_when=the button of the hidden page counts, and the selector is refused as not unique; no_claim=what Next itself writes, which a run in the QA machine shows; real headless Chrome
test('a selector that names one button on the screen is not disturbed by the page before that React keeps hidden', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, TWO_PAGES)
  if (!page) return

  // Act
  const answer = await readingOf(page, [], 'button[type=submit]')

  // Assert
  assert.equal((answer as { ready: boolean }).ready, true)
})

// Value: protects=a result is told as seen only when the learner can see it; fails_when=the text of the hidden page before proves the result of the page that stands
test('a text that only the hidden page before holds proves no result', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, TWO_PAGES)
  if (!page) return

  // Act
  const hidden = await readingOf(page, [
    { kind: 'text', selector: 'p.note', equals: 'Saved' },
  ])
  const shown = await readingOf(page, [
    { kind: 'text', selector: 'p.note', equals: 'Waiting' },
  ])

  // Assert
  assert.deepEqual(
    [hidden, shown].map((answer) => (answer as { ready: boolean }).ready),
    [false, true],
  )
})

// Value: protects=a box the application hides in its own way is told as before, with the reason a chat can act on; fails_when=it reads as missing from the page
test('a control the application hides itself is found and named as not visible', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, TWO_PAGES)
  if (!page) return

  // Act
  const answer = await readingOf(page, [], 'button[type=reset]')

  // Assert
  assert.deepEqual(answer, {
    ready: false,
    failure: { reason: 'click-target-not-visible' },
  })
})

// Value: protects=a page with a field named like a property of the document's elements is read, not hung; fails_when=the way up from a form takes the form's own field for the box around it, and the page stands still for good
test('a form with a field named parentElement is read like any other', async (context) => {
  // Arrange
  const page = await openRealChromePage(
    context,
    '<!doctype html><form><input name="parentElement"><button type="submit">Send</button></form>',
  )
  if (!page) return

  // Act
  const answer = await readingOf(page, [], 'button[type=submit]')

  // Assert
  assert.equal((answer as { ready: boolean }).ready, true)
})
