import type { Protocol } from 'devtools-protocol'
import { z } from 'zod'

import {
  OPERATION_SETTLE_POLL_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from './constants'
import type { Cdp } from './runtimeSupport/cdp'
import {
  classifySecretControl,
  type SecretControlAttributes,
} from './utils/classifySecretControl'
import { typedKeysOf } from './utils/typedKeys'

/** The page's own counters of the trusted input events it handled (`performance.eventCounts`), by event type. */
export type TypingCounter = 'keydown' | 'keyup' | 'beforeinput'

/** How far a typed text got: how many characters the page received for certain, and the one that was just sent. */
export type TypingProgress = {
  received: number
  /** The character that is under way: the page has it once its counter passed `before`. */
  underWay?: { counter: TypingCounter; before: number }
}

/** What the run lets the typing use, so the typing holds no run state of its own. */
export interface TypingPort {
  /** The page's channel. */
  readonly cdp: Pick<Cdp, 'request'>
  /** The loopback origins the page may be at. */
  origins(): readonly string[]
  /** Whether the page shows another site or is on its way there: no key is sent then. */
  mayShowOtherSite?(): boolean
  /** Throws when the run is no longer alive. */
  assertCurrent(): void
  /** Waits for the delay, ending early with a throw when the run is cancelled. */
  sleep(delayMs: number): Promise<void>
  /** Whether the page or the server stands at a pause: no key is sent meanwhile. */
  isHeld(): boolean
  /** When the page last went on after a pause, on the clock of `performance.now()`; `-Infinity` before the first. */
  lastResumeAtMs(): number
  /** How many pauses of the page the run has seen. */
  pagePauseCount(): number
}

/** A typing that cannot go on: the field is no longer the one the text is meant for, or the page is gone. Its message says how much was typed; {@link sendTypedText} makes the operation's refusal of it. */
export class TypingStoppedError extends Error {}

const targetSchema = z.object({
  isFocused: z.boolean(),
  type: z.string(),
  name: z.string(),
  id: z.string(),
  autocomplete: z.string(),
  counts: z.object({
    keydown: z.number().optional(),
    keyup: z.number().optional(),
    beforeinput: z.number().optional(),
  }),
})
/** What the page says of the field right before and after a key: never its value. */
type TypingTarget = z.infer<typeof targetSchema>

/**
 * Reads, inside the owned page, whether the field still has the focus, what classifies it, and how many trusted key events the page handled; serialized with `toString()`.
 * The counters are the browser's own (Event Timing): they count each trusted event once, also one no handler listens to, and neither page code nor a key that a paused page swallowed raises them. It only reads.
 * @param input - The loopback origins the page may be at.
 * @returns The reading; `isFocused: false` at another origin or for a field that left the page.
 * @example readTypingTarget.call(field, { origins: ['http://localhost:3000'] }) // => { isFocused: true, type: 'search', name: 'q', …, counts: { keydown: 2, keyup: 2, beforeinput: 2 } }
 */
function readTypingTarget(
  this: Element,
  input: { origins: readonly string[] },
): TypingTarget {
  // The steps stand inside, because the page receives the text of this function alone.
  const focusedElement = () => {
    let focused = document.activeElement
    while (focused?.shadowRoot?.activeElement)
      focused = focused.shadowRoot.activeElement
    return focused
  }
  const holdsFocus = () =>
    input.origins.includes(location.origin) &&
    this.isConnected &&
    focusedElement() === this
  const attributeOf = (name: string) => this.getAttribute(name) ?? ''
  // A browser without the counters answers `undefined`, and every key then counts as received.
  const countOf = (type: string) => performance.eventCounts?.get(type)
  return {
    isFocused: holdsFocus(),
    type: this instanceof HTMLInputElement ? this.type : '',
    name: attributeOf('name'),
    id: this.id,
    autocomplete: attributeOf('autocomplete'),
    counts: {
      keydown: countOf('keydown'),
      keyup: countOf('keyup'),
      beforeinput: countOf('beforeinput'),
    },
  }
}

/**
 * Waits while the page or the server stands at a pause, polling the run's own state; a cancelled run ends the wait through `sleep`.
 * @param port - What the run lets the typing use.
 * @throws When the pause outlasts the run's own bound.
 * @example await untilNothingIsHeld(port)
 */
async function untilNothingIsHeld(port: TypingPort): Promise<void> {
  const startedAtMs = performance.now()
  while (port.isHeld()) {
    if (performance.now() - startedAtMs >= REPOSITORY_RUN_TIMEOUT_MS)
      throw new TypingStoppedError('the page stayed paused')
    await port.sleep(OPERATION_SETTLE_POLL_MS)
  }
}

/**
 * Waits until the next key is due: the pace after the key before it was sent, or after the page went on when a stop held it meanwhile, so the rest of the text comes at the same pace.
 * @param port - What the run lets the typing use.
 * @param sentAtMs - When the key before was sent.
 * @param everyMs - The declared pace.
 * @example await untilNextKeyIsDue(port, performance.now(), 120)
 */
async function untilNextKeyIsDue(
  port: TypingPort,
  sentAtMs: number,
  everyMs: number,
): Promise<void> {
  let heldUntilMs = sentAtMs
  for (;;) {
    if (port.isHeld()) {
      await untilNothingIsHeld(port)
      heldUntilMs = performance.now()
    }
    const dueAtMs = Math.max(heldUntilMs, port.lastResumeAtMs()) + everyMs
    const remainingMs = dueAtMs - performance.now()
    if (remainingMs <= 0) return
    await port.sleep(remainingMs)
  }
}

/** One typing under way: the field, its classification when the text was let in, and who follows the progress. */
type Typing = {
  port: TypingPort
  objectId: string
  /** The reason the field read as a secret at preparation; `undefined` for the ordinary field a typed text needs. */
  classifiedAs: string | undefined
  /** Told each step before it can pause the page. */
  report(progress: TypingProgress): void
}

/**
 * Reads the field through the page's channel.
 * @param typing - The typing under way.
 * @returns The parsed reading; `undefined` when the field's document is gone or on its way out to another site.
 * @example (await readTarget(typing))?.counts.keydown // => 2
 */
async function readTarget({
  port,
  objectId,
}: Typing): Promise<TypingTarget | undefined> {
  const answer = await port.cdp
    .request('Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: readTypingTarget.toString(),
      arguments: [{ value: { origins: port.origins() } }],
      returnByValue: true,
    })
    .catch(() => undefined)
  port.assertCurrent()
  // The old field still answers while another site is asked for, which could get the next key instead.
  if (port.mayShowOtherSite?.()) return undefined
  return targetSchema.safeParse(answer?.result?.value).data
}

/**
 * Refuses to go on in another field than the one the text was let into: a page can move the focus while somebody types, also into a password field.
 * @param typing - The typing under way.
 * @param target - The reading right before the key.
 * @throws {@link TypingStoppedError} when the field's document is gone, the focus left the field, or the field now reads as a secret.
 * @example assertStillTheField(typing, target)
 */
function assertStillTheField(
  typing: Typing,
  target: TypingTarget | undefined,
): void {
  if (!target) throw new TypingStoppedError('the page left the field')
  if (!target.isFocused)
    throw new TypingStoppedError('the field lost the focus')
  const attributes: SecretControlAttributes = target
  if (classifySecretControl(attributes) !== typing.classifiedAs)
    throw new TypingStoppedError('the field became a secret one')
}

/** One input event of a typing: the counter that shows it, whether it types into the field (a key up does not), and how it is sent. */
type TypingEvent = {
  counter: TypingCounter
  types: boolean
  send(): Promise<unknown>
}

/**
 * Says whether the page received an event it acknowledged, once it runs again: a paused page acknowledges a key and drops it.
 * @param typing - The typing under way.
 * @param event - The event that was sent.
 * @param before - Its counter and the page's pauses right before it was sent.
 * @returns `false` for an event that a pause swallowed, which is then sent again.
 * @throws {@link TypingStoppedError} when nobody can say: a running page did not count the key, or its document is gone after a pause.
 * @example await hasReceived(typing, event, { count: 2, pauses: 0 }) // => true
 */
async function hasReceived(
  { port, ...typing }: Typing,
  event: TypingEvent,
  before: { count: number | undefined; pauses: number },
): Promise<boolean> {
  await untilNothingIsHeld(port)
  const after = await readTarget({ port, ...typing })
  if (before.count === undefined) return true
  if (after && after.counts[event.counter] !== before.count) return true
  // Events of one connection keep their order, so a pause made before this reading has been seen by now.
  const wasPaused = port.pagePauseCount() !== before.pauses
  if (after && wasPaused) return false
  // Without a pause the page took what it acknowledged, also when that key made it leave its document; a key up types nothing.
  if ((!after && !wasPaused) || !event.types) return true
  throw new TypingStoppedError('the page did not show whether it got the key')
}

/**
 * Sends one input event until the page received it ({@link hasReceived}); an event the page received is never sent twice.
 * @param typing - The typing under way.
 * @param event - The event.
 * @param received - How many characters the page has already.
 * @returns When the event was sent, on the clock of `performance.now()`.
 * @throws {@link TypingStoppedError} when the field is no longer the one, or nobody can say whether the key arrived.
 * @example await deliver(typing, { counter: 'keydown', types: true, send: () => cdp.request('Input.dispatchKeyEvent', keyDown) }, 2)
 */
async function deliver(
  typing: Typing,
  event: TypingEvent,
  received: number,
): Promise<number> {
  const { port } = typing
  for (;;) {
    await untilNothingIsHeld(port)
    const target = await readTarget(typing)
    if (event.types) assertStillTheField(typing, target)
    // The document that had the key down is gone: there is nothing to release.
    if (!target) return performance.now()
    // The read yielded to the page: a pause that came meanwhile is waited for first.
    if (port.isHeld()) continue
    const before = {
      count: target.counts[event.counter],
      pauses: port.pagePauseCount(),
    }
    if (event.types && before.count !== undefined)
      typing.report({
        received,
        underWay: { counter: event.counter, before: before.count },
      })
    const sentAtMs = performance.now()
    await event.send()
    port.assertCurrent()
    if (await hasReceived(typing, event, before)) return sentAtMs
  }
}

/**
 * Builds the events of one character: a key down and a key up, or one insertion for a character without a key.
 * @param cdp - The page's channel.
 * @param key - The character and its key event, if it has one.
 * @returns The events in order; only the first types.
 * @example typingEventsOf(cdp, { character: '日' }).length // => 1
 */
function typingEventsOf(
  cdp: TypingPort['cdp'],
  { character, event }: ReturnType<typeof typedKeysOf>[number],
): TypingEvent[] {
  if (!event)
    return [
      {
        counter: 'beforeinput',
        types: true,
        send: (): Promise<void> =>
          cdp.request(
            'Input.insertText',
            { text: character },
            REPOSITORY_RUN_TIMEOUT_MS,
          ),
      },
    ]
  const { text: _text, unmodifiedText: _unmodifiedText, ...keyUp } = event
  const send =
    (key: Protocol.Input.DispatchKeyEventRequest) => (): Promise<void> =>
      cdp.request('Input.dispatchKeyEvent', key, REPOSITORY_RUN_TIMEOUT_MS)
  return [
    { counter: 'keydown', types: true, send: send(event) },
    // The key goes up wherever the focus is by now, as a person's does.
    { counter: 'keyup', types: false, send: send({ ...keyUp, type: 'keyUp' }) },
  ]
}

/**
 * Types a text into the focused field as a person does: per character one key down (with the browser's own `keypress`, `beforeinput` and `input`) and one key up, at the declared pace; a character without a key is inserted alone.
 *
 * Why it exists: one insertion of the whole text shows nothing of what happens while somebody types: a debounce, a search that is cancelled by the next key, a check on each key (API 1.69). A stop in the page's code holds the typing, and the rest comes at the same pace once the learner continues. Called by the engine's `text` operation after the field took the focus and was classified.
 *
 * @param port - What the run lets the typing use.
 * @param input - The field's remote object, how it was classified, the text and the pace.
 * @param report - Told how far the typing got, each time before a key can pause the page.
 * @throws {@link TypingStoppedError} with how much was typed, when it cannot go on; the run's own errors as they are.
 * @example await typeKeyByKey(port, { objectId, classifiedAs: undefined, text: 'cats', everyMs: 120 }, (progress) => { run.typing = progress })
 */
export async function typeKeyByKey(
  port: TypingPort,
  input: {
    objectId: string
    classifiedAs: string | undefined
    text: string
    everyMs: number
  },
  report: (progress: TypingProgress) => void,
): Promise<void> {
  const keys = typedKeysOf(input.text)
  const typing: Typing = {
    port,
    objectId: input.objectId,
    classifiedAs: input.classifiedAs,
    report,
  }
  let received = 0
  try {
    for (const key of keys) {
      const [typed, ...release] = typingEventsOf(port.cdp, key)
      const sentAtMs = await deliver(typing, typed!, received)
      received += 1
      report({ received })
      for (const event of release) await deliver(typing, event, received)
      if (received < keys.length)
        await untilNextKeyIsDue(port, sentAtMs, input.everyMs)
    }
  } catch (error) {
    if (!(error instanceof TypingStoppedError)) throw error
    throw new TypingStoppedError(
      `the page received ${received} of ${keys.length} characters for certain, then ${error.message}`,
    )
  }
}
