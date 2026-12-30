// An extension's button often opens a page in front of the one that the run acts on. These tests run each kind of action on a made-up page that stands behind another one, in the real Chrome.
// Runbook: pnpm --dir extension build && node --test --test-timeout=60000 extension/dist/tests/extensionPageBehind.test.js
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import type { ResolvedExtensionClick } from '../chromeExtensionContracts'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'

import { fakeExtensionSurface } from './utils/fakeExtensionSurface'
import {
  dragOf,
  failureOf,
  gestureExecutor,
  openGesturePage,
} from './utils/gestureHarness'
import { closeRealChrome } from './utils/realChromePage'

after(closeRealChrome)

const CLICK_MILK: ResolvedExtensionClick = {
  index: 1,
  title: 'Click Milk',
  kind: 'click',
  selector: '#milk',
  inputs: [],
}

/** A page that shows what it got only once the browser draws, as many do. */
const drawnPage = (more = ''): string => `<!doctype html>
<style>.box { width: 120px; height: 40px; margin: 12px 0; background: #cde; touch-action: none; user-select: none }</style>
<div id="tea" class="box">Tea</div><div id="bread" class="box">Bread</div><button id="milk" class="box">Milk</button>
<input id="name"><select id="size"><option>small</option><option>large</option></select>
<p id="state">nothing</p>
<script>
  const [tea, state, name, size] = ['#tea', '#state', '#name', '#size'].map((selector) => document.querySelector(selector))
  const draw = (text) => requestAnimationFrame(() => { state.textContent = text })
  document.querySelector('#milk').addEventListener('click', () => draw('clicked with ' + name.value))
  document.addEventListener('contextmenu', (event) => { event.preventDefault(); draw('menu of ' + event.target.id) })
  name.addEventListener('input', () => draw('wrote ' + name.value))
  size.addEventListener('change', () => draw('chose ' + size.value))
  name.addEventListener('keydown', (event) => { if (event.key === 'Enter') draw('pressed Enter') })
  tea.addEventListener('pointerdown', ({ button }) => {
    if (button !== 0) return
    let over, frame
    const follow = (event) => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined
        over = document.elementsFromPoint(event.clientX, event.clientY).find((element) => element.className === 'box' && element !== tea)?.id
      })
    }
    document.addEventListener('pointermove', follow)
    document.addEventListener('pointerup', () => { document.removeEventListener('pointermove', follow); draw('Tea moved to ' + over) }, { once: true })
  })
  ${more}
</script>`

for (const { action, drawn } of [
  { action: CLICK_MILK, drawn: 'clicked with ' },
  {
    action: { ...CLICK_MILK, inputs: [{ selector: '#name', text: 'a cup' }] },
    drawn: 'clicked with a cup',
  },
  {
    action: {
      index: 1,
      title: 'Menu of Tea',
      kind: 'contextmenu',
      selector: '#tea',
      inputs: [],
    },
    drawn: 'menu of tea',
  },
  {
    action: {
      index: 1,
      title: 'Write a name',
      kind: 'text',
      selector: '#name',
      text: 'a pot',
      inputs: [],
    },
    drawn: 'wrote a pot',
  },
  {
    action: {
      index: 1,
      title: 'Choose large',
      kind: 'choose',
      selector: '#size',
      value: 'large',
      inputs: [],
    },
    drawn: 'chose large',
  },
  {
    action: {
      index: 1,
      title: 'Press Enter',
      kind: 'press',
      key: 'Enter',
      selector: '#name',
      inputs: [],
    },
    drawn: 'pressed Enter',
  },
  { action: dragOf('#tea', '#bread'), drawn: 'Tea moved to bread' },
] satisfies { action: ResolvedExtensionClick; drawn: string }[]) {
  // Value: protects=an action on the run's page shows what it shows by hand, also after the extension has opened another page in front: the page comes forward, draws, and answers at once; fails_when=the action is sent to a page that stands behind, where a drag takes over a minute and nothing is drawn; no_claim=windows that the system hides
  test(`${action.kind}${action.inputs.length > 0 ? ' with a text' : ''}: a page behind another one comes forward and draws what the action did`, async (context) => {
    // Arrange
    const page = await openGesturePage(context, drawnPage())
    if (!page) return
    await page.coverWithAnotherPage()

    // Act
    await page.perform(action)
    await waitUntil(
      async () => (await page.read('state.textContent')) === drawn,
      `the page to show "${drawn}"`,
      5_000,
    )

    // Assert
    assert.equal(await page.read('document.visibilityState'), 'visible')
    assert.deepEqual([page.told.notes, page.told.begun], [[], [1]])
  })
}

// Value: protects=a stop in what the page does as it comes forward can be read as long as the learner wants, and the action goes on afterwards; fails_when=the action is sent under the stop, or the run ends while the learner reads; seam=the time at the stop is the test's, no wait of seconds; no_claim=the editor's debugger
test('a stop in visibilitychange holds the click back until it is continued', async (context) => {
  // Arrange
  const page = await openGesturePage(
    context,
    drawnPage(
      "document.addEventListener('visibilitychange', () => { if (!document.hidden) { debugger } })",
    ),
  )
  if (!page) return
  await page.coverWithAnotherPage()

  // Act
  const receipt = await page.executor.run(CLICK_MILK)
  const inputsAtTheStop = [...page.told.inputs]
  await page.resume()
  await receipt.completed

  // Assert
  assert.equal(receipt.outcome, 'paused')
  assert.deepEqual(inputsAtTheStop, [])
  assert.deepEqual(page.told, {
    notes: [],
    begun: [1],
    inputs: ['mousePressed', 'mouseReleased'],
  })
})

// Value: protects=an action whose element is not there ends the run once the page has come forward for it, since the extension could hear that, and its sentence says what was missing; fails_when=the chat reads that nothing happened and the run is ready; no_claim=a page that is in front (nothing happens there, chromeExtensionActionExecutor)
test('an action without its element ends as a partial one after the page came forward', async (context) => {
  // Arrange
  const page = await openGesturePage(context, drawnPage())
  if (!page) return
  await page.coverWithAnotherPage()

  // Act
  const missing = await failureOf(
    page.perform({ ...CLICK_MILK, selector: '#absent' }),
  )

  // Assert
  assert.equal(missing.code, 'INPUT_PARTIAL')
  assert.equal(
    missing.message,
    'No element matches #absent in the extension surface.',
  )
  assert.match(
    missing.describe().recovery,
    /^The action itself was not sent, but the run's page was brought to the front for it/,
  )
  assert.deepEqual([page.told.begun, page.told.inputs], [[1], []])
})

// Value: protects=a page that cannot be brought forward is acted on all the same, and the learner reads why it may show nothing; fails_when=the run ends, or nobody is told; no_claim=why the browser keeps it behind
test('a page that stays behind gets the action, and the learner is told', async () => {
  // Arrange
  const surface = fakeExtensionSurface({
    'Runtime.evaluate': ({ expression }) => ({
      result:
        expression === 'document.visibilityState'
          ? { value: 'hidden' }
          : { subtype: 'node', objectId: 'milk' },
    }),
  })
  const { executor, told } = gestureExecutor(surface.connection)

  // Act
  await (
    await executor.run(CLICK_MILK)
  ).completed

  // Assert
  assert.deepEqual(told, {
    notes: [
      'Operation 1 (Click Milk): another page stood in front of the page of this run, which did not come forward. A page behind another one draws nothing, so it may have answered late or not at all.',
    ],
    begun: [1],
    inputs: ['mousePressed', 'mouseReleased'],
  })
})
