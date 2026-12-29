import assert from 'node:assert/strict'
import { after, before, test, type TestContext } from 'node:test'

import { studyHtml, type StudyViewMessage } from '../ui/studyHtml'

import { openHelpPage, type HelpPage } from './utils/helpPage'
import { closeRealChrome } from './utils/realChromePage'
import { shownPageReplay } from './utils/shownPageReplay'

type Recording = NonNullable<StudyViewMessage['recording']>
type Operation = Recording['operations'][number]

/** What the extension tells the strip while a page's recording is open, 10 s long. */
let pageReplay: StudyViewMessage & { recording: Recording }

before(async () => {
  const shown = await shownPageReplay()
  assert.ok(shown.recording)
  pageReplay = {
    ...shown,
    playbackPanelVisible: true,
    recording: {
      ...shown.recording,
      readiness: 'ready',
      mode: 'paused',
      presentedMs: 500,
      range: { startMs: 0, endMs: 10_000, endKnown: true },
    },
  }
})
after(closeRealChrome)

/** Makes the operations of a run by the moments their inputs were sent at; one without a moment never was. */
const sentAt = (...moments: (number | undefined)[]): Operation[] =>
  moments.map((atMs, index) => ({
    index: index + 1,
    total: moments.length,
    kind: 'click',
    title: `Press ${index + 1}`,
    state: atMs === undefined ? 'pending' : 'done',
    atMs,
  }))

/** Shows a page's replay with these operations in the strip. @example await showOperations(page, sentAt(1_000), 500) */
const showOperations = (
  page: HelpPage,
  operations: Operation[],
  presentedMs: number,
): Promise<void> =>
  page.receive({
    ...pageReplay,
    recording: { ...pageReplay.recording, operations, presentedMs },
  })

/** Opens the strip with these operations at a width. */
async function openStrip(
  context: TestContext,
  widthPx: number,
  operations: Operation[],
): Promise<HelpPage | undefined> {
  const page = await openHelpPage(context, studyHtml('moments'))
  if (!page) return undefined
  await page.resize(widthPx, 220)
  await showOperations(page, operations, 500)
  return page
}

/** Presses the mark that stands for several operations, and gives what the page says of it. */
async function pressGathered(page: HelpPage): Promise<unknown> {
  await page.click('[data-operation-group]')
  return page.read(`document.querySelector('#operation-status').textContent`)
}

/** Names the operations of the mark that has the keyboard; `null` while no mark has it. */
const focusedMark = (page: HelpPage): Promise<unknown> =>
  page.read(
    `(() => { const { operationGroup, operationMark } = document.activeElement.dataset; return operationGroup ?? operationMark ?? null })()`,
  )

// protects=a learner who asks what became of the operations a failed run never reached: each press of their common mark names the next one; fails_when=the mark names the first of them again and again, because a press moves nothing; no_claim=where the marks stand (placeOperationMarks.test.ts)
test('presses of a mark that gathers operations that were never sent name one after the other, and then the first again', async (context) => {
  // Arrange: operations 3 to 5 stand at the end of the row, where two lines hold 3 and the gathered 4 and 5.
  const page = await openStrip(
    context,
    900,
    sentAt(1_000, 2_000, undefined, undefined, undefined),
  )
  if (!page) return
  const gathered = await page.read(
    `document.querySelector('[data-operation-group]').dataset.operationGroup`,
  )

  // Act
  const named: unknown[] = []
  for (let press = 0; press < 3; press++) named.push(await pressGathered(page))

  // Assert
  assert.equal(gathered, '4 5')
  assert.deepEqual(named, [
    'Operation 4 was not sent, so there is no moment to show',
    'Operation 5 was not sent, so there is no moment to show',
    'Operation 4 was not sent, so there is no moment to show',
  ])
})

// protects=the same learner where the mark also gathers an operation that was sent: they reach each one, and the replay goes to the one with a moment; fails_when=the presses end at the first one that was never sent, or skip the sent one afterwards; no_claim=what the host shows of the moment
test('presses of a mark that gathers sent and unsent operations go through all of them and move the replay to the sent one', async (context) => {
  // Arrange: the end of the row holds operation 1 above, and 2 with the unsent 3 and 4 below.
  const operations = sentAt(9_990, 9_995, undefined, undefined)
  const page = await openStrip(context, 900, operations)
  if (!page) return
  const gathered = await page.read(
    `document.querySelector('[data-operation-group]').dataset.operationGroup`,
  )

  // Act
  const named = [await pressGathered(page)]
  await showOperations(page, operations, 9_995)
  for (let press = 0; press < 4; press++) named.push(await pressGathered(page))
  const seeks = await page.read(
    `window.sent.filter(({ type, action }) => type === 'playback' && action === 'seek').map(({ positionMs }) => positionMs)`,
  )

  // Assert
  assert.equal(gathered, '2 3 4')
  assert.deepEqual(named, [
    'Moved to operation 2',
    'Operation 3 was not sent, so there is no moment to show',
    'Operation 4 was not sent, so there is no moment to show',
    'Moved to operation 2',
    'Operation 3 was not sent, so there is no moment to show',
  ])
  assert.deepEqual(seeks, [9_995, 9_995])
})

// protects=a keyboard user whose panel gets narrower: they go on at the operation they stood at; fails_when=the keyboard falls to the page's body when their mark is gathered into another one; no_claim=when an editor resizes a panel
test('the keyboard stays with an operation when a narrower panel gathers its mark into another one, and when a wider one shows it by itself again', async (context) => {
  // Arrange: at 1,300 px each of the three has a mark of its own.
  const page = await openStrip(context, 1300, sentAt(4_000, 4_250, 4_500))
  if (!page) return
  await page.focus('[data-operation-mark="3"]')
  const wide = await focusedMark(page)

  // Act
  await page.resize(420, 220)
  await page.read(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  )
  const narrow = await focusedMark(page)
  await page.resize(1300, 220)
  await page.read(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  )
  const wideAgain = await focusedMark(page)

  // Assert
  assert.equal(wide, '3')
  assert.equal(narrow, '2 3')
  assert.equal(wideAgain, '3')
})

/** Makes the panel narrow, where marks 2 and 3 of {@link sentAt}(4_000, 4_250, 4_500) are one, and wide again. @returns Which mark has the keyboard each time. */
async function narrowAndWiden(page: HelpPage): Promise<unknown[]> {
  const marks: unknown[] = []
  for (const widthPx of [420, 1300]) {
    await page.resize(widthPx, 220)
    await page.read(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    )
    marks.push(await focusedMark(page))
  }
  return marks
}

// Value: protects=a keyboard user who pressed one operation and went on to the next with Tab before the panel changed its width: Enter moves the replay to the one they stand at; fails_when=the operation pressed last takes the keyboard once the common mark is two again; no_claim=when an editor resizes a panel
test('an operation the learner went on to with Tab keeps the keyboard when marks gather and separate, not the one they pressed before', async (context) => {
  // Arrange: operation 2 was pressed and its moment is shown; the keyboard is at operation 3.
  const operations = sentAt(4_000, 4_250, 4_500),
    page = await openStrip(context, 1300, operations)
  if (!page) return
  await page.click('[data-operation-mark="2"]')
  await showOperations(page, operations, 4_250)
  await page.press('Tab')

  // Act
  const marks = await narrowAndWiden(page)
  await page.press('Enter')

  // Assert
  assert.deepEqual(marks, ['2 3', '3'])
  assert.equal(
    await page.read(`document.querySelector('#operation-status').textContent`),
    'Moved to operation 3',
  )
})

// Value: protects=the same learner who goes through a common mark with Enter: they stand at the operation the last press named; fails_when=the keyboard goes back to the one it stood at before the marks were gathered; no_claim=when an editor resizes a panel
test('a press of a common mark takes the keyboard along to the operation it goes to', async (context) => {
  // Arrange: the keyboard stood at operation 2 as the panel got narrow.
  const operations = sentAt(4_000, 4_250, 4_500),
    page = await openStrip(context, 1300, operations)
  if (!page) return
  await page.focus('[data-operation-mark="2"]')
  await page.resize(420, 220)
  await page.read(
    'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
  )

  // Act
  await page.press('Enter')
  await showOperations(page, operations, 4_250)
  await page.press('Enter')
  await showOperations(page, operations, 4_500)
  const [, wide] = await narrowAndWiden(page)

  // Assert
  assert.equal(wide, '3')
})

// protects=a learner who hears the page and one who points at it: the operation says where the application sent its visit; fails_when=the tooltip or the accessible name leaves it out
test('the mark of a visit that was sent on says where, to the pointer and to a screen reader', async (context) => {
  // Arrange
  const [visit] = sentAt(1_000)
  const page = await openStrip(context, 900, [
    {
      ...visit!,
      kind: 'open',
      title: 'Open the orders',
      redirected:
        '/orders answered with status 307 and sent the browser to /sign-in',
    },
  ])
  if (!page) return

  // Act
  const mark = await page.read(
    `(() => { const mark = document.querySelector('[data-operation-mark]'); return [mark.title, mark.getAttribute('aria-label')] })()`,
  )

  // Assert
  assert.deepEqual(mark, [
    '1 · open · Open the orders · /orders answered with status 307 and sent the browser to /sign-in',
    'Operation 1 of 1, open, Open the orders, at 1.00 s, done, /orders answered with status 307 and sent the browser to /sign-in',
  ])
})
