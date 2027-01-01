import { setTimeout as delay } from 'node:timers/promises'

import { z } from 'zod'

import type {
  ExtensionToolbarButton,
  ExtensionToolbarState,
  FlatCdpConnection,
  ResolvedExtensionClick,
  ResolvedExtensionGesture,
  ResolvedExtensionOperation,
} from './chromeExtensionContracts'
import type { ExtensionPauseState } from './chromeExtensionDebugger'
import { waitUntilUnpaused } from './chromeExtensionObservation'
import {
  EXTENSION_BRING_FORWARD_BOUND_MS,
  EXTENSION_BROWSER_POLL_MS,
  EXTENSION_CLICK_RETURN_BOUND_MS,
  EXTENSION_OBSERVE_SETTLE_MS,
  EXTENSION_STEP_REQUEST_TIMEOUT_MS,
  REPOSITORY_RUN_TIMEOUT_MS,
} from './constants'
import type { CdpSessionId } from './domainTypes'
import { StudyError } from './errors'
import { isExtensionGesture, prepareExtensionGesture } from './extensionGesture'
import { unreached, type ExtensionGestureSurface } from './extensionGesturePage'
import {
  isExtensionOperation,
  isSecretInputRefusal,
  operationFailureOf,
  prepareExtensionOperation,
  REFUSED_OPERATION_CODES,
} from './extensionOperation'
import {
  tellOpenedPages,
  toolbarRefusal,
  toolbarRefusalReason,
  unreadStateNote,
  type ExtensionToolbarAction,
} from './extensionToolbarAction'
import type { PageSize } from './runtimeSupport/utils/pageMetricsOf'
import { WaitTimeoutError } from './runtimeSupport/utils/waitTimeoutError'
import { describeTypedField } from './utils/describeTypedField'
import { frameDocumentOf } from './utils/frameDocumentOf'
import {
  controlReadinessSchema,
  isSecretControl,
  isUndrawnSecretControl,
} from './utils/isSecretControl'
import { locateClickCentre } from './utils/locateClickCentre'
import { withPointerAtMiddle } from './utils/pointerAtMiddleOf'
import { inspectInput, selectInput } from './utils/prepareRepositoryInputs'
import {
  buildInspectExtensionInputDeclaration,
  buildSelectExtensionElementExpression,
} from './utils/queryExtensionSurface'
import { redactSecretText } from './utils/redactSecretText'
import {
  hidePrivateRoots,
  sanitizeCause,
  type CauseRoots,
} from './utils/sanitizeCause'
import { fieldCheckOf } from './utils/typedFieldCheckOf'
import { sentValueNoteOf, valueCheckOf } from './utils/typedTextWords'
import { withoutFragment } from './utils/withoutFragment'
import { withPausableDeadline } from './utils/withPausableDeadline'

/** What one input or the click may have changed in the extension: nothing, a confirmed effect, or a request was sent whose answer is unknown. */
export type ExtensionSideEffect = 'none' | 'confirmed' | 'unknown'

/** How a click call returned. */
export type ExtensionClickOutcome = 'paused' | 'settled' | 'running'

/** What a click has done so far; read live from the receipt. */
type ExtensionClickProgress = {
  inputsApplied: number
  clickDispatched: boolean
  inputEffects: ExtensionSideEffect[]
  clickEffect: ExtensionSideEffect
  /** One sentence for each text or choice that its control did not simply keep ({@link sentValueNoteOf}), and for each part of a gesture that the page did not get ({@link describeGestureFindings}). */
  valueNotes: string[]
}

/** The answer of one click call. */
export type ExtensionClickReceipt = {
  clickIndex: number
  outcome: ExtensionClickOutcome
  /** The state of the steps right now; it keeps changing after a `paused` or `running` outcome. */
  progress(): ExtensionClickProgress
  /** Settles when every step ended; rejects with the {@link StudyError} of a failure after the call returned. */
  completed: Promise<void>
}

/** Performs one declared click of the run. */
export interface ChromeExtensionActionExecutor {
  /**
   * Runs the click's inputs and click as steps and returns once a declared stop pauses, the work settles or the return bound passes.
   * @throws A {@link StudyError}: `SELECTOR_NOT_FOUND` before any effect, `INPUT_PARTIAL`, `CLICK_OUTCOME_UNKNOWN` or `DIALOG_UNDECLARED` after.
   */
  run(click: ResolvedExtensionClick): Promise<ExtensionClickReceipt>
  /** The refusal of a dialog that opened without a declared answer after its click call had ended, if any; the run checks it and fails with it. */
  lateDialogRefusal(): StudyError | undefined
  /** Stops answering dialogs; the run calls it once at its end. */
  dispose(): void
}

/** The pieces an executor is given; no global is read. */
export type ExtensionExecutorInput = {
  cdp: FlatCdpConnection
  /** The flat session of the surface target; every step and dialog event is bound to it. */
  surfaceSessionId: CdpSessionId
  extensionId: string
  /** Allowed origin of the surface (`chrome-extension://<id>` by default, or `http://127.0.0.1:<port>` / `http://localhost:<port>` on a `content-script` surface). */
  surfaceOrigin?: string
  /** Expected surface URL (used to verify committed document identity on `reload`). */
  surfaceUrl?: string
  /** The size of the run's page, for the words about a hidden element; absent for a popup, which takes no other. */
  pageSize?: PageSize
  /** When true (`content-script` surface), element selection and input inspection traverse open shadow roots. */
  allowShadowDom?: boolean
  /** Called right before `Page.reload` is sent on the wire so pauses racing ahead of `Page.frameNavigated` carry the post-reload generation. */
  onDocumentReloadStarted?: () => void
  /** Called once a main-frame navigation commits a new loader at the expected host URL so the run advances its replay document generation. */
  onDocumentReloadCommitted?: (loaderId?: string) => void
  /** Called when a `reload` action finishes (committed or aborted) so any speculative reload generation clears. */
  onDocumentReloadEnded?: () => void
  pauseState: ExtensionPauseState
  /** Called before and after each step; throws when the run's worker restarted or ended. */
  assertActionCurrent(): void
  /** Refuses with `SOURCE_CHANGED` while the pinned sources differ from disk or an open editor document; called before each input step and before the press, so a change between two steps stops the click before the next one is sent. Absent → no per-step check. */
  assertSourcesUnchanged?: () => void | Promise<void>
  record: (type: string, detail?: unknown) => unknown
  /** The private roots a journaled dialog message and a failure cause must not show. */
  roots: CauseRoots
  /** Hides the values that nobody may read (typed by the learner, or of the server's `.env` files) in a dialog's text. */
  maskKnown?: (text: string) => string
  /** Unpaused time one request may take; defaults to {@link EXTENSION_STEP_REQUEST_TIMEOUT_MS}. */
  stepTimeoutMs?: number
  /** How long a dispatched click waits before it answers `running`; defaults to {@link EXTENSION_CLICK_RETURN_BOUND_MS}. */
  returnBoundMs?: number
  /** How long no stop settles the work; defaults to {@link EXTENSION_OBSERVE_SETTLE_MS}. */
  settleMs?: number
  /** Told, after an input's control is resolved and before its text is sent, whether the text is secret; `clickIndex` and `inputIndex` are one-based like the click numbers. */
  onInputClassified?: (
    clickIndex: number,
    inputIndex: number,
    secret: boolean,
  ) => void
  /** Finds the extension's button over the surface, for a `toolbar` action; `undefined` when the surface's tab is not found. */
  toolbarButton?: () => Promise<ExtensionToolbarButton | undefined>
  /** Told once for each text or choice that its control did not simply keep, and for each part of a gesture that the page did not get, with the sentence that says so. */
  onValueNote?: (note: string) => void
  /** Told of a dialog that the extension opens by itself before any click; it stays unanswered and blocks the page, so the run ends with the refusal. */
  onDialogBeforeAnyClick?: (refusal: StudyError) => void
  /** Told once per action, right before the first request that can reach the extension's code; an action refused before it (no such element) tells nothing. */
  onFirstEffect?: (clickIndex: number) => void
  /** Told once per action, as soon as its own steps have ended and before the call waits for a stop that may still come: the surface can close in that time. A step that failed comes along. */
  onStepsEnded?: (clickIndex: number, failure?: unknown) => void
}

/** What the failure of an unanswered action calls it. */
const ACTION_NAMES: Partial<Record<ResolvedExtensionClick['kind'], string>> = {
  reload: 'reload',
  contextmenu: 'right click',
  drag: 'drag',
  toolbar: 'press of the toolbar button',
}

const readySchema = controlReadinessSchema
const centreSchema = z.discriminatedUnion('ready', [
  z.object({ ready: z.literal(true), x: z.number(), y: z.number() }),
  z.object({ ready: z.literal(false), reason: z.string() }),
])
const objectIdSchema = z.object({
  result: z.object({
    subtype: z.string().optional(),
    objectId: z.string().optional(),
  }),
  exceptionDetails: z.unknown().optional(),
})
/** What a page behind another tab of its window answers. */
const hiddenPageSchema = z.object({
  result: z.object({ value: z.literal('hidden') }),
})
const dialogSchema = z.object({
  type: z.string(),
  message: z.string().optional(),
})

/**
 * Decides how a click call returns: `paused` as soon as a declared stop pauses, `running` when the dispatch is unanswered at the return bound, `settled` when no stop paused for the settle time after the answer.
 * Used by one {@link ClickExecution}; it resolves or rejects the call's promise exactly once.
 */
class ClickOutcomeWaiter {
  private decided = false
  private returnTimer?: ReturnType<typeof setTimeout>
  private settleTimer?: ReturnType<typeof setTimeout>
  private stopListening: () => void = () => {}

  constructor(
    private readonly pauseState: ExtensionPauseState,
    private readonly returnBoundMs: number,
    private readonly settleMs: number,
    private readonly settle: (outcome: ExtensionClickOutcome) => void,
    private readonly reject: (error: unknown) => void,
  ) {}

  start(): void {
    this.stopListening = this.pauseState.onChange(() => {
      if (this.pauseState.hasDeclaredPause()) this.decide('paused')
    })
  }

  /** The mouse press went out: the return bound starts. */
  clickSent(): void {
    // A stop that paused or a failure that ended the call already decided it: no timer is armed after that.
    if (this.decided) return
    this.returnTimer = setTimeout(
      () => this.decide('running'),
      this.returnBoundMs,
    )
  }

  /** The click's last request was answered: a stop must come within the settle time or the work is settled. */
  clickAnswered(): void {
    clearTimeout(this.returnTimer)
    if (this.decided) return
    if (this.pauseState.hasDeclaredPause()) return this.decide('paused')
    this.settleTimer = setTimeout(() => this.decide('settled'), this.settleMs)
  }

  /** A step failed before the call returned: the call rejects with it. */
  fail(error: unknown): void {
    if (this.decided) return
    this.finish()
    this.reject(error)
  }

  private decide(outcome: ExtensionClickOutcome): void {
    if (this.decided) return
    this.finish()
    this.settle(outcome)
  }

  private finish(): void {
    this.decided = true
    clearTimeout(this.returnTimer)
    clearTimeout(this.settleTimer)
    this.stopListening()
  }
}

/**
 * One click's inputs and press as steps (`focusing`, `inserting`, `verifying`, `clicking`) over the flat CDP connection, with side effects tracked per step.
 * Created by the executor for each declared click; reuses the in-page functions of {@link prepareRepositoryInputs} and sends selectors and texts only as JSON literals or call arguments.
 */
class ClickExecution {
  readonly progressState: ExtensionClickProgress
  private readonly origins: string[]
  private dialogFailure!: (error: unknown) => void
  private readonly dialogFailed: Promise<never>
  private effectfulInFlight = 0
  private hasToldEffect = false
  /** Whether the page was brought to the front for this action, which the extension can hear. */
  private isBroughtForward = false
  /** The refusal of an undeclared dialog, kept for the run when no step was waiting to fail with it. */
  refusedDialog?: StudyError

  constructor(
    private readonly input: ExtensionExecutorInput,
    private readonly click: ResolvedExtensionClick,
    private readonly documentTracker: HostDocumentTracker,
    /** Aborts once the run takes no further input. */
    private readonly over: AbortSignal,
    /** Keeps what ends the listening of {@link tellOpenedPages} until the next action. */
    private readonly keepListening: (stop: () => void) => void,
  ) {
    this.origins = [
      input.surfaceOrigin ?? `chrome-extension://${input.extensionId}`,
    ]
    this.progressState = {
      inputsApplied: 0,
      clickDispatched: false,
      inputEffects: click.inputs.map(() => 'none'),
      clickEffect: 'none',
      valueNotes: [],
    }
    this.dialogFailed = new Promise<never>((_resolve, reject) => {
      this.dialogFailure = reject
    })
    // A rejection nobody raced against is consumed here, never unhandled.
    this.dialogFailed.catch(() => {})
  }

  /** The click's declared dialog answer, if any. */
  get declaredDialog(): ResolvedExtensionClick['dialog'] {
    return this.click.dialog
  }

  get clickIndex(): number {
    return this.click.index
  }

  /** Whether an effectful request (focus, insert, mouse press or release) of this click is sent and not yet answered. */
  isEffectfulRequestInFlight(): boolean {
    return this.effectfulInFlight > 0
  }

  /** Whether any step of this click has reached the page: it was brought to the front, or a focus, a typed text or a mouse press was sent. */
  hasReachedPage(): boolean {
    return (
      this.isBroughtForward ||
      this.hadEffect() ||
      this.progressState.clickEffect !== 'none'
    )
  }

  /** Fails the step that is waiting (or the next one) with a dialog refusal or a failed answer, and keeps a refusal for the run. */
  failDialog(error: unknown): void {
    if (error instanceof StudyError) this.refusedDialog ??= error
    this.dialogFailure(error)
  }

  /**
   * Sends one request of a step: the deadline stops while a stop is paused, a dialog without an answer fails the step, and the run's worker is checked before and after.
   * @throws The request's failure, the timeout of unpaused time, or the dialog refusal.
   */
  private async send(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.input.assertActionCurrent()
    const answer = await Promise.race([
      withPausableDeadline(
        this.input.cdp.request(
          method,
          params,
          this.input.surfaceSessionId,
          REPOSITORY_RUN_TIMEOUT_MS,
        ),
        this.input.pauseState,
        this.input.stepTimeoutMs ?? EXTENSION_STEP_REQUEST_TIMEOUT_MS,
        method,
      ),
      this.dialogFailed,
    ])
    this.input.assertActionCurrent()
    return answer
  }

  /** Counts an effectful request as under way, and tells the run of the action's first one. Its end lowers {@link effectfulInFlight}. */
  private beginEffect(): void {
    this.effectfulInFlight += 1
    this.tellFirstEffect()
  }

  /** Tells the run once that the action begins: from here on a stop and a request belong to it. */
  private tellFirstEffect(): void {
    if (this.hasToldEffect) return
    this.hasToldEffect = true
    this.input.onFirstEffect?.(this.click.index)
  }

  /** Sends one effectful request (focus, insert, mouse press or release); a dialog opening while it is unanswered belongs to this click. */
  private async sendEffectful(
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.beginEffect()
    try {
      return await this.send(method, params)
    } finally {
      this.effectfulInFlight -= 1
    }
  }

  /** The failure of a selector or centre lookup; `step` names the input (1-based) or the click step that looked. */
  private selectorFailure(
    selector: string,
    step: number | 'click',
    reason?: string,
  ): StudyError {
    // Once an input had an effect the extension may have reacted: the failure is partial, not a refusal that consumes nothing.
    if (this.hadEffect()) return this.partialAt(step)
    // A hidden element is there, and only a page can have another size.
    const message =
      reason === 'element-has-no-size' && this.input.pageSize
        ? `The click was not sent: ${unreached(selector, reason, this.input.pageSize)}`
        : `No element matches ${selector} in the extension surface.`
    // The reason is detail for the cause; the sentence stays the fixed contract text.
    return new StudyError(
      'SELECTOR_NOT_FOUND',
      message,
      reason ? `${message} (${reason})` : message,
    )
  }

  /**
   * Runs the source check before a step; a change after earlier inputs were typed says which step the click stopped before, since the click's answer is not delivered on this failure.
   * @param step - The input (1-based) or the click press about to start.
   * @throws {@link StudyError} `SOURCE_CHANGED`, naming the stopped step once an input had an effect.
   */
  private async assertSourcesCurrent(step: number | 'click'): Promise<void> {
    try {
      await this.input.assertSourcesUnchanged?.()
    } catch (error) {
      if (
        !(error instanceof StudyError) ||
        error.code !== 'SOURCE_CHANGED' ||
        !this.hadEffect()
      )
        throw error
      const stoppedBefore = step === 'click' ? 'its press' : `input ${step}`
      throw new StudyError(
        'SOURCE_CHANGED',
        `${error.message} Click ${this.click.index} stopped before ${stoppedBefore} after ${this.progressState.inputsApplied} input(s) were typed; the extension may have reacted.`,
        error.causeDetail,
        error.recoveryOverride,
      )
    }
  }

  /** Whether any input of this click was typed or reached the page (a focus that ran counts), so a later failure is partial. */
  private hadEffect(): boolean {
    return (
      this.progressState.inputsApplied > 0 ||
      this.progressState.inputEffects.some((effect) => effect !== 'none')
    )
  }

  private partialAt(step: number | 'click'): StudyError {
    return step === 'click' ? this.clickStepPartial() : this.inputPartial(step)
  }

  private clickStepPartial(): StudyError {
    return new StudyError(
      'INPUT_PARTIAL',
      `The press of click ${this.click.index} could not start after its inputs were typed; the extension may have reacted.`,
    )
  }

  /**
   * Turns an error no step classified into the contract's failure: partial once an input had an effect, a refusal with no effect before.
   * @param error - What a step threw.
   * @param step - The input (1-based) or the click step that was running.
   * @returns The {@link StudyError} itself when it already is one.
   */
  private classify(error: unknown, step: number | 'click'): StudyError {
    if (error instanceof StudyError) return this.endedOnceForward(error)
    if (this.progressState.clickEffect !== 'none') {
      return new StudyError(
        'CLICK_OUTCOME_UNKNOWN',
        `The ${ACTION_NAMES[this.click.kind] ?? 'click'}'s outcome is unknown; the extension may have reacted.`,
      )
    }
    if (this.hadEffect()) return this.partialAt(step)
    const isReload = this.click.kind === 'reload'
    return this.endedOnceForward(
      new StudyError(
        'RUNTIME_FAILED',
        isReload
          ? `Reload ${this.click.index} could not start; the host page was not reloaded.`
          : `Click ${this.click.index} could not start; nothing was typed or pressed.`,
        sanitizeCause(error, this.input.roots),
        isReload
          ? 'The host page was not reloaded. Start a new run and retry once with a new key; if it fails again, tell the learner. Side effects: none.'
          : 'Nothing was typed or pressed. Retry once with a new key; if it fails again, stop the run and tell the learner. Side effects: none.',
      ),
    )
  }

  /** Turns a refusal, or a start that failed with nothing sent, which would leave the run ready, into the end of the run once the page was brought to the front for the action: that has begun it. */
  private endedOnceForward(failure: StudyError): StudyError {
    const refusals: readonly string[] = [
      'SELECTOR_NOT_FOUND',
      'RUNTIME_FAILED',
      ...REFUSED_OPERATION_CODES,
    ]
    if (!this.isBroughtForward || !refusals.includes(failure.code))
      return failure
    return new StudyError(
      'INPUT_PARTIAL',
      failure.message,
      failure.causeDetail,
      "The action itself was not sent, but the run's page was brought to the front for it, which the extension can hear. The run has ended. Correct the action and start one new run. Recovery: new run, at most one. Side effects: partial. See codebook://help/chrome-extension#limits.",
      undefined,
      failure.details,
    )
  }

  private inputPartial(inputNumber: number): StudyError {
    return new StudyError(
      'INPUT_PARTIAL',
      `Input ${inputNumber} of click ${this.click.index} failed after earlier inputs were typed; the extension may have reacted.`,
    )
  }

  /** Selects the one element for a selector, in the page's own world or in the one named; `undefined` when it matches nothing or not exactly one. */
  private async select(
    selector: string,
    contextId?: number,
  ): Promise<string | undefined> {
    const expression = this.input.allowShadowDom
      ? buildSelectExtensionElementExpression(selector, this.origins)
      : `(${selectInput.toString()})(${JSON.stringify(selector)},${JSON.stringify(this.origins)})`
    const answer = objectIdSchema.parse(
      await this.send('Runtime.evaluate', {
        expression,
        returnByValue: false,
        ...(contextId === undefined ? {} : { contextId }),
      }),
    )
    return answer.exceptionDetails || answer.result.subtype !== 'node'
      ? undefined
      : answer.result.objectId
  }

  private async releaseObject(objectId: string): Promise<void> {
    await this.input.cdp
      .request(
        'Runtime.releaseObject',
        { objectId },
        this.input.surfaceSessionId,
      )
      .catch(() => {})
  }

  /** Focuses, inserts and verifies one input; a lost answer after a sent request is a partial input. */
  private async typeInput(
    index: number,
    input: ResolvedExtensionClick['inputs'][number],
  ): Promise<void> {
    await this.assertSourcesCurrent(index + 1)
    const objectId = await this.select(input.selector)
    if (!objectId) throw this.selectorFailure(input.selector, index + 1)
    try {
      const isSecret =
        (await this.focusInput(index, objectId, input)) ||
        (await this.turnedSecret(index, objectId, input))
      await this.insertInput(index, input.text)
      await this.verifyInput(index, objectId, input, isSecret)
    } finally {
      await this.releaseObject(objectId)
    }
    this.progressState.inputsApplied += 1
  }

  private async callInspect(
    objectId: string,
    input: ResolvedExtensionClick['inputs'][number],
    phase: 'focus' | 'before-text' | 'verify',
  ) {
    // Only the focus call is effectful; the other two only read.
    const sendStep = phase === 'focus' ? this.sendEffectful : this.send
    const inspectDeclaration = (): string =>
      this.input.allowShadowDom
        ? buildInspectExtensionInputDeclaration()
        : withPointerAtMiddle(inspectInput)
    const functionDeclaration =
      phase === 'before-text'
        ? describeTypedField.toString()
        : inspectDeclaration()
    return readySchema.safeParse(
      (
        (await sendStep.call(this, 'Runtime.callFunctionOn', {
          objectId,
          functionDeclaration,
          arguments: [{ value: { ...input, origins: this.origins, phase } }],
          returnByValue: true,
        })) as { result?: { value?: unknown } }
      ).result?.value,
    )
  }

  /** Gives a click's input the focus. @returns Whether its control reads as a secret. */
  private async focusInput(
    index: number,
    objectId: string,
    input: ResolvedExtensionClick['inputs'][number],
  ): Promise<boolean> {
    // The focus request is the first effectful one: from its sending on the effect is unknown.
    this.progressState.inputEffects[index] = 'unknown'
    let focused
    try {
      focused = await this.callInspect(objectId, input, 'focus')
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw this.inputPartial(index + 1)
    }
    if (!focused.success || !focused.data.ready) {
      // Only a focus that ran and did not land is an effect; every other reason was decided before focus() ran.
      this.progressState.inputEffects[index] =
        focused.data?.reason === 'input-focus-changed' ? 'confirmed' : 'none'
      throw this.selectorFailure(
        input.selector,
        index + 1,
        focused.data?.reason,
      )
    }
    // The focus ran, but no text goes to a secret field the page does not draw itself.
    if (isUndrawnSecretControl(focused.data.control)) {
      this.progressState.inputEffects[index] = 'confirmed'
      throw this.selectorFailure(
        input.selector,
        index + 1,
        'input-not-editable',
      )
    }
    // A control the page did not describe counts as secret: its text is masked wherever it is kept.
    const isSecret = focused.data.control
      ? isSecretControl(focused.data.control)
      : true
    this.input.onInputClassified?.(this.click.index, index + 1, isSecret)
    return isSecret
  }

  /**
   * Reads right before the text what kind of field the focus left behind: a page can make a password field of it as it gets the focus.
   * Called by {@link typeInput} for a field that showed its text as it took the focus. A handler of the typing can stand at a stop before the check after the text, so the run has to know it by then.
   * @param index - The input's place in its action.
   * @param objectId - The field.
   * @param input - The declared input.
   * @returns Whether the field takes a secret now.
   */
  private async turnedSecret(
    index: number,
    objectId: string,
    input: ResolvedExtensionClick['inputs'][number],
  ): Promise<boolean> {
    let field
    try {
      field = await this.callInspect(objectId, input, 'before-text')
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw this.inputPartial(index + 1)
    }
    const control = field.data?.control
    // One that the page does not describe any more is told by the check after the text.
    if (!control || !isSecretControl(control)) return false
    if (isUndrawnSecretControl(control))
      throw this.selectorFailure(
        input.selector,
        index + 1,
        'input-not-editable',
      )
    this.input.onInputClassified?.(this.click.index, index + 1, true)
    return true
  }

  private async insertInput(index: number, text: string): Promise<void> {
    try {
      await this.sendEffectful('Input.insertText', { text })
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw this.inputPartial(index + 1)
    }
    this.progressState.inputEffects[index] = 'confirmed'
  }

  /** Reads a click's input again after its text was typed: a text that the app changed, or a control that it covered or took away, is told and the click goes on. */
  private async verifyInput(
    index: number,
    objectId: string,
    input: ResolvedExtensionClick['inputs'][number],
    isSecret: boolean,
  ): Promise<void> {
    let verified
    try {
      verified = await this.callInspect(objectId, input, 'verify')
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw this.inputPartial(index + 1)
    }
    const isSecretNow = Boolean(
      verified.data?.control && isSecretControl(verified.data.control),
    )
    if (isSecretNow && !isSecret)
      this.input.onInputClassified?.(this.click.index, index + 1, true)
    if (verified.success && verified.data.ready) return
    const check = fieldCheckOf(verified.data?.reason, false)
    // The text was typed: a failed verification can never be a refusal that consumed nothing. What an app makes of a secret could be shown, and Codebook hides the typed text alone.
    if (isSecret || isSecretNow || check === undefined)
      throw this.inputPartial(index + 1)
    this.noteValue(
      `Input ${index + 1} of operation ${this.click.index} (${this.click.title})`,
      check.passed,
    )
  }

  /** Keeps the sentence for a text or a choice that its control did not simply keep. @param passed - As {@link valueCheckOf} takes it. @param isAllowed - Whether the control's own limits allow the value that it holds. */
  private noteValue(
    what: string,
    passed: boolean | undefined,
    isAllowed = true,
  ): void {
    const note = sentValueNoteOf(what, valueCheckOf(passed), isAllowed)
    if (note !== undefined) this.addNote(note)
  }

  /** Keeps a sentence about this action for its answer and for the run. */
  private addNote(note: string): void {
    this.progressState.valueNotes.push(note)
    this.input.onValueNote?.(note)
  }

  /** Whether another tab stands in front of the run's page. */
  private async isPageBehind(): Promise<boolean> {
    return hiddenPageSchema.safeParse(
      await this.send('Runtime.evaluate', {
        expression: 'document.visibilityState',
        returnByValue: true,
      }),
    ).success
  }

  /** Brings the run's page to the front of its window. The extension can hear that, so a stop, a request or a dialog that follows belongs to the action. @returns As {@link untilInFront}. */
  private async bringSurfaceForward(): Promise<boolean> {
    this.isBroughtForward = true
    this.beginEffect()
    try {
      await this.send('Page.bringToFront', {})
      return await this.untilInFront(async () => !(await this.isPageBehind()))
    } finally {
      this.effectfulInFlight -= 1
    }
  }

  /**
   * Has the run's page in front before the action's first input, as a person who acts on it has.
   *
   * Why it exists: a button of the extension often opens another page in front. The run's page draws nothing behind it and hears each move of the pointer seconds late, so an action there shows something else than it does by hand.
   */
  private async comeForward(): Promise<void> {
    // The press of the toolbar button looks at the button first and brings the page forward by itself.
    if (this.click.kind === 'toolbar' || !(await this.isPageBehind())) return
    await this.assertSourcesCurrent('click')
    if (await this.bringSurfaceForward()) return
    this.addNote(
      `Operation ${this.click.index} (${this.click.title}): another page stood in front of the page of this run, which did not come forward. A page behind another one draws nothing, so it may have answered late or not at all.`,
    )
  }

  /** Performs the action itself, each kind in its own way. */
  private act(waiter: ClickOutcomeWaiter): Promise<void> {
    const { click } = this
    if (click.kind === 'reload') return this.reloadPage(waiter)
    if (click.kind === 'toolbar') return this.pressToolbarButton(click, waiter)
    if (isExtensionGesture(click)) return this.performGesture(click, waiter)
    if (isExtensionOperation(click)) return this.performOperation(click, waiter)
    return this.press(click, waiter)
  }

  /** Finds the click's centre and presses the mouse there; a double click sends two press-release pairs with click counts 1 and 2. */
  private async press(
    { kind, selector }: ExtensionPointerClick,
    waiter: ClickOutcomeWaiter,
  ): Promise<void> {
    await this.assertSourcesCurrent('click')
    const objectId = await this.select(selector)
    if (!objectId) throw this.selectorFailure(selector, 'click')
    let centre
    try {
      centre = centreSchema.parse(
        (
          (await this.send('Runtime.callFunctionOn', {
            objectId,
            functionDeclaration: locateClickCentre.toString(),
            returnByValue: true,
          })) as { result?: { value?: unknown } }
        ).result?.value,
      )
    } finally {
      await this.releaseObject(objectId)
    }
    if (!centre.ready)
      throw this.selectorFailure(selector, 'click', centre.reason)
    const pairs = kind === 'dblclick' ? 2 : 1
    waiter.clickSent()
    for (let clickCount = 1; clickCount <= pairs; clickCount += 1)
      await this.pressOnce(centre.x, centre.y, clickCount)
    this.progressState.clickEffect = 'confirmed'
    this.progressState.clickDispatched = true
    waiter.clickAnswered()
  }

  /** Performs a `text`, `choose` or `press` action through the page run's engine; its text is told plain by the last look at the field, right before the first character. */
  private async performOperation(
    operation: ResolvedExtensionOperation,
    waiter: ClickOutcomeWaiter,
  ): Promise<void> {
    await this.assertSourcesCurrent('click')
    const classify = (secret: boolean): void => {
      if (operation.kind === 'text')
        this.input.onInputClassified?.(operation.index, 1, secret)
    }
    // A dialog that opens while the engine reads, focuses or sends belongs to this action.
    this.effectfulInFlight += 1
    try {
      const prepared = await prepareExtensionOperation(operation, {
        send: (method, params) => this.send(method, params),
        origin: this.origins[0]!,
        allowShadowDom: this.input.allowShadowDom === true,
        pauseState: this.input.pauseState,
        pageSize: this.input.pageSize,
        assertCurrent: () => this.input.assertActionCurrent(),
        sleep: (delayMs) => Promise.race([delay(delayMs), this.dialogFailed]),
      })
      // The engine focuses the control before it types or presses, which the extension's code can answer already.
      this.tellFirstEffect()
      await prepared.send({
        beforeInput: () => {
          // The engine types nothing into a control that reads as secret, and has just looked at it again.
          classify(false)
          this.progressState.clickEffect = 'unknown'
          waiter.clickSent()
        },
        acknowledged: () => {
          this.progressState.clickEffect = 'confirmed'
          this.progressState.clickDispatched = true
        },
        valueChecked: (passed, isAllowed) =>
          this.noteValue(
            `Operation ${operation.index} (${operation.title})`,
            passed,
            isAllowed,
          ),
      })
    } catch (error) {
      const failure = operationFailureOf(error, operation.title)
      if (isSecretInputRefusal(error)) classify(true)
      throw failure
    } finally {
      this.effectfulInFlight -= 1
    }
    waiter.clickAnswered()
  }

  /**
   * Runs the inputs of one action as one effect: a stop, a request or a dialog that comes between two of them belongs to the action.
   * @param work - Sends the inputs; what it throws is classified as every step's failure is.
   */
  private async asOneEffect(
    waiter: ClickOutcomeWaiter,
    work: () => Promise<void>,
  ): Promise<void> {
    this.progressState.clickEffect = 'unknown'
    waiter.clickSent()
    this.beginEffect()
    try {
      await work()
    } finally {
      this.effectfulInFlight -= 1
    }
    this.progressState.clickEffect = 'confirmed'
    this.progressState.clickDispatched = true
    waiter.clickAnswered()
  }

  /** Waits until no part of the run is paused, so the next input of an action meets what the last stop left. @throws Once the run goes on no more, or a dialog stays without an answer. */
  private async untilRunning(): Promise<void> {
    await Promise.race([
      waitUntilUnpaused(this.input.pauseState, this.over),
      this.dialogFailed,
    ])
    this.input.assertActionCurrent()
  }

  /** What a gesture reaches the page through: this action's step rules, its dialog and its run's end. */
  private gestureSurface(): ExtensionGestureSurface {
    const { cdp, pageSize, pauseState, surfaceSessionId } = this.input
    return {
      ...(pageSize && { pageSize }),
      send: (method, params) => this.send(method, params),
      select: (selector, contextId) => this.select(selector, contextId),
      notFound: (selector) => this.selectorFailure(selector, 'click'),
      untilRunning: (): Promise<void> => this.untilRunning(),
      pauseState,
      sleep: (delayMs): Promise<void> =>
        Promise.race([delay(delayMs), this.dialogFailed]),
      onDragIntercepted: (listener) =>
        cdp.on('Input.dragIntercepted', ({ data }, sessionId) => {
          if (sessionId === surfaceSessionId) listener(data)
        }),
      shownText: (text) => shownExtensionText(text, this.input),
    }
  }

  /** Performs a right click or a drag: everything that can be refused is looked at first, and what the page did not get is told afterwards. */
  private async performGesture(
    gesture: ResolvedExtensionGesture,
    waiter: ClickOutcomeWaiter,
  ): Promise<void> {
    await this.assertSourcesCurrent('click')
    const prepared = await prepareExtensionGesture(
      gesture,
      this.gestureSurface(),
    )
    await this.asOneEffect(waiter, async () => {
      try {
        const note = await prepared.send()
        if (note !== undefined) this.addNote(note)
      } catch (error) {
        // A popup that closed, a Stop or the page itself ended it half way: nobody may take it for done.
        if (!prepared.isAllSent())
          this.addNote(
            `Operation ${gesture.index} (${gesture.title}) did not end: the page got only the first part of it.`,
          )
        throw error
      }
    })
  }

  /** Waits for a step that goes over the browser and not over the surface, under the same rules as {@link ClickExecution.send}. */
  private async browserStep<Answer>(step: Promise<Answer>): Promise<Answer> {
    const answer = await Promise.race([step, this.dialogFailed])
    this.input.assertActionCurrent()
    return answer
  }

  /**
   * Asks the page or the extension something once nothing of the run is paused, and again when a stop came in between.
   *
   * Why it exists: a page that is brought forward hears of it, and a stop in what it does then stands for as long as the learner reads. It leaves the question without an answer, or with one from before the code behind the stop ran.
   * @param ask - Asks once; it throws or gives nothing when no answer came.
   * @returns The answer; nothing when none came although nothing was paused.
   */
  private async askBetweenStops<Answer>(
    ask: () => Promise<Answer>,
  ): Promise<Answer> {
    const { pauseState } = this.input
    for (;;) {
      await this.untilRunning()
      let hasStopped = false
      const stopListening = pauseState.onChange(() => {
        hasStopped ||= pauseState.isPaused()
      })
      try {
        const answer = await this.browserStep(ask())
        if (!hasStopped) return answer
      } catch (error) {
        if (error instanceof StudyError || !hasStopped) throw error
      } finally {
        stopListening()
      }
    }
  }

  /**
   * Waits until the run's page stands before the others.
   * Called once it was brought forward, by {@link bringSurfaceForward} and for a press of the button over it.
   * @param isInFront - Looks once.
   * @returns Whether it stands there within {@link EXTENSION_BRING_FORWARD_BOUND_MS}, all looks together; the time at stops is no part of it.
   */
  private async untilInFront(
    isInFront: () => Promise<boolean>,
  ): Promise<boolean> {
    let isOver = false
    // Asked again behind a stop, also after the time was over: then it asks nothing more.
    const look = async (): Promise<boolean> => !isOver && isInFront()
    const looks = async (): Promise<boolean> => {
      while (!isOver) {
        if (await this.askBetweenStops(look)) return true
        await delay(EXTENSION_BROWSER_POLL_MS)
      }
      return false
    }
    try {
      return await withPausableDeadline(
        Promise.race([looks(), this.dialogFailed]),
        this.input.pauseState,
        EXTENSION_BRING_FORWARD_BOUND_MS,
        'the page of the run in front',
      )
    } catch (error) {
      if (error instanceof WaitTimeoutError) return false
      throw error
    } finally {
      isOver = true
    }
  }

  /** Presses the extension's button in the toolbar once, over the run's own page, when the press reaches the extension. */
  private async pressToolbarButton(
    action: ExtensionToolbarAction,
    waiter: ClickOutcomeWaiter,
  ): Promise<void> {
    await this.assertSourcesCurrent('click')
    const button = await this.browserStep(
      Promise.resolve(this.input.toolbarButton?.()),
    )
    if (button === undefined)
      throw toolbarRefusal(action, 'tab-not-found', false)
    const stateForPress = async (
      hasBegun: boolean,
    ): Promise<ExtensionToolbarState> => {
      const state = await this.askBetweenStops(() => button.readState())
      const reason = toolbarRefusalReason(state)
      if (state === undefined || reason !== undefined)
        throw toolbarRefusal(action, reason ?? 'state-not-read', hasBegun)
      return state
    }
    const stateInFront = (await this.askBetweenStops(() => button.isInFront()))
      ? await stateForPress(false)
      : undefined
    // The extension can hear that its page comes to the front, so this belongs to the action already.
    const stateBroughtForward = async (): Promise<ExtensionToolbarState> => {
      this.isBroughtForward = true
      await this.browserStep(button.bringForward())
      if (!(await this.untilInFront(() => button.isInFront())))
        throw toolbarRefusal(action, 'tab-not-found', true)
      return stateForPress(true)
    }
    await this.asOneEffect(waiter, async () => {
      const lookedAt = stateInFront ?? (await stateBroughtForward())
      // What ran behind a stop since that look can have changed the button.
      const state = this.input.pauseState.isPaused()
        ? await stateForPress(true)
        : lookedAt
      const { cdp, extensionId } = this.input
      this.keepListening(
        tellOpenedPages({
          cdp,
          extensionId,
          action,
          shownText: (text) => shownExtensionText(text, this.input),
          note: (sentence) => this.addNote(sentence),
        }),
      )
      await this.browserStep(button.press())
      const note = unreadStateNote(action, state)
      if (note !== undefined) this.addNote(note)
    })
  }

  /** Reads the main frame's current document identity (`frameId` and `loaderId`) before reload. */
  private async readMainFrameDocument(): Promise<
    { frameId: string; loaderId: string } | undefined
  > {
    const tree = await this.send('Page.getFrameTree', {})
    const frameTree = Reflect.get(tree, 'frameTree')
    const frame =
      typeof frameTree === 'object' && frameTree !== null
        ? Reflect.get(frameTree, 'frame')
        : undefined
    if (typeof frame !== 'object' || frame === null) return undefined
    const id = Reflect.get(frame, 'id')
    const loaderId = Reflect.get(frame, 'loaderId')
    return frameDocumentOf({
      ...(typeof id === 'string' ? { id } : {}),
      ...(typeof loaderId === 'string' ? { loaderId } : {}),
    })
  }

  /**
   * Reloads the loopback host page so entry-time (`document_idle` / `document_end` / `document_start`) content scripts re-execute.
   * Coordinates with {@link HostDocumentTracker} for main-frame loader verification and cancels immediately on `executor.dispose()` or CDP disconnect.
   */
  private async reloadPage(waiter: ClickOutcomeWaiter): Promise<void> {
    await this.assertSourcesCurrent('click')
    const initialDoc = await this.readMainFrameDocument()
    if (initialDoc) this.documentTracker.seed(initialDoc)
    await this.send('Page.setLifecycleEventsEnabled', { enabled: true })
    const reloadWatch = this.startReloadWatch(initialDoc)
    // Hold effectfulInFlight across both Page.reload and reloadSettled so dialogs opened during reload attribute to this action rather than becoming ambiguous.
    this.progressState.clickEffect = 'unknown'
    waiter.clickSent()
    this.beginEffect()
    this.input.onDocumentReloadStarted?.()
    try {
      await this.send('Page.reload', { ignoreCache: true })
      await Promise.race([
        withPausableDeadline(
          reloadWatch.settled,
          this.input.pauseState,
          this.input.stepTimeoutMs ?? EXTENSION_STEP_REQUEST_TIMEOUT_MS,
          'Page.reload',
        ),
        this.dialogFailed,
      ])
      this.input.assertActionCurrent()
    } catch (error) {
      if (error instanceof StudyError) throw error
      throw new StudyError(
        'CLICK_OUTCOME_UNKNOWN',
        "The reload's outcome is unknown; the extension may have reacted.",
      )
    } finally {
      this.effectfulInFlight -= 1
      reloadWatch.dispose()
      this.input.onDocumentReloadEnded?.()
    }
    this.progressState.clickEffect = 'confirmed'
    this.progressState.clickDispatched = true
    waiter.clickAnswered()
  }

  /** Tracks one reload's new main-frame loader commit and `load` lifecycle event, wired into executor disposal and CDP disconnect. */
  private startReloadWatch(initialDoc: ReturnType<typeof frameDocumentOf>): {
    settled: Promise<void>
    dispose: () => void
  } {
    const expectedUrl = this.input.surfaceUrl
      ? withoutFragment(this.input.surfaceUrl)
      : undefined
    let mainFrameId: string | undefined = initialDoc?.frameId
    let newLoaderId: string | undefined
    let loadFired = false
    const pendingLoads = new Set<string>()
    let resolveReload!: () => void
    let rejectReload!: (error: unknown) => void
    const settled = new Promise<void>((resolve, reject) => {
      resolveReload = resolve
      rejectReload = reject
    })
    // Pre-attach rejection handler so an early `SURFACE_LOST` or dispose rejection never triggers unhandledRejection.
    settled.catch(() => {})
    const finishIfLoaded = (loaderId: string): void => {
      if (
        newLoaderId === loaderId &&
        pendingLoads.has(loaderId) &&
        !loadFired
      ) {
        loadFired = true
        resolveReload()
      }
    }
    const stopNavigated = this.input.cdp.on(
      'Page.frameNavigated',
      (params, sessionId) => {
        if (sessionId !== this.input.surfaceSessionId) return
        const nav = parseMainFrameNavigation(params, initialDoc)
        if (!nav) return
        if (
          expectedUrl !== undefined &&
          nav.url !== undefined &&
          withoutFragment(nav.url) !== expectedUrl
        ) {
          rejectReload(
            new StudyError(
              'SURFACE_LOST',
              'The content script host page navigated away during reload.',
            ),
          )
          return
        }
        mainFrameId ??= nav.frameId
        newLoaderId = nav.loaderId
        this.documentTracker.noteCommitted(nav.frameId, nav.loaderId)
        finishIfLoaded(nav.loaderId)
      },
    )
    const stopLifecycle = this.input.cdp.on(
      'Page.lifecycleEvent',
      (params, sessionId) => {
        if (sessionId !== this.input.surfaceSessionId) return
        const event = parseMainFrameLifecycle(params, initialDoc, mainFrameId)
        if (!event || event.name !== 'load') return
        pendingLoads.add(event.loaderId)
        finishIfLoaded(event.loaderId)
      },
    )
    const unregisterCancel = this.documentTracker.registerCancel(() =>
      rejectReload(
        new StudyError(
          'CLICK_OUTCOME_UNKNOWN',
          "The reload's outcome is unknown; the extension may have reacted.",
        ),
      ),
    )
    return {
      settled,
      dispose: (): void => {
        unregisterCancel()
        stopNavigated()
        stopLifecycle()
        // Always settle on exit so withPausableDeadline disposes its timer and pause listener immediately.
        resolveReload()
      },
    }
  }

  private async pressOnce(
    x: number,
    y: number,
    clickCount: number,
  ): Promise<void> {
    for (const type of ['mousePressed', 'mouseReleased']) {
      // From the first press on, the click's outcome is unknown until its release is answered.
      this.progressState.clickEffect = 'unknown'
      try {
        await this.sendEffectful('Input.dispatchMouseEvent', {
          type,
          x,
          y,
          button: 'left',
          clickCount,
        })
      } catch (error) {
        if (error instanceof StudyError) throw error
        throw new StudyError(
          'CLICK_OUTCOME_UNKNOWN',
          "The click's outcome is unknown; the extension may have reacted.",
        )
      }
    }
  }

  /** Runs every step in order: the inputs, then the click. */
  async perform(waiter: ClickOutcomeWaiter): Promise<void> {
    await this.guarded(1, () => this.send('Page.enable', {}))
    await this.guarded('click', () => this.comeForward())
    for (const [index, input] of this.click.inputs.entries())
      await this.guarded(index + 1, () => this.typeInput(index, input))
    await this.guarded('click', () => this.act(waiter))
  }

  /** Runs one step and classifies whatever raw error it lets escape (zod, a lost evaluate answer). */
  private async guarded(
    step: number | 'click',
    action: () => Promise<unknown>,
  ): Promise<void> {
    try {
      await action()
    } catch (error) {
      throw this.classify(error, step)
    }
  }
}

/** Gives a text of the extension without what nobody may read: known values, credential shapes, then private roots. Called for a dialog's text, and for the names of a page in a sentence of its action. */
function shownExtensionText(
  text: string,
  { maskKnown, roots }: Pick<ExtensionExecutorInput, 'maskKnown' | 'roots'>,
): string {
  return hidePrivateRoots(redactSecretText(maskKnown?.(text) ?? text), roots)
}

/** A click or a double click with the left button, the one action that takes inputs. */
type ExtensionPointerClick = Extract<
  ResolvedExtensionClick,
  { kind: 'click' | 'dblclick' }
>

/** The dialog answer a click declares. */
type DialogAnswer = NonNullable<ResolvedExtensionClick['dialog']>

/** Whom a dialog belongs to: one click with its answer, or no single click when the clicks do not agree. */
type DialogOwner =
  | {
      kind: 'click'
      execution: ClickExecution
      answer: DialogAnswer | undefined
    }
  | { kind: 'ambiguous'; executions: ClickExecution[] }

/** Names clicks for a message: `click 1`, `clicks 1 and 2`, `clicks 1, 2 and 3`. */
function nameClicks(executions: ClickExecution[]): string {
  const numbers = executions.map((execution) => String(execution.clickIndex))
  if (numbers.length < 2) return `click ${numbers.join('')}`
  return `clicks ${numbers.slice(0, -1).join(', ')} and ${numbers.at(-1)}`
}

/**
 * Answers or refuses every dialog of the run through one listener.
 * A dialog blocks the page, so one that opens while a click's effectful request is unanswered belongs to that click; one that opens with no request in flight is "late" and is answered only when the clicks that reached the page agree.
 * Created once by {@link createChromeExtensionActionExecutor}; stopped by its `dispose`.
 */
class DialogResponder {
  private readonly executions: ClickExecution[] = []
  /** The refusal of a late dialog the clicks could not agree on, kept for the run. */
  private lateRefusal?: StudyError
  private readonly stopListening: () => void

  constructor(private readonly input: ExtensionExecutorInput) {
    this.stopListening = input.cdp.on(
      'Page.javascriptDialogOpening',
      (params, sessionId) => {
        if (sessionId !== input.surfaceSessionId) return
        this.answerDialog(params).catch((error: unknown) =>
          this.recordAnswerFailure(error),
        )
      },
    )
  }

  add(execution: ClickExecution): void {
    this.executions.push(execution)
  }

  stop(): void {
    this.stopListening()
  }

  /** The first refusal the run must fail with: a click's own or the late disagreement. */
  firstRefusal(): StudyError | undefined {
    return (
      this.executions.find((execution) => execution.refusedDialog)
        ?.refusedDialog ?? this.lateRefusal
    )
  }

  /** Decides whom the dialog belongs to (see the class description). */
  private attribute(): DialogOwner | undefined {
    const inFlight = this.executions.filter((execution) =>
      execution.isEffectfulRequestInFlight(),
    )
    if (inFlight.length === 1) return this.ownedBy(inFlight[0]!)
    // Late: no request in flight (or several, which name no single click).
    const reached = this.executions.filter((execution) =>
      execution.hasReachedPage(),
    )
    const candidates = reached.length > 0 ? reached : this.executions
    const latest = candidates.at(-1)
    if (!latest) return undefined
    const answers = new Set(
      candidates.map((execution) => execution.declaredDialog),
    )
    const agree = answers.size === 1 && !answers.has(undefined)
    if (candidates.length === 1 || agree) return this.ownedBy(latest)
    return { kind: 'ambiguous', executions: candidates }
  }

  private ownedBy(execution: ClickExecution): DialogOwner {
    return { kind: 'click', execution, answer: execution.declaredDialog }
  }

  /**
   * Journals a throw from {@link DialogResponder.answerDialog} so it never becomes an unhandled rejection.
   * Called by the listener's catch; the message is masked and root-hidden like the dialog text.
   */
  private recordAnswerFailure(error: unknown): void {
    try {
      this.input.record('chrome-extension.debugger-error', {
        message: shownExtensionText(
          error instanceof Error ? error.message : String(error),
          this.input,
        ),
      })
    } catch {
      // A journal that throws again has nowhere left to report; the run's own failure paths stay intact.
    }
  }

  private async answerDialog(params: Record<string, unknown>): Promise<void> {
    const parsed = dialogSchema.safeParse(params).data
    const type = parsed?.type ?? 'dialog'
    // The dialog text may show private paths or secrets, as a console line may.
    const message = shownExtensionText(parsed?.message ?? '', this.input)
    const owner = this.attribute()
    // No click has run yet: the extension opened the dialog by itself and its page is blocked, so the run fails with that instead of the first click's lost answer.
    if (!owner) return this.refuseBeforeAnyClick(type, message)
    if (owner.kind === 'ambiguous')
      return this.refuseAmbiguous(owner.executions, type, message)
    const { execution, answer } = owner
    this.journal(execution, type, answer ?? 'none', message)
    if (!answer)
      return execution.failDialog(
        new StudyError(
          'DIALOG_UNDECLARED',
          `Click ${execution.clickIndex} opened a ${type} dialog; declare dialog: accept or dismiss for it.`,
        ),
      )
    await this.input.cdp
      .request(
        'Page.handleJavaScriptDialog',
        { accept: answer === 'accept' },
        this.input.surfaceSessionId,
      )
      .catch((error: unknown) => execution.failDialog(error))
  }

  /** A late dialog the clicks that reached the page do not agree on stays unanswered and fails the run, at once also when the latest of them is still under way: its page answers nothing more. */
  private refuseAmbiguous(
    executions: ClickExecution[],
    type: string,
    message: string,
  ): void {
    const reason = executions.some((execution) => execution.declaredDialog)
      ? 'declare different answers'
      : 'declare no dialog answer'
    this.lateRefusal ??= new StudyError(
      'DIALOG_UNDECLARED',
      `A ${type} dialog opened while no click was in progress and ${nameClicks(executions)} ${reason}; declare the same dialog answer for them.`,
    )
    this.journal(executions.at(-1), type, 'none', message)
    executions.at(-1)?.failDialog(this.lateRefusal)
  }

  /** A dialog the extension opens before any click belongs to no declared click: it stays unanswered and fails the run. */
  private refuseBeforeAnyClick(type: string, message: string): void {
    const sentence = `The extension opened its own ${type} dialog before any click; only a dialog that a declared click opens can be answered.`
    this.lateRefusal ??= new StudyError(
      'DIALOG_UNDECLARED',
      sentence,
      sentence,
      'Nothing was clicked or typed: the extension opened a JavaScript dialog by itself before the first click. Recovery: none in this run; the chat can explain this part from source. See codebook://help/chrome-extension#DIALOG_UNDECLARED.',
    )
    this.journal(undefined, type, 'none', message)
    this.input.onDialogBeforeAnyClick?.(this.lateRefusal)
  }

  private journal(
    execution: ClickExecution | undefined,
    type: string,
    answer: string,
    message: string,
  ): void {
    // A journal that throws must not leave the declared dialog unanswered (the page stays blocked): report it once and carry on.
    try {
      this.input.record('chrome-extension.dialog', {
        // A dialog before any click names no click.
        ...(execution && { clickIndex: execution.clickIndex }),
        type,
        answer,
        message,
      })
    } catch (error) {
      this.recordAnswerFailure(error)
    }
  }
}

/**
 * Creates the pause-aware executor of a chrome-extension run's declared clicks.
 * Called by the run when it reaches `ready`; the debugger supplies the pause state and the worker watch.
 * @param input - The flat CDP connection and surface session, the extension id, the pause state and the journal.
 * @returns An executor whose `run` performs one declared click per call.
 * @example
 * const executor = createChromeExtensionActionExecutor({ cdp, surfaceSessionId, extensionId, pauseState: debug.pauseState, assertActionCurrent: guard.assertCurrent, record })
 * const receipt = await executor.run(run.clicks[0]!) // => { clickIndex: 1, outcome: 'settled', ... }
 */
/**
 * Tracks distinct main-frame loader commits throughout a `content-script` surface session (including pointer clicks that call `location.reload()`) and cancels active reload waits on executor disposal or CDP disconnect.
 */
class HostDocumentTracker {
  private mainFrameId?: string
  private lastLoaderId?: string
  private readonly cancels = new Set<() => void>()
  private readonly stopNavigated?: () => void
  private readonly stopClose: () => void
  private disposed = false

  constructor(private readonly input: ExtensionExecutorInput) {
    this.stopClose = input.cdp.onClose(() => this.cancelActive())
    if (!input.allowShadowDom || !input.onDocumentReloadCommitted) return
    const expectedUrl = input.surfaceUrl
      ? withoutFragment(input.surfaceUrl)
      : undefined
    this.stopNavigated = input.cdp.on(
      'Page.frameNavigated',
      (params, sessionId) => {
        if (sessionId !== input.surfaceSessionId) return
        const nav = parseMainFrameNavigation(params, undefined)
        if (!nav) return
        if (
          expectedUrl !== undefined &&
          nav.url !== undefined &&
          withoutFragment(nav.url) !== expectedUrl
        )
          return
        if (this.mainFrameId !== undefined && nav.frameId !== this.mainFrameId)
          return
        this.noteCommitted(nav.frameId, nav.loaderId)
      },
    )
  }

  seed(doc: { frameId: string; loaderId: string }): void {
    this.mainFrameId ??= doc.frameId
    this.lastLoaderId ??= doc.loaderId
  }

  noteCommitted(frameId: string, loaderId: string): void {
    this.mainFrameId ??= frameId
    if (this.lastLoaderId === loaderId) return
    this.lastLoaderId = loaderId
    this.input.onDocumentReloadCommitted?.(loaderId)
  }

  registerCancel(cancel: () => void): () => void {
    if (this.disposed) {
      cancel()
      return () => undefined
    }
    this.cancels.add(cancel)
    return (): void => {
      this.cancels.delete(cancel)
    }
  }

  private cancelActive(): void {
    for (const cancel of [...this.cancels]) {
      this.cancels.delete(cancel)
      cancel()
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stopNavigated?.()
    this.stopClose()
    this.cancelActive()
  }
}

export function createChromeExtensionActionExecutor(
  input: ExtensionExecutorInput,
): ChromeExtensionActionExecutor {
  const responder = new DialogResponder(input)
  const documentTracker = new HostDocumentTracker(input)
  const over = new AbortController()
  const end = (): void =>
    over.abort(new Error('The run takes no further input.'))
  const stopClose = input.cdp.onClose(end)
  let stopListening = (): void => undefined
  return {
    lateDialogRefusal: () => responder.firstRefusal(),
    dispose(): void {
      stopClose()
      end()
      stopListening()
      documentTracker.dispose()
      responder.stop()
    },
    run(click) {
      // What opens from here on belongs to this action, no longer to the last press of the toolbar button.
      stopListening()
      const execution = new ClickExecution(
        input,
        click,
        documentTracker,
        over.signal,
        (stop) => {
          stopListening = stop
        },
      )
      responder.add(execution)
      return new Promise<ExtensionClickReceipt>((resolve, reject) => {
        let work: Promise<void> = Promise.resolve()
        const waiter = new ClickOutcomeWaiter(
          input.pauseState,
          input.returnBoundMs ?? EXTENSION_CLICK_RETURN_BOUND_MS,
          input.settleMs ?? EXTENSION_OBSERVE_SETTLE_MS,
          (outcome) =>
            resolve({
              clickIndex: click.index,
              outcome,
              progress: () => ({
                ...execution.progressState,
                inputEffects: [...execution.progressState.inputEffects],
                valueNotes: [...execution.progressState.valueNotes],
              }),
              completed: work,
            }),
          reject,
        )
        waiter.start()
        work = execution.perform(waiter).then(
          () => input.onStepsEnded?.(click.index),
          (error: unknown) => {
            waiter.fail(error)
            input.onStepsEnded?.(click.index, error)
            throw error
          },
        )
        // The call's own rejection or the receipt's `completed` carries the failure; this copy only marks it handled.
        work.catch(() => {})
      })
    },
  }
}

/** True when a frame/loader pair belongs to the same main frame as `initialDoc` with a strictly newer `loaderId`. */
function isNewReloadLoader(
  frameId: string,
  loaderId: string,
  initialDoc: ReturnType<typeof frameDocumentOf>,
): boolean {
  if (!initialDoc) return true
  return frameId === initialDoc.frameId && loaderId !== initialDoc.loaderId
}

/** Extracts a new main-frame navigation from `Page.frameNavigated`, ignoring subframes and the pre-reload loader id. */
function parseMainFrameNavigation(
  params: Record<string, unknown>,
  initialDoc: ReturnType<typeof frameDocumentOf>,
): { frameId: string; loaderId: string; url?: string } | undefined {
  const frame = Reflect.get(params, 'frame')
  if (typeof frame !== 'object' || frame === null) return undefined
  if (Reflect.get(frame, 'parentId') !== undefined) return undefined
  const frameId = Reflect.get(frame, 'id')
  const loaderId = Reflect.get(frame, 'loaderId')
  if (typeof frameId !== 'string' || typeof loaderId !== 'string')
    return undefined
  if (!isNewReloadLoader(frameId, loaderId, initialDoc)) return undefined
  const url = Reflect.get(frame, 'url')
  return { frameId, loaderId, ...(typeof url === 'string' ? { url } : {}) }
}

/** Extracts a new main-frame lifecycle event (`load`) from `Page.lifecycleEvent`, ignoring subframes once `mainFrameId` is known. */
function parseMainFrameLifecycle(
  params: Record<string, unknown>,
  initialDoc: ReturnType<typeof frameDocumentOf>,
  mainFrameId: string | undefined,
): { loaderId: string; name: string } | undefined {
  const frameId = Reflect.get(params, 'frameId')
  const loaderId = Reflect.get(params, 'loaderId')
  const name = Reflect.get(params, 'name')
  if (
    typeof frameId !== 'string' ||
    typeof loaderId !== 'string' ||
    typeof name !== 'string'
  )
    return undefined
  if (mainFrameId !== undefined && frameId !== mainFrameId) return undefined
  if (!isNewReloadLoader(frameId, loaderId, initialDoc)) return undefined
  return { loaderId, name }
}
