import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

import { studyHtml, type StudyViewMessage } from '../ui/studyHtml'

import { workspaceHarness } from './studyWorkspaceHarness'
import {
  openExtensionReplay,
  writeExtensionHistoryFor,
} from './utils/extensionWorkspaceHarness'
import { openHelpPage, type HelpPage } from './utils/helpPage'
import { closeRealChrome } from './utils/realChromePage'
import { realProcessStart } from './utils/realProcessStart'
import { lastView } from './utils/twoStopNodeHistory'

/** What the extension tells its panes while an Extension replay without a pause stands at its first operation, and at a picture. */
let atOperation: StudyViewMessage
let studyId = ''

before(async () => {
  await realProcessStart(process.pid)
  const harness = await workspaceHarness()
  try {
    const written = await writeExtensionHistoryFor(harness, [
      { at: 0, type: 'frame', kind: 'stream', salt: 'a' },
      { at: 1_000, type: 'operation', index: 1, title: 'Open the list' },
      { at: 1_050, type: 'operation-end', index: 1 },
      { at: 6_000, type: 'operation', index: 2, title: 'Save' },
      { at: 6_050, type: 'operation-end', index: 2, outcome: 'failed' },
      { at: 10_000, type: 'result' },
    ])
    studyId = written.studyId
    await openExtensionReplay(harness, studyId)
    const shown = lastView(harness)
    assert.ok(shown?.nodeHistorySection?.operations)
    atOperation = { ...shown, playbackPanelVisible: true }
  } finally {
    await harness.close()
  }
})
after(closeRealChrome)

/** Reads the marks above the timeline as a learner and a screen reader get them. */
const readMarks = (page: HelpPage): Promise<unknown> =>
  page.read(
    `Array.from(document.querySelectorAll('[data-operation-mark]')).map((mark) => ({ text: mark.textContent.trim(), state: mark.dataset.state, name: mark.getAttribute('aria-label'), isShown: mark.getAttribute('aria-current') }))`,
  )

// Value: protects=a learner sees what was done above the timeline of an Extension replay as above that of a page, and a press goes there; fails_when=the row stays empty for such a replay, a mark reads as a stop or hides that its operation failed, a second line repeats what the line for the moment says and is cut by the panel's edge, or a press asks for another event; no_claim=what the host then shows (studyWorkspaceExtensionOperations.test.ts)
test("an Extension replay has its operations as marks above the timeline, and a press selects the operation's event", async (context) => {
  // Arrange
  const page = await openHelpPage(context, studyHtml('moments'))
  if (!page) return
  await page.resize(1_300, 240)

  // Act
  await page.receive(atOperation)
  const marks = await readMarks(page)
  const isCaptionShown = await page.read(
    `document.querySelector('#operation-caption').checkVisibility()`,
  )
  const coverage = await page.read(
    `document.querySelector('#history-coverage').getAttribute('aria-label')`,
  )
  await page.click('[data-operation-mark="4"]')
  const asked = await page.read(
    `window.sent.filter(({ type }) => type === 'node-history-event').map(({ studyId, sequence }) => ({ studyId, sequence }))`,
  )

  // Assert
  assert.deepEqual(marks, [
    {
      text: '1',
      state: 'done',
      name: 'Operation 1 of 2, click, Open the list, at 1.00 s, done',
      isShown: 'true',
    },
    {
      text: '2 ✕ failed',
      state: 'failed',
      name: 'Operation 2 of 2, click, Save, at 6.00 s, failed',
      isShown: 'false',
    },
  ])
  assert.equal(isCaptionShown, false)
  // The number of recorded stops stays apart from the operations.
  assert.match(String(coverage), /0 recorded stops/)
  assert.deepEqual(asked, [{ studyId, sequence: 4 }])
})

// Value: protects=the strip of the next replay shows nothing of the last one; fails_when=marks stay when a replay without operations is opened, or come back when the pane changes its width; no_claim=a page's replay (operationMarksInPage.test.ts)
test('a replay without operations takes the marks of the last one away, also after the pane was resized', async (context) => {
  // Arrange
  const page = await openHelpPage(context, studyHtml('moments'))
  if (!page) return
  await page.resize(1_300, 240)
  await page.receive(atOperation)
  const { operations, ...section } = atOperation.nodeHistorySection!

  // Act
  await page.receive({
    ...atOperation,
    revision: atOperation.revision + 1,
    nodeHistorySection: section,
  })
  await page.resize(900, 240)
  const marks = await readMarks(page)
  const isRowShown = await page.read(
    `document.querySelector('#operation-row').checkVisibility()`,
  )

  // Assert
  assert.equal(operations?.length, 2)
  assert.deepEqual(marks, [])
  assert.equal(isRowShown, false)
})

// Value: protects=a mark says "this is shown" only once it is; fails_when=the mark of the event the replay is on its way to is current while the strip still reads "Before the first recorded moment"; no_claim=how long the way takes
test('no mark is the current one before the replay shows its first moment', async (context) => {
  // Arrange
  const page = await openHelpPage(context, studyHtml('moments'))
  if (!page) return
  await page.resize(1_300, 240)
  const { moment, ...section } = atOperation.nodeHistorySection!

  // Act
  await page.receive({ ...atOperation, nodeHistorySection: section })
  const current = await page.read(
    `document.querySelectorAll('[data-operation-mark][aria-current="true"]').length`,
  )

  // Assert
  assert.equal(moment?.name, 'operation 1 · Open the list')
  assert.equal(current, 0)
})

// Value: protects=a learner who was asked to guess what a run stored does not read it before the guess; fails_when=the observed value or what the page made of an operation stands beside the open question, or stays hidden after it; no_claim=when a question is open (heldExplanation.test.ts)
test('what was observed waits with the explanation until the question is answered', async (context) => {
  // Arrange
  const page = await openHelpPage(context, studyHtml('context'))
  if (!page) return
  await page.resize(900, 900)
  const nodeHistorySection = {
    ...atOperation.nodeHistorySection!,
    observed: 'Observed after: 5',
    valueNotes: 'The control holds 5.',
  }
  const shownLines = (): Promise<unknown> =>
    page.read(
      `['#node-history-observed', '#node-history-value-notes'].map((line) => document.querySelector(line).checkVisibility())`,
    )

  // Act
  await page.receive({
    ...atOperation,
    nodeHistorySection,
    explanationHeld: true,
  })
  const whileAsked = await shownLines()
  await page.receive({
    ...atOperation,
    revision: atOperation.revision + 1,
    nodeHistorySection,
  })
  const afterwards = await shownLines()

  // Assert
  assert.deepEqual(whileAsked, [false, false])
  assert.deepEqual(afterwards, [true, true])
})
