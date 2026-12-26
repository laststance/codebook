import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  OperationRefusal,
  prepareOperation,
  type OperationPort,
} from '../configuredOperations'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import { configuredDomExpression } from '../utils/configuredDomExpression'
import { writeTextInput } from '../utils/prepareRepositoryInputs'

import { NEVER_HELD } from './utils/neverHeld'
import {
  closeRealChrome,
  openRealChromePage,
  type RealChromePage,
} from './utils/realChromePage'

after(closeRealChrome)

/** Controls a design system draws itself, with the real control laid over or under the drawing at opacity 0, beside elements that nobody can see or click. */
const DRAWN_BY_THE_APP = `<!doctype html><html><head><style>
body { margin: 0 }
.row { position: relative; height: 40px }
.row > * { position: absolute; left: 0; top: 0; width: 200px; height: 40px }
.clear { opacity: 0 }
</style></head><body>
<div class="row"><label for="todo"><span>Buy milk</span></label><input id="todo" class="clear" type="checkbox"></div>
<div class="row"><input id="under" class="clear" type="checkbox"><label for="under"><span style="display:block;height:40px">drawn circle</span></label></div>
<div class="row"><input id="terms" class="clear" type="checkbox"><label for="terms"><a href="#terms" style="display:block;height:40px">the terms</a></label></div>
<div class="row"><input id="covered" class="clear" type="checkbox"><div>a dialog</div></div>
<div class="row"><button id="faded" class="clear" style="pointer-events:none">Undo</button></div>
<div class="row"><p id="toast" class="clear">Saved</p></div>
<div class="row"><div>Small</div><select id="size" class="clear"><option value="s">Small</option><option value="l">Large</option></select></div>
<div class="row"><input id="find" class="clear" type="text" name="find"></div>
<div class="row"><input id="password" class="clear" type="password"></div>
<div class="row"><input id="off" class="clear" type="checkbox" disabled></div>
<script>window.events = []; document.addEventListener('change', (event) => window.events.push(event.target.id))</script>
</body></html>`

/** Reads a value out of the page. */
async function read(
  page: RealChromePage,
  expression: string,
): Promise<unknown> {
  const answer = await page.cdp.request('Runtime.evaluate', {
    expression,
    returnByValue: true,
  })
  return answer.result.value
}

/** Builds the port a run gives the engine; its click point comes from the run's own condition expression. */
function portOf(page: RealChromePage): OperationPort {
  return {
    pageCdp: async () => page.cdp,
    origins: () => [page.origin],
    assertCurrent: (): void => {},
    millisecondsSinceNavigation: () => Number.POSITIVE_INFINITY,
    ...NEVER_HELD,
    isPagePaused: () => false,
    sleep: (delayMs): Promise<void> => delay(delayMs),
    readClickPoint: async (selector) => {
      const answer = await read(page, configuredDomExpression([], selector))
      assert.ok(typeof answer === 'object' && answer !== null)
      if (!('x' in answer && 'y' in answer))
        throw new Error(JSON.stringify(answer))
      return { x: Number(answer.x), y: Number(answer.y) }
    },
  }
}

/** Sends one operation through the engine; gives the refusal's code and message when nothing was sent. */
async function send(
  page: RealChromePage,
  operation: RepositoryOperation,
  learnerSecret?: string,
): Promise<string> {
  try {
    const prepared = await prepareOperation(portOf(page), {
      index: 1,
      total: 1,
      operation,
      learnerSecret,
    })
    await prepared.send({
      beforeInput: () => {},
      acknowledged: () => {},
      valueChecked: () => {},
    })
    return 'sent'
  } catch (error) {
    if (!(error instanceof OperationRefusal)) throw error
    return `${error.code}: ${error.message}`
  }
}

// Protects from: the learner's run ending because Codebook calls a check box of TodoMVC "not visible", although a person clicks exactly there (Solid's todos, 2026-12-26).
test('a visible condition holds on a transparent control that a click reaches, and says that the control is transparent', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, DRAWN_BY_THE_APP)
  if (!page) return

  // Act
  const answers: unknown[] = []
  for (const selector of ['#todo', '#under', '#size', '#find'])
    answers.push(
      await read(
        page,
        configuredDomExpression([{ kind: 'visible', selector }]),
      ),
    )

  // Assert
  assert.deepEqual(answers, [
    { ready: true, transparentConditions: [0] },
    { ready: true, transparentConditions: [0] },
    { ready: true, transparentConditions: [0] },
    { ready: true, transparentConditions: [0] },
  ])
})

// Protects from: a run that says a message or a button was visible while it was faded out, covered or switched off.
test('a visible condition fails on a transparent message, and on a transparent control that no click reaches', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, DRAWN_BY_THE_APP)
  if (!page) return

  // Act
  const reasons: unknown[] = []
  for (const selector of ['#toast', '#covered', '#terms', '#faded', '#off'])
    reasons.push(
      await read(
        page,
        configuredDomExpression([{ kind: 'visible', selector }]),
      ),
    )

  // Assert
  const notVisible = {
    ready: false,
    failure: { conditionIndex: 0, reason: 'not-visible' },
  }
  assert.deepEqual(reasons, [
    notVisible,
    notVisible,
    notVisible,
    notVisible,
    notVisible,
  ])
})

// Protects from: a click that is refused, or that lands on something else, for a check box under its own drawing.
test('a click ticks a transparent check box over its label and one under its label, and is refused where another element takes it', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, DRAWN_BY_THE_APP)
  if (!page) return
  const click = (selector: string): RepositoryOperation => ({
    kind: 'click',
    title: 'Tick it',
    selector,
  })

  // Act
  const results = [
    await send(page, click('#todo')),
    await send(page, click('#under')),
    await send(page, click('#covered')),
    await send(page, click('#terms')),
  ]

  // Assert
  assert.deepEqual(results.slice(0, 2), ['sent', 'sent'])
  assert.match(results[2]!, /^INPUT_NOT_ACCEPTED: .*click-target-obscured/)
  assert.match(results[3]!, /^INPUT_NOT_ACCEPTED: .*click-target-obscured/)
  assert.deepEqual(await read(page, 'window.events'), ['todo', 'under'])
})

// Protects from: a select or a search field that a design system draws itself being out of reach for the chat.
test('a transparent select takes a choice, a transparent text field takes a text, and a transparent check box takes a key', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, DRAWN_BY_THE_APP)
  if (!page) return

  // Act
  const results = [
    await send(page, {
      kind: 'choose',
      title: 'Size',
      selector: '#size',
      value: 'l',
    }),
    await send(page, {
      kind: 'text',
      title: 'Find',
      selector: '#find',
      text: 'milk',
    }),
    await send(page, {
      kind: 'press',
      title: 'Tick with the keyboard',
      selector: '#todo',
      key: 'Space',
      after: [{ kind: 'visible', selector: '#todo:checked' }],
    }),
  ]

  // Assert
  assert.deepEqual(results, ['sent', 'sent', 'sent'])
  assert.deepEqual(
    await read(
      page,
      `[document.querySelector('#size').value, document.querySelector('#find').value, document.querySelector('#todo').checked]`,
    ),
    ['l', 'milk', true],
  )
})

// Protects from: a learner's password typed into a field the page does not draw as dots itself, where the app may draw it readable in elements Codebook cannot tell apart.
test('a transparent password field receives neither the learner’s secret nor a prepared text', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, DRAWN_BY_THE_APP)
  if (!page) return

  // Act
  const asked = await send(
    page,
    {
      kind: 'text',
      title: 'Password',
      selector: '#password',
      secret: 'ask-learner',
    },
    'correct horse',
  )
  const prepared = writeTextInput(
    page.cdp,
    { selector: '#password', text: 'correct horse' },
    [page.origin],
    () => {},
    'Input 1',
  )

  // Assert
  assert.equal(
    asked,
    'INPUT_NOT_ACCEPTED: Operation 1 (Password) was not sent: the control at #password has opacity 0, and Codebook sends no secret to a control the page does not draw itself.',
  )
  await assert.rejects(prepared, {
    message:
      'Input 1 focus failed: the control has opacity 0, and Codebook sends no secret to a control the page does not draw itself',
  })
  assert.equal(
    await read(page, `document.querySelector('#password').value`),
    '',
  )
})
