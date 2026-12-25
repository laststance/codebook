import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { runInNewContext } from 'node:vm'

import type { RepositoryCondition } from '../repositoryConfigSchemas'
import {
  classifySecretControl,
  secretControlExpression,
} from '../utils/classifySecretControl'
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

// Protects from: a chat that finds out a typed password, one-time code or key letter by letter, from which condition holds.
test('a condition cannot read what the learner typed into a field that reads as a secret', async (context) => {
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  // Arrange: every field holds "s3cret" while its attribute says "first"; the last one is no secret.
  await page.load(`
    <input class="secret" type="password" value="first">
    <input class="secret" type="text" name="accessToken" value="first">
    <input class="secret" type="text" id="apiKey" value="first">
    <input class="secret" type="text" name="code" autocomplete="section-a one-time-code" value="first">
    <input class="secret" type="tel" autocomplete="cc-number" value="first">
    <textarea class="secret" name="private_key"></textarea>
    <select class="secret" name="session"><option>first</option><option>s3cret</option></select>
    <input class="plain" type="text" name="tokenCount" value="first">
    <script>
      for (const field of document.querySelectorAll('input,textarea,select')) field.value = 's3cret'
    </script>`)
  const matchedBy = async (selector: string): Promise<unknown> =>
    page.evaluate(
      configuredDomExpression([
        { kind: 'text', selector, equals: 'no such text' },
      ]),
    )

  // Act
  const byPrefix = await matchedBy('.secret[value^="s"]')
  const byAbsence = await matchedBy('.secret[value]:not([value^="s"])')
  const byAttribute = await matchedBy('.secret[value="first"]')
  const plain = await matchedBy('.plain[value^="s"]')

  // Assert: no secret field answers to its typed value, and none is reported as compared with it.
  const missing = { conditionIndex: 0, reason: 'selector-missing' }
  assert.deepEqual(byPrefix, { ready: false, failure: missing })
  const fiveByAttribute = {
    ready: false,
    failure: { conditionIndex: 0, reason: 'text-mismatch', matchedElements: 5 },
  }
  assert.deepEqual(byAbsence, fiveByAttribute)
  assert.deepEqual(byAttribute, fiveByAttribute)
  assert.deepEqual(plain, {
    ready: false,
    failure: { conditionIndex: 0, reason: 'text-mismatch' },
    liveConditions: [0],
  })
})

// Protects from: a page that applies another rule than the extension, so a field the extension calls secret is compared in the page.
test('the page tells a secret field by the same rule as the extension', () => {
  // Arrange
  const plain = { type: 'text', name: '', id: '', autocomplete: '' }
  const controls = [
    plain,
    { ...plain, type: 'password' },
    ...[
      'accessToken',
      'db_passwd',
      'JSESSIONID',
      'ASPSESSIONIDQQCD',
      'csrftoken',
      'AWS_SECRET_ACCESS_KEY',
      'session-id',
      'tokenCount',
      'publicKey',
      'email',
    ].flatMap((name) => [
      { ...plain, name },
      { ...plain, id: name },
    ]),
    { ...plain, autocomplete: 'section-a One-Time-Code' },
    { ...plain, autocomplete: 'email' },
  ]

  // Act
  const inPage: unknown = runInNewContext(
    `JSON.stringify(controls.map((control) => ${secretControlExpression()}(control) ?? null))`,
    { controls },
  )

  // Assert
  assert.deepEqual(
    JSON.parse(String(inPage)),
    controls.map((control) => classifySecretControl(control) ?? null),
  )
  assert.equal(
    controls.filter((control) => classifySecretControl(control)).length,
    16,
  )
})

// Protects from: a text field that counts as an unticked box, so a condition on the one unticked box finds two fields, or holds on a page without any box.
test('a condition on checked asks check boxes and radio buttons only', async (context) => {
  const page = await launchRealHeadlessPage(context)
  if (!page) return
  // Arrange
  await page.load(`
    <form>
      <input id="title" type="text"><input type="hidden"><input type="submit">
      <input id="done" type="checkbox"><input id="big" type="radio" checked>
    </form>
    <p><input type="text"></p>
    <my-switch checked>on</my-switch>`)
  const isReady = async (selector: string): Promise<unknown> => {
    const answer = await page.evaluate(
      configuredDomExpression([{ kind: 'visible', selector }]),
    )
    return typeof answer === 'object' && answer !== null && 'ready' in answer
      ? answer.ready
      : answer
  }

  // Act
  const oneUnticked = await isReady('form [checked="false"]')
  const textFieldOnly = await isReady('p [checked="false"]')
  const oneTicked = await isReady('form [checked]')
  const otherElement = await isReady('form + p + my-switch[checked]')

  // Assert
  assert.equal(oneUnticked, true)
  assert.equal(textFieldOnly, false)
  assert.equal(oneTicked, true)
  assert.equal(otherElement, true)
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
