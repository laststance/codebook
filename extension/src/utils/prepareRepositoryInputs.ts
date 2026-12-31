import type { RepositoryConfiguration } from '../repositoryConfigSchemas'
import type { Cdp } from '../runtimeSupport/cdp'

import {
  controlReadinessSchema,
  isSecretControl,
  isUndrawnSecretControl,
  type ControlIdentity,
} from './isSecretControl'
import {
  type pointerAtMiddleOf,
  withPointerAtMiddle,
} from './pointerAtMiddleOf'
import type { scrollMiddleIntoView } from './scrollMiddleIntoView'
import { FOCUS_CHANGED_REASON, TextControlRefusal } from './textControlRefusal'

/** The page's answer, with the resolved control's identity from the focus phase so its text can be classified before it is sent. */
const resultSchema = controlReadinessSchema

/** What {@link prepareRepositoryInputs} reports while it writes, so a setup deadline can name the input and say whether its text may already be in the page. */
type RepositoryInputProgress = {
  /** The input whose turn it is, before anything of it is sent. */
  started(selector: string): void
  /** `true` once its text was sent to the page, `false` once the page answered; a deadline between the two cannot tell whether it was written. */
  inserting(inFlight: boolean): void
  /** `true` right before the page gives the control the focus, which runs the app's own focus handlers; `false` once the page answered that it refused the control before that. A step whose answer never came may have run. */
  focusing?(mayHaveRun: boolean): void
  /** The last look at the resolved control, after it took the focus and before any text is sent; throwing here sends nothing. Receives the control's remote object id. */
  beforeInsert?(objectId: string): Promise<void> | void
  /** Told, after the control is resolved and before its text is sent, whether the text is secret and whether the page described the control as an input of type password (the browser draws its text as dots); `index` is the input's place in the declaration. Awaited, so a caller can arm a gate (or refuse by throwing) before anything is sent. */
  classified?(
    index: number,
    secret: boolean,
    selector: string,
    passwordControl: boolean,
  ): Promise<void> | void
  /** Writes the text itself in place of the one insertion, for a text that is typed key by key ({@link typeKeyByKey}). Receives the control's remote object id. */
  write?(objectId: string): Promise<void>
  /** How long the page may take to answer the text insertion; a learning stop declared in the control's `input` handler holds the answer until it is continued. Omitted: the channel's default. */
  insertTimeoutMs?: number
}

/** Prepares declared text controls on the owned page before its learning breakpoint is armed; uncertain inserts are never retried. @param progress - Told which input is being written and whether its text is in flight, for the setup-deadline text of a Next Pages run; optional. @example await prepareRepositoryInputs(cdp, inputs, origins, assertCurrent) */
export async function prepareRepositoryInputs(
  cdp: Pick<Cdp, 'request'>,
  inputs: NonNullable<RepositoryConfiguration['initialInputs']>,
  origins: readonly string[],
  assertCurrent: () => void,
  progress?: RepositoryInputProgress,
): Promise<void> {
  for (const [index, input] of inputs.entries())
    await writeTextInput(
      cdp,
      input,
      origins,
      assertCurrent,
      `Input ${index + 1}`,
      progress,
      index,
    )
}

/**
 * Writes one text into the unique text control its selector names: a scroll to the middle of the viewport when the control lies outside it, focus and select all, CDP `Input.insertText`, then a check that the control reads the text and holds the focus. An uncertain insert is never retried.
 * Called by {@link prepareRepositoryInputs} for each prepared input and by {@link prepareOperation} for a `text` operation into a text-like control.
 * @param cdp - The owned page's channel.
 * @param input - The control's selector and the text to write.
 * @param origins - The loopback origins the page may be at.
 * @param assertCurrent - Throws when the run is no longer alive; called between the steps.
 * @param label - How a failure names the input (`Input 2`, `Operation 3`).
 * @param progress - Told which input is being written, whether its text is in flight and whether it is secret, and, through `beforeInsert`, offered the last look at the resolved control before any text is sent.
 * @param index - The input's place in its declaration, passed to `progress.classified`.
 * @throws {@link TextControlRefusal} when the control is not unique, not editable, obscured or still outside the viewport after the scroll, and when the text did not land; what `beforeInsert` throws; a plain error for a page without the control. The failure names `label` and the step (`focus` or `verify`).
 * @example await writeTextInput(cdp, { selector: '#email', text: 'a@b.c' }, origins, assertCurrent, 'Input 1')
 */
export async function writeTextInput(
  cdp: Pick<Cdp, 'request'>,
  input: { selector: string; text: string },
  origins: readonly string[],
  assertCurrent: () => void,
  label: string,
  progress?: RepositoryInputProgress,
  index = 0,
): Promise<void> {
  assertCurrent()
  progress?.started(input.selector)
  const selected = await cdp.request('Runtime.evaluate', {
    expression: `(${selectInput.toString()})(${JSON.stringify(input.selector)},${JSON.stringify(origins)})`,
    returnByValue: false,
  })
  const objectId = selected.result.objectId
  try {
    assertCurrent()
    if (
      selected.exceptionDetails ||
      selected.result.subtype !== 'node' ||
      !objectId
    )
      throw new Error(`${label} has no unique owned target.`)
    const inspect = async (
      phase: 'focus' | 'verify',
    ): Promise<ControlIdentity | undefined> => {
      assertCurrent()
      noteFocusStep(progress, phase)
      const result = await cdp.request('Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: withPointerAtMiddle(inspectInput),
        arguments: [{ value: { ...input, origins, phase } }],
        returnByValue: true,
      })
      assertCurrent()
      const parsed = resultSchema.safeParse(result.result.value)
      noteFocusStep(progress, phase, parsed.data)
      if (result.exceptionDetails || !parsed.success || !parsed.data.ready)
        throw new TextControlRefusal(
          `${label} ${phase} failed: ${parsed.success ? (parsed.data.reason ?? 'unavailable') : 'invalid response'}`,
          result.exceptionDetails ? undefined : parsed.data?.reason,
        )
      return parsed.data.control
    }
    const control = await inspect('focus')
    assertCurrent()
    if (isUndrawnSecretControl(control))
      throw new Error(
        `${label} focus failed: the control has opacity 0, and Codebook sends no secret to a control the page does not draw itself`,
      )
    // A control the page did not describe is treated as secret: the text is masked wherever it is kept.
    await progress?.classified?.(
      index,
      control ? isSecretControl(control) : true,
      input.selector,
      control?.type?.toLowerCase() === 'password',
    )
    await progress?.beforeInsert?.(objectId)
    assertCurrent()
    progress?.inserting(true)
    if (progress?.write) await progress.write(objectId)
    else
      await cdp.request(
        'Input.insertText',
        { text: input.text },
        progress?.insertTimeoutMs,
      )
    progress?.inserting(false)
    assertCurrent()
    await inspect('verify')
  } finally {
    // Release only the acquired remote reference; a closed target cannot safely retry input.
    if (objectId)
      await cdp.request('Runtime.releaseObject', { objectId }).catch(() => {})
  }
}

/**
 * Tells the progress whether the page may have given the control the focus, called by {@link writeTextInput} right before the focus step and again with its answer.
 * @param progress - Who follows the write, if anybody does.
 * @param phase - The step; only `focus` gives the focus.
 * @param answer - What the page answered; `undefined` before it did, and for an answer nobody can read.
 * @example noteFocusStep(progress, 'focus', { ready: false, reason: 'input-obscured' }) // progress.focusing(false): refused before the focus, no focus handler ran
 */
function noteFocusStep(
  progress: RepositoryInputProgress | undefined,
  phase: 'focus' | 'verify',
  answer?: { ready: boolean; reason?: string },
): void {
  if (phase !== 'focus') return
  const isRefusedBefore =
    answer?.ready === false && answer.reason !== FOCUS_CHANGED_REASON
  progress?.focusing?.(!isRefusedBefore)
}

/** Resolves one node without modifying the target page or copying its current input value. @example selectInput('#email', origins) */
export function selectInput(selector: string, origins: readonly string[]) {
  if (!origins.includes(location.origin)) return undefined
  const matches = document.querySelectorAll(selector)
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * Inspects the exact retained node in the owned page; a replaced control never inherits input authority. Serialized by {@link withPointerAtMiddle}, for {@link writeTextInput} and the Chrome extension click executor.
 *
 * The `focus` phase first scrolls a field whose middle lies outside the viewport to its middle, as a click does with its target, then gives it the focus. The `verify` phase, after the text, only reads: it scrolls nothing.
 *
 * @param input - The field's selector, the text, the loopback origins the page may be at and the phase.
 * @param pointerAt - {@link pointerAtMiddleOf}, as the page has it.
 * @param scrollIntoViewport - {@link scrollMiddleIntoView}, as the page has it.
 * @returns `ready`, with the reason when it is `false`; the `focus` phase also describes the control.
 * @example inspectInput.call(element, { selector: '#email', text: 'invalid@example.invalid', origins, phase: 'focus' }, pointerAtMiddleOf, scrollMiddleIntoView) // => { ready: true, control: { type: 'email', … }, … }
 */
export function inspectInput(
  this: Element,
  input: {
    selector: string
    text: string
    origins: readonly string[]
    phase: 'focus' | 'verify'
  },
  pointerAt: typeof pointerAtMiddleOf,
  scrollIntoViewport: typeof scrollMiddleIntoView,
) {
  type TextControl = HTMLInputElement | HTMLTextAreaElement
  const isTextControl = (element: Element): element is TextControl =>
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
  // The retained node, while the selector still names it and nothing else.
  const retainedControl = (): TextControl | undefined => {
    const matches = document.querySelectorAll(input.selector)
    return matches.length === 1 && matches[0] === this && isTextControl(this)
      ? this
      : undefined
  }
  const takesPlainText = (control: TextControl): boolean =>
    !(control instanceof HTMLInputElement) ||
    ['text', 'search', 'email', 'password', 'tel', 'url'].includes(control.type)
  const isDrawn = (control: TextControl): boolean => {
    const rect = control.getBoundingClientRect(),
      style = getComputedStyle(control)
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      style.display !== 'none' &&
      style.visibility === 'visible'
    )
  }
  const isEditable = (control: TextControl): boolean =>
    control.isConnected &&
    !control.disabled &&
    !control.readOnly &&
    isDrawn(control)
  // The field's own opacity says nothing: a pointer at its middle must meet it, or the label that operates it. The app may scroll the field away while it takes the text: nothing covers it there, and the check reads its value where it lies.
  const hitTestRefusals = {
    focus: { other: 'input-obscured', outside: 'input-outside-viewport' },
    verify: { other: 'input-obscured', outside: undefined },
  }
  const hitTestRefusalOf = (control: TextControl): string | undefined => {
    if (input.phase === 'focus') scrollIntoViewport(control, pointerAt)
    const { meets } = pointerAt(control)
    return meets === 'other' || meets === 'outside'
      ? hitTestRefusals[input.phase][meets]
      : undefined
  }
  // The text may have gone to whatever has the focus now. That is asked before what became of the field itself: one that the app disabled or covered meanwhile says it as well.
  const mayHaveGoneElsewhere = (control: TextControl): boolean =>
    input.phase === 'verify' &&
    control.value !== input.text &&
    document.activeElement !== control &&
    document.activeElement !== document.body
  const refusalOf = (control: TextControl): string | undefined => {
    if (!takesPlainText(control)) return 'unsupported-input-type'
    if (mayHaveGoneElsewhere(control)) return 'input-changed-and-left'
    if (!isEditable(control)) return 'input-not-editable'
    return hitTestRefusalOf(control)
  }
  const describe = (control: TextControl) => ({
    // Both control kinds expose these as strings (`textarea` reports its own type).
    type: control.type,
    name: control.name,
    id: control.id,
    autocomplete: control.autocomplete,
    isTransparent: getComputedStyle(control).opacity === '0',
  })
  const answers = {
    focus: (control: TextControl) => {
      control.focus()
      control.select()
      return {
        ready: document.activeElement === control,
        reason: 'input-focus-changed',
        control: describe(control),
      }
    },
    verify: (control: TextControl) => ({
      // The page can make a password field of it as it gets the focus, a moment after the first look.
      control: describe(control),
      ready: control.value === input.text && document.activeElement === control,
      // This function runs in the page, so it spells {@link FOCUS_CHANGED_REASON}, {@link TEXT_CHANGED_REASON} and {@link TEXT_CHANGED_AND_LEFT_REASON} out.
      reason:
        control.value === input.text
          ? 'input-focus-changed'
          : document.activeElement === control
            ? 'input-result-changed'
            : 'input-changed-and-left',
    }),
  }
  if (!input.origins.includes(location.origin))
    return { ready: false, reason: 'wrong-origin' }
  const control = retainedControl()
  if (!control) return { ready: false, reason: 'unique-text-control-required' }
  const refusal = refusalOf(control)
  return refusal
    ? { ready: false, reason: refusal }
    : answers[input.phase](control)
}
