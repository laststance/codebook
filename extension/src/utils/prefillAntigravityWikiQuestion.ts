import {
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
} from '../constants'

import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin, type BoundedWait } from './waitWithin'

/** Returned to the browser Wiki reader when a question is prefilled in Antigravity's Agent panel. */
const ANTIGRAVITY_QA_HANDOFF_MESSAGE =
  'Antigravity exposes no model to the Wiki reader. Your question is ready in Antigravity’s Agent panel. Send it there for a source-cited answer.'

/**
 * Runs one Antigravity prefill step synchronously after checking `wait.signal` under a timeout and abort signal, throwing an actionable learner message on timeout or abort without letting late rejections escape unhandled.
 */
async function runBoundedStep<Value>(
  start: () => PromiseLike<Value>,
  wait: BoundedWait,
  stepLabel: string,
): Promise<Value> {
  wait.signal.throwIfAborted()
  let pending: PromiseLike<Value>
  try {
    pending = start()
  } catch (error) {
    throw error
  }
  const settled = Promise.resolve(pending).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  const outcome = await waitWithin(settled, wait)
  if (outcome === undefined) {
    wait.signal.throwIfAborted()
    throw new Error(
      `Antigravity’s Agent panel did not ${stepLabel} in time. Open the Agent panel and ask your question there with /codebook.`,
    )
  }
  if (!outcome.ok) throw outcome.error
  return outcome.value
}

/**
 * Prefills a browser Wiki repository question in a fresh Antigravity Agent-panel conversation without auto-sending it.
 *
 * Why: Antigravity IDE 2.10.0 exposes no `vscode.lm` chat models and lacks `workbench.action.chat.open`. Requiring both `antigravity.startNewConversation` and `antigravity.addContext` ensures Codebook never appends a question onto an existing conversation or user draft, and revalidating checkout ownership and abort state before each step guarantees a closed tab or switched workspace never injects text into the panel.
 * Trigger: called by the DeepWiki reader's question callback in `extension.ts` when running in Antigravity with no `vscode.lm` models, inside the window-local Agent-panel guard.
 *
 * @param options.query - Grounded `/codebook` repository question bound to the reader's manifest.
 * @param options.getCommands - Lists the editor's registered commands (`vscode.commands.getCommands(true)`).
 * @param options.runCommand - Executes an editor command (`vscode.commands.executeCommand`).
 * @param options.verifyStillValid - Revalidates that the browser request is not aborted and the window still owns the reader's repository root; throws otherwise.
 * @param options.signal - Aborts the prefill if the browser tab closes or cancels.
 * @param options.commandTimeoutMs - Per-command timeout in milliseconds.
 * @param options.sleep - Abortable delay function; tests pass a manual clock.
 * @returns `{ handoff }` message displayed in the browser Wiki reader.
 * @throws When the required commands are absent, the request aborts, the opened workspace changed, or an Agent-panel command fails/times out.
 *
 * @example
 * ```ts
 * await prefillAntigravityWikiQuestion({ query, getCommands, runCommand, verifyStillValid, signal, commandTimeoutMs: 5_000 })
 * // => { handoff: 'Antigravity exposes no model to the Wiki reader. Your question is ready in Antigravity’s Agent panel. Send it there for a source-cited answer.' }
 * ```
 */
export async function prefillAntigravityWikiQuestion(options: {
  query: string
  getCommands: () => PromiseLike<readonly string[]>
  runCommand: (command: string, ...argument: unknown[]) => PromiseLike<unknown>
  verifyStillValid: () => Promise<void>
  signal: AbortSignal
  commandTimeoutMs: number
  sleep?: (delayMs: number, signal: AbortSignal) => Promise<void>
}): Promise<{ handoff: string }> {
  const { query, runCommand, verifyStillValid, signal, commandTimeoutMs } =
    options
  const wait: BoundedWait = {
    timeoutMs: commandTimeoutMs,
    signal,
    sleep: options.sleep ?? sleepUntilAborted,
  }
  await verifyStillValid()
  const commands = await runBoundedStep(
    () => options.getCommands(),
    wait,
    'list editor commands',
  )
  await verifyStillValid()
  if (
    !commands.includes(ANTIGRAVITY_NEW_CONVERSATION_COMMAND) ||
    !commands.includes(ANTIGRAVITY_ADD_CONTEXT_COMMAND)
  )
    throw new Error(
      'Antigravity exposes no model to the Wiki reader, and this version of Antigravity does not expose the Agent panel commands to prefill it. Open the Agent panel and ask your question there with /codebook.',
    )

  await runBoundedStep(
    () => runCommand(ANTIGRAVITY_NEW_CONVERSATION_COMMAND),
    wait,
    'start a new conversation',
  )
  // Revalidate after opening the conversation so a closed browser tab or switched workspace never inserts text into the panel.
  await verifyStillValid()
  await runBoundedStep(
    () => runCommand(ANTIGRAVITY_ADD_CONTEXT_COMMAND, query),
    wait,
    'prefill the question',
  )
  return { handoff: ANTIGRAVITY_QA_HANDOFF_MESSAGE }
}
