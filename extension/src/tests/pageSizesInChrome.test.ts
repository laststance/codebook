// Real-Chrome tests of what reads the page's own size: where a click, a text and a drag land, what has to be scrolled, and which copy of a secret is on the screen.
// Runbook: pnpm --dir extension build && node --test --test-timeout=60000 extension/dist/tests/pageSizesInChrome.test.js
import assert from 'node:assert/strict'
import { after, test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  SecretFrameGate,
  type SecretFrameFailureReason,
} from '../runtimeSupport/secretFrameGate'
import {
  pageMetricsOf,
  type PageSize,
} from '../runtimeSupport/utils/pageMetricsOf'

import { dragOf, openGesturePage } from './utils/gestureHarness'
import { readPage, sendOperation } from './utils/realChromeOperations'
import {
  closeRealChrome,
  openRealChromePage,
  type RealChromePage,
} from './utils/realChromePage'

after(closeRealChrome)

const ORDINARY = { width: 1280, height: 800 }
const PHONE = { width: 390, height: 844 }
const PASSWORD = 'made-up-passphrase'

/** Opens a page and gives it the size of a run. */
async function openPageOf(
  context: TestContext,
  size: PageSize,
  html: string,
): Promise<RealChromePage | undefined> {
  const page = await openRealChromePage(context, html)
  await page?.cdp.request(
    'Emulation.setDeviceMetricsOverride',
    pageMetricsOf(size),
  )
  return page
}

/** A button and a field around the bottom edge of an 800 and of an 844 pixel high page: `#low` is in sight of the higher one alone, `#right` of the wider one alone. */
const AROUND_THE_EDGES = `<!doctype html><style>
body { margin: 0; width: 1280px; height: 1600px }
body > * { position: absolute; box-sizing: border-box; width: 100px; height: 30px }
#low { left: 20px; top: 806px }
#right { left: 900px; top: 100px }
</style>
<button id="low">Low</button>
<input id="right" aria-label="Right">
<script>window.pressed = []; document.addEventListener('click', (event) => window.pressed.push(event.target.id))</script>`

for (const { name, size, scrolledForLow, scrolledForRight } of [
  {
    name: 'an ordinary window',
    size: ORDINARY,
    scrolledForLow: true,
    scrolledForRight: false,
  },
  {
    name: 'a phone',
    size: PHONE,
    scrolledForLow: false,
    scrolledForRight: true,
  },
])
  // Value: protects=a click and a text land on their control at every size of the page, whether it is in sight already or only after a scroll; fails_when=a size is taken for granted, so that the point lies beside the control or a control in sight is moved; no_claim=js-debug's channel to the page (tools/drive)
  test(`on the page of ${name} a click and a text reach controls around its edges, scrolled only when they are out of sight`, async (context) => {
    // Arrange
    const page = await openPageOf(context, size, AROUND_THE_EDGES)
    if (!page) return
    // Act
    const click = await sendOperation(page, {
      kind: 'click',
      title: 'Low',
      selector: '#low',
    })
    const downTo = Number(await readPage(page, 'scrollY'))
    await readPage(page, "scrollTo({ left: 0, top: 0, behavior: 'instant' })")
    const text = await sendOperation(page, {
      kind: 'text',
      title: 'Right',
      selector: '#right',
      text: 'tea',
    })
    const rightTo = Number(await readPage(page, 'scrollX'))
    // Assert
    assert.deepEqual([click, text], ['sent', 'sent'])
    assert.equal(downTo > 0, scrolledForLow)
    assert.equal(rightTo > 0, scrolledForRight)
    assert.ok(
      JSON.stringify(await readPage(page, 'window.pressed')).includes('"low"'),
    )
    assert.equal(
      await readPage(page, "document.querySelector('#right').value"),
      'tea',
    )
  })

/** Two columns that stand side by side in a wide page and one below the other on a phone; the page says over what the card was let go. */
const TWO_COLUMNS = `<!doctype html><style>
body { margin: 0; display: flex; flex-wrap: wrap }
.column { width: 380px; height: 400px; background: #cde }
#done { margin-left: auto }
#card { width: 200px; height: 60px; background: #fff; touch-action: none; user-select: none }
</style>
<div id="open" class="column"><div id="card">Tea</div></div>
<div id="done" class="column">Done</div>
<script>
document.querySelector('#card').addEventListener('pointerdown', () => {
  document.addEventListener('pointerup', (event) => {
    window.letGoOver = document.elementsFromPoint(event.clientX, event.clientY).find((element) => element.className === 'column')?.id
    window.letGoAt = [event.clientX, event.clientY]
  }, { once: true })
})
</script>`

for (const { name, size, letGoAt } of [
  { name: 'an ordinary window', size: ORDINARY, letGoAt: [1090, 200] },
  { name: 'a phone', size: PHONE, letGoAt: [200, 600] },
])
  // Value: protects=a drag ends where its target stands in the layout of this size; fails_when=the places of another size are used, or a target that is in sight is refused; no_claim=a target out of sight (extensionGestureRealChrome.test.ts)
  test(`on the page of ${name} a drag lets go over its target`, async (context) => {
    // Arrange
    const page = await openGesturePage(context, TWO_COLUMNS, { pageSize: size })
    if (!page) return
    await page.setSize(size)
    // Act
    await page.perform(dragOf('#card', '#done'))
    // Assert
    assert.equal(await page.read('window.letGoOver'), 'done')
    assert.deepEqual(await page.read('window.letGoAt'), letGoAt)
    assert.deepEqual(page.told.notes, [])
  })

/** A sign-in form whose page prints what is typed into a side column that shows from 1024 pixels on. */
const PRINTS_IN_THE_SIDE_COLUMN = `<!doctype html><meta name="viewport" content="width=device-width">
<style>#side { display: none } @media (min-width: 1024px) { #side { display: block } }</style>
<input id="password" type="password" aria-label="Password">
<aside id="side">Nothing typed</aside>
<script>document.querySelector('#password').addEventListener('input', (event) => {
  document.querySelector('#side').textContent = event.target.value
})</script>`

for (const { name, size, verdict, failures } of [
  {
    name: 'an ordinary window, which shows the copy,',
    size: ORDINARY,
    verdict: 'drop',
    failures: ['value-copied-to-text'],
  },
  {
    name: 'a phone, which does not show it,',
    size: PHONE,
    verdict: 'pass',
    failures: [],
  },
])
  // Value: protects=a secret that only the wide layout prints is in no picture of a run, now that the ordinary page is that wide; fails_when=the copy counts as out of sight at 1280 pixels, or a copy that no layout shows ends a run on a phone; no_claim=a run's other pictures after its end
  test(`a password that the page prints into a column for wide windows: the picture of ${name} is ${verdict === 'drop' ? 'held back and the run ends' : 'kept'}`, async (context) => {
    // Arrange
    const page = await openPageOf(context, size, PRINTS_IN_THE_SIDE_COLUMN)
    if (!page) return
    const failed: SecretFrameFailureReason[] = []
    const gate = new SecretFrameGate({
      evaluate: (expression) => readPage(page, expression),
      onFailure: (reason) => failed.push(reason),
    })
    await gate.arm('#password', PASSWORD)
    await readPage(page, "document.querySelector('#password').focus()")
    // Act
    await page.cdp.request('Input.insertText', { text: PASSWORD })
    // gstack-timing-ok: a picture of a moment after the copy; a slow runner only makes it later
    await delay(150)
    const shown = await gate.admitCapture(Date.now(), Date.now())
    // Assert
    assert.equal(shown, verdict)
    assert.deepEqual(failed, failures)
  })

/** A sign-in form with a picture of another origin 900 pixels to the right, whose text nobody can read. */
const FRAME_ON_THE_RIGHT = `<!doctype html><style>body { margin: 0; width: 1280px }</style>
<input id="password" type="password" aria-label="Password">
<iframe src="data:text/html,Map" style="position: absolute; left: 900px; top: 100px; width: 200px; height: 100px"></iframe>`

for (const { name, size, verdict } of [
  {
    name: 'an ordinary window',
    size: ORDINARY,
    verdict: 'drop-cross-origin-frame',
  },
  { name: 'a phone', size: PHONE, verdict: 'pass' },
])
  // Value: protects=a picture is held back for a frame that Codebook cannot read exactly when the page of this size draws it; fails_when=the box of the frame is compared with another size; no_claim=what stands in the frame
  test(`a frame of another origin 900 pixels to the right on the page of ${name}: the picture after a password reads ${verdict}`, async (context) => {
    // Arrange
    const page = await openPageOf(context, size, FRAME_ON_THE_RIGHT)
    if (!page) return
    const failed: SecretFrameFailureReason[] = []
    const gate = new SecretFrameGate({
      evaluate: (expression) => readPage(page, expression),
      onFailure: (reason) => failed.push(reason),
    })
    await gate.arm('#password', PASSWORD)
    await readPage(page, "document.querySelector('#password').focus()")
    // Act
    await page.cdp.request('Input.insertText', { text: PASSWORD })
    // gstack-timing-ok: a picture of a moment after the input; a slow runner only makes it later
    await delay(150)
    const shown = await gate.admitCapture(Date.now(), Date.now())
    // Assert
    assert.equal(shown, verdict)
    assert.deepEqual(failed, [])
  })
