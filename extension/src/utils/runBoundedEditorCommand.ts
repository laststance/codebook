import { sleepUntilAborted } from './sleepUntilAborted'
import { thrownMessage } from './thrownMessage'
import { waitWithin, type BoundedWait } from './waitWithin'

/**
 * How an editor command failed to do its work: it `threw`, or it did not answer in time.
 * Made by {@link runBoundedEditorCommand}; the hand-over to a chat words its refusal from it.
 * @example 'timed-out' // `devin.sendTextToChat` had not answered after 5 seconds
 */
export type EditorCommandFailureState = 'threw' | 'timed-out'

/** One bounded editor command execution outcome returned by {@link runBoundedEditorCommand}. */
export type BoundedCommandOutcome =
  | { state: 'ok'; wasInvoked: true }
  | { state: 'aborted'; wasInvoked: boolean }
  | { state: 'timed-out'; wasInvoked: true }
  | { state: 'threw'; error: unknown; wasInvoked: boolean }

/** One bounded editor command-list lookup outcome returned by {@link listEditorCommandsBounded}. */
type BoundedCommandListOutcome =
  | { state: 'ok'; commands: readonly string[] }
  | { state: 'aborted' }
  | { state: 'timed-out' }
  | { state: 'threw'; error: unknown }

/** Outcome of a panel-based Wiki hand-over (Antigravity's Agent panel or Devin Local). */
export type PanelWikiHandOver =
  | { outcome: 'working' }
  | { outcome: 'cancelled'; wasSendInvoked: boolean }
  | { outcome: 'failed'; reason: string; mayBeReplacedLater?: true }

/** One ordered pre-send workbench command step executed before the final send/prefill boundary command. */
type PanelPreSendStep = {
  command: string
  args: unknown[]
  stepLabel: string
}

/** Shared input for preflight panel command discovery ({@link checkAntigravityWikiCommandsWithin}, {@link checkDevinWikiCommandsWithin}). */
export type PanelCommandsCheckOptions = {
  getCommands: () => PromiseLike<readonly string[]>
  runKind: 'generate' | 'update'
  timeoutMs: number
  signal?: AbortSignal
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
}

/** Shared input for handing a Wiki generate/update prompt to an editor panel ({@link handWikiRequestToAntigravity}, {@link handWikiRequestToDevin}). */
export type PanelHandOverOptions = {
  query: string
  runKind: 'generate' | 'update'
  getCommands: () => PromiseLike<readonly string[]>
  runCommand: (command: string, ...argument: unknown[]) => PromiseLike<unknown>
  signal: AbortSignal
  commandTimeoutMs: number
  validateContext?: () => Promise<void> | void
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
}

/** Shared input for prefilling a browser Wiki repository question in an editor panel ({@link prefillAntigravityWikiQuestion}, {@link prefillDevinWikiQuestion}). */
export type PanelQuestionPrefillInput = {
  query: string
  getCommands: () => PromiseLike<readonly string[]>
  runCommand: (command: string, ...argument: unknown[]) => PromiseLike<unknown>
  verifyStillValid: () => Promise<void>
  prepareSkill?: () => Promise<void>
  signal: AbortSignal
  commandTimeoutMs: number
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
}

/**
 * Runs one editor command synchronously after checking `wait.signal.aborted` under a bounded wait without letting late rejections escape unhandled.
 *
 * Why: invoking `runCommand` synchronously right after checking `signal.aborted` closes the microtask gap where an abort queued before dispatch could still execute a send or prefill command, and derives `wasInvoked` directly from whether `runCommand` actually ran.
 * Trigger: called by {@link runBoundedPanelHandOver} for each editor panel command.
 *
 * @param command - Editor command ID to invoke.
 * @param args - Positional arguments passed to `runCommand`.
 * @param runCommand - Editor command invoker.
 * @param wait - Timeout and abort controls.
 * @returns Whether the command succeeded, aborted, timed out, or threw, and whether `runCommand` was invoked.
 *
 * @example
 * ```ts
 * await runBoundedEditorCommand('devin.sendTextToChat', ['/devin:codebook Update'], runCommand, wait)
 * // => { state: 'ok', wasInvoked: true }
 * ```
 */
async function runBoundedEditorCommand(
  command: string,
  args: unknown[],
  runCommand: (command: string, ...argument: unknown[]) => PromiseLike<unknown>,
  wait: BoundedWait,
): Promise<BoundedCommandOutcome> {
  if (wait.signal.aborted) return { state: 'aborted', wasInvoked: false }
  let pending: PromiseLike<unknown>
  try {
    pending = runCommand(command, ...args)
  } catch (error) {
    return { state: 'threw', error, wasInvoked: true }
  }
  // Attach both handlers immediately so a rejection settling after timeout or abort never becomes an unhandled rejection.
  const settled = Promise.resolve(pending).then(
    () => ({ state: 'ok' as const, wasInvoked: true as const }),
    (error: unknown) => ({
      state: 'threw' as const,
      error,
      wasInvoked: true as const,
    }),
  )
  const outcome = await waitWithin(settled, wait)
  if (outcome !== undefined) return outcome
  return wait.signal.aborted
    ? { state: 'aborted', wasInvoked: true }
    : { state: 'timed-out', wasInvoked: true }
}

/**
 * Lists registered editor commands under a bounded wait and abort signal so a stalled `getCommands(true)` lookup never hangs Stop, preflight checks, or shutdown.
 *
 * Why: preflight checks and panel hand-overs inspect registered commands before acting; bounding discovery prevents a hung command registry from holding `wikiStart` or blocking retries.
 * Trigger: called by {@link checkPanelCommandsWithin} and {@link runBoundedPanelHandOver}.
 *
 * @param getCommands - Lists the editor's registered commands (`vscode.commands.getCommands(true)`).
 * @param wait - Timeout and abort controls.
 * @returns The command list on success, or whether discovery aborted, timed out, or threw.
 *
 * @example
 * ```ts
 * await listEditorCommandsBounded(() => Promise.resolve(['devin.sendTextToChat']), wait)
 * // => { state: 'ok', commands: ['devin.sendTextToChat'] }
 * ```
 */
async function listEditorCommandsBounded(
  getCommands: () => PromiseLike<readonly string[]>,
  wait: BoundedWait,
): Promise<BoundedCommandListOutcome> {
  if (wait.signal.aborted) return { state: 'aborted' }
  let pending: PromiseLike<readonly string[]>
  try {
    pending = getCommands()
  } catch (error) {
    return { state: 'threw', error }
  }
  const settled = Promise.resolve(pending).then(
    (commands) => ({ state: 'ok' as const, commands }),
    (error: unknown) => ({ state: 'threw' as const, error }),
  )
  const outcome = await waitWithin(settled, wait)
  if (outcome !== undefined) return outcome
  return wait.signal.aborted ? { state: 'aborted' } : { state: 'timed-out' }
}

/**
 * Checks whether an editor build registers its required panel Wiki commands within a bounded wait, returning a learner-facing refusal when discovery stalls, throws, or omits required commands.
 *
 * Why: preflight checks run before an active `WikiRun` exists; sharing one bounded checker across Antigravity and Devin Desktop guarantees consistent timeout/abort safety without duplicated boilerplate.
 * Trigger: called by {@link checkAntigravityWikiCommandsWithin} and {@link checkDevinWikiCommandsWithin}.
 *
 * @param options.getCommands - Lists the editor's registered commands.
 * @param options.timeoutMs - Wait bound in milliseconds.
 * @param options.signal - Optional abort signal.
 * @param options.sleep - Optional abortable delay function for tests.
 * @param options.unavailableReason - Checks the returned command list and returns a refusal sentence or `undefined`.
 * @param options.formatListFailure - Formats a command-discovery timeout or throw into a pre-send refusal sentence.
 * @returns Refusal sentence or `undefined` when all required commands are registered (or aborted).
 *
 * @example
 * ```ts
 * await checkPanelCommandsWithin({ getCommands, timeoutMs: 5_000, unavailableReason, formatListFailure })
 * ```
 */
export async function checkPanelCommandsWithin(options: {
  getCommands: () => PromiseLike<readonly string[]>
  timeoutMs: number
  signal?: AbortSignal
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
  unavailableReason: (commands: readonly string[]) => string | undefined
  formatListFailure: (
    outcome: Extract<
      BoundedCommandOutcome,
      { state: EditorCommandFailureState }
    >,
  ) => string
}): Promise<string | undefined> {
  const signal = options.signal ?? new AbortController().signal
  const listed = await listEditorCommandsBounded(options.getCommands, {
    timeoutMs: options.timeoutMs,
    signal,
    sleep: options.sleep ?? sleepUntilAborted,
  })
  if (listed.state === 'aborted') return undefined
  if (listed.state !== 'ok')
    return options.formatListFailure({ ...listed, wasInvoked: true })
  return options.unavailableReason(listed.commands)
}

/** Validates run context before one panel command, converting a thrown check into a pre-send failure. */
async function checkHandOverContext(
  validateContext: (() => Promise<void> | void) | undefined,
): Promise<PanelWikiHandOver | undefined> {
  if (!validateContext) return undefined
  try {
    await validateContext()
    return undefined
  } catch (error) {
    return { outcome: 'failed', reason: thrownMessage(error) }
  }
}

/**
 * Executes a bounded panel Wiki hand-over sequence: lists commands, validates context before every step, runs pre-send steps (`wasSendInvoked: false`), and enforces the exact Stop/Reload boundary at the final send/prefill command.
 *
 * Why: Antigravity (`startNewConversation` -> `addContext` -> `triggerSend`) and Devin Desktop (`openNewConversation(false)` -> `sendTextToChat(query)`) share the exact same pre-send vs post-send reservation state machine and folder-switch guards.
 * Trigger: called by {@link handWikiRequestToAntigravity} and {@link handWikiRequestToDevin}.
 *
 * @param options - Command list lookup, command invoker, ordered pre-send steps, final boundary step, timeout/abort controls, and host-specific wording builders.
 * @returns `{ outcome: 'working' }`, `{ outcome: 'cancelled', wasSendInvoked }`, or `{ outcome: 'failed', reason, mayBeReplacedLater? }`.
 *
 * @example
 * ```ts
 * await runBoundedPanelHandOver({ getCommands, runCommand, signal, commandTimeoutMs: 5_000, preSendSteps, finalStep, unavailableReason, failBeforeSend, failAtSend })
 * ```
 */
export async function runBoundedPanelHandOver(options: {
  getCommands: () => PromiseLike<readonly string[]>
  runCommand: (command: string, ...argument: unknown[]) => PromiseLike<unknown>
  signal: AbortSignal
  commandTimeoutMs: number
  validateContext?: () => Promise<void> | void
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
  preSendSteps: readonly PanelPreSendStep[]
  finalStep: { command: string; args: unknown[] }
  unavailableReason: (commands: readonly string[]) => string | undefined
  failBeforeSend: (
    stepLabel: string,
    outcome: Extract<
      BoundedCommandOutcome,
      { state: EditorCommandFailureState }
    >,
  ) => PanelWikiHandOver
  failAtSend: (
    outcome: Extract<
      BoundedCommandOutcome,
      { state: EditorCommandFailureState }
    >,
  ) => PanelWikiHandOver
}): Promise<PanelWikiHandOver> {
  const wait: BoundedWait = {
    timeoutMs: options.commandTimeoutMs,
    signal: options.signal,
    sleep: options.sleep ?? sleepUntilAborted,
  }
  const listed = await listEditorCommandsBounded(options.getCommands, wait)
  if (listed.state === 'aborted')
    return { outcome: 'cancelled', wasSendInvoked: false }
  if (listed.state !== 'ok')
    return options.failBeforeSend('list editor commands', {
      ...listed,
      wasInvoked: true,
    })
  const unavailable = options.unavailableReason(listed.commands)
  if (unavailable !== undefined)
    return { outcome: 'failed', reason: unavailable }

  for (const step of options.preSendSteps) {
    const contextFailure = await checkHandOverContext(options.validateContext)
    if (contextFailure) return contextFailure
    const result = await runBoundedEditorCommand(
      step.command,
      step.args,
      options.runCommand,
      wait,
    )
    if (result.state === 'aborted')
      return { outcome: 'cancelled', wasSendInvoked: false }
    if (result.state !== 'ok')
      return options.failBeforeSend(step.stepLabel, result)
  }

  const beforeFinal = await checkHandOverContext(options.validateContext)
  if (beforeFinal) return beforeFinal
  // Exact Stop/Reload boundary: aborting or switching folders before this command never invokes it.
  const sent = await runBoundedEditorCommand(
    options.finalStep.command,
    options.finalStep.args,
    options.runCommand,
    wait,
  )
  if (sent.state === 'ok') return { outcome: 'working' }
  if (sent.state === 'aborted')
    return { outcome: 'cancelled', wasSendInvoked: sent.wasInvoked }
  return options.failAtSend(sent)
}

/**
 * Runs one browser Q&A prefill step synchronously after checking `wait.signal` under a bounded wait, throwing an actionable timeout message without letting late rejections escape unhandled.
 */
async function runBoundedPrefillStep<Value>(
  start: () => PromiseLike<Value>,
  wait: BoundedWait,
  timeoutMessage: string,
): Promise<Value> {
  wait.signal.throwIfAborted()
  const pending = start()
  const settled = Promise.resolve(pending).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  const outcome = await waitWithin(settled, wait)
  if (outcome === undefined) {
    wait.signal.throwIfAborted()
    throw new Error(timeoutMessage)
  }
  if (!outcome.ok) throw outcome.error
  return outcome.value
}

/**
 * Prefills a browser Wiki repository question in a fresh editor AI panel conversation (new conversation -> insert text) while revalidating checkout ownership and abort state before every step.
 *
 * Why: Antigravity and Devin Desktop both expose no `vscode.lm` chat models and require opening a fresh conversation before inserting text, with optional skill preparation after command verification.
 * Trigger: called by {@link prefillAntigravityWikiQuestion} and {@link prefillDevinWikiQuestion}.
 *
 * @param options - Panel command IDs/arguments, command lookup/executor, revalidation hook, optional skill preparation, timeout/abort controls, and host-specific messages.
 * @returns `{ handoff }` message displayed in the browser Wiki reader.
 *
 * @example
 * ```ts
 * await runBoundedPanelQuestionPrefill({ getCommands, runCommand, verifyStillValid, signal, commandTimeoutMs: 5_000, newConversationCommand: 'devin.prioritized.chat.openNewConversation', newConversationArgs: [false], insertCommand: 'devin.sendTextToChat', query, missingCommandsMessage, timeoutMessageFor, handoffMessage })
 * ```
 */
export async function runBoundedPanelQuestionPrefill(
  options: PanelQuestionPrefillInput & {
    newConversationCommand: string
    newConversationArgs: unknown[]
    insertCommand: string
    missingCommandsMessage: string
    timeoutMessageFor: (stepLabel: string) => string
    /** Optional specialized timeout message when opening a new conversation times out (the new conversation may still open and switch focus later). */
    newConversationTimeoutMessage?: string
    /** Optional specialized timeout message when the final insert command times out (the draft may still arrive later). */
    insertTimeoutMessage?: string
    handoffMessage: string
  },
): Promise<{ handoff: string }> {
  const wait: BoundedWait = {
    timeoutMs: options.commandTimeoutMs,
    signal: options.signal,
    sleep: options.sleep ?? sleepUntilAborted,
  }
  const verifyWithin = (): Promise<void> =>
    runBoundedPrefillStep(
      () => options.verifyStillValid(),
      wait,
      options.timeoutMessageFor('confirm the repository is still open'),
    )
  await verifyWithin()
  const commands = await runBoundedPrefillStep(
    () => options.getCommands(),
    wait,
    options.timeoutMessageFor('list editor commands'),
  )
  await verifyWithin()
  if (
    !commands.includes(options.newConversationCommand) ||
    !commands.includes(options.insertCommand)
  )
    throw new Error(options.missingCommandsMessage)

  if (options.prepareSkill) {
    await options.prepareSkill()
    await verifyWithin()
  }

  await runBoundedPrefillStep(
    () =>
      options.runCommand(
        options.newConversationCommand,
        ...options.newConversationArgs,
      ),
    wait,
    options.newConversationTimeoutMessage ??
      options.timeoutMessageFor('start a new conversation'),
  )
  // Revalidate after opening the conversation so a closed browser tab or switched workspace never inserts text into the panel.
  await verifyWithin()
  await runBoundedPrefillStep(
    () => options.runCommand(options.insertCommand, options.query),
    wait,
    options.insertTimeoutMessage ??
      options.timeoutMessageFor('prefill the question'),
  )
  return { handoff: options.handoffMessage }
}
