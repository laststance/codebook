import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import type { RepositoryCondition } from '../repositoryConfigSchemas'
import { configuredDomExpression } from '../utils/configuredDomExpression'

import {
  closeRealHeadlessChrome,
  launchRealHeadlessPage,
} from './utils/realHeadlessPage'

after(closeRealHeadlessChrome)

/** A form whose fields hold other live states than their HTML attributes, as after the learner typed, ticked and chose. */
const EDITED_FORM = `
  <input id="new" type="text" value="draft">
  <input id="empty" type="text">
  <textarea id="note"></textarea>
  <input id="done" type="checkbox">
  <input id="was" type="checkbox" checked>
  <select id="size"><option value="s" selected>Small</option><option value="l">Large</option></select>
  <button id="save" value="now">Save</button>
  <input id="pin" type="password">
  <script>
    document.querySelector('#new').value = 'Buy milk'
    document.querySelector('#note').value = 'two litres'
    document.querySelector('#done').checked = true
    document.querySelector('#was').checked = false
    document.querySelector('#size').value = 'l'
    document.querySelector('#pin').value = 'hunter22'
  </script>`

// Value: protects=a learner whose chat checks a typed text, a ticked box or a chosen option with an attribute selector (Solid's todos, 2026-12-25: input[value="…"] after typing ended the run): the condition reads what the field holds now; fails_when=the attribute is read, a cleared or changed field still counts as its first value, or a selector without such a state changes its meaning; no_claim=a comparison inside :has() or in another element's part of the selector, which stays the attribute's
test('conditions on value, checked and selected are judged by what the field holds now', async (context) => {
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  // Arrange
  await page.load(EDITED_FORM)
  const holds = async (condition: RepositoryCondition): Promise<unknown> => {
    const answer = await page.evaluate(configuredDomExpression([condition]))
    return typeof answer === 'object' && answer !== null && 'ready' in answer
      ? answer.ready
      : answer
  }
  const visible = (selector: string): RepositoryCondition => ({
    kind: 'visible',
    selector,
  })
  const attribute = (
    selector: string,
    name: string,
    equals: string,
  ): RepositoryCondition => ({
    kind: 'attribute',
    selector,
    attribute: name,
    equals,
  })

  // Act and Assert: each line is one condition a chat writes, and whether it holds on the page as it is now.
  const expectations: [RepositoryCondition, boolean][] = [
    [visible('#new[value="Buy milk"]'), true],
    [visible('#new[value="draft"]'), false],
    [visible(`body > input[type=text][value^='Buy']`), true],
    [visible('#new:not([value=""])'), true],
    [visible('#empty:not([value=""])'), false],
    [visible('#empty[value=""]'), true],
    [visible('textarea[value*="litres"]'), true],
    [visible('#new[value="buy MILK" i]'), true],
    [visible('p, #new[value="Buy milk"]'), true],
    [visible('#done[checked]'), true],
    [visible('#was[checked]'), false],
    [visible('#was:not([checked])'), true],
    [visible('select:has(option[value="l"][selected])'), true],
    [visible('select[value="l"]'), true],
    // The attribute of a button is what the page shows; nobody types into it.
    [visible('button[value="now"]'), true],
    [visible('#new[type="text"]'), true],
    // An attribute condition names the attribute itself, which an app may write later than the typed value (a search box after the URL changed).
    [attribute('#new', 'value', 'draft'), true],
    [attribute('#new', 'value', 'Buy milk'), false],
  ]
  for (const [condition, expected] of expectations)
    assert.equal(await holds(condition), expected, JSON.stringify(condition))
})

// Protects from: a selector with an empty or unfinished part matching every element of the page, so an unrelated "Done" fulfils the condition the chat wrote for a form field.
test('a selector the browser refuses stays invalid when it names a form field’s value', async (context) => {
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  // Arrange
  await page.load(`${EDITED_FORM}<p>Done</p>`)
  const refused = [
    '#missing[value="done"],',
    ',#missing[value="done"]',
    '#missing[value="done"],,#new',
    '#missing[value="done"], body >',
  ]

  for (const selector of refused) {
    // Act
    const answer = await page.evaluate(
      configuredDomExpression([{ kind: 'text', selector, equals: 'Done' }]),
    )
    // Assert
    assert.deepEqual(
      answer,
      {
        ready: false,
        failure: { conditionIndex: 0, reason: 'invalid-selector' },
      },
      selector,
    )
  }
  // A part that is only a comparison is valid: every element is asked for that value, form fields for what they hold.
  const valid = await page.evaluate(
    configuredDomExpression([{ kind: 'visible', selector: '[value="now"]' }]),
  )
  assert.deepEqual(valid, { ready: true, liveConditions: [0] })
})

// Value: protects=the learner's secret: a chat cannot learn a typed password letter by letter from which condition holds; fails_when=the live value of a password field is compared
test('a condition cannot read what the learner typed into a password field', async (context) => {
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  // Arrange
  await page.load(EDITED_FORM)

  // Act
  const byPrefix = await page.evaluate(
    configuredDomExpression([
      { kind: 'visible', selector: '#pin[value^="h"]' },
    ]),
  )

  // Assert
  assert.deepEqual(byPrefix, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'selector-missing' },
  })
})

// Value: protects=a chat that must say what a condition was compared with: the answer names each condition that met a form field's live state, and no other; fails_when=a condition on a button's value or a plain selector is reported as compared with a field, or a typed value is not; no_claim=the sentence of the run resource, which the run's own test reads
test('the page names the conditions it compared with a form field’s live state', async (context) => {
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  // Arrange
  await page.load(EDITED_FORM)

  // Act
  const answer = await page.evaluate(
    configuredDomExpression([
      { kind: 'visible', selector: 'button[value="now"]' },
      { kind: 'visible', selector: '#new[value="Buy milk"]' },
      { kind: 'visible', selector: '#save' },
      { kind: 'visible', selector: '#done[checked]' },
    ]),
  )
  const byAttribute = await page.evaluate(
    configuredDomExpression(
      [{ kind: 'visible', selector: '#new[value="draft"]' }],
      undefined,
      'attributes',
    ),
  )

  // Assert
  assert.deepEqual(answer, { ready: true, liveConditions: [1, 3] })
  assert.deepEqual(byAttribute, { ready: true })
})
