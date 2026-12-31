import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { setTimeout } from 'node:timers/promises'

import {
  OperationRefusal,
  prepareOperation,
  type OperationPort,
  type OperationSendHooks,
} from '../configuredOperations'
import { PRESS_RELEASE_TIMEOUT_MS } from '../constants'
import type { Cdp } from '../runtimeSupport/cdp'
import { describePressRefusal } from '../utils/describePressRefusal'
import { operationRefusedOf } from '../utils/operationRefusedOf'

import { NEVER_HELD } from './utils/neverHeld'

/** What the fake page reports of the focused element: the body, which takes keys. */
const BODY_READING = {
  ready: true,
  tagName: 'body',
  type: '',
  name: '',
  id: '',
  autocomplete: '',
  isTextEntry: false,
  isInFrame: false,
  isFocused: true,
}

type KeyRequest = { type: string; timeoutMs: number | undefined }

/** A fake page channel: answers the focus read with `reading` and records every key request, failing the ones `failOn` names. */
function fakePage(options: {
  reading?: () => Record<string, unknown>
  keyDownGate?: Promise<void>
  failOn?: 'keyDown' | 'keyUp'
  /** Called when a key request is received, before it is answered. */
  onKeyRequest?: (type: string) => void
}) {
  const keyRequests: KeyRequest[] = []
  const cdp = {
    request: async (
      method: string,
      params: { type?: string },
      timeoutMs?: number,
    ) => {
      if (method === 'Runtime.evaluate')
        return {
          result: { value: (options.reading ?? (() => BODY_READING))() },
        }
      keyRequests.push({ type: String(params.type), timeoutMs })
      options.onKeyRequest?.(String(params.type))
      if (params.type === 'keyDown') await options.keyDownGate
      if (params.type === options.failOn) throw new Error('transport lost')
      return {}
    },
  } as unknown as Cdp
  return { cdp, keyRequests }
}

/** Builds the port a run gives the engine; `isPaused` is read live, `assertCurrent` may be told to throw. */
function portOf(
  cdp: Cdp,
  state: {
    isPaused: () => boolean
    isCancelled?: () => boolean
    mayShowOtherSite?: () => boolean
    sleep?: OperationPort['sleep']
  },
): OperationPort {
  return {
    pageCdp: async () => cdp,
    origins: () => ['http://127.0.0.1:1'],
    assertCurrent: (): void => {
      if (state.isCancelled?.()) throw new Error('The run was cancelled.')
    },
    millisecondsSinceNavigation: () => Number.POSITIVE_INFINITY,
    ...NEVER_HELD,
    isPagePaused: () => state.isPaused(),
    mayShowOtherSite: () => state.mayShowOtherSite?.() ?? false,
    sleep: state.sleep ?? (async (): Promise<void> => {}),
    readClickPoint: async () => ({ x: 0, y: 0 }),
  }
}

/**
 * Lets each look at a paused page take a second of the clock that the press reads, so a wait for its end passes at once.
 * @returns The seconds that passed, and the way back to the real clock.
 * @example const clock = clockOfLooks(); await press().finally(clock.restore)
 */
function clockOfLooks() {
  let nowMs = 0
  const clock = mock.method(performance, 'now', () => nowMs)
  return {
    sleep: async (): Promise<void> => {
      nowMs += 1_000
    },
    passedSeconds: (): number => nowMs / 1_000,
    restore: (): void => clock.mock.restore(),
  }
}

/** Records the moments of one operation's input. */
function recordingHooks(): { moments: string[]; hooks: OperationSendHooks } {
  const moments: string[] = []
  return {
    moments,
    hooks: {
      beforeInput: () => moments.push('before-input'),
      acknowledged: () => moments.push('acknowledged'),
      valueChecked: () => moments.push('value-checked'),
    },
  }
}

const PRESS = {
  kind: 'press',
  title: 'Open palette',
  key: 'Control+k',
} as const

const PRESS_WITH_SELECTOR = {
  kind: 'press',
  title: 'Open palette',
  key: 'Control+k',
  selector: '#opener',
} as const

// Value: protects=a key press is a keyDown then one keyUp, and the run is told of the input before the key and of the acknowledgement after the release; fails_when=the order changes, a text field appears on a chord, or the acknowledgement comes before keyUp returns; no_claim=what a real page receives (pressOperation.test.ts)
test('a press sends keyDown, then keyUp, and acknowledges only after keyUp returned', async () => {
  // Arrange
  const page = fakePage({})
  const recorded = recordingHooks()
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  await prepared.send(recorded.hooks)
  // Assert
  assert.deepEqual(
    page.keyRequests.map((request) => request.type),
    ['keyDown', 'keyUp'],
  )
  assert.deepEqual(recorded.moments, ['before-input', 'acknowledged'])
})

// Value: protects=keyUp follows only a returned keyDown, so a stop inside the key handler (E1b) never gets a second event while it holds the page; fails_when=keyUp is sent while the keyDown call is still pending; no_claim=the stop itself (real Chrome pause test)
test('a press sends keyUp only after the pending keyDown call returned', async () => {
  // Arrange
  let openGate = (): void => {}
  const gate = new Promise<void>((resolve) => {
    openGate = resolve
  })
  const page = fakePage({ keyDownGate: gate })
  const recorded = recordingHooks()
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  const sending = prepared.send(recorded.hooks)
  await new Promise((resolve) => setImmediate(resolve))
  const typesWhilePending = page.keyRequests.map((request) => request.type)
  openGate()
  await sending
  // Assert
  assert.deepEqual(typesWhilePending, ['keyDown'])
  assert.deepEqual(
    page.keyRequests.map((request) => request.type),
    ['keyDown', 'keyUp'],
  )
})

// Value: protects=the release waits until the page runs again, so a key sent into a paused page is not lost; fails_when=keyUp is sent while the run's browser pause state holds; no_claim=the pause state itself (run tests)
test('a press holds keyUp while the page is paused and sends it once the page runs', async () => {
  // Arrange
  let isAfterKeyDown = false
  let pausedReads = 0
  const readsAtKeyUp: number[] = []
  const page = fakePage({
    onKeyRequest: (type) => {
      if (type === 'keyDown') isAfterKeyDown = true
      if (type === 'keyUp') readsAtKeyUp.push(pausedReads)
    },
  })
  const prepared = await prepareOperation(
    portOf(page.cdp, {
      // Running before keyDown; paused for the first three reads after it.
      isPaused: () => {
        if (!isAfterKeyDown) return false
        pausedReads += 1
        return pausedReads <= 3
      },
    }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  await prepared.send(recordingHooks().hooks)
  // Assert
  assert.deepEqual(readsAtKeyUp, [4])
})

// Value: protects=no key of the learner's path reaches a sign-in service that the key itself led to; fails_when=the release is sent to whichever page stands, as no test noticed before (Fallow mutation)
test('a press whose key leads to another site sends no keyUp there', async () => {
  // Arrange
  let isOnTheWay = false
  const page = fakePage({
    onKeyRequest: () => {
      isOnTheWay = true
    },
  })
  const recorded = recordingHooks()
  const prepared = await prepareOperation(
    portOf(page.cdp, {
      isPaused: () => false,
      mayShowOtherSite: () => isOnTheWay,
    }),
    { index: 1, total: 1, operation: PRESS },
  )

  // Act
  await prepared.send(recorded.hooks)

  // Assert
  assert.deepEqual(
    page.keyRequests.map((request) => request.type),
    ['keyDown'],
  )
  assert.deepEqual(recorded.moments, ['before-input', 'acknowledged'])
})

// Value: protects=a press is never sent into a paused page, where the key is acknowledged and lost; fails_when=a paused page receives keyDown or the run is told the input began; no_claim=how the run reads its pause state
test('a press into a page that stays paused is refused with nothing sent', async () => {
  // Arrange
  const clock = clockOfLooks()
  const page = fakePage({})
  const recorded = recordingHooks()
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => true, sleep: clock.sleep }),
    { index: 2, total: 2, operation: PRESS },
  )
  // Act
  const failure = await prepared
    .send(recorded.hooks)
    .catch((error) => error)
    .finally(clock.restore)
  // Assert
  assert.equal(clock.passedSeconds(), 3)
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.code, 'RUN_FAILED_UNEXPECTEDLY')
  assert.equal(failure.sent, 'not-sent')
  assert.equal(
    failure.message,
    'Operation 2 (Open palette) was not sent: the page was paused at the press.',
  )
  assert.deepEqual(page.keyRequests, [])
  assert.deepEqual(recorded.moments, [])
})

// Value: protects=a pause that ends by itself, as one of the debugger's own or a hit that Codebook lets go on, costs the learner no press: the key goes out once the page runs, and only once; fails_when=the press is refused at the first look, or the key goes into the paused page; no_claim=which pauses end by themselves
test('a press that meets a pause which ends in a moment is sent once the page runs', async () => {
  // Arrange: the page stands for 100 ms as the press begins, and again right after its focus was read for it.
  let nowMs = 0
  let isStandingUntilMs = 0
  let focusReads = 0
  const clock = mock.method(performance, 'now', () => nowMs)
  const page = fakePage({
    reading: () => {
      focusReads += 1
      if (focusReads <= 2) isStandingUntilMs = nowMs + 100
      return BODY_READING
    },
  })
  const recorded = recordingHooks()
  const prepared = await prepareOperation(
    portOf(page.cdp, {
      isPaused: () => nowMs < isStandingUntilMs,
      sleep: async (delayMs): Promise<void> => {
        nowMs += delayMs
      },
    }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  await prepared.send(recorded.hooks).finally(() => clock.mock.restore())
  // Assert
  assert.deepEqual(
    page.keyRequests.map(({ type }) => type),
    ['keyDown', 'keyUp'],
  )
  assert.deepEqual(recorded.moments, ['before-input', 'acknowledged'])
})

const FIRST_BUTTON = { ...BODY_READING, tagName: 'button', id: 'keep' }
const DELETE_BUTTON = { ...BODY_READING, tagName: 'button', id: 'delete' }

/**
 * Sends a press on a page whose focus stands on {@link FIRST_BUTTON} until a moment of the press; from then on it stands on {@link DELETE_BUTTON}, as after code of the page that ran on.
 * @param press - The press.
 * @param when - `during-the-wait`: the page stands from the moment right before the key, and its code moves the focus as it goes on. `during-the-look`: the page paused and went on while it was read, so no look finds it paused. `every-look`: it does so in each look, and the focus never moves.
 * @returns What the press ended with, the keys that went out, and how often the press's own `after` was read.
 * @example const { failure, keys } = await pressWhileFocusMoves(PRESS, 'during-the-wait')
 */
async function pressWhileFocusMoves(
  press: typeof PRESS | typeof PRESS_WITH_SELECTOR,
  when: 'during-the-wait' | 'during-the-look' | 'every-look',
) {
  let nowMs = 0
  let standsUntilMs = 0
  let pauses = 0
  let afterReads = 0
  let hasFocusMoved = false
  const clock = mock.method(performance, 'now', () => nowMs)
  const page = fakePage({
    reading: () => {
      nowMs += 10
      return hasFocusMoved ? DELETE_BUTTON : FIRST_BUTTON
    },
  })
  const prepared = await prepareOperation(
    {
      ...portOf(page.cdp, {
        isPaused: () => nowMs < standsUntilMs,
        sleep: async (delayMs): Promise<void> => {
          nowMs += delayMs
          if (nowMs >= standsUntilMs) hasFocusMoved = true
        },
      }),
      pagePauseCount: () => pauses,
    },
    { index: 1, total: 1, operation: press },
  )
  const failure: unknown = await prepared
    .send({
      ...recordingHooks().hooks,
      beforeKey: async () => {
        afterReads += 1
        if (when === 'every-look') pauses += 1
        if (afterReads > 1 || when === 'every-look') return
        pauses += 1
        if (when === 'during-the-wait') standsUntilMs = nowMs + 200
      },
    })
    .then(
      () => undefined,
      (error: unknown) => error,
    )
    .finally(() => clock.mock.restore())
  return {
    failure,
    afterReads,
    keys: page.keyRequests.map(({ type }) => type),
  }
}

for (const [what, press, path] of [
  ['the focused element', PRESS, 'operations[0]'],
  ['a declared element', PRESS_WITH_SELECTOR, 'operations[0].selector'],
] as const)
  // Value: protects=a learner whose page runs on after a short pause and moves the focus to another button, such as one that deletes: the key meant for the first one goes nowhere; fails_when=the press reads its recipient only before the wait and sends the key to whatever has the focus by then; no_claim=focus that moves in the milliseconds between the last read and the key
  test(`a key for ${what} is refused when the page moves the focus as a pause ends`, async () => {
    // Act
    const { failure, keys, afterReads } = await pressWhileFocusMoves(
      press,
      'during-the-wait',
    )
    // Assert
    assert.ok(failure instanceof OperationRefusal)
    assert.equal(failure.code, 'INPUT_NOT_ACCEPTED')
    assert.equal(failure.reason, 'press-focus-changed')
    assert.equal(failure.path, path)
    assert.equal(failure.sent, 'not-sent')
    assert.match(
      failure.message,
      /focus moved from <button id="keep"> to <button id="delete">/,
    )
    assert.deepEqual(keys, [])
    assert.equal(afterReads, 2)
  })

// Value: protects=the result that the app shows by itself after a pause is not taken for the key's: what was read before a pause that came and went is read again; fails_when=the key goes out on reads from before the pause because the page runs again by the last look; no_claim=how often a page is that quick
test('a pause that came and went while the page was read has it read again before the key', async () => {
  // Act
  const { failure, keys, afterReads } = await pressWhileFocusMoves(
    PRESS,
    'during-the-look',
  )
  // Assert
  assert.equal(failure, undefined)
  assert.deepEqual(keys, ['keyDown', 'keyUp'])
  assert.equal(afterReads, 2)
})

/** The moments of a press at which the page can pause while it is read, each with the read that then has no answer. */
const PAUSES_DURING_A_READ = [
  {
    when: 'as the last look at the result ends',
    press: PRESS,
    pausesAt: 'after',
    sideEffects: 'none',
  },
  {
    when: 'as the last look at the result ends, with the focus on a declared element',
    press: PRESS_WITH_SELECTOR,
    pausesAt: 'after',
    sideEffects: 'unknown',
  },
  {
    when: 'as the page is asked to focus a declared element',
    press: PRESS_WITH_SELECTOR,
    pausesAt: 'focus',
    sideEffects: 'unknown',
  },
  {
    when: 'as the page is asked for its focused element',
    press: PRESS,
    pausesAt: 'focus',
    sideEffects: 'none',
  },
] as const

for (const { when, press, pausesAt, sideEffects } of PAUSES_DURING_A_READ)
  // Value: protects=a learner whose page pauses while Codebook reads it for a key, and stays paused: they read after 3 s that the page was paused at the press, as the help says; fails_when=the press waits on for an answer that the paused page does not give, and ends after 20 s with the timeout of a request; no_claim=whether a paused page of a real browser answers
  test(`a press into a page that pauses ${when} is refused as paused after 3 s`, async () => {
    // Arrange
    const clock = clockOfLooks()
    let isPaused = false
    let reads = 0
    const { cdp, keyRequests } = fakePage({})
    const prepared = await prepareOperation(
      portOf(
        {
          request: async (...request: Parameters<Cdp['request']>) => {
            reads += 1
            if (pausesAt === 'focus' && reads === 2) isPaused = true
            if (!isPaused) return cdp.request(...request)
            // The request of a paused page ends with its own timeout, long after the looks at the pause.
            await setTimeout(500)
            throw new Error('Runtime.evaluate timed out after 20000 ms')
          },
        } as unknown as Cdp,
        { isPaused: () => isPaused, sleep: clock.sleep },
      ),
      { index: 1, total: 1, operation: press },
    )
    const recorded = recordingHooks()

    // Act
    const failure: unknown = await prepared
      .send({
        ...recorded.hooks,
        beforeKey: async () => {
          if (pausesAt === 'after') isPaused = true
        },
      })
      .catch((error: unknown) => error)
      .finally(clock.restore)

    // Assert
    assert.ok(failure instanceof OperationRefusal, String(failure))
    assert.equal(
      failure.message,
      'Operation 1 (Open palette) was not sent: the page was paused at the press.',
    )
    assert.equal(failure.code, 'RUN_FAILED_UNEXPECTEDLY')
    assert.deepEqual(
      [failure.sent, failure.sideEffects],
      ['not-sent', sideEffects],
    )
    assert.equal(clock.passedSeconds(), 3)
    assert.deepEqual(keyRequests, [])
    assert.deepEqual(recorded.moments, [])
  })

// Value: protects=a page whose line pauses again and again does not hold the press for ever; fails_when=the press looks without end, or sends a key into what it never saw standing still; no_claim=none beyond protects
test('a press into a page that pauses in every look is refused after 3 s', async () => {
  // Act
  const { failure, keys } = await pressWhileFocusMoves(PRESS, 'every-look')
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(
    failure.message,
    'Operation 1 (Open palette) was not sent: the page was paused at the press.',
  )
  assert.deepEqual(keys, [])
})

// Value: protects=a failed keyDown is released once with a short bound and the original error reaches the run; fails_when=no release is tried, the release uses the run's long bound, or the error is replaced; no_claim=the browser's handling of the late keyUp
test('a failed keyDown is released by one keyUp with the release bound and rethrown', async () => {
  // Arrange
  const page = fakePage({ failOn: 'keyDown' })
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  const failure = await prepared
    .send(recordingHooks().hooks)
    .catch((error) => error)
  // Assert
  assert.equal(failure.message, 'transport lost')
  assert.deepEqual(page.keyRequests, [
    { type: 'keyDown', timeoutMs: 600_000 },
    { type: 'keyUp', timeoutMs: PRESS_RELEASE_TIMEOUT_MS },
  ])
})

// Value: protects=at most one keyUp is ever issued, because a second keyup can toggle a keyup shortcut twice; fails_when=a failed keyUp is repeated; no_claim=whether the page saw the first keyUp
test('a failed keyUp is never repeated', async () => {
  // Arrange
  const page = fakePage({ failOn: 'keyUp' })
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  await prepared.send(recordingHooks().hooks).catch(() => {})
  // Assert
  assert.deepEqual(
    page.keyRequests.map((request) => request.type),
    ['keyDown', 'keyUp'],
  )
})

// Value: protects=a cancelled run sends no release; fails_when=keyUp is tried after the run was cancelled; no_claim=the browser teardown
test('a failed press sends no release when the run was cancelled', async () => {
  // Arrange
  let isCancelled = false
  const page = fakePage({
    failOn: 'keyDown',
    onKeyRequest: () => {
      isCancelled = true
    },
  })
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false, isCancelled: () => isCancelled }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  const failure = await prepared
    .send(recordingHooks().hooks)
    .catch((error) => error)
  // Assert
  assert.equal(failure.message, 'The run was cancelled.')
  assert.deepEqual(
    page.keyRequests.map((request) => request.type),
    ['keyDown'],
  )
})

// Value: protects=no release is sent into a paused page, where it would be acknowledged and lost; fails_when=a failed press tries keyUp while the page is paused; no_claim=what the pause is
test('a failed press sends no release while the page is paused', async () => {
  // Arrange
  let isPaused = false
  const page = fakePage({
    failOn: 'keyDown',
    onKeyRequest: () => {
      isPaused = true
    },
  })
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => isPaused }),
    { index: 1, total: 1, operation: PRESS },
  )
  // Act
  await prepared.send(recordingHooks().hooks).catch(() => {})
  // Assert
  assert.deepEqual(
    page.keyRequests.map((request) => request.type),
    ['keyDown'],
  )
})

// Value: protects=a key never goes to a control other than the one classified at preparation; fails_when=focus moved between the check and the send and the key is still sent; no_claim=real focus handlers (real Chrome tests)
test('a press is refused with nothing sent when focus moved since the check', async () => {
  // Arrange
  let reading: Record<string, unknown> = BODY_READING
  const page = fakePage({ reading: () => reading })
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 3, total: 3, operation: PRESS },
  )
  reading = { ...BODY_READING, tagName: 'button', id: 'go' }
  // Act
  const failure = await prepared
    .send(recordingHooks().hooks)
    .catch((error) => error)
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.reason, 'press-focus-changed')
  assert.equal(failure.path, 'operations[2]')
  assert.equal(failure.sent, 'not-sent')
  assert.deepEqual(page.keyRequests, [])
})

// Value: protects=refusal messages name an element by tag, type, id and name only, cut at 64 characters, and carry the path to fix; fails_when=a value or text leaks, a long attribute is not cut, or a path is wrong; no_claim=the page's attributes (real Chrome tests)
// Value: protects=a chat whose key was refused because the focus moved: it reads which element to name, also when it had named one already; fails_when=the advice for a press without a selector stands there for one with a selector, or the other way round; no_claim=when the focus moved
test('a key refused because the focus moved says what to name instead', () => {
  // Arrange
  const moved = {
    index: 1,
    title: 'Open',
    element: { tagName: 'body' },
    focusBefore: { tagName: 'button', id: 'menu' },
    focusAfter: { tagName: 'input', id: 'search' },
  }

  // Act
  const refusals = [
    describePressRefusal('press-focus-changed', moved),
    describePressRefusal('press-focus-changed', {
      ...moved,
      selector: '#menu',
    }),
  ]

  // Assert
  assert.deepEqual(refusals, [
    {
      message:
        'Operation 1 (Open) was not sent: focus moved from <button id="menu"> to <input id="search"> between the check and the send. Nothing was sent. Name the element the key is meant for with operations[0].selector; Codebook then focuses it right before the key.',
      path: 'operations[0]',
    },
    {
      message:
        'Operation 1 (Open) was not sent: focus moved from <button id="menu"> to <input id="search"> between the check and the send. Nothing was sent. Codebook had focused #menu, and the page moved the focus on: if the key is meant for the element that has it then, name that one with operations[0].selector.',
      path: 'operations[0].selector',
    },
  ])
})

test('press refusal messages name elements without values and point at the field to fix', () => {
  // Arrange
  const longId = 'x'.repeat(80)
  // Act
  const secret = describePressRefusal('press-secret-control', {
    index: 2,
    title: 'Open',
    element: { tagName: 'input', type: 'password', id: longId, name: '' },
    classification: 'type=password',
  })
  const alreadyHolds = describePressRefusal('press-after-already-holds', {
    index: 1,
    title: 'Open',
    element: { tagName: 'body' },
  })
  const notFocusable = describePressRefusal('press-target-not-focusable', {
    index: 1,
    title: 'Open',
    selector: '#panel',
    element: { tagName: 'div', id: 'panel' },
  })
  // Assert
  assert.equal(
    secret.message,
    `Operation 2 (Open) was not sent: the key would go to <input type="password" id="${'x'.repeat(64)}">, which reads as a secret control (type=password). A key never goes to a secret control: click the submit control, or use secret: "ask-learner" on a text operation.`,
  )
  assert.equal(secret.path, 'operations[1]')
  assert.equal(alreadyHolds.path, 'operations[0].after')
  assert.equal(notFocusable.path, 'operations[0].selector')
  assert.equal(
    notFocusable.message,
    'Operation 1 (Open) was not sent: #panel names <div id="panel">, which cannot take focus. Omit selector to send the key to the page, or name a focusable element.',
  )
})

// Value: protects=a press without a selector on a page that left the application's origin is worded as the page's problem at the operation path; fails_when=the sentence prints an undefined selector or points at operations[k].selector; no_claim=the real origin check (real Chrome tests)
test('a press on a page outside the application origin is refused without naming a selector', async () => {
  // Arrange
  const page = fakePage({
    reading: () => ({ ready: false, reason: 'wrong-origin' }),
  })
  // Act
  const failure = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 2, total: 2, operation: PRESS },
  ).catch((error) => error)
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(
    failure.message,
    "Operation 2 (Open palette) was not sent: the page left the application's origin (wrong-origin).",
  )
  assert.equal(failure.path, 'operations[1]')
  assert.deepEqual(page.keyRequests, [])
})

// Protects from: a chat that is told in one answer to start a new run and not to start one, or that is asked for another selector although no selector settles the refusal.
test('a refused press waits for another selector only where one settles it, and says one thing', async () => {
  // Arrange
  const readings = {
    'focus moved': [BODY_READING, { ...BODY_READING, tagName: 'main' }],
    'a text field has the focus': [
      { ...BODY_READING, tagName: 'input', type: 'text', isTextEntry: true },
    ],
    'a password field has the focus': [
      { ...BODY_READING, tagName: 'input', type: 'password' },
    ],
    'the page left the application': [{ ready: false, reason: 'wrong-origin' }],
  }
  const waiting: string[] = []
  for (const [title, answers] of Object.entries(readings)) {
    const page = fakePage({
      reading: () => (answers.length > 1 ? answers.shift()! : answers[0]!),
    })
    // Act
    const refusal = await prepareOperation(
      portOf(page.cdp, { isPaused: () => false }),
      { index: 2, total: 2, operation: PRESS },
    )
      .then((prepared) => prepared.send(recordingHooks().hooks))
      .catch((error: unknown) => error)
    const refused = operationRefusedOf(refusal, PRESS)
    // Assert
    assert.ok(refusal instanceof OperationRefusal)
    if (refused) waiting.push(title)
    assert.doesNotMatch(refusal.message, /start one new run/)
  }
  assert.deepEqual(waiting, ['focus moved', 'a text field has the focus'])
})

// Value: protects=a refusal names the shadow host when it differs from the recipient, still without a value; fails_when=the host is dropped from the sentence or a value appears; no_claim=the page's shadow tree detection (real Chrome tests)
test('a secret control inside a shadow host is refused naming the host', () => {
  // Arrange
  const element = { tagName: 'input', type: 'password', hostTagName: 'x-field' }
  // Act
  const refusal = describePressRefusal('press-secret-control', {
    index: 1,
    title: 'Open',
    element,
    classification: 'type=password',
  })
  // Assert
  assert.equal(
    refusal.message,
    'Operation 1 (Open) was not sent: the key would go to <input type="password"> inside <x-field>, which reads as a secret control (type=password). A key never goes to a secret control: click the submit control, or use secret: "ask-learner" on a text operation.',
  )
})

/** The refusal a run's `beforeKey` hook raises when the press's own after already holds. */
function afterAlreadyHolds(): OperationRefusal {
  return new OperationRefusal(
    'INPUT_NOT_ACCEPTED',
    'The after already holds.',
    {
      operationIndex: 1,
      path: 'operations[0].after',
      reason: 'press-after-already-holds',
    },
  )
}

/** Prepares a press on a fake body page and sends it with the hooks, returning what it threw. */
async function sendFailureOf(
  operation: typeof PRESS | typeof PRESS_WITH_SELECTOR,
  hooks: OperationSendHooks,
  state: Parameters<typeof portOf>[1] = { isPaused: () => false },
) {
  const prepared = await prepareOperation(portOf(fakePage({}).cdp, state), {
    index: 1,
    total: 1,
    operation,
  })
  return prepared.send(hooks).catch((error) => error)
}

// Value: protects=B2: the press's own after is read again after the send-time focus step, before any key, so a focus handler that satisfies it cannot let an ignored key pass as verified; fails_when=the key is sent although the beforeKey hook refused, or the input moment is reported; no_claim=the run's reading of the conditions (pressOperationRun.test.ts)
test('a press whose after holds once its target took focus sends no key and reports no input', async () => {
  // Arrange
  const page = fakePage({})
  const recorded = recordingHooks()
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS_WITH_SELECTOR },
  )
  // Act
  const failure = await prepared
    .send({
      ...recorded.hooks,
      beforeKey: async () => {
        throw afterAlreadyHolds()
      },
    })
    .catch((error) => error)
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.reason, 'press-after-already-holds')
  assert.deepEqual(page.keyRequests, [])
  assert.deepEqual(recorded.moments, [])
})

// Value: protects=B4: once the send-time focus step ran on a declared target (the app's focus handlers executed), a refusal still sent no key but reports side effects unknown; fails_when=the refusal claims side effects none after the focus step, or turns unknown for a press that never focused anything; no_claim=which refusals the page raises
test('a refusal after the focus step of a declared selector reports side effects unknown, and none without a selector', async () => {
  // Arrange
  const hooks: OperationSendHooks = {
    ...recordingHooks().hooks,
    beforeKey: async () => {
      throw afterAlreadyHolds()
    },
  }
  // Act
  const withSelector = await sendFailureOf(PRESS_WITH_SELECTOR, hooks)
  const withoutSelector = await sendFailureOf(PRESS, hooks)
  // Assert
  assert.deepEqual(
    [withSelector.sent, withSelector.sideEffects],
    ['not-sent', 'unknown'],
  )
  assert.deepEqual(
    [withoutSelector.sent, withoutSelector.sideEffects],
    ['not-sent', 'none'],
  )
})

// Value: protects=B4: a page paused right before the key, after the focus step, is refused with side effects unknown; fails_when=the late pause claims none although the focus handlers ran; no_claim=the run's pause state
test('a pause that begins after the focus step reports side effects unknown', async () => {
  // Arrange: the page stands from the moment right before the key.
  const clock = clockOfLooks()
  let isPaused = false
  const hooks: OperationSendHooks = {
    ...recordingHooks().hooks,
    beforeKey: async (): Promise<void> => {
      isPaused = true
    },
  }
  // Act
  const failure = await sendFailureOf(PRESS_WITH_SELECTOR, hooks, {
    isPaused: () => isPaused,
    sleep: clock.sleep,
  }).finally(clock.restore)
  // Assert
  assert.equal(failure.code, 'RUN_FAILED_UNEXPECTEDLY')
  assert.deepEqual([failure.sent, failure.sideEffects], ['not-sent', 'unknown'])
})

// Value: protects=L3: a page that is paused when the press is sent is refused before it is asked anything, which would wait for the request timeout on a paused page; fails_when=the focus read, or the look at the page's address before it, is still issued on a paused page; no_claim=the wording of the refusal
test('a press into a page paused before the send asks the page nothing', async () => {
  // Arrange
  const clock = clockOfLooks()
  let isPaused = false
  let focusReads = 0
  const page = fakePage({
    reading: () => {
      focusReads += 1
      return BODY_READING
    },
  })
  let asksWhilePaused = 0
  const prepared = await prepareOperation(
    {
      ...portOf(page.cdp, { isPaused: () => isPaused, sleep: clock.sleep }),
      // The run's own port asks the page for its address each time.
      pageCdp: async () => {
        if (isPaused) asksWhilePaused += 1
        return page.cdp
      },
    },
    { index: 1, total: 1, operation: PRESS },
  )
  isPaused = true
  // Act
  const failure = await prepared
    .send(recordingHooks().hooks)
    .catch((error) => error)
    .finally(clock.restore)
  // Assert
  assert.equal(failure.code, 'RUN_FAILED_UNEXPECTEDLY')
  assert.deepEqual([failure.sent, failure.sideEffects], ['not-sent', 'none'])
  assert.equal(focusReads, 1)
  assert.equal(asksWhilePaused, 0)
})

// Value: protects=L2: an unready reading with a reason no rule lists never falls through to a send; fails_when=a key is sent although the page said the target is not ready; no_claim=the reasons the page can give
test('a press is refused as an unusable target when the page reports not ready with an unlisted reason', async () => {
  // Arrange
  const page = fakePage({
    reading: () => ({ ...BODY_READING, ready: false, reason: 'unlisted' }),
  })
  // Act
  const failure = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS },
  ).catch((error) => error)
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.code, 'INPUT_NOT_ACCEPTED')
  assert.equal(failure.reason, undefined)
  assert.equal(failure.path, 'operations[0]')
  assert.deepEqual(page.keyRequests, [])
})

// Value: protects=B3: a recipient the page says is another element than the classified one is refused as moved focus although every attribute matches; fails_when=an attribute-identical other element receives the key; no_claim=how the page decides identity (pressOperation.test.ts, real Chrome)
test('a press is refused when the page reports another recipient with the same attributes', async () => {
  // Arrange
  let isSend = false
  const page = fakePage({
    reading: () =>
      isSend ? { ...BODY_READING, isSameRecipient: false } : BODY_READING,
  })
  const prepared = await prepareOperation(
    portOf(page.cdp, { isPaused: () => false }),
    { index: 1, total: 1, operation: PRESS },
  )
  isSend = true
  // Act
  const failure = await prepared
    .send(recordingHooks().hooks)
    .catch((error) => error)
  // Assert
  assert.ok(failure instanceof OperationRefusal)
  assert.equal(failure.reason, 'press-focus-changed')
  assert.deepEqual(page.keyRequests, [])
})

// Value: protects=L4: the wait for a paused page ends by elapsed time, so slow polls cannot stretch the bound past the run timeout; fails_when=the wait counts nominal poll intervals and keeps polling after the clock passed the bound; no_claim=the wait before the first poll
test('a key release waiting on a paused page gives up by elapsed time, not by counted polls', async () => {
  // Arrange
  let nowMs = 0
  let sleeps = 0
  let isAfterKeyDown = false
  const clock = mock.method(performance, 'now', () => nowMs)
  const page = fakePage({
    onKeyRequest: (type) => {
      if (type === 'keyDown') isAfterKeyDown = true
    },
  })
  const port: OperationPort = {
    ...portOf(page.cdp, { isPaused: () => isAfterKeyDown }),
    sleep: async (): Promise<void> => {
      sleeps += 1
      // Each real poll takes far longer than its nominal interval.
      nowMs += 400_000
    },
  }
  const prepared = await prepareOperation(port, {
    index: 1,
    total: 1,
    operation: PRESS,
  })
  // Act
  const failure = await prepared
    .send(recordingHooks().hooks)
    .catch((error) => error)
  clock.mock.restore()
  // Assert
  assert.equal(
    failure.message,
    'The page stayed paused before the key was released.',
  )
  assert.equal(sleeps, 2)
})
