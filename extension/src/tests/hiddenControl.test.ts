// What a learner's chat reads when the control of an operation stands in the page and nobody sees it there, as the menu of a wide layout on a phone.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import type { ResolvedExtensionClick } from '../chromeExtensionContracts'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { pageMetricsOf } from '../runtimeSupport/utils/pageMetricsOf'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { configuredRuntimeHarness } from './utils/configuredRuntimeHarness'
import {
  dragOf,
  failureOf,
  openGesturePage,
  rightClickOn,
} from './utils/gestureHarness'
import { sendOperation } from './utils/realChromeOperations'
import { closeRealChrome, openRealChromePage } from './utils/realChromePage'
import { REAL_RUN_OPERATIONS } from './utils/realRunInService'

after(closeRealChrome)

const PHONE = { width: 390, height: 844 }
/** What every refusal of a hidden control adds on a page of a phone's size. */
const ON_A_PHONE =
  " The control exists but is not visible at the run's page size, 390 × 844. If your browser shows another layout, start again with viewport set to its width and height."

/** An application whose side menu stands in the page at any width and shows from 768 pixels on. */
const TWO_LAYOUTS = `<!doctype html><meta name="viewport" content="width=device-width">
<style>#side { display: none } @media (min-width: 768px) { #side { display: block } } .row { width: 120px; height: 40px }</style>
<div id="side">
  <input id="find" aria-label="Find">
  <select id="year" aria-label="Year"><option value="2026">2026</option><option value="2027">2027</option></select>
  <button id="charts" class="row">Charts</button>
</div>
<button id="menu" class="row">Menu</button>`

/** One declared click of an extension run. @example clickOn('#charts') */
const clickOn = (selector: string): ResolvedExtensionClick => ({
  index: 1,
  title: 'Charts',
  kind: 'click',
  selector,
  inputs: [],
})

// Value: protects=a chat that named the learner's own menu learns that the menu is there, at which size nobody sees it, and how to have another, in place of trying selectors; fails_when=the sentence is missing for one kind of operation, names another size, or stands beside a control that is not in the page; no_claim=the click, whose point the run itself reads (the next test)
test('a text, a choice and a key for a control that a phone does not show are refused with the size of the page, and a missing control without it', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, TWO_LAYOUTS)
  if (!page) return
  await page.cdp.request(
    'Emulation.setDeviceMetricsOverride',
    pageMetricsOf(PHONE),
  )
  const refusalOf = (operation: RepositoryOperation): Promise<string> =>
    sendOperation(page, operation, undefined, PHONE)
  // Act
  const text = await refusalOf({
    kind: 'text',
    title: 'Find',
    selector: '#find',
    text: 'tea',
  })
  const choice = await refusalOf({
    kind: 'choose',
    title: 'Year',
    selector: '#year',
    value: '2027',
  })
  const key = await refusalOf({
    kind: 'press',
    title: 'Open charts',
    selector: '#charts',
    key: 'Enter',
    after: [{ kind: 'visible', selector: '#chart' }],
  })
  const missing = await refusalOf({
    kind: 'text',
    title: 'Find',
    selector: '#search',
    text: 'tea',
  })
  // Assert
  assert.equal(
    text,
    `INPUT_NOT_ACCEPTED: Operation 1 (Find) was not sent: the control at #find is not available (control-not-visible).${ON_A_PHONE}`,
  )
  assert.equal(
    choice,
    `INPUT_NOT_ACCEPTED: Operation 1 (Year) was not sent: the control at #year is not available (control-not-visible).${ON_A_PHONE}`,
  )
  assert.equal(
    key,
    `INPUT_NOT_ACCEPTED: Operation 1 (Open charts) was not sent: #charts is not a unique visible enabled target on the page (target-not-visible).${ON_A_PHONE}`,
  )
  assert.equal(
    missing,
    'INPUT_NOT_ACCEPTED: Operation 1 (Find) was not sent: #search matches no unique control on the page.',
  )
})

for (const { declared, viewport, names } of [
  { declared: 'the size of a phone', viewport: PHONE, names: '390 × 844' },
  { declared: 'no size', viewport: undefined, names: '1280 × 800' },
])
  // Value: protects=the same for a click of a real run, with the size that its page has, and the run goes on for another selector; fails_when=the sentence is missing or names a size that the page does not have, or the run ends; seam=the harness's page, which answers that the target is hidden; no_claim=what the page's own look says (amongShownElements.test.ts)
  test(`a click on a hidden control in a run that declares ${declared} is refused with ${names}, and the run stays ready`, async (context) => {
    // Arrange
    const harness = await configuredRuntimeHarness(context, undefined, [], {
      ...(viewport && { viewport }),
      operations: {
        operations: REAL_RUN_OPERATIONS,
        stopOperations: [2],
        controls: { '#amount': { tagName: 'input', type: 'text' } },
      },
    })
    await harness.run.prepare()
    harness.run.action('amount', 'repository-operation')
    await waitUntil(
      () => harness.run.view().operations?.[0]?.state === 'done',
      'operation 1',
    )
    harness.failBeforeWith({ reason: 'click-target-not-visible' })
    // Act
    harness.run.action('create', 'repository-operation')
    await waitUntil(
      () => harness.run.view().operationRefused,
      'the refused operation',
    )
    // Assert
    const { operationRefused, status } = harness.run.view()
    assert.equal(
      operationRefused?.message,
      `Operation 2 (Create Booking) was not sent: button[type=submit] is not a unique visible enabled target (click-target-not-visible). The control exists but is not visible at the run's page size, ${names}. If your browser shows another layout, start again with viewport set to its width and height.`,
    )
    assert.equal(status, 'ready')
    assert.deepEqual(harness.mouse, [])
  })

// Value: protects=the same for an extension's page and a page with a content script, for every way the pointer reaches an element, and for a text; fails_when=one of them says that no element matches, or leaves the size out; no_claim=a hidden element that keeps its place, which reads as covered
test("an extension's click, right click, drag and text on an element that a phone does not show are refused with the size of the page", async (context) => {
  // Arrange
  const page = await openGesturePage(context, TWO_LAYOUTS, { pageSize: PHONE })
  if (!page) return
  await page.setSize(PHONE)
  const refusalOf = async (action: ResolvedExtensionClick): Promise<string> =>
    (await failureOf(page.perform(action))).message
  // Act
  const click = await refusalOf(clickOn('#charts'))
  const rightClick = await refusalOf(rightClickOn('#charts'))
  const drag = await refusalOf(dragOf('#charts', '#menu'))
  const text = await refusalOf({
    index: 1,
    title: 'Find',
    kind: 'text',
    selector: '#find',
    text: 'tea',
    inputs: [],
  })
  const missing = await refusalOf(clickOn('#graphs'))
  // Assert
  const unreached = `the pointer does not reach #charts: it takes no room on the page.${ON_A_PHONE}`
  assert.equal(click, `The click was not sent: ${unreached}`)
  assert.ok(rightClick.includes(unreached), rightClick)
  assert.ok(drag.includes(unreached), drag)
  assert.ok(
    text.includes(
      `the control at #find is not available (control-not-visible).${ON_A_PHONE}`,
    ),
    text,
  )
  assert.equal(missing, 'No element matches #graphs in the extension surface.')
  assert.deepEqual(page.told.inputs, [])
})

// Value: protects=the chat of a popup is not told to declare a size, which a popup refuses; fails_when=the sentence of a page stands in a popup's refusal; no_claim=the run's own choice of what it gives the executor (ownedChromeExtensionRun)
test('a hidden element of a popup is refused without a word about a page size', async (context) => {
  // Arrange: the executor of a popup gets no size.
  const popup = await openGesturePage(
    context,
    '<button id="charts" style="display: none">Charts</button>',
  )
  if (!popup) return
  // Act
  const click = await failureOf(popup.perform(clickOn('#charts')))
  const rightClick = await failureOf(popup.perform(rightClickOn('#charts')))
  // Assert
  assert.equal(
    click.message,
    'No element matches #charts in the extension surface.',
  )
  assert.doesNotMatch(rightClick.message, /page size|viewport/)
})
