import {
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
  WIKI_GENERATE_CHAT_REQUEST,
} from '../constants'

import { cutChatCause } from './cutChatCause'
import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { thrownMessage } from './thrownMessage'
import { waitWithin, type BoundedWait } from './waitWithin'
import { WIKI_RUN_KIND_WORDS } from './wikiRunKindWords'
import type { WikiRunKind } from './wikiUpdateRun'

/** The three Jetski commands required to open a clean Agent panel conversation, insert a Wiki prompt, and submit it without touching an existing conversation or user draft. */
const REQUIRED_ANTIGRAVITY_WIKI_COMMANDS = [
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
] as const

/** The manual prompt a learner can type in Antigravity's Agent panel when automated hand-over commands are absent. */
const MANUAL_ANTIGRAVITY_REQUESTS: Record<WikiRunKind, string> = {
  generate: WIKI_GENERATE_CHAT_REQUEST,
  update: '/codebook Update LLM Wiki for this project',
}

/** How handing a Wiki generate or update request to Antigravity's Agent panel ended. */
type AntigravityWikiHandOver =
  | { outcome: 'working' }
  | {
      outcome: 'cancelled'
      /** True only when `antigravity.triggerSend` had already been invoked before the abort arrived, so the out-of-process Agent panel may still work and publish. */
      wasSendInvoked: boolean
    }
  | {
      outcome: 'failed'
      reason: string
      /** True when `antigravity.triggerSend` was already invoked (threw or timed out), so the Agent panel may still hold or run the request and publish. */
      mayBeReplacedLater?: true
    }

/** One bounded command execution outcome inside {@link handWikiRequestToAntigravity}. */
type BoundedCommandOutcome =
  | { state: 'ok'; wasInvoked: true }
  | { state: 'aborted'; wasInvoked: boolean }
  | { state: 'timed-out'; wasInvoked: true }
  | { state: 'threw'; error: unknown; wasInvoked: boolean }

/**
 * Checks whether the running Antigravity IDE build exposes the three Agent-panel commands needed for an isolated Wiki hand-over.
 *
 * Why: requiring `antigravity.startNewConversation` alongside `addContext` and `triggerSend` guarantees Codebook never appends a Wiki request onto an open conversation or user draft. Calling this before modal confirmation avoids asking the learner to confirm a run whose editor build lacks those commands.
 * Trigger: called before confirmation and again at the start of {@link handWikiRequestToAntigravity}.
 *
 * @param editorCommands - Command IDs returned by `vscode.commands.getCommands(true)`.
 * @param runKind - Whether the run generates or updates the LLM Wiki.
 * @returns An actionable learner-facing refusal naming the missing command(s) and manual Agent-panel prompt, or `undefined` when all three commands exist.
 *
 * @example
 * ```ts
 * antigravityWikiUnavailableReason(['antigravity.startNewConversation', 'antigravity.addContext', 'antigravity.triggerSend'], 'generate')
 * // => undefined
 * antigravityWikiUnavailableReason(['antigravity.panel.focus'], 'update')
 * // => "This version of Antigravity does not expose the Agent panel commands Codebook needs (antigravity.startNewConversation, antigravity.addContext, antigravity.triggerSend). Open the Agent panel and ask it: /codebook Update LLM Wiki for this project"
 * ```
 */
export function antigravityWikiUnavailableReason(
  editorCommands: readonly string[],
  runKind: WikiRunKind,
): string | undefined {
  const missing = REQUIRED_ANTIGRAVITY_WIKI_COMMANDS.filter(
    (command) => !editorCommands.includes(command),
  )
  if (missing.length === 0) return undefined
  return `This version of Antigravity does not expose the Agent panel commands Codebook needs (${missing.join(', ')}). Open the Agent panel and ask it: ${MANUAL_ANTIGRAVITY_REQUESTS[runKind]}`
}

/**
 * Words where a Wiki generate or update request goes in Antigravity before the learner confirms.
 *
 * Why: keeps Antigravity confirmation copy truthful about the Agent panel instead of naming Copilot Chat or VS Code's Chat view.
 * Trigger: called by confirmation builders in `extension.ts` for Generate LLM Wiki and browser `/update` links.
 *
 * @param runKind - Whether the confirmation is for a generation or an update.
 * @returns One sentence describing the fresh Agent-panel conversation hand-over.
 *
 * @example
 * ```ts
 * describeAntigravityWikiHandOver('generate')
 * // => 'Antigravity’s Agent panel receives the generate request for this project in a new conversation; your open conversation stays in conversation history.'
 * ```
 */
export function describeAntigravityWikiHandOver(runKind: WikiRunKind): string {
  const requestName =
    runKind === 'generate' ? 'the generate request' : 'the update request'
  return `Antigravity’s Agent panel receives ${requestName} for this project in a new conversation; your open conversation stays in conversation history.`
}

/**
 * Runs one Antigravity command synchronously after checking `wait.signal.aborted` under a bounded wait without letting late rejections escape unhandled.
 *
 * Why: invoking `runCommand` synchronously right after checking `signal.aborted` closes the microtask gap where an abort queued before dispatch could still execute `triggerSend`, and derives `wasInvoked` directly from whether `runCommand` actually ran.
 *
 * @param command - Editor command ID to invoke.
 * @param args - Positional arguments passed to `runCommand`.
 * @param runCommand - Editor command invoker.
 * @param wait - Timeout and abort controls.
 * @returns Whether the command succeeded, aborted, timed out, or threw, and whether `runCommand` was invoked.
 */
async function runBoundedAntigravityCommand(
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
 * Lists registered editor commands under the same bounded wait and abort signal so a stalled command lookup never hangs Stop or shutdown.
 */
async function listAntigravityCommandsBounded(
  getCommands: () => PromiseLike<readonly string[]>,
  wait: BoundedWait,
): Promise<
  | { state: 'ok'; commands: readonly string[] }
  | { state: 'aborted' }
  | { state: 'timed-out' }
  | { state: 'threw'; error: unknown }
> {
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
 * Words a failure that occurred before `antigravity.triggerSend` was ever invoked, so nothing was sent to the Agent panel.
 */
function failureBeforeSend(
  stepLabel: string,
  outcome: Extract<BoundedCommandOutcome, { state: 'timed-out' | 'threw' }>,
  timeoutMs: number,
  runKind: WikiRunKind,
): AntigravityWikiHandOver {
  const { button } = WIKI_RUN_KIND_WORDS[runKind]
  if (outcome.state === 'timed-out')
    return {
      outcome: 'failed',
      reason: `Antigravity’s Agent panel did not ${stepLabel} within ${secondsText(timeoutMs)}, so no request was sent. Check the Agent panel, then press ${button} LLM Wiki again.`,
    }
  return {
    outcome: 'failed',
    reason: `Antigravity’s Agent panel could not ${stepLabel} (${cutChatCause(thrownMessage(outcome.error))}), so no request was sent. Check the Agent panel, then press ${button} LLM Wiki again.`,
  }
}

/**
 * Words a failure after `antigravity.triggerSend` was already invoked, when the Agent panel may still hold or run the request.
 */
function failureAtSend(
  outcome: Extract<BoundedCommandOutcome, { state: 'timed-out' | 'threw' }>,
  timeoutMs: number,
  runKind: WikiRunKind,
): AntigravityWikiHandOver {
  const { noun, button } = WIKI_RUN_KIND_WORDS[runKind]
  const override = runKind === 'generate' ? 'Generate anyway' : 'Update anyway'
  if (outcome.state === 'timed-out')
    return {
      outcome: 'failed',
      reason: `Antigravity’s Agent panel did not confirm sending the ${noun} request within ${secondsText(timeoutMs)}. Check the Agent panel: if it is working, let it finish; if not, send it there or press ${button} LLM Wiki with ${override} if Codebook still waits for it.`,
      mayBeReplacedLater: true,
    }
  return {
    outcome: 'failed',
    reason: `Antigravity’s Agent panel placed the ${noun} request in a new conversation, but submitting it reported an error (${cutChatCause(thrownMessage(outcome.error))}). Check the Agent panel: if it is already working, let it finish; if not, send it there, or stop it there and press ${button} LLM Wiki with ${override} if Codebook still waits for it.`,
    mayBeReplacedLater: true,
  }
}

/**
 * Checks whether this Antigravity build registers its required Agent-panel Wiki commands within a bounded wait so a stalled `getCommands(true)` lookup never blocks Generate, Update, or browser `/update` entry points.
 *
 * Why: Preflight checks run before an active `WikiRun` exists to cancel; bounding them with the same timeout as {@link handWikiRequestToAntigravity} guarantees `wikiStart` releases and returns a truthful refusal when command discovery hangs or rejects.
 * Trigger: called by `checkAntigravityWikiUnavailable` in `extension.ts` before modal confirmation or marker claim.
 *
 * @param options.getCommands - Lists the editor's registered commands (`vscode.commands.getCommands(true)`).
 * @param options.runKind - Whether the preflight is for generating or updating the LLM Wiki.
 * @param options.timeoutMs - Wait bound in milliseconds (`WIKI_CHAT_SESSION_START_TIMEOUT_MS`).
 * @param options.signal - Optional abort signal.
 * @param options.sleep - Optional abortable delay function for tests.
 * @returns A refusal sentence when required commands are missing, discovery times out, or discovery throws; `undefined` when all required commands are registered.
 * @example await checkAntigravityWikiCommandsWithin({ getCommands, runKind: 'update', timeoutMs: 5_000 }) // => undefined
 */
export async function checkAntigravityWikiCommandsWithin(options: {
  getCommands: () => PromiseLike<readonly string[]>
  runKind: WikiRunKind
  timeoutMs: number
  signal?: AbortSignal
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
}): Promise<string | undefined> {
  const signal = options.signal ?? new AbortController().signal
  const listed = await listAntigravityCommandsBounded(options.getCommands, {
    timeoutMs: options.timeoutMs,
    signal,
    sleep: options.sleep ?? sleepUntilAborted,
  })
  if (listed.state === 'aborted') return undefined
  if (listed.state !== 'ok') {
    const failed = failureBeforeSend(
      'list editor commands',
      { ...listed, wasInvoked: true },
      options.timeoutMs,
      options.runKind,
    )
    return failed.outcome === 'failed' ? failed.reason : undefined
  }
  return antigravityWikiUnavailableReason(listed.commands, options.runKind)
}

/**
 * Validates that the workspace and run context are still valid right before issuing an Agent-panel command; returns a pre-send failure if the check throws, or `undefined` to continue.
 */
async function checkHandOverContext(
  validateContext: (() => Promise<void> | void) | undefined,
): Promise<AntigravityWikiHandOver | undefined> {
  if (!validateContext) return undefined
  try {
    await validateContext()
    return undefined
  } catch (error) {
    return { outcome: 'failed', reason: thrownMessage(error) }
  }
}

/**
 * Hands a Wiki generate or update request to Antigravity's Agent panel in a brand-new conversation (`antigravity.startNewConversation` -> `antigravity.addContext` -> `antigravity.triggerSend`).
 *
 * Why: Antigravity IDE 2.10.0 has no `workbench.action.chat.open`, its `triggerSend` returns immediately without waiting for the agent reply, and its tools do not emit VS Code text-document or terminal-shell events. This helper enforces the exact Stop/Reload boundary at `triggerSend`: any failure or abort before `triggerSend` leaves nothing sent (`mayBeReplacedLater` absent, `wasSendInvoked: false`), whereas any abort, throw, or timeout once `triggerSend` is invoked marks delivery uncertain so the caller keeps the bounded reservation.
 * Trigger: called by `launchWikiRun` in `extension.ts` when `run.host === 'antigravity'`, inside the window-local Agent-panel guard.
 *
 * @param options.query - The `/codebook` generate or update prompt to submit.
 * @param options.runKind - Whether the run generates or updates the LLM Wiki.
 * @param options.getCommands - Lists the editor's registered commands (`vscode.commands.getCommands(true)`).
 * @param options.runCommand - Executes an editor command (`vscode.commands.executeCommand`).
 * @param options.signal - Aborts the hand-over on learner Stop or window close.
 * @param options.commandTimeoutMs - Per-command bound in milliseconds (`WIKI_CHAT_SESSION_START_TIMEOUT_MS`).
 * @param options.sleep - Abortable delay function; tests pass a manual clock.
 * @returns `{ outcome: 'working' }` once `triggerSend` returned, `{ outcome: 'cancelled', wasSendInvoked }` on abort, or `{ outcome: 'failed', reason, mayBeReplacedLater? }`.
 *
 * @example
 * ```ts
 * const result = await handWikiRequestToAntigravity({ query, runKind: 'update', getCommands, runCommand, signal, commandTimeoutMs: 5_000 })
 * // => { outcome: 'working' }
 * ```
 */
export async function handWikiRequestToAntigravity(options: {
  query: string
  runKind: WikiRunKind
  getCommands: () => PromiseLike<readonly string[]>
  runCommand: (command: string, ...argument: unknown[]) => PromiseLike<unknown>
  signal: AbortSignal
  commandTimeoutMs: number
  /** Re-checked right before each Agent-panel command (`startNewConversation`, `addContext`, `triggerSend`) so a workspace folder switch never submits a request for the previous checkout. */
  validateContext?: () => Promise<void> | void
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
}): Promise<AntigravityWikiHandOver> {
  const { query, runKind, runCommand, signal, commandTimeoutMs } = options
  const wait: BoundedWait = {
    timeoutMs: commandTimeoutMs,
    signal,
    sleep: options.sleep ?? sleepUntilAborted,
  }
  const listed = await listAntigravityCommandsBounded(options.getCommands, wait)
  if (listed.state === 'aborted')
    return { outcome: 'cancelled', wasSendInvoked: false }
  if (listed.state !== 'ok')
    return failureBeforeSend(
      'list editor commands',
      { ...listed, wasInvoked: true },
      commandTimeoutMs,
      runKind,
    )
  const unavailable = antigravityWikiUnavailableReason(listed.commands, runKind)
  if (unavailable !== undefined)
    return { outcome: 'failed', reason: unavailable }

  const beforeStart = await checkHandOverContext(options.validateContext)
  if (beforeStart) return beforeStart
  const started = await runBoundedAntigravityCommand(
    ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
    [],
    runCommand,
    wait,
  )
  if (started.state === 'aborted')
    return { outcome: 'cancelled', wasSendInvoked: false }
  if (started.state !== 'ok')
    return failureBeforeSend(
      'start a new conversation',
      started,
      commandTimeoutMs,
      runKind,
    )

  const beforeAdd = await checkHandOverContext(options.validateContext)
  if (beforeAdd) return beforeAdd
  const added = await runBoundedAntigravityCommand(
    ANTIGRAVITY_ADD_CONTEXT_COMMAND,
    [query],
    runCommand,
    wait,
  )
  if (added.state === 'aborted')
    return { outcome: 'cancelled', wasSendInvoked: false }
  if (added.state !== 'ok')
    return failureBeforeSend(
      'insert the request',
      added,
      commandTimeoutMs,
      runKind,
    )

  const beforeSend = await checkHandOverContext(options.validateContext)
  if (beforeSend) return beforeSend
  // Explicit Stop/Reload boundary: aborting or switching folders after addContext but before triggerSend never submits the prompt.
  const sent = await runBoundedAntigravityCommand(
    ANTIGRAVITY_TRIGGER_SEND_COMMAND,
    [],
    runCommand,
    wait,
  )
  if (sent.state === 'ok') return { outcome: 'working' }
  if (sent.state === 'aborted')
    return { outcome: 'cancelled', wasSendInvoked: sent.wasInvoked }
  return failureAtSend(sent, commandTimeoutMs, runKind)
}
