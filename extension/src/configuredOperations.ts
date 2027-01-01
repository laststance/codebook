import { setTimeout } from 'node:timers/promises'

import { z } from 'zod'

import {
  ASK_LEARNER_SECRET,
  OPERATION_CONFIRMATION_READ_TIMEOUT_MS,
  OPERATION_SETTLE_BOUND_MS,
  OPERATION_SETTLE_POLL_MS,
  OPERATION_SETTLE_QUIET_MS,
  PRESS_RELEASE_TIMEOUT_MS,
  REPOSITORY_ADAPTER_PAUSE_LIMIT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
  type PressRefusalReason,
  type SignInRequiredReason,
  MILLISECONDS_PER_SECOND,
} from './constants'
import type { OperationNumber, OperationSideEffects } from './domainTypes'
import type { OperationConfirmationFact } from './operationsConfirmationTypes'
import type { RepositoryOperation } from './repositoryConfigSchemas'
import type { Cdp as CdpChannel } from './runtimeSupport/cdp'
import { CdpRequestTimeoutError } from './runtimeSupport/utils/cdpRequestTimeoutError'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'
import {
  typeKeyByKey,
  TypingStoppedError,
  type TypingProgress,
} from './typeKeyByKey'
import {
  classifySecretControl,
  type SecretControlAttributes,
} from './utils/classifySecretControl'
import { describePressFocus } from './utils/describePressFocus'
import {
  describePressRefusal,
  type PressElementIdentity,
} from './utils/describePressRefusal'
import { hiddenControlHint } from './utils/hiddenControlHint'
import {
  type pointerAtMiddleOf,
  withPointerAtMiddle,
} from './utils/pointerAtMiddleOf'
import { writeTextInput } from './utils/prepareRepositoryInputs'
import { parsePressKey, type PressKeyEvent } from './utils/pressKey'
import { thrownMessage } from './utils/thrownMessage'
import { typedFieldCheckOf } from './utils/typedFieldCheckOf'

/** The codes an operation can refuse or fail with; each has an `ERROR_RECOVERY` entry naming its audience. */
type OperationRefusalCode =
  | 'OPTION_NOT_AVAILABLE'
  | 'INPUT_NOT_ACCEPTED'
  | 'CONTROL_KIND_NOT_SUPPORTED'
  | 'SECRET_INPUT_FROM_CHAT'
  | 'SECRET_INPUT_VISIBLE'
  | 'NAVIGATION_BEFORE_LAST_OPERATION'
  | 'NAVIGATION_NOT_SETTLED'
  | 'OPERATION_PAGE_NOT_SHOWN'
  | 'OPERATION_DOCUMENT_CHANGED'
  | 'OPERATION_ADDRESS_NOT_OPENED'
  | 'OPERATION_AFTER_NOT_MET'
  | 'RUN_FAILED_UNEXPECTEDLY'
  | 'SECRET_BECAME_VISIBLE'
  | 'SIGN_IN_REQUIRED'

/**
 * The failure of one operation of a version 3 run: its code, its words and the fields the agent needs to decide a retry (DX-5).
 * Thrown by {@link prepareOperation} and {@link PreparedOperation.send}; {@link ConfiguredBrowserRun} turns it into the run's coded failure and keeps its fields for the run resource and the error object.
 * @example throw new OperationRefusal('OPTION_NOT_AVAILABLE', 'Operation 1 …', { operationIndex: 1, path: 'operations[0].value', sent: 'not-sent' })
 */
export class OperationRefusal extends Error {
  readonly operationIndex: OperationNumber
  /** The configuration path the fix is made at, such as `operations[2].selector`; absent when no field is to blame. */
  readonly path: string | undefined
  readonly sent: 'not-sent' | 'sent'
  readonly sideEffects: OperationSideEffects
  /** Why the page asked for sign-in; set only for `SIGN_IN_REQUIRED`. */
  readonly reason: SignInRequiredReason | PressRefusalReason | undefined
  constructor(
    readonly code: OperationRefusalCode,
    message: string,
    where: {
      operationIndex: OperationNumber
      path?: string
      sent?: 'not-sent' | 'sent'
      sideEffects?: OperationSideEffects
      reason?: SignInRequiredReason | PressRefusalReason
    },
  ) {
    super(message)
    this.reason = where.reason
    this.operationIndex = where.operationIndex
    this.path = where.path
    this.sent = where.sent ?? 'not-sent'
    this.sideEffects =
      where.sideEffects ?? (this.sent === 'sent' ? 'unknown' : 'none')
  }
}

/** The part of a page's channel the engine sends through; an extension's surface has another connection with the same commands. */
type Cdp = Pick<CdpChannel, 'request'>

/** The operations that drive a resolved form control: `text` and `choose`. */
type ControlOperation = Extract<
  RepositoryOperation,
  { kind: 'text' | 'choose' }
>

/** What the run lets the engine do, so the engine holds no run state of its own. */
export interface OperationPort {
  /** The selected page's channel, after the page's origin was verified; throws when the page left the owned origin. */
  pageCdp(): Promise<Cdp>
  /** The loopback origins the page may be at. */
  origins(): readonly string[]
  /** Whether the page shows another site or is on its way there: nothing is asked of it and nothing sent to it then. Only a run that follows a path over another site has it. */
  mayShowOtherSite?(): boolean
  /** Says that the page did not come back from another site, and what can be done about it; no address of that site. */
  otherSiteWords?(): string
  /** Throws when the run is no longer alive. */
  assertCurrent(): void
  /** Milliseconds since the page's last main-frame navigation; `Infinity` when none was seen. */
  millisecondsSinceNavigation(): number
  /** Waits for the delay, ending early with a throw when the run is cancelled. */
  sleep(delayMs: number): Promise<void>
  /** Whether the page is paused by the run's own browser pause state (a server pause leaves the page running); a press is not sent while it holds. */
  isPagePaused(): boolean
  /** Whether the page or the server stands at a pause; a text that is typed key by key waits while it holds. */
  isHeld(): boolean
  /** When the page last went on after a pause, on the clock of `performance.now()`; `-Infinity` before the first. */
  lastResumeAtMs(): number
  /** How many pauses of the page the run has seen. */
  pagePauseCount(): number
  /** Loads an address of the application in the page and waits until its document stands; returns why none came ({@link AddressOpening}). Only a run whose operations can open an address has it. */
  openAddress?(url: string): Promise<string | undefined>
  /** The size of the page, for the words about a hidden control; absent for a surface that takes no other. */
  pageSize?: PageSize
  /** Scrolls the click target into view and reads its centre, as every click of the run does; throws the run's own sentence when the target is missing, hidden, disabled or obscured. */
  readClickPoint(selector: string): Promise<{ x: number; y: number }>
}

/** The moments of one operation's input the run records and acts on. */
export interface OperationSendHooks {
  /** Called synchronously right before the first input event is sent; the run marks the operation dispatched here. */
  beforeInput(): void
  /** Called by a press after its send-time focus step, each time it looks at the page right before its key ({@link lookRightBeforeKey}); throws the run's refusal when the press's own `after` conditions hold by then (the focus handler may have satisfied them). */
  beforeKey?(): Promise<void>
  /** Told how far a text typed key by key got, each time before a key can pause the page ({@link typeKeyByKey}). */
  typing?(progress: TypingProgress): void
  /** Called once the page acknowledged the input. */
  acknowledged(): void
  /** Called once the control's value was checked after the input (never for a click): `passed` is `true` when it holds the declared value, `false` when it holds another one, `undefined` when it could not be read again; `isAllowed` is `false` for a number field whose own limits do not allow what it holds. */
  valueChecked(passed: boolean | undefined, isAllowed?: boolean): void
}

/** An operation resolved against the page and ready to send exactly once. */
export interface PreparedOperation {
  /** Whether the control holds a secret the learner typed (`secret: "ask-learner"`). */
  readonly isSecret: boolean
  /**
   * Sends the operation's input once.
   * @throws {@link OperationRefusal} when nothing reached the control or the input is uncertain; never retried. A value that the app changed is no failure: `valueChecked` tells it.
   */
  send(hooks: OperationSendHooks): Promise<void>
  /** Releases what the preparation holds in the page without sending anything; the run calls it for a preparation it replaces. Harmless after `send`. */
  discard(): Promise<void>
}

const descriptionSchema = z.object({
  ready: z.boolean(),
  reason: z.string().optional(),
  tagName: z.string().optional(),
  type: z.string().optional(),
  name: z.string().optional(),
  id: z.string().optional(),
  autocomplete: z.string().optional(),
  multiple: z.boolean().optional(),
  isContentEditable: z.boolean().optional(),
  isFocused: z.boolean().optional(),
  isTransparent: z.boolean().optional(),
})
const applySchema = z.object({
  applied: z.boolean(),
  reason: z.string().optional(),
  holdsValue: z.boolean().optional(),
  isAllowed: z.boolean().optional(),
})
const optionSchema = z.object({
  state: z.enum(['available', 'missing', 'disabled']),
})

/** What the owned page reports of a control: attributes only, never its value. */
type ControlDescription = z.infer<typeof descriptionSchema>

/** The `<input type>` values a `text` operation types into through the browser's own text insertion. */
const TEXT_LIKE_INPUT_TYPES: ReadonlySet<string> = new Set([
  'text',
  'search',
  'email',
  'password',
  'tel',
  'url',
])
/** The control kinds a send cannot drive, with what to do instead (ENG-13). */
const UNSUPPORTED_ADVICE: Readonly<Record<string, string>> = {
  checkbox: 'Use a click operation to toggle it.',
  radio: 'Use a click operation to pick it.',
  range: 'Use a click operation, or declare the value the app reads.',
  button: 'Use a click operation.',
  submit: 'Use a click operation.',
  reset: 'Use a click operation.',
  file: 'Codebook cannot attach files.',
}

/**
 * Describes the control an operation names, inside the owned page; serialized with `toString()`, so everything it calls is declared inside it.
 * It reads attributes only and never the control's value, so a secret never leaves the page through it. Sent by {@link describeControl}; exported so a Node test runs it against a fake page.
 * @param input - The operation's selector and the loopback origins the page may be at.
 * @param pointerAt - {@link pointerAtMiddleOf}, as the page has it; {@link describeControl} sends both.
 * @returns `ready: false` with a reason when the page is at another origin or the selector does not name this one connected control; otherwise the control's tag, type, name, id, autocomplete, whether it is a multiple select or editable content, `isTransparent` for one with opacity 0, and `ready` only when it has a shown box, is enabled and, when transparent, takes a pointer at its middle.
 * @example describeOperationControl.call(element, { selector: '#amount', origins: ['http://localhost:3000'] }, pointerAtMiddleOf) // => { ready: true, tagName: 'input', type: 'number', … }
 */
export function describeOperationControl(
  this: Element,
  input: { selector: string; origins: readonly string[] },
  pointerAt: typeof pointerAtMiddleOf,
) {
  if (!input.origins.includes(location.origin))
    return { ready: false, reason: 'wrong-origin' }
  const matches = document.querySelectorAll(input.selector)
  if (matches.length !== 1 || matches[0] !== this || !this.isConnected)
    return { ready: false, reason: 'unique-control-required' }
  // The focused element, through open shadow roots: text typed now goes there.
  let focused = document.activeElement
  while (focused?.shadowRoot?.activeElement)
    focused = focused.shadowRoot.activeElement
  const rect = this.getBoundingClientRect(),
    style = getComputedStyle(this),
    formControl =
      this instanceof HTMLInputElement ||
      this instanceof HTMLTextAreaElement ||
      this instanceof HTMLSelectElement
        ? this
        : undefined,
    isHidden = [
      rect.width <= 0,
      rect.height <= 0,
      style.display === 'none',
      style.visibility !== 'visible',
    ].some(Boolean),
    isTransparent = style.opacity === '0',
    // The first thing that stops the control from taking a value; a read-only input takes no typed or set value, as the text path's last look refuses it.
    blocker = [
      [isHidden, 'control-not-visible'],
      // A transparent control (a native select over its drawing) is the learner's when a pointer at its middle operates it.
      [isTransparent && pointerAt(this).meets === 'other', 'control-obscured'],
      // `:disabled` covers a control inside `<fieldset disabled>`, whose own `disabled` stays false.
      [formControl?.matches(':disabled') === true, 'control-disabled'],
      [
        formControl !== undefined &&
          'readOnly' in formControl &&
          formControl.readOnly,
        'control-readonly',
      ],
    ].find(([isBlocking]) => isBlocking)?.[1]
  const attribute = (name: string): string => this.getAttribute(name) ?? ''
  return {
    ready: blocker === undefined,
    reason: blocker,
    tagName: this.tagName.toLowerCase(),
    type: this instanceof HTMLInputElement ? this.type : '',
    name: attribute('name'),
    id: this.id,
    autocomplete: attribute('autocomplete'),
    multiple: this instanceof HTMLSelectElement && this.multiple,
    isContentEditable: this instanceof HTMLElement && this.isContentEditable,
    isFocused: focused === this,
    isTransparent,
  }
}

/**
 * Tells inside the owned page whether a `<select>` holds a usable option with a value; serialized with `toString()`.
 * @param input - The option's value.
 * @returns `available` for an enabled option, `disabled` for a disabled one, `missing` for none (also when the control is not a select).
 * @example checkSelectOption.call(select, { value: '3958dc9e' }) // => { state: 'available' }
 */
function checkSelectOption(this: Element, input: { value: string }) {
  if (!(this instanceof HTMLSelectElement)) return { state: 'missing' }
  const option = Array.from(this.options).find(
    (candidate) => candidate.value === input.value,
  )
  if (!option) return { state: 'missing' }
  // `:disabled` also covers an option inside a disabled `<optgroup>`, whose own `disabled` stays false.
  return { state: option.matches(':disabled') ? 'disabled' : 'available' }
}

/**
 * Reads, inside the owned page, what the saved-session confirmation needs per control: whether exactly one control matches, its classification attributes and, for a single select with a declared value, the visible label of the enabled option; serialized with `toString()`.
 * It reads attributes and option labels only, never a control's value, and sends no input event. Sent by {@link readOperationConfirmationFacts}; exported so a Node test runs it against a fake page.
 * @param input - The loopback origins the page may be at, and per operation its selector and (for a choose) the option value, or `null` for a click.
 * @returns One entry per control (`null` for a `null` input, and for every control at another origin): `found` only for exactly one match; the `type`, `name`, `id` and `autocomplete` attributes; `optionLabel` for an enabled option.
 * @example describeConfirmationControls({ origins: ['http://localhost:3000'], controls: [{ selector: '#customer', value: 'c1' }] }) // => [{ found: true, type: '', name: 'customer', id: 'customer', autocomplete: '', optionLabel: 'Alice' }]
 */
export function describeConfirmationControls(input: {
  origins: readonly string[]
  controls: readonly ({ selector: string; value?: string } | null)[]
}) {
  const matchOf = (selector: string): Element | undefined => {
    try {
      const matches = document.querySelectorAll(selector)
      return matches.length === 1 ? matches[0] : undefined
    } catch {
      return undefined
    }
  }
  const labelOf = (control: Element, value: string | undefined) => {
    if (!(control instanceof HTMLSelectElement) || control.multiple)
      return undefined
    const option = Array.from(control.options).find(
      (candidate) => candidate.value === value,
    )
    return option && !option.matches(':disabled') ? option.label : undefined
  }
  if (!input.origins.includes(location.origin))
    return input.controls.map(() => null)
  return input.controls.map((entry) => {
    if (!entry) return null
    const control = matchOf(entry.selector)
    if (!control) return { found: false }
    return {
      found: true,
      type: control instanceof HTMLInputElement ? control.type : '',
      name: control.getAttribute('name') ?? '',
      id: control.id,
      autocomplete: control.getAttribute('autocomplete') ?? '',
      optionLabel: labelOf(control, entry.value),
    }
  })
}

const confirmationControlsSchema = z.array(
  z
    .object({
      found: z.boolean(),
      type: z.string().optional(),
      name: z.string().optional(),
      id: z.string().optional(),
      autocomplete: z.string().optional(),
      optionLabel: z.string().optional(),
    })
    .nullable(),
)

/**
 * Words one control the page found for the saved-session confirmation: whether it is secret and, when it is not, which option a choose names.
 * Called by {@link readOperationConfirmationFacts} for every non-click operation whose control was found; a secret control keeps its option label off the dialog.
 * @param entry - The page's description of the found control; absent attributes read as empty text.
 * @returns `secret`, plus `optionLabel` only for a non-secret control that has one.
 * @example describeFoundControl({ found: true, type: 'password', optionLabel: 'Key' }) // => { secret: true }
 */
function describeFoundControl(
  entry: NonNullable<z.infer<typeof confirmationControlsSchema>[number]>,
): { secret: boolean; optionLabel?: string } {
  const secret =
    classifySecretControl({
      type: entry.type ?? '',
      name: entry.name ?? '',
      id: entry.id ?? '',
      autocomplete: entry.autocomplete ?? '',
    }) !== undefined
  return {
    secret,
    ...(!secret && entry.optionLabel !== undefined
      ? { optionLabel: entry.optionLabel }
      : {}),
  }
}

/**
 * Reads from the page, without any input event, the facts the saved-session confirmation words its lines with (ENG-8): which control is secret and which option a choose names.
 * Called by {@link ConfiguredBrowserRun.readOperationConfirmationFacts} when the service builds the confirmation question; it sends one `Runtime.evaluate`.
 * @param port - The run's page channel.
 * @param operations - The declared operations, in order.
 * @returns One fact per operation. A click or press is `found` and not secret with no page read; a control at another origin, not on the page yet, or matching more than once is `found: false`; a secret select drops its option label.
 * @throws When the page read fails or times out; the caller words the dialog without facts.
 * @example await readOperationConfirmationFacts(port, [{ kind: 'click', title: 'Pay', selector: '#pay' }]) // => [{ index: 1, found: true, secret: false }]
 */
export async function readOperationConfirmationFacts(
  port: OperationPort,
  operations: readonly RepositoryOperation[],
): Promise<OperationConfirmationFact[]> {
  const controls = operations.map((operation) =>
    operation.kind === 'click' ||
    operation.kind === 'press' ||
    operation.kind === 'open'
      ? null
      : {
          selector: operation.selector,
          ...(operation.kind === 'choose' ? { value: operation.value } : {}),
        },
  )
  const cdp = await port.pageCdp()
  const evaluated = await cdp.request(
    'Runtime.evaluate',
    {
      expression: `(${describeConfirmationControls.toString()})(${JSON.stringify({ origins: port.origins(), controls })})`,
      returnByValue: true,
    },
    OPERATION_CONFIRMATION_READ_TIMEOUT_MS,
  )
  const described = confirmationControlsSchema.parse(evaluated.result.value)
  return operations.map((_operation, position): OperationConfirmationFact => {
    const index = position + 1
    const entry = described[position]
    // A press is read like a click (D36): no page read names its selector. An opened address has no control.
    if (controls[position] === null)
      return { index, found: true, secret: false }
    if (!entry?.found) return { index, found: false, secret: false }
    return { index, found: true, ...describeFoundControl(entry) }
  })
}

/**
 * Sets a number input's or a single select's value the way a user's choice does, inside the owned page; serialized with `toString()`.
 * The element's native value setter bypasses a framework's value tracking, and the `input` and `change` events it dispatches make a React-controlled control see the value; a handler that pauses in the debugger keeps this call pending until the pause is continued.
 * Sent by {@link sendNativeValue}; exported so a Node test runs it against a fake page.
 * @param input - The selector and origins that identify the control, the kind, the value, and the attributes the control had when it was classified.
 * @returns `applied: false` with a reason when nothing was changed (another origin, a control that is not the one classified, a missing or disabled option); otherwise whether the control then holds the value (`holdsValue`) and whether its own limits allow what it holds (`isAllowed`), both left out for a control that is gone.
 * @example applyNativeValue.call(input, { kind: 'number', value: '120', … }) // => { applied: true, holdsValue: true, isAllowed: true }
 */
export function applyNativeValue(
  this: Element,
  input: {
    selector: string
    origins: readonly string[]
    kind: 'number' | 'select'
    value: string
    expected: {
      tagName: string
      type: string
      name: string
      id: string
      autocomplete: string
    }
  },
) {
  // Everything the page reads is declared inside this function, which is serialized with `toString()`; the small arrows keep each step simple.
  const control =
    this instanceof HTMLSelectElement || this instanceof HTMLInputElement
      ? this
      : undefined
  const optionOf = (candidate: Element | undefined) =>
    candidate instanceof HTMLSelectElement
      ? Array.from(candidate.options).find(
          (entry) => entry.value === input.value,
        )
      : undefined
  // The control must be the one that was classified: a control that turned into another kind or into a secret one receives nothing.
  const sameKind = (candidate: Element | undefined) =>
    [
      candidate?.tagName.toLowerCase(),
      candidate instanceof HTMLInputElement ? candidate.type : '',
      candidate?.getAttribute('name') ?? '',
      candidate?.id,
      candidate?.getAttribute('autocomplete') ?? '',
    ].join('\u0000') ===
    [
      input.expected.tagName,
      input.expected.type,
      input.expected.name,
      input.expected.id,
      input.expected.autocomplete,
    ].join('\u0000')
  const isUnique = () => {
    const matches = document.querySelectorAll(input.selector)
    return matches.length === 1 && matches[0] === this && this.isConnected
  }
  const option = optionOf(control)
  const checks: [boolean, string][] = [
    [!input.origins.includes(location.origin), 'wrong-origin'],
    [!isUnique(), 'unique-control-required'],
    [!control || !sameKind(control), 'control-changed'],
    // The effective disabled state, also of a control inside `<fieldset disabled>`.
    [Boolean(control?.matches(':disabled')), 'control-disabled'],
    // The same editability check as the text path: a read-only number input receives no value.
    [
      control instanceof HTMLInputElement && control.readOnly,
      'control-readonly',
    ],
    [control instanceof HTMLSelectElement && !option, 'option-missing'],
    [Boolean(option?.matches(':disabled')), 'option-disabled'],
  ]
  const refusal = checks.find(([failed]) => failed)
  if (refusal || !control) return { applied: false, reason: refusal?.[1] }
  const prototype =
    control instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set
  if (!setter) return { applied: false, reason: 'setter-missing' }
  setter.call(control, input.value)
  control.dispatchEvent(new Event('input', { bubbles: true }))
  control.dispatchEvent(new Event('change', { bubbles: true }))
  // The handlers may have re-rendered the control: the value is read from the control the selector resolves to now, which must be one connected select or input.
  const readBack = () => {
    const matches = document.querySelectorAll(input.selector)
    const current =
      matches.length === 1 && matches[0]?.isConnected ? matches[0] : undefined
    const resolved =
      current instanceof HTMLSelectElement ||
      current instanceof HTMLInputElement
        ? current
        : undefined
    // A choice can lead to another page, or take its own field away: nobody can say then what the control holds.
    return resolved === undefined
      ? {}
      : {
          holdsValue: resolved.value === input.value,
          // A select has no limits that a number can pass.
          isAllowed:
            resolved instanceof HTMLSelectElement || resolved.validity.valid,
        }
  }
  return { applied: true, ...readBack() }
}

/**
 * Names the kind of a described control for the `CONTROL_KIND_NOT_SUPPORTED` sentence.
 * @param description - What the page reported.
 * @returns For example `<select multiple>`, `<input type="date">`, `contenteditable` or `<div>`.
 * @example controlKindName({ tagName: 'input', type: 'date' }) // => '<input type="date">'
 */
function controlKindName(description: ControlDescription): string {
  if (description.tagName === 'select' && description.multiple)
    return '<select multiple>'
  if (description.tagName === 'input')
    return `<input type="${description.type ?? ''}">`
  if (description.isContentEditable) return 'contenteditable'
  return `<${description.tagName ?? 'element'}>`
}

/** The page an operation declares, as {@link waitForSettledPage} asks for it. */
type ExpectedPage = {
  /** The declared page; absent for an operation that only waits until nothing is owed to the page any more. */
  page?: string
  /** Whether the main frame shows it and is on its way to no other page. A server action that has not said where it leads counts until the wait is over. */
  isShown(): boolean
  /** Says what stands in the browser instead, as the end of a sentence. */
  shownWords(): string
  /** How much longer to wait once the time is over: the application has not answered the page yet, or did just now. `0` for a page nobody asked for. */
  answerRestMs(boundMs: number): number
  /** Whether the operation's own control stands there, visible and enabled. */
  isControlThere(): Promise<boolean>
}

/**
 * Waits until the page is `complete` and has had no main-frame navigation for a quiet window, before an operation is sent. An operation that declares its page also waits until that page is shown and its control stands there, since the App Router shows an address before the page behind it has loaded.
 * A server action that the page sent by itself can lead away, so it is waited for; one that is never answered keeps no operation back once the time is over, as it keeps no person from the button.
 * Why: a delayed redirect after the previous operation must be seen before the next operation is sent. It watches the run's record of main-frame navigations and `document.readyState` only, so network polling and long-lived connections never delay it.
 * Called by {@link ConfiguredBrowserRun} before every operation.
 * @param port - The run's page channel and navigation clock.
 * @param operationIndex - The operation about to be sent (1-based), named in the failure.
 * @throws {@link OperationRefusal} `NAVIGATION_NOT_SETTLED` when the page is not settled within {@link OPERATION_SETTLE_BOUND_MS}, `OPERATION_PAGE_NOT_SHOWN` when another page than the declared one stands then, or the application is on its way to one; nothing was sent. A control that never came is left to the preparation, which names it.
 * @param boundMs - How long the wait may last; a test passes a short one.
 * @param expected - The page the operation declares; none for one that acts on the page that stands.
 * @example await waitForSettledPage(port, 2)
 */
export async function waitForSettledPage(
  port: OperationPort,
  operationIndex: OperationNumber,
  boundMs: number = OPERATION_SETTLE_BOUND_MS,
  expected?: ExpectedPage,
): Promise<void> {
  const startedAt = performance.now()
  for (;;) {
    const isSettled = await isPageSettledNow(port, expected, boundMs)
    const isExpected = !expected || expected.isShown()
    if (
      isSettled &&
      isExpected &&
      (await holdsControl(port, expected, boundMs))
    )
      return
    const waitedMs = performance.now() - startedAt
    if (waitedMs >= boundMs && !isPageOwed(expected, boundMs)) {
      // The control never came to the right page: the preparation says which one is missing.
      if (
        isSettled &&
        isPageEnough(expected) &&
        port.mayShowOtherSite?.() !== true
      )
        return
      throw refusalOfLatePage(
        port,
        operationIndex,
        waitedMs,
        isSettled ? expected : undefined,
      )
    }
    await port.sleep(OPERATION_SETTLE_POLL_MS)
  }
}

/** Says why an operation was not sent once its wait is over: another site stands there, or the page never came or never stood still. Called by {@link waitForSettledPage}. */
function refusalOfLatePage(
  port: OperationPort,
  operationIndex: OperationNumber,
  waitedMs: number,
  expected: ExpectedPage | undefined,
): OperationRefusal {
  return port.mayShowOtherSite?.()
    ? refusalAtOtherSite(port, operationIndex, waitedMs)
    : refusalOfUnsettledPage(operationIndex, waitedMs, expected)
}

/** Whether an operation may act on what stands once its wait is over: its page is there, or it names none and only waited for what the page before still asked for. The page is asked again, since what counts changes with the end of the wait. Called by {@link waitForSettledPage}. @example isPageEnough({ …, page: '/orders', isShown: () => false }) // => false */
function isPageEnough(expected: ExpectedPage | undefined): boolean {
  return expected?.page === undefined || expected.isShown()
}

/** Whether the page is `complete` and had no navigation for the quiet window. Called by {@link waitForSettledPage}. */
async function isPageSettled(port: OperationPort): Promise<boolean> {
  port.assertCurrent()
  // Another site is asked nothing: it may lead back by itself.
  if (port.mayShowOtherSite?.()) return false
  if (port.millisecondsSinceNavigation() < OPERATION_SETTLE_QUIET_MS)
    return false
  const cdp = await port.pageCdp()
  const state = await cdp.request('Runtime.evaluate', {
    expression: 'document.readyState',
    returnByValue: true,
  })
  port.assertCurrent()
  // The quiet window is judged again after the read, which can have taken a navigation's time.
  return (
    state.result.value === 'complete' &&
    port.millisecondsSinceNavigation() >= OPERATION_SETTLE_QUIET_MS
  )
}

/** Asks {@link isPageSettled}, and takes a page that answers nothing as not settled while its document is under way: Chrome keeps a question to the page until the new one stands, longer than a request may take. Called by {@link waitForSettledPage}. */
async function isPageSettledNow(
  port: OperationPort,
  expected: ExpectedPage | undefined,
  boundMs: number,
): Promise<boolean> {
  try {
    return await isPageSettled(port)
  } catch (error) {
    // The page can have left for another site while it was asked.
    if (port.mayShowOtherSite?.()) return false
    if (!(error instanceof CdpRequestTimeoutError)) throw error
    if (!isPageOwed(expected, boundMs)) throw error
    return false
  }
}

/** Whether the page an operation names is late and not missing: the application still compiles it, or answered it just now. Called by {@link waitForSettledPage}. */
function isPageOwed(
  expected: ExpectedPage | undefined,
  boundMs: number,
): boolean {
  return expected !== undefined && expected.answerRestMs(boundMs) > 0
}

/** Whether the control of an operation that names its page stands there; every other operation asks for its own later. Called by {@link waitForSettledPage}. */
async function holdsControl(
  port: OperationPort,
  expected: ExpectedPage | undefined,
  boundMs: number,
): Promise<boolean> {
  if (!expected) return true
  const isThere = await expected.isControlThere().catch((error: unknown) => {
    if (isUnderWay(port, expected, boundMs, error)) return false
    throw error
  })
  // The page before can still have answered while another site was asked for.
  return isThere && port.mayShowOtherSite?.() !== true
}

/** Whether a question to the page failed because its next document is under way: another site, or a page of the application that is late, whose question Chrome keeps longer than a request may take. Called by {@link holdsControl}. */
function isUnderWay(
  port: OperationPort,
  expected: ExpectedPage,
  boundMs: number,
  error: unknown,
): boolean {
  if (port.mayShowOtherSite?.()) return true
  return (
    error instanceof CdpRequestTimeoutError && isPageOwed(expected, boundMs)
  )
}

/** Words the refusal of an operation whose page did not come back from another site; that site is named by no address. Called by {@link waitForSettledPage}. @example refusalAtOtherSite(port, 3, 10_000).message // => 'Operation 3 was not sent: after 10 s the page is still on another site, …' */
function refusalAtOtherSite(
  port: OperationPort,
  operationIndex: OperationNumber,
  waitedMs: number,
): OperationRefusal {
  return new OperationRefusal(
    'OPERATION_PAGE_NOT_SHOWN',
    `Operation ${operationIndex} was not sent: after ${Math.floor(waitedMs / MILLISECONDS_PER_SECOND)} s ${port.otherSiteWords?.() ?? 'the page is still on another site.'}`,
    { operationIndex, path: `operations[${operationIndex - 1}].page` },
  )
}

/**
 * Says that the page of an operation stands there while the application is leaving it, as the end of a sentence.
 * Called by {@link ConfiguredBrowserRun} for the refusal of {@link waitForSettledPage}.
 * @param shown - The path that stands there.
 * @param next - The address the application is going to, absent for another site, and whether it has answered with it.
 * @param pathOf - Gives the path of an address as the run may say it.
 * @example leftPageWords('/', { address: 'http://localhost:3000/orders', isAnswered: false }, pathOf) // => 'the browser shows /, and the application has not answered its request for /orders yet'
 */
export function leftPageWords(
  shown: string,
  { address, isAnswered }: { address?: string; isAnswered: boolean },
  pathOf: (address: string) => string,
): string {
  if (address === undefined)
    return `the browser shows ${shown}, and the application is on its way to another site`
  return isAnswered
    ? `the browser shows ${shown}, and the page ${pathOf(address)} that the application answered with has not come yet`
    : `the browser shows ${shown}, and the application has not answered its request for ${pathOf(address)} yet`
}

/** Words why an operation was not sent into the page that stands: another page than the declared one, or one that never came to rest. Called by {@link waitForSettledPage}. */
function refusalOfUnsettledPage(
  operationIndex: OperationNumber,
  waitedMs: number,
  expected: ExpectedPage | undefined,
): OperationRefusal {
  const waited = `${Math.floor(waitedMs / MILLISECONDS_PER_SECOND)} s`
  return expected
    ? new OperationRefusal(
        'OPERATION_PAGE_NOT_SHOWN',
        `Operation ${operationIndex} was not sent: it declares the page ${expected.page}, and after ${waited} ${expected.shownWords()}.`,
        { operationIndex, path: `operations[${operationIndex - 1}].page` },
      )
    : new OperationRefusal(
        'NAVIGATION_NOT_SETTLED',
        `Operation ${operationIndex} was not sent: the page did not finish loading and stay still for ${OPERATION_SETTLE_QUIET_MS} ms within ${waited}. Name the page on the operation (page), which waits while a Next or Vite server gets it ready, or warm a slow route with the run's before conditions.`,
        { operationIndex },
      )
}

/**
 * Resolves one declared operation against the page and returns it ready to send once.
 * Why: every refusal that needs no input (a secret control given chat text, a control kind a send cannot drive, a missing option, a missing click target) is made here, before anything reaches the page; called by {@link ConfiguredBrowserRun} for each operation after the page settled.
 * - `text` into a text-like control: the browser's own text insertion, then a value check ({@link writeTextInput}).
 * - `text` into a number input and `choose` into a native single select: the element's native value setter and the `input` and `change` events (React-controlled controls see them), then a value check; a number input also needs `validity.valid`.
 * - `click`: the unique, visible, enabled target's centre, pressed and released once.
 * - `press`: one key sent to the focused element (or to the focused `selector`) once the recipient is no secret control, text entry or frame ({@link preparePressOperation}).
 * - `open`: an address of the application, loaded as if the learner typed it ({@link sendOpen}).
 * @param port - What the run lets the engine use.
 * @param input - The operation, its 1-based index among `total`, and the secret the learner typed for a `secret: "ask-learner"` operation.
 * @returns The prepared operation.
 * @throws {@link OperationRefusal} `SECRET_INPUT_FROM_CHAT`, `SECRET_INPUT_VISIBLE`, `CONTROL_KIND_NOT_SUPPORTED`, `OPTION_NOT_AVAILABLE` or `INPUT_NOT_ACCEPTED`; nothing was sent.
 * @example const prepared = await prepareOperation(port, { index: 1, total: 4, operation: { kind: 'choose', title: 'Customer', selector: '#customer', value: 'c1' } })
 */
export async function prepareOperation(
  port: OperationPort,
  input: {
    index: number
    total: number
    operation: RepositoryOperation
    learnerSecret?: string
  },
): Promise<PreparedOperation> {
  const { index, operation } = input
  const configPath = (field: string): string =>
    `operations[${index - 1}].${field}`
  if (operation.kind === 'click') {
    // The same read prepares the click and, again, right before the press, so a target that moved, hid or was replaced in between is refused as the preparation would.
    const readPoint = async (): Promise<{ x: number; y: number }> => {
      try {
        return await port.readClickPoint(operation.selector)
      } catch (error) {
        port.assertCurrent()
        throw new OperationRefusal(
          'INPUT_NOT_ACCEPTED',
          `Operation ${index} (${operation.title}) was not sent: ${thrownMessage(error)}`,
          { operationIndex: index, path: configPath('selector') },
        )
      }
    }
    await readPoint()
    return {
      isSecret: false,
      send: (hooks): Promise<void> => sendClick(port, readPoint, hooks),
      discard: async (): Promise<void> => {},
    }
  }
  if (operation.kind === 'press')
    return preparePressOperation(port, { index, operation })
  if (operation.kind === 'open')
    return {
      isSecret: false,
      send: (hooks): Promise<void> => sendOpen(port, index, operation, hooks),
      discard: async (): Promise<void> => {},
    }
  const cdp = await port.pageCdp()
  const selected = await cdp.request('Runtime.evaluate', {
    expression: `(${selectControl.toString()})(${JSON.stringify(operation.selector)},${JSON.stringify(port.origins())})`,
    returnByValue: false,
  })
  const objectId = selected.result.objectId
  port.assertCurrent()
  let isReleased = false
  const release = async (): Promise<void> => {
    if (isReleased || !objectId) return
    isReleased = true
    await cdp.request('Runtime.releaseObject', { objectId }).catch(() => {})
  }
  try {
    if (
      selected.exceptionDetails ||
      selected.result.subtype !== 'node' ||
      !objectId
    )
      throw new OperationRefusal(
        'INPUT_NOT_ACCEPTED',
        `Operation ${index} (${operation.title}) was not sent: ${operation.selector} matches no unique control on the page.`,
        { operationIndex: index, path: configPath('selector') },
      )
    const description = await describeControl(
      cdp,
      objectId,
      operation.selector,
      port,
    )
    port.assertCurrent()
    if (!description.ready)
      throw new OperationRefusal(
        'INPUT_NOT_ACCEPTED',
        `Operation ${index} (${operation.title}) was not sent: the control at ${operation.selector} is not available (${description.reason ?? 'unavailable'}).${description.reason === 'control-not-visible' ? hiddenControlHint(port.pageSize) : ''}`,
        { operationIndex: index, path: configPath('selector') },
      )
    const prepared = await prepareControlOperation(port, {
      cdp,
      objectId,
      description,
      index,
      operation,
      learnerSecret: input.learnerSecret,
      configPath,
    })
    // The prepared operation owns the remote reference now; it releases it after its one send.
    return {
      isSecret: prepared.isSecret,
      send: async (hooks): Promise<void> => {
        try {
          await prepared.send(hooks)
        } finally {
          await release()
        }
      },
      discard: release,
    }
  } catch (error) {
    await release()
    throw error
  }
}

/** What {@link prepareControlOperation} and its steps know of one `text` or `choose` operation and the control it resolved. */
type ControlOperationContext = {
  cdp: Cdp
  objectId: string
  description: ControlDescription
  index: number
  operation: ControlOperation
  learnerSecret: string | undefined
  configPath: (field: string) => string
}

/**
 * Applies the secret and control-kind rules to a described control and builds the send of a `text` or `choose` operation.
 * Called by {@link prepareOperation} once the control is resolved and available.
 * @param port - What the run lets the engine use.
 * @param context - The page channel, the control's remote object and description, the operation and its configuration path builder.
 * @returns The prepared operation (whose `send` the caller wraps to release the remote object).
 * @throws {@link OperationRefusal} for every refusal of {@link prepareOperation} except a missing click target.
 * @example const prepared = await prepareControlOperation(port, context)
 */
async function prepareControlOperation(
  port: OperationPort,
  context: ControlOperationContext,
): Promise<Omit<PreparedOperation, 'discard'>> {
  const { operation } = context
  return operation.kind === 'choose'
    ? prepareChooseOperation(port, context, operation)
    : prepareTextOperation(port, context, operation)
}

/**
 * Prepares a `choose` operation: the control must be a native single `<select>` that reads as no secret and offers an enabled option with the declared value.
 * @param port - What the run lets the engine use.
 * @param context - The resolved control.
 * @param operation - The `choose` operation.
 * @returns The prepared operation, which sets the value through the native setter and checks it.
 * @throws {@link OperationRefusal} `CONTROL_KIND_NOT_SUPPORTED`, `SECRET_INPUT_VISIBLE` or `OPTION_NOT_AVAILABLE`; nothing was sent.
 * @example const prepared = await prepareChooseOperation(port, context, operation)
 */
async function prepareChooseOperation(
  port: OperationPort,
  context: ControlOperationContext,
  operation: Extract<RepositoryOperation, { kind: 'choose' }>,
): Promise<Omit<PreparedOperation, 'discard'>> {
  const { cdp, objectId, description, index, configPath } = context
  const label = `Operation ${index} (${operation.title})`
  if (description.tagName !== 'select' || description.multiple)
    throw new OperationRefusal(
      'CONTROL_KIND_NOT_SUPPORTED',
      `${label} was not sent: choose drives a native single <select>, and ${operation.selector} is ${controlKindName(description)}. A custom select is driven with click operations.`,
      { operationIndex: index, path: configPath('selector') },
    )
  // The selected option's label would be drawn in recorded frames.
  const secretReason = classifySecretControl(fingerprintOf(description))
  if (secretReason)
    throw new OperationRefusal(
      'SECRET_INPUT_VISIBLE',
      `${label} was not sent: ${operation.selector} reads as a secret control (${secretReason}), and a chosen option would show on the page and in recorded frames. Codebook never chooses a value for a secret select.`,
      { operationIndex: index, path: configPath('selector') },
    )
  const option = optionSchema.parse(
    (
      await cdp.request('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: checkSelectOption.toString(),
        arguments: [{ value: { value: operation.value } }],
        returnByValue: true,
      })
    ).result.value,
  )
  port.assertCurrent()
  if (option.state !== 'available')
    throw new OperationRefusal(
      'OPTION_NOT_AVAILABLE',
      `${label} was not sent: the select at ${operation.selector} has ${option.state === 'disabled' ? 'a disabled' : 'no'} option with the value "${operation.value}".`,
      { operationIndex: index, path: configPath('value') },
    )
  return {
    isSecret: false,
    send: (hooks): Promise<void> =>
      sendNativeValue(port, {
        ...context,
        kind: 'select',
        value: operation.value,
      })(hooks),
  }
}

/**
 * Prepares a `text` operation: the secret rules (chat text never goes into a secret control, an ask-learner secret only into a password input), then the control kind (text-like through the browser's insertion, number through the native setter, anything else refused).
 * @param port - What the run lets the engine use.
 * @param context - The resolved control.
 * @param operation - The `text` operation.
 * @returns The prepared operation.
 * @throws {@link OperationRefusal} `SECRET_INPUT_FROM_CHAT`, `SECRET_INPUT_VISIBLE`, `CONTROL_KIND_NOT_SUPPORTED` or, without the learner's secret, `RUN_FAILED_UNEXPECTEDLY`; nothing was sent.
 * @example const prepared = await prepareTextOperation(port, context, operation)
 */
function prepareTextOperation(
  port: OperationPort,
  context: ControlOperationContext,
  operation: Extract<RepositoryOperation, { kind: 'text' }>,
): Omit<PreparedOperation, 'discard'> {
  const { description, index, configPath } = context
  const isAskLearner = operation.secret === ASK_LEARNER_SECRET
  const text = isAskLearner ? context.learnerSecret : operation.text
  assertTextMaySendSecret(context, operation, isAskLearner)
  if (text === undefined)
    throw new OperationRefusal(
      'RUN_FAILED_UNEXPECTEDLY',
      `Operation ${index} (${operation.title}) was not sent: the learner's secret was not supplied.`,
      { operationIndex: index, path: configPath('secret') },
    )
  const isNumber =
    description.tagName === 'input' && description.type === 'number'
  const isTextLike =
    description.tagName === 'textarea' ||
    (description.tagName === 'input' &&
      TEXT_LIKE_INPUT_TYPES.has(description.type ?? ''))
  if (!isNumber && !isTextLike) {
    const advice =
      description.tagName === 'select'
        ? 'Use a choose operation.'
        : (UNSUPPORTED_ADVICE[description.type ?? ''] ?? '')
    throw new OperationRefusal(
      'CONTROL_KIND_NOT_SUPPORTED',
      `Operation ${index} (${operation.title}) was not sent: text cannot be typed into ${controlKindName(description)} at ${operation.selector}. ${advice}`.trim(),
      { operationIndex: index, path: configPath('selector') },
    )
  }
  assertNumberTakesNoTyping(context, operation)
  if (isNumber) assertNumberText(text, context, operation)
  return {
    isSecret: isAskLearner,
    send: (hooks): Promise<void> =>
      isNumber
        ? sendNativeValue(port, { ...context, kind: 'number', value: text })(
            hooks,
          )
        : sendTextLike(port, context, text, hooks),
  }
}

/** The texts that a number field holds, as HTML writes them down: `-1.5`, `.5` and `1e3`, but not `+1`, `1.` or `1,5`; an empty text clears the field. */
const NUMBER_FIELD_TEXT = /^(?:-?(?:\d+|\d*\.\d+)(?:[eE][-+]?\d+)?)?$/

/**
 * Refuses a text that a number field cannot hold: the browser would empty the field, and the app would get a value nobody typed.
 * @param text - The text to type.
 * @param context - The resolved control.
 * @param operation - The `text` operation.
 * @throws {@link OperationRefusal} `INPUT_NOT_ACCEPTED`; nothing was sent.
 * @example assertNumberText('a dozen', context, operation)
 */
function assertNumberText(
  text: string,
  context: ControlOperationContext,
  operation: Extract<RepositoryOperation, { kind: 'text' }>,
): void {
  if (NUMBER_FIELD_TEXT.test(text) && Number.isFinite(Number(text))) return
  const { index, configPath } = context
  throw new OperationRefusal(
    'INPUT_NOT_ACCEPTED',
    `Operation ${index} (${operation.title}) was not sent: ${operation.selector} is a number field, which holds no such text. Write the number with a point and without signs of grouping.`,
    { operationIndex: index, path: configPath('text') },
  )
}

/**
 * Refuses a `typing` into a number field, which takes its value at once: its half-typed states have no value to tell about.
 * @param context - The resolved control.
 * @param operation - The `text` operation.
 * @throws {@link OperationRefusal} `CONTROL_KIND_NOT_SUPPORTED`; nothing was sent.
 * @example assertNumberTakesNoTyping(context, operation)
 */
function assertNumberTakesNoTyping(
  context: ControlOperationContext,
  operation: Extract<RepositoryOperation, { kind: 'text' }>,
): void {
  const { index, configPath, description } = context
  if (!operation.typing || description.type !== 'number') return
  throw new OperationRefusal(
    'CONTROL_KIND_NOT_SUPPORTED',
    `Operation ${index} (${operation.title}) was not sent: typing goes into a text field, and ${operation.selector} is a number field. Leave typing out, and its value is set at once.`,
    { operationIndex: index, path: configPath('typing') },
  )
}

/**
 * Refuses a `text` operation whose text would travel the wrong way: chat text into a control that reads as secret, or an ask-learner secret into a control the browser would draw in plain text.
 * @param context - The resolved control.
 * @param operation - The `text` operation.
 * @param isAskLearner - Whether the operation declares `secret: "ask-learner"`.
 * @throws {@link OperationRefusal} `SECRET_INPUT_FROM_CHAT` or `SECRET_INPUT_VISIBLE`.
 * @example assertTextMaySendSecret(context, operation, false)
 */
function assertTextMaySendSecret(
  context: ControlOperationContext,
  operation: Extract<RepositoryOperation, { kind: 'text' }>,
  isAskLearner: boolean,
): void {
  const { description, index, configPath } = context
  const label = `Operation ${index} (${operation.title})`
  const secretReason = classifySecretControl(fingerprintOf(description))
  if (!isAskLearner && secretReason)
    throw new OperationRefusal(
      'SECRET_INPUT_FROM_CHAT',
      `${label} was not sent: ${operation.selector} reads as a secret control (${secretReason}). A secret never comes from the chat; declare secret: "ask-learner" instead of text, and the learner types it in the editor.`,
      { operationIndex: index, path: configPath('text') },
    )
  // What a transparent field receives is drawn by the app in elements Codebook cannot tell from other text, so no secret goes there.
  if (isAskLearner && description.isTransparent)
    throw new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `${label} was not sent: the control at ${operation.selector} has opacity 0, and Codebook sends no secret to a control the page does not draw itself.`,
      { operationIndex: index, path: configPath('selector') },
    )
  // The learner's secret must go into a control the browser draws as dots.
  if (isAskLearner && description.type !== 'password')
    throw new OperationRefusal(
      'SECRET_INPUT_VISIBLE',
      `${label} was not sent: secret: "ask-learner" needs an <input type="password">, and ${operation.selector} is ${controlKindName(description)}, which the browser would draw in plain text in recorded frames.`,
      { operationIndex: index, path: configPath('secret') },
    )
}

/**
 * Reads a control's description once, parsed, for the classification of an operation.
 * @param cdp - The page's channel.
 * @param objectId - The control's remote object.
 * @param selector - The operation's selector.
 * @param port - Gives the page's origins and the run's liveness.
 * @returns The parsed description.
 * @throws When the page answers something else than a description.
 * @example const description = await describeControl(cdp, objectId, '#amount', port)
 */
async function describeControl(
  cdp: Cdp,
  objectId: string,
  selector: string,
  port: OperationPort,
): Promise<ControlDescription> {
  const result = await cdp.request('Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: withPointerAtMiddle(describeOperationControl),
    arguments: [{ value: { selector, origins: port.origins() } }],
    returnByValue: true,
  })
  return descriptionSchema.parse(result.result.value)
}

/**
 * Resolves the unique control a selector names inside the owned page without modifying it; serialized with `toString()`.
 * @param selector - The operation's selector.
 * @param origins - The loopback origins the page may be at.
 * @returns The element when exactly one matches on an owned origin; otherwise nothing.
 * @example selectControl('#amount', ['http://localhost:3000'])
 */
function selectControl(selector: string, origins: readonly string[]) {
  if (!origins.includes(location.origin)) return undefined
  let matches: NodeListOf<Element>
  try {
    matches = document.querySelectorAll(selector)
  } catch {
    return undefined
  }
  return matches.length === 1 ? matches[0] : undefined
}

/** The attributes the classification reads, with the tag name that tells the control apart. */
function fingerprintOf(
  description: ControlDescription,
): SecretControlAttributes & { tagName: string } {
  return {
    tagName: description.tagName ?? '',
    type: description.type ?? '',
    name: description.name ?? '',
    id: description.id ?? '',
    autocomplete: description.autocomplete ?? '',
  }
}

/**
 * Builds the send of a number input or a single select: the native value setter and the events, then the value check.
 * Classification is checked inside the page call itself, so a control that changed since it was classified receives nothing.
 * @param port - What the run lets the engine use.
 * @param context - The page channel, the control's remote object and description, the operation, and the value to set.
 * @returns The send function.
 * @example const send = sendNativeValue(port, { …, kind: 'select', value: 'c1' })
 */
function sendNativeValue(
  port: OperationPort,
  context: {
    cdp: Cdp
    objectId: string
    description: ControlDescription
    index: number
    operation: ControlOperation
    configPath: (field: string) => string
    kind: 'number' | 'select'
    value: string
  },
): PreparedOperation['send'] {
  return async (hooks): Promise<void> => {
    const { cdp, objectId, description, index, operation } = context
    const label = `Operation ${index} (${operation.title})`
    const expected = fingerprintOf(description)
    hooks.beforeInput()
    let parsed: z.infer<typeof applySchema>
    try {
      const result = await cdp.request(
        'Runtime.callFunctionOn',
        {
          objectId,
          functionDeclaration: applyNativeValue.toString(),
          arguments: [
            {
              value: {
                selector: operation.selector,
                origins: port.origins(),
                kind: context.kind,
                value: context.value,
                expected,
              },
            },
          ],
          returnByValue: true,
        },
        REPOSITORY_RUN_TIMEOUT_MS,
      )
      port.assertCurrent()
      parsed = applySchema.parse(result.result.value)
    } catch (error) {
      port.assertCurrent()
      throw new OperationRefusal(
        'RUN_FAILED_UNEXPECTEDLY',
        `${label} failed unexpectedly: ${thrownMessage(error)}`,
        { operationIndex: index, sent: 'sent' },
      )
    }
    // An unapplied value reached no control: the operation is refused unsent and nothing is acknowledged.
    if (!parsed.applied) throw refusalOfUnapplied(parsed.reason, label, context)
    hooks.acknowledged()
    // The app has had the value. What it makes of it (a limit, a correction, a message) is what somebody who types it sees too, so the run goes on and says so.
    hooks.valueChecked(parsed.holdsValue, parsed.isAllowed)
  }
}

/**
 * Words why the page applied nothing of a native value, for {@link sendNativeValue}.
 * @param reason - The page's reason.
 * @param label - `Operation <k> (<title>)`.
 * @param context - The operation and its path builder.
 * @returns The refusal; the input event was not sent, but the value call was, so side effects stay unknown only when the page could not say.
 * @example refusalOfUnapplied('option-missing', 'Operation 1 (Customer)', context)
 */
function refusalOfUnapplied(
  reason: string | undefined,
  label: string,
  context: {
    index: number
    operation: ControlOperation
    configPath: (field: string) => string
  },
): OperationRefusal {
  const where = {
    operationIndex: context.index,
    path: context.configPath('selector'),
  }
  if (reason === 'option-missing' || reason === 'option-disabled')
    return new OperationRefusal(
      'OPTION_NOT_AVAILABLE',
      `${label} changed nothing: the select has ${reason === 'option-disabled' ? 'a disabled' : 'no'} option with that value.`,
      { ...where, path: context.configPath('value') },
    )
  if (reason === 'control-changed')
    return new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `${label} changed nothing: the control changed after it was resolved, so Codebook sent nothing to it.`,
      where,
    )
  return new OperationRefusal(
    'INPUT_NOT_ACCEPTED',
    `${label} changed nothing: the control is not available (${reason ?? 'unavailable'}).`,
    where,
  )
}

/**
 * Builds the refusal of a text that could not be written, for {@link sendTextLike}.
 * @param error - What the write threw.
 * @param context - The operation and its path builder.
 * @param state - How far the write got: whether its first character was sent, and whether the page acknowledged all of it.
 * @returns The refusal: a failed value check after the insertion, a typing that stopped in the middle with how much of it arrived, nothing sent, or an unexpected failure in between.
 * @example throw textRefusalOf(error, context, { acknowledged: false, insertStarted: false }) // INPUT_NOT_ACCEPTED, sent "not-sent"
 */
function textRefusalOf(
  error: unknown,
  context: Pick<ControlOperationContext, 'index' | 'operation' | 'configPath'>,
  state: { acknowledged: boolean; insertStarted: boolean },
): OperationRefusal {
  const { index, operation, configPath } = context
  const label = `Operation ${index} (${operation.title})`
  // After the insert returned, the failure is the value check; before it, nothing reached the control.
  if (state.acknowledged)
    return new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `${label} was sent, but the control does not read the text afterwards (${thrownMessage(error)}). Changes the app made are not undone.`,
      { operationIndex: index, path: configPath('text'), sent: 'sent' },
    )
  if (error instanceof TypingStoppedError)
    return new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `${label} was typed only in part: ${error.message}. Changes the app made are not undone.`,
      { operationIndex: index, path: configPath('typing'), sent: 'sent' },
    )
  if (!state.insertStarted)
    return new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `${label} was not sent: ${thrownMessage(error)}`,
      { operationIndex: index, path: configPath('selector') },
    )
  return new OperationRefusal(
    'RUN_FAILED_UNEXPECTEDLY',
    `${label} failed unexpectedly while its text was being typed.`,
    { operationIndex: index, sent: 'sent' },
  )
}

/**
 * Gives what {@link sendTextLike} throws: the engine's own refusal as it is, and any other failure as {@link textRefusalOf} words it. Once the field was given the focus, both say that side effects are unknown: the app's own focus handlers ran, whatever became of the text.
 * @param error - What the write threw.
 * @param context - The operation and its path builder.
 * @param state - How far the write got.
 * @returns The refusal to throw.
 * @example throw textFailureOf(error, context, { acknowledged: false, insertStarted: false, mayHaveFocused: true }) // sent "not-sent", side effects "unknown"
 */
function textFailureOf(
  error: unknown,
  context: Parameters<typeof textRefusalOf>[1],
  state: Parameters<typeof textRefusalOf>[2] & { mayHaveFocused: boolean },
): unknown {
  const refusal =
    error instanceof OperationRefusal
      ? error
      : textRefusalOf(error, context, state)
  return state.mayHaveFocused ? withUnknownSideEffects(refusal) : refusal
}

/**
 * Reports a value check that did not pass after the page took the whole text, for {@link sendTextLike}, and says whether the operation goes on.
 * An app may rewrite, cover or leave the field once somebody typed (a phone mask, suggestions, a result page): the whole text arrived, so the run goes on and says what it read, or that it could not.
 * @param error - What the check threw.
 * @param isTyped - Whether the text was typed key by key.
 * @param isSecret - Whether the text is the learner's secret, which the field has to read as it was typed: what an app makes of it could be shown, and Codebook hides the typed value alone.
 * @param hooks - The run's moments of the input.
 * @returns `false` for the learner's secret, for a text that may have gone to another field, and for a failure of the check nobody expects: each ends the operation.
 * @example goesOnAfterCheck(new Error('CDP disconnected'), false, false, hooks) // => false, with the value reported as not read
 */
function goesOnAfterCheck(
  error: unknown,
  isTyped: boolean,
  isSecret: boolean,
  hooks: OperationSendHooks,
): boolean {
  const check = isSecret ? { passed: false } : typedFieldCheckOf(error, isTyped)
  hooks.valueChecked(check?.passed)
  return !isSecret && check !== undefined
}

/**
 * Builds the send of a `text` operation into a text-like control: the last look at the control, the browser's text insertion, or the typing key by key when the operation declares `typing`, and the value check.
 * @param port - What the run lets the engine use.
 * @param context - The page channel, the control's description, the operation and its path builder.
 * @param text - The text to type: the declared text, or the learner's secret.
 * @param hooks - The run's moments of the input.
 * @throws {@link OperationRefusal} when the control changed since it was classified, did not take the focus, or does not read the learner's secret afterwards; once the control was given the focus every refusal reports `sideEffects: 'unknown'`, because the app's focus handlers ran.
 * @example await sendTextLike(port, context, 'a@b.c', hooks)
 */
async function sendTextLike(
  port: OperationPort,
  context: {
    cdp: Cdp
    objectId: string
    description: ControlDescription
    index: number
    operation: ControlOperation
    configPath: (field: string) => string
    learnerSecret: string | undefined
  },
  text: string,
  hooks: OperationSendHooks,
): Promise<void> {
  const { cdp, description, index, operation } = context
  const label = `Operation ${index} (${operation.title})`
  const classified = classifySecretControl(fingerprintOf(description))
  const typing = operation.kind === 'text' ? operation.typing : undefined
  let insertStarted = false
  let acknowledged = false
  let mayHaveFocused = false
  let hookError: unknown
  try {
    await writeTextInput(
      cdp,
      { selector: operation.selector, text },
      port.origins(),
      () => port.assertCurrent(),
      label,
      {
        started: () => {},
        focusing: (mayHaveRun) => {
          mayHaveFocused = mayHaveRun
        },
        // A learning stop in the control's handler holds the insert until it is continued, so it waits as long as the run allows a pause, as the number and select paths do.
        insertTimeoutMs: REPOSITORY_RUN_TIMEOUT_MS,
        ...(typing && {
          write: (fieldObjectId: string): Promise<void> =>
            typeKeyByKey(
              { ...port, cdp },
              {
                objectId: fieldObjectId,
                classifiedAs: classified,
                text,
                everyMs: typing.everyMs,
              },
              (progress) => hooks.typing?.(progress),
            ),
        }),
        // The classification is read again on the exact control, right before the first character is sent.
        beforeInsert: async (insertObjectId) => {
          const again = await describeControl(
            cdp,
            insertObjectId,
            operation.selector,
            port,
          )
          port.assertCurrent()
          // The text goes to whatever holds the focus, so the control must still hold it.
          if (again.isFocused !== true)
            throw new OperationRefusal(
              'INPUT_NOT_ACCEPTED',
              `${label} was not sent: the control lost the focus after it was resolved, so Codebook sent nothing.`,
              { operationIndex: index, path: context.configPath('selector') },
            )
          const nowSecret = classifySecretControl(fingerprintOf(again))
          if (
            nowSecret !== classified ||
            fingerprintOf(again).type !== fingerprintOf(description).type
          )
            throw new OperationRefusal(
              nowSecret ? 'SECRET_INPUT_VISIBLE' : 'INPUT_NOT_ACCEPTED',
              `${label} was not sent: the control changed after it was resolved, so Codebook sent nothing to it.`,
              { operationIndex: index, path: context.configPath('selector') },
            )
        },
        inserting: (inFlight) => {
          if (inFlight) {
            // The run's own refusal at this moment (a registration that changed) is not the page's: it reaches the run as it is.
            try {
              hooks.beforeInput()
            } catch (hookFailure) {
              hookError = hookFailure
              throw hookFailure
            }
            insertStarted = true
          } else {
            acknowledged = true
            hooks.acknowledged()
          }
        },
      },
    )
  } catch (error) {
    port.assertCurrent()
    if (error === hookError) throw error
    const isSecret =
      operation.kind === 'text' && operation.secret === ASK_LEARNER_SECRET
    if (
      acknowledged &&
      goesOnAfterCheck(error, typing !== undefined, isSecret, hooks)
    )
      return
    throw textFailureOf(error, context, {
      acknowledged,
      insertStarted,
      mayHaveFocused,
    })
  }
  hooks.valueChecked(true)
}

/**
 * Presses and releases the left mouse button once at a click target's centre.
 * @param port - What the run lets the engine use.
 * @param readPoint - Reads the unique visible enabled target's centre in viewport coordinates; called again right before the press because the gates and the arming that precede it yield to the page.
 * @param hooks - The run's moments of the input.
 * @throws {@link OperationRefusal} `INPUT_NOT_ACCEPTED` when the target is no longer a unique visible enabled target (nothing was sent); `RUN_FAILED_UNEXPECTEDLY` when the transport fails after the press; the click is never retried.
 * @example await sendClick(port, () => port.readClickPoint('#pay'), hooks)
 */
async function sendClick(
  port: OperationPort,
  readPoint: () => Promise<{ x: number; y: number }>,
  hooks: OperationSendHooks,
): Promise<void> {
  const cdp = await port.pageCdp()
  const point = await readPoint()
  hooks.beforeInput()
  for (const type of ['mousePressed', 'mouseReleased'] as const) {
    await cdp.request(
      'Input.dispatchMouseEvent',
      { type, button: 'left', clickCount: 1, x: point.x, y: point.y },
      REPOSITORY_RUN_TIMEOUT_MS,
    )
    port.assertCurrent()
  }
  hooks.acknowledged()
}

/**
 * Opens an address in the page, as a learner does who types it or loads the page again.
 *
 * The operation counts as acknowledged only when the document that answered stands, after every redirect: a condition read afterwards is read in the new page.
 * Called through {@link prepareOperation}.
 * @param port - What the run lets the engine use.
 * @param index - The operation (1-based).
 * @param operation - Its declaration.
 * @param hooks - The run's hooks.
 * @throws {@link OperationRefusal} `OPERATION_ADDRESS_NOT_OPENED` when Chrome shows no new document: the server ended, the address is a download, or its answer has no page.
 * @example await sendOpen(port, 1, { kind: 'open', title: 'Open the orders', path: '/orders' }, hooks)
 */
async function sendOpen(
  port: OperationPort,
  index: number,
  operation: Extract<RepositoryOperation, { kind: 'open' }>,
  hooks: OperationSendHooks,
): Promise<void> {
  const cdp = await port.pageCdp()
  // The origin the learner is at: the server's own, or the one of their reverse proxy.
  const standing = await cdp.request('Runtime.evaluate', {
    expression: 'location.origin',
    returnByValue: true,
  })
  port.assertCurrent()
  const origin = port
    .origins()
    .find((candidate) => candidate === standing.result.value)
  if (origin === undefined || !port.openAddress)
    throw new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `Operation ${index} (${operation.title}) was not sent: the browser does not show the application.`,
      { operationIndex: index, path: `operations[${index - 1}]` },
    )
  hooks.beforeInput()
  const failure = await port.openAddress(`${origin}${operation.path}`)
  port.assertCurrent()
  if (failure !== undefined)
    throw new OperationRefusal(
      'OPERATION_ADDRESS_NOT_OPENED',
      `Operation ${index} (${operation.title}) opened ${operation.path}, and the browser showed no new page (${failure}). The address may be a download, answer without a page, or the server ended; Codebook does not open it again.`,
      { operationIndex: index, sent: 'sent' },
    )
  hooks.acknowledged()
}

const pressFocusSchema = descriptionSchema
  .pick({
    ready: true,
    reason: true,
    tagName: true,
    type: true,
    name: true,
    id: true,
    autocomplete: true,
    isFocused: true,
  })
  .extend({
    hostTagName: z.string().optional(),
    isTextEntry: z.boolean().optional(),
    isInFrame: z.boolean().optional(),
    isSameRecipient: z.boolean().optional(),
  })
/** What the owned page reports of the element a press would reach: attributes only. */
type PressFocusReading = z.infer<typeof pressFocusSchema>

/** The operation a press send and its refusals are about. */
type PressContext = {
  index: number
  /** {@link OperationPort.pageSize} */
  pageSize: PageSize | undefined
  operation: Extract<RepositoryOperation, { kind: 'press' }>
  event: PressKeyEvent
}

/**
 * Reads the element a press would reach from the owned page, optionally applying the focus to the declared target first.
 * Called by {@link preparePressOperation} (`focus: false`), by {@link sendPress} (`focus: true`) and by {@link lookRightBeforeKey} (`focus: true` without a selector, which only compares).
 * @param port - What the run lets the engine use.
 * @param selector - The declared target, or `undefined` for the page's focused element.
 * @param focus - Whether the page focuses the target before it reads.
 * @returns The page's attribute-only reading.
 * @throws When the page read fails or the run is no longer alive.
 * @example const reading = await readPressFocus(port, '#menu', false)
 */
async function readPressFocus(
  port: OperationPort,
  selector: string | undefined,
  focus: boolean,
): Promise<PressFocusReading> {
  const cdp = await port.pageCdp()
  const result = await cdp.request('Runtime.evaluate', {
    expression: `(${describePressFocus.toString()})(${JSON.stringify({ selector, origins: port.origins(), focus })})`,
    returnByValue: true,
  })
  port.assertCurrent()
  return pressFocusSchema.parse(result.result.value)
}

/**
 * Names an element from a page reading by tag, type, id and name only.
 * @param reading - The page's reading.
 * @returns The identity {@link describePressRefusal} words and the focus recheck compares.
 * @example identityOfPressReading({ ready: true, tagName: 'button', id: 'go' }) // => { tagName: 'button', type: '', id: 'go', name: '' }
 */
function identityOfPressReading(
  reading: PressFocusReading,
): Required<PressElementIdentity> {
  return {
    hostTagName: reading.hostTagName ?? '',
    tagName: reading.tagName ?? '',
    type: reading.type ?? '',
    id: reading.id ?? '',
    name: reading.name ?? '',
  }
}

/**
 * Decides, in the fixed order of the refusals, why a press must not be sent to what a reading describes.
 * Order: unusable target (any unready reading but a focus failure), frame, secret control, non-focusable target (selector declared), text entry (no selector). A declared selector on a text-entry control is allowed; on a secret control never.
 * @param reading - The page's reading.
 * @param hasSelector - Whether the operation declares a `selector`.
 * @returns `'target'` for an unusable target, a closed reason, or `undefined` when the press may be sent.
 * @example refusalReasonOfPressReading({ ready: true, tagName: 'input', type: 'password' }, false) // => 'press-secret-control'
 */
function refusalReasonOfPressReading(
  reading: PressFocusReading,
  hasSelector: boolean,
): 'target' | PressRefusalReason | undefined {
  // Any unready reading is an unusable target, never a send.
  if (!reading.ready && reading.reason !== 'target-not-focusable')
    return 'target'
  if (reading.isInFrame) return 'press-focus-in-frame'
  if (classifySecretControl(fingerprintOf(reading)))
    return 'press-secret-control'
  if (hasSelector && reading.reason === 'target-not-focusable')
    return 'press-target-not-focusable'
  if (!hasSelector && reading.isTextEntry) return 'press-focus-in-text-entry'
  // No listed reason: an unready reading still never goes on to a send.
  return reading.ready ? undefined : 'target'
}

/**
 * Builds the refusal of a press whose page or named target is unusable (no press `reason`).
 * Called by {@link pressRefusalOf}. With a selector the sentence names it and the path is `operations[k].selector`; without one the page itself is the problem (it left the application's origin), at `operations[k]`.
 * @param context - The press operation and its 1-based index.
 * @param reading - The page's reading, whose `reason` says what is wrong.
 * @returns The `INPUT_NOT_ACCEPTED` refusal.
 * @example throw pressTargetRefusalOf(context, { ready: false, reason: 'wrong-origin' })
 */
function pressTargetRefusalOf(
  context: PressContext,
  reading: PressFocusReading,
): OperationRefusal {
  const { index, operation } = context
  const path = `operations[${index - 1}]`
  const reason = reading.reason ?? 'unavailable'
  const what =
    operation.selector === undefined
      ? `the page left the application's origin (${reason})`
      : `${operation.selector} is not a unique visible enabled target on the page (${reason})`
  return new OperationRefusal(
    'INPUT_NOT_ACCEPTED',
    `Operation ${index} (${operation.title}) was not sent: ${what}.${reason === 'target-not-visible' ? hiddenControlHint(context.pageSize) : ''}`,
    {
      operationIndex: index,
      path: operation.selector === undefined ? path : `${path}.selector`,
    },
  )
}

/**
 * Builds the refusal of a press (nothing was sent) for a reason of {@link refusalReasonOfPressReading}.
 * @param context - The press operation and its 1-based index.
 * @param refusal - `'target'` or a closed reason.
 * @param reading - The page's reading the reason is about.
 * @param focusBefore - For `press-focus-changed`, the identity read at preparation.
 * @returns The `INPUT_NOT_ACCEPTED` refusal; element values never appear in its message.
 * @example throw pressRefusalOf(context, 'press-secret-control', reading)
 */
function pressRefusalOf(
  context: PressContext,
  refusal: 'target' | PressRefusalReason,
  reading: PressFocusReading,
  focusBefore?: PressElementIdentity,
): OperationRefusal {
  const { index, operation } = context
  if (refusal === 'target') return pressTargetRefusalOf(context, reading)
  const identity = identityOfPressReading(reading)
  const { message, path } = describePressRefusal(refusal, {
    index,
    title: operation.title,
    selector: operation.selector,
    element: identity,
    classification: classifySecretControl(fingerprintOf(reading)),
    focusBefore,
    focusAfter: identity,
  })
  return new OperationRefusal('INPUT_NOT_ACCEPTED', message, {
    operationIndex: index,
    path,
    reason: refusal,
  })
}

/**
 * Prepares a `press` operation: parses the key and classifies the element the key would reach, refusing before anything is sent.
 * Called by {@link prepareOperation}. With a declared selector it classifies the named target; without one, the page's focused element. The send reads the page again with the focus applied.
 * @param port - What the run lets the engine use.
 * @param input - The operation and its 1-based index.
 * @returns The prepared operation; a press never holds a secret and has nothing to release.
 * @throws {@link OperationRefusal} `INPUT_NOT_ACCEPTED` (with a `reason` for a recipient refusal); nothing was sent.
 * @example const prepared = await preparePressOperation(port, { index: 2, operation: { kind: 'press', title: 'Open palette', key: 'Control+k' } })
 */
async function preparePressOperation(
  port: OperationPort,
  input: { index: number; operation: PressContext['operation'] },
): Promise<PreparedOperation> {
  const { index, operation } = input
  const parsed = parsePressKey(operation.key)
  if (!parsed.ok)
    throw new OperationRefusal(
      'INPUT_NOT_ACCEPTED',
      `Operation ${index} (${operation.title}) was not sent: ${parsed.message}`,
      { operationIndex: index, path: `operations[${index - 1}].key` },
    )
  const context: PressContext = {
    index,
    operation,
    event: parsed.event,
    pageSize: port.pageSize,
  }
  const reading = await readPressFocus(port, operation.selector, false)
  const refusal = refusalReasonOfPressReading(
    reading,
    operation.selector !== undefined,
  )
  if (refusal !== undefined) throw pressRefusalOf(context, refusal, reading)
  return {
    isSecret: false,
    send: (hooks): Promise<void> =>
      sendPress(port, context, identityOfPressReading(reading), hooks),
    discard: async (): Promise<void> => {},
  }
}

/**
 * Waits until the page runs, then issues the release in the same synchronous turn as the last pause read.
 * Called by {@link sendPress} between `keyDown` and `keyUp`: a key sent while the page is paused is acknowledged and lost, and a stop inside the key handler holds the page until it is continued.
 * @param port - What the run lets the engine use.
 * @param sendKeyUp - Issues the one `keyUp` request.
 * @throws When the page stays paused for {@link REPOSITORY_RUN_TIMEOUT_MS} (no release is sent), when the run ends, or when the release fails.
 * @example await releaseWhenPageRuns(port, () => cdp.request('Input.dispatchKeyEvent', keyUp))
 */
async function releaseWhenPageRuns(
  port: OperationPort,
  sendKeyUp: () => Promise<unknown>,
): Promise<void> {
  const startedAt = performance.now()
  // Poll the run's own pause state; a cancelled run ends the wait through `sleep`. The bound is elapsed time, not the sum of nominal poll intervals.
  while (port.isPagePaused()) {
    if (performance.now() - startedAt >= REPOSITORY_RUN_TIMEOUT_MS)
      throw new Error('The page stayed paused before the key was released.')
    await port.sleep(OPERATION_SETTLE_POLL_MS)
  }
  // The page that had the key down is gone: another site gets nothing.
  if (port.mayShowOtherSite?.()) return
  // No await between the last pause read and the request.
  await sendKeyUp()
}

/**
 * Gives a pause that ends by itself the time to: one that the debugger makes for its own work, and a hit of a stop from before the input, which the run lets go on.
 * Called by {@link sendPress} before it focuses, by {@link lookRightBeforeKey}, and by {@link readUnlessPageStays} for a pause that begins meanwhile: the code of the page runs on after such a pause, so what was read before it is read again.
 * @param port - What the run lets the engine use.
 * @param context - The press, for its refusal.
 * @param untilMs - When the wait ends, on the clock of `performance.now()`; {@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS} from now without it, the longest such a pause lasts.
 * @throws {@link OperationRefusal} `RUN_FAILED_UNEXPECTEDLY` when the page still stands then; the run's own error when it ended meanwhile.
 * @example await untilPassingPauseEnds(port, context) // returns at once on a page that runs
 */
async function untilPassingPauseEnds(
  port: OperationPort,
  context: PressContext,
  untilMs = performance.now() + REPOSITORY_ADAPTER_PAUSE_LIMIT_MS,
): Promise<void> {
  while (port.isPagePaused() && performance.now() < untilMs)
    await port.sleep(OPERATION_SETTLE_POLL_MS)
  port.assertCurrent()
  if (port.isPagePaused()) throw pausedPressRefusalOf(context)
}

/**
 * Reads the page for a press, and gives the read up when a pause that begins meanwhile lasts too long.
 * Why it exists: a read is more than one request, and a page that pauses after the first, or before it took one up, answers only once it goes on. The read itself would wait for the timeout of its request, and the press would end with that instead of its refusal.
 * Called by {@link sendPress} and {@link lookRightBeforeKey}, once {@link untilPassingPauseEnds} found the page running.
 * @param port - What the run lets the engine use.
 * @param context - The press, for its refusal.
 * @param read - The read; its answer is left behind when the page stands too long.
 * @returns What the page answered.
 * @throws {@link OperationRefusal} `RUN_FAILED_UNEXPECTEDLY` once the page stood paused for {@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS} without an answer; what the read throws; the run's own error when it ended meanwhile.
 * @example await readUnlessPageStays(port, context, () => readPressFocus(port, undefined, true))
 */
async function readUnlessPageStays<Reading>(
  port: OperationPort,
  context: PressContext,
  read: () => Promise<Reading>,
): Promise<Reading> {
  let isRead = false
  const reading = read().finally(() => {
    isRead = true
  })
  /** Ends without a word once the page answered. A page that runs and is only slow to answer has the time of its request. */
  const refuseOncePageStays = async (): Promise<void> => {
    while (!isRead) {
      await setTimeout(OPERATION_SETTLE_POLL_MS, undefined, { ref: false })
      if (!isRead) await untilPassingPauseEnds(port, context)
    }
  }
  await Promise.race([reading, refuseOncePageStays()])
  return reading
}

/**
 * Builds the refusal of a press that met a paused page before its key.
 * Called by {@link untilPassingPauseEnds} and {@link lookRightBeforeKey}.
 * @param context - The press operation and its 1-based index.
 * @returns The `RUN_FAILED_UNEXPECTEDLY` refusal with `sent: 'not-sent'`.
 * @example throw pausedPressRefusalOf(context)
 */
function pausedPressRefusalOf(context: PressContext): OperationRefusal {
  const { index, operation } = context
  return new OperationRefusal(
    'RUN_FAILED_UNEXPECTEDLY',
    `Operation ${index} (${operation.title}) was not sent: the page was paused at the press.`,
    { operationIndex: index, sent: 'not-sent' },
  )
}

/**
 * Says that a refusal or failure after the send-time focus step leaves effects unknown: the app's focus handlers ran, though no key was sent.
 * Called by {@link sendPress} for a declared selector whose target took the focus step, and by {@link sendTextLike} for a field that was given the focus.
 * @param error - What the rest of the send threw.
 * @returns The same refusal with `sideEffects: 'unknown'` (every other field kept), or any other error as it is.
 * @example throw withUnknownSideEffects(refusal) // refusal.sideEffects === 'unknown', refusal.sent === 'not-sent'
 */
function withUnknownSideEffects(error: unknown): unknown {
  if (!(error instanceof OperationRefusal) || error.sent === 'sent')
    return error
  return new OperationRefusal(error.code, error.message, {
    operationIndex: error.operationIndex,
    path: error.path,
    sent: error.sent,
    sideEffects: 'unknown',
    reason: error.reason,
  })
}

/**
 * Sends a press: guard against a paused page, focus and classify the recipient, `keyDown`, wait for the page to run, `keyUp`, acknowledge.
 * Called by the prepared press operation's `send`. `keyUp` is issued at most once; after a failure past `beforeInput` it is tried once as a best-effort release only when none was issued and the page runs. A failed release is never repeated.
 * @param port - What the run lets the engine use.
 * @param context - The press operation, its index and the key event.
 * @param preparedFocus - The identity of the recipient at preparation, compared when no selector is declared.
 * @param hooks - The run's moments of the input.
 * @throws {@link OperationRefusal} `INPUT_NOT_ACCEPTED` before anything is sent (recipient refusals, `press-focus-changed`), `RUN_FAILED_UNEXPECTEDLY` with `sent: 'not-sent'` for a paused page; once a declared selector took the focus step every such refusal reports `sideEffects: 'unknown'`; the original error after a failure past `beforeInput`.
 * @example await sendPress(port, context, { tagName: 'body', type: '', id: '', name: '' }, hooks)
 */
async function sendPress(
  port: OperationPort,
  context: PressContext,
  preparedFocus: Required<PressElementIdentity>,
  hooks: OperationSendHooks,
): Promise<void> {
  const { selector } = context.operation
  // A paused page cannot answer anything, not even where it stands: refuse before a request waits for its timeout.
  await untilPassingPauseEnds(port, context)
  const { cdp, reading } = await readUnlessPageStays(
    port,
    context,
    async () => ({
      cdp: await port.pageCdp(),
      reading: await readPressFocus(port, selector, true),
    }),
  ).catch((error: unknown) => {
    // A page that paused after it was asked sets the focus of a declared target once it goes on.
    throw selector === undefined ? error : withUnknownSideEffects(error)
  })
  // The focus step ran in the page when a declared target was resolved (focusable or refusing the focus).
  const hasFocusStepRun =
    selector !== undefined &&
    (reading.ready || reading.reason === 'target-not-focusable')
  try {
    await sendFocusedPress(
      { port, cdp, context, preparedFocus, reading },
      hooks,
    )
  } catch (error) {
    throw hasFocusStepRun ? withUnknownSideEffects(error) : error
  }
}

/**
 * Refuses a press for what the page reports of the element its key would go to.
 * Called by {@link sendFocusedPress} for the reading of the focus step, and by {@link lookRightBeforeKey} for each later one.
 * @param context - The press and its index.
 * @param reading - The page's reading.
 * @param expected - The element that was checked before, which has to be the very same one; absent for the reading that sets the focus.
 * @throws {@link OperationRefusal} `INPUT_NOT_ACCEPTED`; nothing was sent.
 * @example assertPressRecipient(context, reading, checked) // throws press-focus-changed once another button has the focus
 */
function assertPressRecipient(
  context: PressContext,
  reading: PressFocusReading,
  expected?: Required<PressElementIdentity>,
): void {
  const refusal = refusalReasonOfPressReading(
    reading,
    context.operation.selector !== undefined,
  )
  if (refusal !== undefined) throw pressRefusalOf(context, refusal, reading)
  if (!expected) return
  // The host is left out: the read of a declared target names the target there, the read of the focused element what has the focus.
  const attributesOf = (element: PressElementIdentity): string =>
    JSON.stringify([element.tagName, element.type, element.id, element.name])
  // Two elements can look the same, so the page itself says whether this is the one it remembers.
  if (
    reading.isSameRecipient === false ||
    attributesOf(identityOfPressReading(reading)) !== attributesOf(expected)
  )
    throw pressRefusalOf(context, 'press-focus-changed', reading, expected)
}

/**
 * Looks at the page for the last time before the key: it runs, the press's own `after` does not hold yet, and the key goes to the element that was checked.
 * Why it exists: each of these reads yields to the page, and code that runs on after a pause can move the focus or show the result. So all of them are read after the last pause, and again when one came meanwhile.
 * Called by {@link sendFocusedPress}, which sends the key in the turn in which this returns.
 * @param port - What the run lets the engine use.
 * @param context - The press and its index.
 * @param recipient - The element that was checked.
 * @param beforeKey - The run's check of `after` ({@link OperationSendHooks.beforeKey}).
 * @throws {@link OperationRefusal} when one of them is not so, or the page kept pausing for {@link REPOSITORY_ADAPTER_PAUSE_LIMIT_MS}; nothing was sent.
 * @example await lookRightBeforeKey(port, context, recipient, hooks.beforeKey)
 */
async function lookRightBeforeKey(
  port: OperationPort,
  context: PressContext,
  recipient: Required<PressElementIdentity>,
  beforeKey: OperationSendHooks['beforeKey'],
): Promise<void> {
  const untilMs = performance.now() + REPOSITORY_ADAPTER_PAUSE_LIMIT_MS
  for (;;) {
    await untilPassingPauseEnds(port, context, untilMs)
    const pausesBefore = port.pagePauseCount()
    const reading = await readUnlessPageStays(port, context, async () => {
      await beforeKey?.()
      // Without a selector the page compares its focused element with the one it remembers, and moves no focus.
      return readPressFocus(port, undefined, true)
    })
    assertPressRecipient(context, reading, recipient)
    if (!port.isPagePaused() && port.pagePauseCount() === pausesBefore) return
    // A page that pauses again and again is never seen as it is when the key comes.
    if (performance.now() >= untilMs) throw pausedPressRefusalOf(context)
  }
}

/**
 * Sends the key of a press after its send-time focus read: refusals, the last look at the page, `keyDown`, `keyUp`, acknowledgement.
 * Called by {@link sendPress}.
 * @param send - The port, the page channel, the press, the identity at preparation and the send-time reading.
 * @param hooks - The run's moments of the input.
 * @throws {@link OperationRefusal} as {@link sendPress} documents; the hook's refusal when `after` already holds.
 * @example await sendFocusedPress({ port, cdp, context, preparedFocus, reading }, hooks)
 */
async function sendFocusedPress(
  send: {
    port: OperationPort
    cdp: Cdp
    context: PressContext
    preparedFocus: Required<PressElementIdentity>
    reading: PressFocusReading
  },
  hooks: OperationSendHooks,
): Promise<void> {
  const { port, cdp, context, preparedFocus, reading } = send
  const { operation, event } = context
  // Without a selector the key goes to whatever holds the focus, so it must still be the element the preparation classified.
  const isFocusSet = operation.selector !== undefined
  assertPressRecipient(context, reading, isFocusSet ? undefined : preparedFocus)
  const { text: _text, unmodifiedText: _unmodifiedText, ...keyUpFields } = event
  let isKeyUpIssued = false
  const sendEvent = (
    type: 'keyDown' | 'keyUp',
    timeoutMs: number,
  ): Promise<unknown> => {
    if (type === 'keyUp') isKeyUpIssued = true
    return cdp.request(
      'Input.dispatchKeyEvent',
      { ...(type === 'keyDown' ? event : keyUpFields), type },
      timeoutMs,
    )
  }
  await lookRightBeforeKey(
    port,
    context,
    identityOfPressReading(reading),
    hooks.beforeKey,
  )
  // The last pause read, the run's moment and the request share one synchronous turn.
  hooks.beforeInput()
  try {
    await sendEvent('keyDown', REPOSITORY_RUN_TIMEOUT_MS)
    port.assertCurrent()
    await releaseWhenPageRuns(port, () =>
      sendEvent('keyUp', REPOSITORY_RUN_TIMEOUT_MS),
    )
    port.assertCurrent()
  } catch (error) {
    // A cancelled run does not release: its browser is being closed.
    port.assertCurrent()
    if (!isKeyUpIssued && !port.isPagePaused())
      await releaseWhenPageRuns(port, () =>
        sendEvent('keyUp', PRESS_RELEASE_TIMEOUT_MS),
      ).catch(() => {})
    throw error
  }
  hooks.acknowledged()
}
