import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

import {
  OperationRefusal,
  prepareOperation,
  readOperationConfirmationFacts,
  waitForSettledPage,
  type OperationPort,
  type OperationSendHooks,
} from '../configuredOperations'
import { REPOSITORY_RUN_TIMEOUT_MS } from '../constants'
import type { RepositoryOperation } from '../repositoryConfigSchemas'
import type { Cdp } from '../runtimeSupport/cdp'
import { CdpRequestTimeoutError } from '../runtimeSupport/utils/cdpRequestTimeoutError'
import { waitUntil } from '../runtimeSupport/utils/waitUntil'
import { classifySecretControl } from '../utils/classifySecretControl'
import { operationRefusedOf } from '../utils/operationRefusedOf'

import { NEVER_HELD } from './utils/neverHeld'
import {
  closeRealChrome,
  openRealChromePage,
  type RealChromePage,
} from './utils/realChromePage'

after(closeRealChrome)

/**
 * The fixture page: every control kind the engine meets. `#amount` and `#attendee` are tracked the way React tracks a controlled control: a plain `element.value = x` updates the tracker and fires no change, while the native prototype setter does not, so only the native setter makes `window.reactChanges` list the control.
 */
const FIXTURE = `<!doctype html><html><body>
<form id="f" onsubmit="return false">
<select id="attendee"><option value="">Choose</option><option value="c1">Alice</option><option value="c2" disabled>Bob</option></select>
<input id="amount" type="number" min="1" max="1000" step="1">
<input id="locked" type="number" readonly>
<fieldset id="group-fieldset"><input id="fielded" type="number"></fieldset>
<select id="grouped"><optgroup label="Closed" disabled><option value="g1">Closed one</option></optgroup><optgroup id="open" label="Open"><option value="g2">Open one</option></optgroup></select>
<input id="email" type="email" name="email">
<input id="memo" type="text" name="memo">
<input id="password" type="password" name="password">
<input id="token-field" type="text" name="accessToken">
<input id="pin" type="text" autocomplete="one-time-code">
<select id="api-select" name="apiKey"><option value="k1">k1</option></select>
<select id="multi" multiple><option value="a">a</option></select>
<input id="when" type="date">
<input id="agree" type="checkbox">
<input id="shifty" type="text" name="shifty">
<input id="stealer" type="text" name="stealer">
<input id="landing" type="text" name="landing">
<button id="go" type="button">Go</button>
</form>
<script>
window.reactChanges = [];
window.clicks = 0;
document.getElementById('stealer').addEventListener('focus', () => { setTimeout(() => document.getElementById('landing').focus(), 0); });
document.getElementById('go').addEventListener('click', () => { window.clicks++; });
for (const id of ['amount', 'attendee']) {
  const element = document.getElementById(id);
  const prototype = Object.getPrototypeOf(element);
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  let tracked = descriptor.get.call(element);
  // React's tracker: an own property that records what a plain assignment sets.
  Object.defineProperty(element, 'value', {
    configurable: true,
    get() { return descriptor.get.call(element); },
    set(next) { tracked = String(next); descriptor.set.call(element, next); },
  });
  const onEvent = () => {
    if (descriptor.get.call(element) !== tracked) {
      tracked = descriptor.get.call(element);
      window.reactChanges.push(id);
    }
  };
  element.addEventListener('input', onEvent);
  element.addEventListener('change', onEvent);
}
</script></body></html>`

/** The moments of one operation's input, in the order the engine reported them. */
function recordingHooks(): { moments: string[]; hooks: OperationSendHooks } {
  const moments: string[] = []
  return {
    moments,
    hooks: {
      beforeInput: () => moments.push('before-input'),
      acknowledged: () => moments.push('acknowledged'),
      valueChecked: (passed, isAllowed = true) =>
        moments.push(
          `value-checked:${passed}${isAllowed ? '' : ', not allowed'}`,
        ),
    },
  }
}

/** Builds the port a run gives the engine, over a real page: its click point is the centre of the unique target. */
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
      const read = await page.cdp.request('Runtime.evaluate', {
        expression: `(() => { const found = document.querySelectorAll(${JSON.stringify(selector)}); if (found.length !== 1) throw new Error('not unique'); const box = found[0].getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 } })()`,
        returnByValue: true,
      })
      return read.result.value as { x: number; y: number }
    },
  }
}

/** Sends one operation through the engine and answers what the page then holds. */
async function send(
  page: RealChromePage,
  operation: RepositoryOperation,
  learnerSecret?: string,
) {
  const recorded = recordingHooks()
  const prepared = await prepareOperation(portOf(page), {
    index: 1,
    total: 1,
    operation,
    learnerSecret,
  })
  await prepared.send(recorded.hooks)
  return recorded.moments
}

/** Reads a value out of the page. */
async function read(
  page: RealChromePage,
  expression: string,
): Promise<unknown> {
  return (
    await page.cdp.request('Runtime.evaluate', {
      expression,
      returnByValue: true,
    })
  ).result.value
}

/** Catches the refusal an operation raises, with the page left as it was. */
async function refusalOf(
  page: RealChromePage,
  operation: RepositoryOperation,
  learnerSecret?: string,
): Promise<OperationRefusal> {
  try {
    await send(page, operation, learnerSecret)
  } catch (error) {
    assert.ok(error instanceof OperationRefusal)
    return error
  }
  throw new Error('The operation was not refused.')
}

// Value: protects=the secret classification of a control by its type, name, id and autocomplete tokens; fails_when=a password, a secret-named control or a one-time-code control is read as ordinary; no_claim=the page's attributes are read right (real Chrome tests)
test('a control reads as secret by its type, its name or id, or an autocomplete token', () => {
  // Arrange
  const plain = {
    type: 'text',
    name: 'email',
    id: 'email',
    autocomplete: 'email',
  }
  // Act, Assert
  assert.equal(
    classifySecretControl({ ...plain, type: 'password' }),
    'type=password',
  )
  assert.equal(classifySecretControl({ ...plain, name: 'accessToken' }), 'name')
  assert.equal(classifySecretControl({ ...plain, id: 'apiKey' }), 'id')
  for (const token of [
    'current-password',
    'new-password',
    'one-time-code',
    'cc-number',
    'cc-csc',
  ])
    assert.equal(
      classifySecretControl({ ...plain, autocomplete: `section-a ${token}` }),
      'autocomplete',
    )
  assert.equal(classifySecretControl(plain), undefined)
  assert.equal(
    classifySecretControl({ ...plain, name: 'tokenCount' }),
    undefined,
  )
})

// protects=a native select is chosen the way a user chooses, so a React-controlled select sees the change; fails_when=the value is set with a plain assignment (the tracker swallows it) or no change event fires; no_claim=a real React app (the page emulates React's value tracker); real headless Chrome
test('choose sets a React-tracked select through the native setter and its change reaches the framework', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const moments = await send(page, {
    kind: 'choose',
    title: 'Attendee',
    selector: '#attendee',
    value: 'c1',
  })
  // Assert
  assert.deepEqual(moments, [
    'before-input',
    'acknowledged',
    'value-checked:true',
  ])
  assert.equal(
    await read(page, 'document.getElementById("attendee").value'),
    'c1',
  )
  assert.deepEqual(await read(page, 'window.reactChanges'), ['attendee'])
})

// protects=a number input takes its text through the native setter and reaches a React-controlled handler; fails_when=the text goes through a plain assignment, or the value does not read back; no_claim=a real React app; real headless Chrome
test('text into a number input sets the value through the native setter and the framework sees it', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const moments = await send(page, {
    kind: 'text',
    title: 'Amount',
    selector: '#amount',
    text: '120',
  })
  // Assert
  assert.deepEqual(moments, [
    'before-input',
    'acknowledged',
    'value-checked:true',
  ])
  assert.equal(
    await read(page, 'document.getElementById("amount").value'),
    '120',
  )
  assert.deepEqual(await read(page, 'window.reactChanges'), ['amount'])
})

// Value: protects=the question "what happens when I type too much?": a number that the field's limits do not allow, or that the app sets back to its limit, was typed, so the operation is done, and the check says that the limits do not allow it, or that the control holds something else; fails_when=the operation ends the run at the very moment the learner asked about; seam=none; real headless Chrome
test('a number that is too large goes on: once refused by the field’s limits, once set back by the app', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const amount = { kind: 'text', title: 'Amount', selector: '#amount' } as const
  // Act
  const refusedByLimits = await send(page, { ...amount, text: '5000' })
  const shownThen = await read(
    page,
    'document.getElementById("amount").value + " " + document.getElementById("amount").validity.valid',
  )
  await read(
    page,
    `document.getElementById('amount').addEventListener('input', (event) => { if (Number(event.target.value) > 1000) event.target.value = '1000' })`,
  )
  const setBackByApp = await send(page, { ...amount, text: '7000' })
  // Assert
  assert.deepEqual(refusedByLimits, [
    'before-input',
    'acknowledged',
    'value-checked:true, not allowed',
  ])
  assert.equal(shownThen, '5000 false')
  assert.deepEqual(setBackByApp, [
    'before-input',
    'acknowledged',
    'value-checked:false',
  ])
  assert.equal(
    await read(page, 'document.getElementById("amount").value'),
    '1000',
  )
})

// protects=a text that is no number is refused before the app hears of it; fails_when=the app gets an empty number that nobody typed, or the refusal blames the selector; no_claim=none beyond protects; real headless Chrome
test('a text that is no number is refused at its text, and the number field keeps its value', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  await read(page, 'document.getElementById("amount").value = "7"')
  const amount = { kind: 'text', title: 'Amount', selector: '#amount' } as const
  // Act
  const refusals = await Promise.all(
    ['a dozen', '1,5', '+3', '7.', '1e999'].map((text) =>
      refusalOf(page, { ...amount, text }),
    ),
  )
  // Assert
  for (const { code, message, path, sent, sideEffects } of refusals)
    assert.deepEqual(
      { code, message, path, sent, sideEffects },
      {
        code: 'INPUT_NOT_ACCEPTED',
        message:
          'Operation 1 (Amount) was not sent: #amount is a number field, which holds no such text. Write the number with a point and without signs of grouping.',
        path: 'operations[0].text',
        sent: 'not-sent',
        sideEffects: 'none',
      },
    )
  assert.equal(await read(page, 'document.getElementById("amount").value'), '7')
  assert.deepEqual(await read(page, 'window.reactChanges'), [])
})

// protects=every way to write a number that Chrome's number field takes is taken, and an empty text clears the field; fails_when=Codebook refuses a number that somebody can type; no_claim=none beyond protects; real headless Chrome
test('the numbers that Chrome’s number field takes are sent as they are written', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  await read(page, 'document.getElementById("amount").step = "any"')
  // Act
  const shown: unknown[] = []
  for (const text of ['-1.5', '.5', '007', '2e2', '']) {
    await send(page, {
      kind: 'text',
      title: 'Amount',
      selector: '#amount',
      text,
    })
    shown.push(await read(page, 'document.getElementById("amount").value'))
  }
  // Assert
  assert.deepEqual(shown, ['-1.5', '.5', '007', '2e2', ''])
})

// Value: protects=the learner from a run that says it typed into a field while the text went into another: an app that moves the keyboard at the last moment; fails_when=the operation is told as done; seam=the keyboard is moved right before Chrome inserts the text, which no test can time from the page; real headless Chrome
test('a text that went to another field ends the operation, since its own field never had it', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const port = portOf(page)
  const movesKeyboard: OperationPort = {
    ...port,
    pageCdp: async () => ({
      request: async (method, params, timeoutMs) => {
        if (method === 'Input.insertText')
          await read(page, 'document.getElementById("landing").focus()')
        return page.cdp.request(method, params, timeoutMs)
      },
    }),
  }
  const prepared = await prepareOperation(movesKeyboard, {
    index: 1,
    total: 1,
    operation: { kind: 'text', title: 'Memo', selector: '#memo', text: 'milk' },
  })
  // Act
  const failure = await prepared.send(recordingHooks().hooks).then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(failure.sent, 'sent')
  assert.equal(
    await read(page, 'document.getElementById("landing").value'),
    'milk',
  )
})

// Value: protects=a text field whose app rewrites what somebody types (a mask, capitals) or takes itself away once it has the text: the run goes on, and says that the text changed or that nobody could read it; fails_when=such an app cannot be explained at all; seam=none; real headless Chrome
test('a text that the app rewrites, and one whose field goes away, are both done', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const memo = { kind: 'text', title: 'Memo', selector: '#memo' } as const
  await read(
    page,
    `document.getElementById('memo').addEventListener('input', (event) => { event.target.value = event.target.value.toUpperCase() }, { once: true })`,
  )
  // Act
  const rewritten = await send(page, { ...memo, text: 'milk' })
  const shownThen = await read(page, 'document.getElementById("memo").value')
  await read(
    page,
    `document.getElementById('memo').addEventListener('input', (event) => event.target.remove())`,
  )
  const gone = await send(page, { ...memo, text: 'bread' })
  // Assert
  assert.deepEqual(rewritten, [
    'before-input',
    'acknowledged',
    'value-checked:false',
  ])
  assert.equal(shownThen, 'MILK')
  assert.deepEqual(gone, [
    'before-input',
    'acknowledged',
    'value-checked:undefined',
  ])
})

// protects=text into an email input goes through the browser's text insertion and reads back; a textarea-like control gets the same; fails_when=the value is missing after the send; no_claim=none beyond protects; real headless Chrome
test('text into a text-like input is typed through the browser and read back', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const moments = await send(page, {
    kind: 'text',
    title: 'Email',
    selector: '#email',
    text: 'learner@example.invalid',
  })
  // Assert
  assert.deepEqual(moments, [
    'before-input',
    'acknowledged',
    'value-checked:true',
  ])
  assert.equal(
    await read(page, 'document.getElementById("email").value'),
    'learner@example.invalid',
  )
})

// protects=a click presses and releases once at the target; fails_when=no click or two clicks reach the page; no_claim=the run's own click-point code (the port reads the centre here); real headless Chrome
test('click presses and releases the unique target once', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const moments = await send(page, {
    kind: 'click',
    title: 'Go',
    selector: '#go',
  })
  // Assert
  assert.deepEqual(moments, ['before-input', 'acknowledged'])
  assert.equal(await read(page, 'window.clicks'), 1)
})

// protects=a missing or disabled option fails before any input with OPTION_NOT_AVAILABLE naming the value; fails_when=the select changes, or the code is another; no_claim=none beyond protects; real headless Chrome
test('choose refuses a missing and a disabled option before anything is sent', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const missing = await refusalOf(page, {
    kind: 'choose',
    title: 'Attendee',
    selector: '#attendee',
    value: 'nobody',
  })
  const disabled = await refusalOf(page, {
    kind: 'choose',
    title: 'Attendee',
    selector: '#attendee',
    value: 'c2',
  })
  // Assert
  assert.equal(missing.code, 'OPTION_NOT_AVAILABLE')
  assert.match(missing.message, /no option with the value "nobody"/)
  assert.equal(disabled.code, 'OPTION_NOT_AVAILABLE')
  assert.match(disabled.message, /a disabled option with the value "c2"/)
  assert.equal(missing.sent, 'not-sent')
  assert.equal(missing.path, 'operations[0].value')
  assert.equal(
    await read(page, 'document.getElementById("attendee").value'),
    '',
  )
})

// protects=controls a send cannot drive answer CONTROL_KIND_NOT_SUPPORTED naming the kind, with click advice where a click fits; fails_when=a multiple select, a date input or a checkbox given text is typed into; no_claim=none beyond protects; real headless Chrome
test('controls a send cannot drive are refused naming their kind and suggesting a click where it fits', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const multiple = await refusalOf(page, {
    kind: 'choose',
    title: 'Multi',
    selector: '#multi',
    value: 'a',
  })
  const date = await refusalOf(page, {
    kind: 'text',
    title: 'When',
    selector: '#when',
    text: '2026-01-01',
  })
  const checkbox = await refusalOf(page, {
    kind: 'text',
    title: 'Agree',
    selector: '#agree',
    text: 'on',
  })
  const chooseIntoInput = await refusalOf(page, {
    kind: 'choose',
    title: 'Memo',
    selector: '#memo',
    value: 'x',
  })
  // Assert
  for (const refusal of [multiple, date, checkbox, chooseIntoInput])
    assert.equal(refusal.code, 'CONTROL_KIND_NOT_SUPPORTED')
  assert.match(multiple.message, /<select multiple>/)
  assert.match(date.message, /<input type="date">/)
  assert.match(
    checkbox.message,
    /<input type="checkbox">.*Use a click operation/,
  )
  assert.match(chooseIntoInput.message, /native single <select>/)
  assert.equal(await read(page, 'document.getElementById("when").value'), '')
})

// protects=chat text never goes into a control that reads as a secret: a password, a secret-named control and a one-time-code control answer SECRET_INPUT_FROM_CHAT and the control stays empty; fails_when=any of them receives the text; no_claim=none beyond protects; real headless Chrome
test('chat text into a password, a secret-named or a one-time-code control is refused with SECRET_INPUT_FROM_CHAT and sends nothing', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const refusals = []
  for (const selector of ['#password', '#token-field', '#pin'])
    refusals.push(
      await refusalOf(page, {
        kind: 'text',
        title: 'Secret',
        selector,
        text: 'not-from-chat',
      }),
    )
  // Assert
  for (const refusal of refusals) {
    assert.equal(refusal.code, 'SECRET_INPUT_FROM_CHAT')
    assert.equal(refusal.sent, 'not-sent')
    assert.doesNotMatch(refusal.message, /not-from-chat/)
  }
  assert.equal(
    await read(
      page,
      '["password","token-field","pin"].map((id) => document.getElementById(id).value).join("")',
    ),
    '',
  )
})

// protects=choosing an option of a secret-named select is refused with SECRET_INPUT_VISIBLE because the chosen label would show in frames; fails_when=the select changes or the code is another; no_claim=none beyond protects; real headless Chrome
test('choose into a secret-named select is refused with SECRET_INPUT_VISIBLE', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const refusal = await refusalOf(page, {
    kind: 'choose',
    title: 'Key',
    selector: '#api-select',
    value: 'k1',
  })
  // Assert
  assert.equal(refusal.code, 'SECRET_INPUT_VISIBLE')
  assert.equal(refusal.sent, 'not-sent')
})

// protects=an ask-learner secret is typed into a password control with the learner's answer, and into nothing else; fails_when=the answer is not typed, or a plain text input receives it; no_claim=the learner is asked in the editor (service tests); real headless Chrome
test('an ask-learner operation types the learner secret into a password input and is refused for a visible control', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const operation = (selector: string): RepositoryOperation => ({
    kind: 'text',
    title: 'Password',
    selector,
    secret: 'ask-learner',
  })
  // Act
  const visible = await refusalOf(page, operation('#memo'), 'typed-by-learner')
  const moments = await send(page, operation('#password'), 'typed-by-learner')
  // Assert
  assert.equal(visible.code, 'SECRET_INPUT_VISIBLE')
  assert.equal(visible.path, 'operations[0].secret')
  assert.doesNotMatch(visible.message, /typed-by-learner/)
  assert.equal(await read(page, 'document.getElementById("memo").value'), '')
  assert.deepEqual(moments, [
    'before-input',
    'acknowledged',
    'value-checked:true',
  ])
  assert.equal(
    await read(page, 'document.getElementById("password").value'),
    'typed-by-learner',
  )
})

// protects=the secret classification is read again right before the input: a control that turns into a password after it was resolved receives no chat text; fails_when=the text reaches a control that became secret; no_claim=none beyond protects; real headless Chrome
test('a control that turns into a password between resolution and the input receives nothing', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const prepared = await prepareOperation(portOf(page), {
    index: 1,
    total: 1,
    operation: {
      kind: 'text',
      title: 'Shifty',
      selector: '#shifty',
      text: 'not-from-chat',
    },
  })
  await read(page, 'document.getElementById("shifty").type = "password"')
  // Act
  const failure = await prepared.send(recordingHooks().hooks).then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.code, 'SECRET_INPUT_VISIBLE')
  assert.equal(failure.sent, 'not-sent')
  assert.equal(await read(page, 'document.getElementById("shifty").value'), '')
})

// protects=a click target is read again right before the press: a target that moved is pressed where it now is, and one that disappeared is refused as INPUT_NOT_ACCEPTED, not sent, with no mouse event; fails_when=the press goes to the centre read at preparation, or a vanished target is pressed; no_claim=a real page (a scripted port answers the two reads and records the mouse events)
test('a click re-reads its target right before the press and refuses one that is gone', async () => {
  // Arrange
  const mouseEvents: { type: string; x: number; y: number }[] = []
  const cdp = {
    request: async (
      _method: string,
      parameters: { type: string; x: number; y: number },
    ) => {
      mouseEvents.push({
        type: parameters.type,
        x: parameters.x,
        y: parameters.y,
      })
      return {}
    },
  } as unknown as Cdp
  const answers: ({ x: number; y: number } | Error)[] = [
    // The two preparations read first, then each send reads again.
    { x: 10, y: 10 },
    { x: 10, y: 10 },
    { x: 50, y: 60 },
    new Error('#go is not a unique visible enabled target (not-visible)'),
  ]
  const port: OperationPort = {
    pageCdp: async () => cdp,
    origins: () => [],
    assertCurrent: (): void => {},
    millisecondsSinceNavigation: () => Number.POSITIVE_INFINITY,
    ...NEVER_HELD,
    isPagePaused: () => false,
    sleep: (): Promise<void> => delay(1),
    readClickPoint: async () => {
      const answer = answers.shift()!
      if (answer instanceof Error) throw answer
      return answer
    },
  }
  const operation: RepositoryOperation = {
    kind: 'click',
    title: 'Go',
    selector: '#go',
  }
  const moved = await prepareOperation(port, { index: 1, total: 1, operation })
  const gone = await prepareOperation(port, { index: 1, total: 1, operation })
  const moments = recordingHooks()
  // Act
  await moved.send(moments.hooks)
  const mouseEventsAfterMove = [...mouseEvents]
  mouseEvents.length = 0
  const refusal = await gone.send(recordingHooks().hooks).then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.deepEqual(mouseEventsAfterMove, [
    { type: 'mousePressed', x: 50, y: 60 },
    { type: 'mouseReleased', x: 50, y: 60 },
  ])
  assert.ok(refusal instanceof OperationRefusal)
  assert.equal(refusal.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(refusal.sent, 'not-sent')
  assert.deepEqual(mouseEvents, [])
})

// protects=the settle wait returns once the page is complete and quiet for the window, and ends with NAVIGATION_NOT_SETTLED when navigation never stops; fails_when=an operation is sent into a page that still loads, or a quiet page waits for the bound; no_claim=Chrome's real load events (the run records main-frame navigations); a fake channel stands in for the page's readyState, as the configured run tests do
test('the settle wait passes a quiet complete page and refuses a page that keeps navigating', async () => {
  // Arrange
  const states = ['loading', 'loading', 'complete']
  const quietCdp = {
    request: async () => ({ result: { value: states.shift() ?? 'complete' } }),
  } as unknown as Cdp
  const port = (sinceNavigationMs: () => number): OperationPort => ({
    pageCdp: async () => quietCdp,
    origins: () => [],
    assertCurrent: (): void => {},
    millisecondsSinceNavigation: sinceNavigationMs,
    ...NEVER_HELD,
    isPagePaused: () => false,
    sleep: (): Promise<void> => delay(5),
    readClickPoint: async () => ({ x: 0, y: 0 }),
  })
  // Act
  await waitForSettledPage(
    port(() => 600),
    2,
    2_000,
  )
  const refusal = await waitForSettledPage(
    port(() => 10),
    2,
    120,
  ).then(
    () => undefined,
    (error: unknown) => error,
  )
  // Assert
  assert.ok(refusal instanceof OperationRefusal)
  assert.equal(refusal.code, 'NAVIGATION_NOT_SETTLED')
  assert.equal(refusal.operationIndex, 2)
  assert.equal(refusal.sent, 'not-sent')
})

for (const { says, answer } of [
  {
    says: 'and its question fails',
    answer: (): boolean => {
      throw new Error('Selected page left its owned application origin')
    },
  },
  { says: 'after the page before still answered', answer: () => true },
])
  // Value: protects=a page whose own guard leads the visitor to a sign-in service while the next control is looked for goes on when it is back; fails_when=the question that the other page answered ends the run as an unexpected failure
  test(`a page that leaves for another site while the control is looked for ${says} is waited for`, async () => {
    // Arrange
    let looks = 0
    let isAway = false
    const port: OperationPort = {
      ...NEVER_HELD,
      pageCdp: async () =>
        ({
          request: async () => ({ result: { value: 'complete' } }),
        }) as unknown as Cdp,
      origins: () => [],
      mayShowOtherSite: () => isAway,
      assertCurrent: () => undefined,
      millisecondsSinceNavigation: () => 600,
      isPagePaused: () => false,
      sleep: async () => {
        isAway = false
      },
      readClickPoint: async () => ({ x: 0, y: 0 }),
    }

    // Act
    await waitForSettledPage(port, 2, 1_000, {
      page: '/orders',
      isShown: () => true,
      shownWords: () => 'the browser still shows /orders',
      answerRestMs: () => 0,
      isControlThere: async () => {
        looks += 1
        if (looks > 1) return true
        isAway = true
        return answer()
      },
    })

    // Assert
    assert.equal(looks, 2)
  })

// Value: protects=a page that loads anew and compiles for longer than a question to the page may take is waited for, since Chrome keeps the question until the new document stands; fails_when=the unanswered question ends the run as an unexpected failure
test('a page that answers nothing while its next document is under way is waited for as long as the server owes it', async () => {
  // Arrange
  let questions = 0
  const port: OperationPort = {
    ...NEVER_HELD,
    pageCdp: async () =>
      ({
        request: async (method: string) => {
          questions += 1
          if (questions === 1) throw new CdpRequestTimeoutError(method)
          return { result: { type: 'string', value: 'complete' } }
        },
      }) as unknown as Cdp,
    origins: () => [],
    assertCurrent: () => undefined,
    millisecondsSinceNavigation: () => 600,
    isPagePaused: () => false,
    sleep: async () => undefined,
    readClickPoint: async () => ({ x: 0, y: 0 }),
  }
  const expected = (restMs: number) => ({
    page: '/orders',
    isShown: () => true,
    shownWords: () => 'the browser still shows /orders',
    answerRestMs: () => restMs,
    isControlThere: async () => true,
  })

  // Act
  await waitForSettledPage(port, 2, 0, expected(1_000))
  const askedUntilAnswered = questions
  questions = 0
  const unowed = await waitForSettledPage(port, 2, 0, expected(0)).then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.equal(askedUntilAnswered, 2)
  assert.ok(unowed instanceof CdpRequestTimeoutError)
})

// Value: protects=a new document that comes between the page's rest and the look for the control is waited for like every other one; fails_when=the unanswered look ends the run as an unexpected failure
test('a control that cannot be looked for while the next document is under way is asked for again as long as the server owes it', async () => {
  // Arrange
  let looks = 0
  const port: OperationPort = {
    ...NEVER_HELD,
    pageCdp: async () =>
      ({
        request: async () => ({
          result: { type: 'string', value: 'complete' },
        }),
      }) as unknown as Cdp,
    origins: () => [],
    assertCurrent: () => undefined,
    millisecondsSinceNavigation: () => 600,
    isPagePaused: () => false,
    sleep: async () => undefined,
    readClickPoint: async () => ({ x: 0, y: 0 }),
  }
  const expected = (restMs: number) => ({
    page: '/orders',
    isShown: () => true,
    shownWords: () => 'the browser still shows /orders',
    answerRestMs: () => restMs,
    isControlThere: async (): Promise<boolean> => {
      looks += 1
      if (looks === 1) throw new CdpRequestTimeoutError('Runtime.evaluate')
      return true
    },
  })

  // Act
  await waitForSettledPage(port, 2, 0, expected(1_000))
  const looksUntilThere = looks
  looks = 0
  const unowed = await waitForSettledPage(port, 2, 0, expected(0)).then(
    () => undefined,
    (error: unknown) => error,
  )

  // Assert
  assert.equal(looksUntilThere, 2)
  assert.ok(unowed instanceof CdpRequestTimeoutError)
})

// protects=a read-only number input is refused as INPUT_NOT_ACCEPTED in preparation and right before the send, and keeps its value; fails_when=the native setter writes into a read-only control; no_claim=none beyond protects; real headless Chrome
test('text into a read-only number input is refused before and after preparation and writes nothing', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const operation: RepositoryOperation = {
    kind: 'text',
    title: 'Locked',
    selector: '#locked',
    text: '5',
  }
  // Act
  const atPreparation = await refusalOf(page, operation)
  await read(page, 'document.getElementById("locked").readOnly = false')
  const prepared = await prepareOperation(portOf(page), {
    index: 1,
    total: 1,
    operation,
  })
  await read(page, 'document.getElementById("locked").readOnly = true')
  const beforeSend = await prepared
    .send(recordingHooks().hooks)
    .then(() => undefined)
    .catch((error: unknown) => error)
  // Assert
  assert.equal(atPreparation.code, 'INPUT_NOT_ACCEPTED')
  assert.ok(beforeSend instanceof OperationRefusal)
  assert.equal(beforeSend.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(await read(page, 'document.getElementById("locked").value'), '')
})

// protects=a number input inside <fieldset disabled> is refused as INPUT_NOT_ACCEPTED in preparation and right before the send, and keeps its value; fails_when=only the control's own disabled flag decides, so the native setter writes into a control the browser treats as disabled; no_claim=none beyond protects; real headless Chrome
test('text into a number input inside a disabled fieldset is refused before and after preparation and writes nothing', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const operation: RepositoryOperation = {
    kind: 'text',
    title: 'Fielded',
    selector: '#fielded',
    text: '5',
  }
  const prepared = await prepareOperation(portOf(page), {
    index: 1,
    total: 1,
    operation,
  })
  await read(page, 'document.getElementById("group-fieldset").disabled = true')
  // Act
  const atPreparation = await refusalOf(page, operation)
  const beforeSend = await prepared
    .send(recordingHooks().hooks)
    .then(() => undefined)
    .catch((error: unknown) => error)
  // Assert
  assert.equal(atPreparation.code, 'INPUT_NOT_ACCEPTED')
  assert.ok(beforeSend instanceof OperationRefusal)
  assert.equal(beforeSend.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(await read(page, 'document.getElementById("fielded").value'), '')
})

// protects=an option inside a disabled optgroup is OPTION_NOT_AVAILABLE in preparation and right before the send; fails_when=the option's own disabled flag alone decides, so the choice is applied; no_claim=none beyond protects; real headless Chrome
test('choose refuses an option inside a disabled optgroup before and after preparation', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const choose = (value: string): RepositoryOperation => ({
    kind: 'choose',
    title: 'Group',
    selector: '#grouped',
    value,
  })
  const prepared = await prepareOperation(portOf(page), {
    index: 1,
    total: 1,
    operation: choose('g2'),
  })
  await read(page, 'document.getElementById("open").disabled = true')
  // Act
  const atPreparation = await refusalOf(page, choose('g1'))
  const beforeSend = await prepared
    .send(recordingHooks().hooks)
    .then(() => undefined)
    .catch((error: unknown) => error)
  // Assert
  assert.equal(atPreparation.code, 'OPTION_NOT_AVAILABLE')
  assert.ok(beforeSend instanceof OperationRefusal)
  assert.equal(beforeSend.code, 'OPTION_NOT_AVAILABLE')
  // The select still holds its first usable option from the page load.
  assert.equal(
    await read(page, 'document.getElementById("grouped").value'),
    'g2',
  )
})

// protects=a text insert held by a learning stop in the control's handler waits as long as a pause may be held, not the channel's default; fails_when=the insert is requested with the default 20 s deadline; no_claim=the stop itself (the channel records the deadline it is given and the real insert answers at once)
test('a text operation requests its insert with the pause-length deadline', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const insertDeadlines: (number | undefined)[] = []
  const recording = new Proxy(page.cdp, {
    get(target, property) {
      if (property !== 'request') return Reflect.get(target, property)
      return (method: string, params: object, timeoutMs?: number) => {
        if (method === 'Input.insertText') insertDeadlines.push(timeoutMs)
        return (
          target.request as (
            ...parameters: [string, object, number | undefined]
          ) => Promise<unknown>
        ).call(target, method, params, timeoutMs)
      }
    },
  })
  const port = { ...portOf(page), pageCdp: async () => recording }
  // Act
  const prepared = await prepareOperation(port, {
    index: 1,
    total: 1,
    operation: {
      kind: 'text',
      title: 'Email',
      selector: '#email',
      text: 'learner@example.invalid',
    },
  })
  await prepared.send(recordingHooks().hooks)
  // Assert
  assert.deepEqual(insertDeadlines, [REPOSITORY_RUN_TIMEOUT_MS])
})

// protects=a select that an input/change handler replaces is read on the control the page now shows: the choice was made, and the replacement holds another value; fails_when=the check reads the detached old node and says that the choice stands, or the operation ends the run; no_claim=a real React app (a handler script stands in for a re-render); real headless Chrome
test('a select replaced by its change handler with another value is done, and does not read as holding the choice', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  await read(
    page,
    `(() => { const old = document.getElementById('attendee'); old.addEventListener('change', () => { const next = document.createElement('select'); next.id = 'attendee'; next.innerHTML = '<option value="">Choose</option><option value="c1">Alice</option>'; old.replaceWith(next) }) })()`,
  )
  // Act
  const moments = await send(page, {
    kind: 'choose',
    title: 'Attendee',
    selector: '#attendee',
    value: 'c1',
  })
  // Assert
  assert.deepEqual(moments, [
    'before-input',
    'acknowledged',
    'value-checked:false',
  ])
  assert.equal(
    await read(page, 'document.getElementById("attendee").value'),
    '',
  )
})

// protects=a select that its handler replaces by a control holding the chosen value passes; fails_when=a re-render that keeps the value is refused; no_claim=a real React app; real headless Chrome
test('a select replaced by its change handler with a control holding the chosen value passes', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  await read(
    page,
    `(() => { const old = document.getElementById('attendee'); old.addEventListener('change', () => { const next = document.createElement('select'); next.id = 'attendee'; next.innerHTML = '<option value="">Choose</option><option value="c1" selected>Alice</option>'; old.replaceWith(next) }) })()`,
  )
  // Act
  const moments = await send(page, {
    kind: 'choose',
    title: 'Attendee',
    selector: '#attendee',
    value: 'c1',
  })
  // Assert
  assert.deepEqual(moments, [
    'before-input',
    'acknowledged',
    'value-checked:true',
  ])
})

// protects=text goes only to the control that holds the focus at the last look: a page that moves the focus just after the focus step gets a refusal and no text lands in either control; fails_when=the text is inserted into the control that took the focus; no_claim=shadow-root focus (the same walk is not exercised here); real headless Chrome
test('a page that moves the focus away right after the focus step receives no text', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  // Act
  const refusal = await refusalOf(page, {
    kind: 'text',
    title: 'Stealer',
    selector: '#stealer',
    text: 'not-from-chat',
  })
  // Assert
  assert.equal(refusal.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(refusal.sent, 'not-sent')
  assert.equal(await read(page, 'document.getElementById("stealer").value'), '')
  assert.equal(await read(page, 'document.getElementById("landing").value'), '')
})

// Protects from: a run that says nothing happened and takes the text again elsewhere, although the app opened a dialog when the refused field took the focus.
test('a text refused after its field took the focus reports unknown side effects, so the run does not go on', async (context) => {
  for (const { page: html, change, effect } of [
    {
      page: `<input id="field"><dialog><input id="inner"></dialog><script>
        field.addEventListener('focus', () => { document.querySelector('dialog').showModal(); inner.focus() })</script>`,
      change: '0',
      effect: 'document.querySelector("dialog").open',
    },
    {
      page: `<input id="field"><p id="note"></p><script>
        field.addEventListener('focus', () => { note.textContent = 'opened'; field.name = 'accessToken' })</script>`,
      change: '0',
      effect: 'note.textContent === "opened"',
    },
    {
      page: `<input id="field"><script>
        field.addEventListener('focus', () => { window.focused = true })</script>`,
      change: 'field.disabled = true',
      effect: 'window.focused === undefined',
    },
  ]) {
    // Arrange
    const page = await openRealChromePage(context, `<!doctype html>${html}`)
    if (!page) return
    const operation: RepositoryOperation = {
      kind: 'text',
      title: 'Search',
      selector: '#field',
      text: 'cats',
    }
    const prepared = await prepareOperation(portOf(page), {
      index: 1,
      total: 1,
      operation,
    })
    await read(page, change)
    // Act
    const refusal = await prepared.send(recordingHooks().hooks).then(
      () => undefined,
      (error: unknown) => error,
    )
    // Assert: only the field that was disabled before the focus step left the app untouched.
    const isUntouched = change !== '0'
    assert.ok(refusal instanceof OperationRefusal)
    assert.equal(refusal.sent, 'not-sent')
    assert.equal(await read(page, effect), true)
    assert.equal(refusal.sideEffects, isUntouched ? 'none' : 'unknown')
    assert.equal(
      operationRefusedOf(refusal, operation) !== undefined,
      isUntouched,
    )
  }
})

// protects=ENG-8 page facts for the saved-session confirmation: an enabled option is named by its label, a disabled option, a secret select, a password control and a missing control are not, and the read sends no input event; fails_when=a value or disabled label is read, a secret select's label leaves the page, or the read sends an Input request; no_claim=the dialog's wording; real headless Chrome
test('the confirmation read names an enabled option by its label, hides secrets, finds no absent field and sends no input', async (context) => {
  // Arrange
  const page = await openRealChromePage(context, FIXTURE)
  if (!page) return
  const methods: string[] = []
  const recordingPort: OperationPort = {
    ...portOf(page),
    pageCdp: async () =>
      new Proxy(page.cdp, {
        get(target, property) {
          if (property !== 'request') return Reflect.get(target, property)
          return (method: string, ...rest: unknown[]) => {
            methods.push(method)
            return (target.request as (...args: unknown[]) => unknown)(
              method,
              ...rest,
            )
          }
        },
      }),
  }
  const operations: RepositoryOperation[] = [
    { kind: 'choose', title: 'Attendee', selector: '#attendee', value: 'c1' },
    { kind: 'choose', title: 'Disabled', selector: '#attendee', value: 'c2' },
    { kind: 'choose', title: 'Key', selector: '#api-select', value: 'k1' },
    {
      kind: 'text',
      title: 'Password',
      selector: '#password',
      secret: 'ask-learner',
    },
    { kind: 'text', title: 'Memo', selector: '#memo', text: 'hello' },
    { kind: 'text', title: 'Absent', selector: '#absent', text: 'x' },
    { kind: 'click', title: 'Go', selector: '#go' },
  ]
  // Act
  const facts = await readOperationConfirmationFacts(recordingPort, operations)
  // Assert
  assert.deepEqual(facts, [
    { index: 1, found: true, secret: false, optionLabel: 'Alice' },
    { index: 2, found: true, secret: false },
    { index: 3, found: true, secret: true },
    { index: 4, found: true, secret: true },
    { index: 5, found: true, secret: false },
    { index: 6, found: false, secret: false },
    { index: 7, found: true, secret: false },
  ])
  assert.equal(
    methods.some((method) => method.startsWith('Input.')),
    false,
  )
})

// Value: protects=ENG-8 confirmation facts are built from the page's description of each control without a browser: click, absent, secret by type, name, id or autocomplete, and option label; fails_when=a secret select keeps its label, a missing control reads as found, a click needs the page, or an attribute-less control reads as secret; why_new=the real-Chrome test above is skipped where no Chrome exists, so these branches went unmeasured; seam=scripted Runtime.evaluate answer on the OperationPort; no_claim=the in-page description (covered in configuredOperationsPage.test.ts)
test('the confirmation facts mark a control secret by any one attribute, keep a plain option label and report absent controls as not found', async () => {
  // Arrange
  const described = [
    null,
    { found: false },
    { found: true, type: 'password' },
    { found: true, name: 'accessToken' },
    { found: true, autocomplete: 'one-time-code', optionLabel: 'Hidden' },
    { found: true, type: 'text', name: 'memo', optionLabel: 'Alice' },
    { found: true },
  ]
  const port: OperationPort = {
    pageCdp: async () =>
      ({
        request: async () => ({ result: { value: described } }),
      }) as unknown as Cdp,
    origins: () => ['http://127.0.0.1:1'],
    assertCurrent: (): void => {},
    millisecondsSinceNavigation: () => Number.POSITIVE_INFINITY,
    ...NEVER_HELD,
    isPagePaused: () => false,
    sleep: async (): Promise<void> => {},
    readClickPoint: async () => ({ x: 0, y: 0 }),
  }
  const operations: RepositoryOperation[] = [
    { kind: 'click', title: 'Go', selector: '#go' },
    { kind: 'text', title: 'Absent', selector: '#absent', text: 'x' },
    { kind: 'text', title: 'Pw', selector: '#pw', secret: 'ask-learner' },
    { kind: 'text', title: 'Token', selector: '#t', text: 'x' },
    { kind: 'choose', title: 'Otp', selector: '#otp', value: 'v' },
    { kind: 'choose', title: 'Attendee', selector: '#c', value: 'c1' },
    { kind: 'text', title: 'Bare', selector: '#bare', text: 'x' },
  ]
  // Act
  const facts = await readOperationConfirmationFacts(port, operations)
  // Assert
  assert.deepEqual(facts, [
    { index: 1, found: true, secret: false },
    { index: 2, found: false, secret: false },
    { index: 3, found: true, secret: true },
    { index: 4, found: true, secret: true },
    { index: 5, found: true, secret: true },
    { index: 6, found: true, secret: false, optionLabel: 'Alice' },
    { index: 7, found: true, secret: false },
  ])
})

/** A page whose search field meets something once it holds the whole word, right in the handler of the last key. */
const pageThat = (happens: string): string => `<!doctype html>
  <input id="search" type="search"><input id="next"><script>
  const search = document.querySelector('#search')
  search.addEventListener('input', () => {
    if (search.value === 'cats') { ${happens} }
  })
</script>`
const TYPE_CATS: RepositoryOperation = {
  kind: 'text',
  title: 'Type the term',
  selector: '#search',
  text: 'cats',
  typing: { everyMs: 30 },
}

// Value: protects=the learner from "the app changed the field" when nobody read another text there: after the last key the field may be covered by its own suggestions, disabled, replaced, or gone with its page; fails_when=one of them is told as a changed text or ends the run, or a field that still reads the text and only lost the focus is told as changed; why_new=only a rewritten field was tried; seam=a real headless Chrome, and one call held until the page has left; no_claim=what the run says of each (typedTextSaved.test.ts)
test('the check after a typed text says that the field reads another text only when it read one', async (context) => {
  // Arrange
  const cases = [
    { happens: `search.value = 'CATS'`, check: 'value-checked:false' },
    {
      happens: `document.querySelector('#next').focus()`,
      check: 'value-checked:true',
    },
    {
      happens: `document.body.insertAdjacentHTML('beforeend', '<div style="position:fixed;inset:0;background:white">suggestions</div>')`,
      check: 'value-checked:undefined',
    },
    { happens: `search.disabled = true`, check: 'value-checked:undefined' },
    { happens: `search.remove()`, check: 'value-checked:undefined' },
  ]
  for (const { happens, check } of cases) {
    const page = await openRealChromePage(context, pageThat(happens))
    if (!page) return

    // Act
    const moments = await send(page, TYPE_CATS)

    // Assert
    assert.deepEqual(moments, ['before-input', 'acknowledged', check], happens)
  }
})

// Value: protects=the same words when the last key opened another page before the check: Chrome answers that the field's document is gone; and a run whose channel to Chrome no longer answers, which must not go on as if the typing had ended well; fails_when=the gone document ends the run, or the missing answer is swallowed; why_new=the check's own request never failed in a test; seam=a real headless Chrome whose page is taken away, and whose answer is withheld, right before the check; no_claim=how long a real request waits
test('a typed text goes on when its page left before the check, and ends when the browser does not answer the check', async (context) => {
  // Arrange
  const beforeCheck = async (
    page: RealChromePage,
    happens: () => Promise<void>,
  ): Promise<string[]> => {
    const { cdp } = page
    const recorded = recordingHooks()
    const watched = new Proxy(cdp, {
      get: (target, name) =>
        name === 'request'
          ? async (...call: Parameters<Cdp['request']>): Promise<unknown> => {
              if (JSON.stringify(call[1] ?? {}).includes('"phase":"verify"'))
                await happens()
              return target.request(...call)
            }
          : Reflect.get(target, name),
    })
    const prepared = await prepareOperation(
      { ...portOf(page), pageCdp: async () => watched },
      { index: 1, total: 1, operation: TYPE_CATS, learnerSecret: undefined },
    )
    await prepared.send(recorded.hooks)
    return recorded.moments
  }
  const page = await openRealChromePage(context, pageThat(''))
  const silent = await openRealChromePage(context, pageThat(''))
  if (!page || !silent) return

  // Act
  const left = await beforeCheck(page, async () => {
    await page.cdp.request('Page.navigate', { url: `${page.origin}/results` })
    await waitUntil(
      async () => (await read(page, 'location.pathname')) === '/results',
      'the next page',
    )
  })
  const unanswered = beforeCheck(silent, () =>
    Promise.reject(new CdpRequestTimeoutError('Runtime.callFunctionOn')),
  )

  // Assert
  assert.deepEqual(left, [
    'before-input',
    'acknowledged',
    'value-checked:undefined',
  ])
  await assert.rejects(unanswered, {
    code: 'INPUT_NOT_ACCEPTED',
    message: /Runtime\.callFunctionOn timed out/,
  })
})
