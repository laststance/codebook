import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import {
  prepareRepositoryInputs,
  writeTextInput,
} from '../utils/prepareRepositoryInputs'

import { readPage, sendOperation } from './utils/realChromeOperations'
import {
  closeRealChrome,
  openRealChromePage,
  type RealChromePage,
} from './utils/realChromePage'

after(closeRealChrome)

/** A form with a search field at its top and the other fields 1,500 px down, in a page that scrolls smoothly by its own CSS and counts its scroll events. */
const LONG_FORM = `<!doctype html><html><head><style>
html { scroll-behavior: smooth }
body { margin: 0; height: 4000px }
.below { position: absolute; top: 1500px; left: 0; display: grid; gap: 8px }
</style></head><body>
<input id="search" type="search">
<div class="below">
<input id="title" type="text">
<textarea id="body"></textarea>
<input id="price" type="number">
<select id="mood"><option value="calm">Calm</option><option value="glad">Glad</option></select>
<button id="open" onclick="this.textContent = 'opened'">Open</button>
</div>
<script>window.scrolls = 0; addEventListener('scroll', () => { window.scrolls += 1 })</script>
</body></html>`

/** Says whether the middle of an element lies inside the viewport. */
const isInView = (page: RealChromePage, selector: string): Promise<unknown> =>
  readPage(
    page,
    `(() => { const { y, height } = document.querySelector('${selector}').getBoundingClientRect(); return y + height / 2 >= 0 && y + height / 2 < innerHeight })()`,
  )

/** Gives the page the frames in which it hears of a scroll that was made. */
const afterTwoFrames = (page: RealChromePage): Promise<unknown> =>
  page.cdp.request('Runtime.evaluate', {
    expression: `new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`,
    awaitPromise: true,
  })

// Value: protects=a chat can fill in the title of a long form as it can press a button below it; fails_when=a field below the fold is hit-tested where it lies and refused as obscured (the first look at a Laravel page, 2026-12-28), or the page's smooth scrolling still moves it at the hit test; no_claim=a field inside a scrolled panel that is itself in view
test('a text goes into a field 1,500 px down the page, which is then in view, at once and key by key', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, LONG_FORM)
  if (!page) return
  const wasInView = await isInView(page, '#title')

  // Act
  const atOnce = await sendOperation(page, {
    kind: 'text',
    title: 'Title',
    selector: '#title',
    text: 'A quiet day',
  })
  const isTitleInView = await isInView(page, '#title')
  await readPage(page, `scrollTo({ top: 0, behavior: 'instant' })`)
  const keyByKey = await sendOperation(page, {
    kind: 'text',
    title: 'Body',
    selector: '#body',
    text: 'Rain',
    typing: { everyMs: 30 },
  })

  // Assert
  assert.equal(wasInView, false)
  assert.equal(atOnce, 'sent')
  assert.equal(isTitleInView, true)
  assert.equal(keyByKey, 'sent')
  assert.equal(await isInView(page, '#body'), true)
  assert.deepEqual(
    await readPage(
      page,
      `[document.querySelector('#title').value, document.querySelector('#body').value]`,
    ),
    ['A quiet day', 'Rain'],
  )
})

// Value: protects=the inputs a run prepares before its click reach a field below the fold too; fails_when=only the operations of a version 3 run scroll; no_claim=the popup of a Chrome extension, whose executor sends the same page function
test('a prepared input goes into a field 1,500 px down the page', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, LONG_FORM)
  if (!page) return

  // Act
  await prepareRepositoryInputs(
    page.cdp,
    [
      { selector: '#search', text: 'order' },
      { selector: '#title', text: 'A quiet day' },
    ],
    [page.origin],
    () => {},
  )

  // Assert
  assert.deepEqual(
    await readPage(
      page,
      `[document.querySelector('#search').value, document.querySelector('#title').value]`,
    ),
    ['order', 'A quiet day'],
  )
})

// Value: protects=an app that loads or hides something on a scroll sees none that the learner's question did not need; fails_when=a field that is in view already is scrolled to the middle all the same; no_claim=none
test('a field that is in view takes its text where it is, and the page hears of no scroll', async (context) => {
  // Arrange: the title stands 100 px below the top of the viewport, far from its middle.
  const page = await openRealChromePage(context, LONG_FORM)
  if (!page) return
  await readPage(page, `scrollTo({ top: 1400, behavior: 'instant' })`)
  await afterTwoFrames(page)
  await readPage(page, 'window.scrolls = 0')

  // Act
  const result = await sendOperation(page, {
    kind: 'text',
    title: 'Title',
    selector: '#title',
    text: 'A quiet day',
  })
  await afterTwoFrames(page)

  // Assert
  assert.equal(result, 'sent')
  assert.deepEqual(await readPage(page, '[scrollY, window.scrolls]'), [1400, 0])
})

// Value: protects=no text goes into a field that a person could not reach, and the chat reads which of the two it is; fails_when=the scroll replaces the hit test, or a field nobody can scroll to is called covered; no_claim=none
test('a field below the fold that something covers after the scroll, and one that no scroll reaches, are refused without a text', async (context) => {
  // Arrange
  const page = await openRealChromePage(
    context,
    `<!doctype html><body style="margin:0;height:4000px">
<input id="covered" style="position:absolute;top:1500px"><input id="away" style="position:absolute;left:-9999px">
<div style="position:fixed;inset:0">a dialog</div></body>`,
  )
  if (!page) return
  const write = (selector: string): Promise<string> =>
    sendOperation(page, { kind: 'text', title: 'Title', selector, text: 'x' })

  // Act
  const covered = await write('#covered')
  const away = await write('#away')

  // Assert
  assert.equal(
    covered,
    'INPUT_NOT_ACCEPTED: Operation 1 (Title) was not sent: Operation 1 (Title) focus failed: input-obscured',
  )
  assert.equal(
    away,
    'INPUT_NOT_ACCEPTED: Operation 1 (Title) was not sent: Operation 1 (Title) focus failed: input-outside-viewport',
  )
  assert.deepEqual(
    await readPage(
      page,
      `[document.querySelector('#covered').value, document.querySelector('#away').value]`,
    ),
    ['', ''],
  )
})

// Value: protects=a text that arrived is not told as one the field does not read; fails_when=the check after the text calls a field obscured because the app scrolled away from it, or scrolls the learner back; no_claim=an app that covers or empties the field
test('a field that the app scrolls away from while it takes the text is still read, where it lies', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, LONG_FORM)
  if (!page) return
  await readPage(
    page,
    `document.querySelector('#title').addEventListener('input', () => scrollTo({ top: 0, behavior: 'instant' })); 0`,
  )

  // Act
  const written = await writeTextInput(
    page.cdp,
    { selector: '#title', text: 'A quiet day' },
    [page.origin],
    () => {},
    'Input 1',
  ).then(
    () => 'written',
    (error: Error) => error.message,
  )

  // Assert
  assert.equal(written, 'written')
  assert.equal(await isInView(page, '#title'), false)
})

// Value: protects=the neighbours of a typed text go on reaching a control 1,500 px down; fails_when=one of them starts to hit-test its control where it lies; no_claim=that the recorded picture shows a number or a choice, which is set without a scroll
test('a number, a choice, a key and a click reach a control 1,500 px down the page', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, LONG_FORM)
  if (!page) return
  const fromTheTop = async (
    operation: Parameters<typeof sendOperation>[1],
  ): Promise<string> => {
    await readPage(page, `scrollTo({ top: 0, behavior: 'instant' })`)
    return sendOperation(page, operation)
  }

  // Act
  const results = [
    await fromTheTop({
      kind: 'text',
      title: 'Price',
      selector: '#price',
      text: '12',
    }),
    await fromTheTop({
      kind: 'choose',
      title: 'Mood',
      selector: '#mood',
      value: 'glad',
    }),
    await fromTheTop({
      kind: 'press',
      title: 'Open with the keyboard',
      selector: '#open',
      key: 'Enter',
      after: [{ kind: 'text', selector: '#open', equals: 'opened' }],
    }),
    await fromTheTop({ kind: 'click', title: 'Open', selector: '#open' }),
  ]

  // Assert
  assert.deepEqual(results, ['sent', 'sent', 'sent', 'sent'])
  assert.deepEqual(
    await readPage(
      page,
      `[document.querySelector('#price').value, document.querySelector('#mood').value, document.querySelector('#open').textContent]`,
    ),
    ['12', 'glad', 'opened'],
  )
})
