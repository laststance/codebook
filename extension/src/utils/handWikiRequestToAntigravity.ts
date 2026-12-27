import {
  ANTIGRAVITY_ADD_CONTEXT_COMMAND,
  ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
  ANTIGRAVITY_TRIGGER_SEND_COMMAND,
  WIKI_GENERATE_CHAT_REQUEST,
} from '../constants'

import { cutChatCause } from './cutChatCause'
import {
  checkPanelCommandsWithin,
  runBoundedPanelHandOver,
  type BoundedCommandOutcome,
  type PanelCommandsCheckOptions,
  type PanelHandOverOptions,
  type PanelWikiHandOver,
  type EditorCommandFailureState,
} from './runBoundedEditorCommand'
import { secondsText } from './secondsText'
import { thrownMessage } from './thrownMessage'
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

/** Words a failure that occurred before `antigravity.triggerSend` was ever invoked, so nothing was sent to the Agent panel. */
function failureBeforeSend(
  stepLabel: string,
  outcome: Extract<BoundedCommandOutcome, { state: EditorCommandFailureState }>,
  timeoutMs: number,
  runKind: WikiRunKind,
): PanelWikiHandOver {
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

/** Words a failure after `antigravity.triggerSend` was already invoked, when the Agent panel may still hold or run the request. */
function failureAtSend(
  outcome: Extract<BoundedCommandOutcome, { state: EditorCommandFailureState }>,
  timeoutMs: number,
  runKind: WikiRunKind,
): PanelWikiHandOver {
  const { noun, button } = WIKI_RUN_KIND_WORDS[runKind]
  const overrideAction =
    runKind === 'generate' ? 'Generate anyway' : 'Update anyway'
  const reason =
    outcome.state === 'timed-out'
      ? `Antigravity’s Agent panel did not confirm sending the ${noun} request within ${secondsText(timeoutMs)}. Check the Agent panel: if it is working, let it finish; if not, send it there or press ${button} LLM Wiki with ${overrideAction} if Codebook still waits for it.`
      : `Antigravity’s Agent panel placed the ${noun} request in a new conversation, but submitting it reported an error (${cutChatCause(thrownMessage(outcome.error))}). Check the Agent panel: if it is already working, let it finish; if not, send it there, or stop it there and press ${button} LLM Wiki with ${overrideAction} if Codebook still waits for it.`
  return { outcome: 'failed', reason, mayBeReplacedLater: true }
}

/**
 * Checks whether this Antigravity build registers its required Agent-panel Wiki commands within a bounded wait so a stalled `getCommands(true)` lookup never blocks Generate, Update, or browser `/update` entry points.
 *
 * Trigger: called by `checkWikiPanelUnavailable` in `extension.ts` before modal confirmation or marker claim.
 *
 * @param options - Command list lookup, run kind, and bounded wait controls.
 * @returns A refusal sentence when required commands are missing, discovery times out, or discovery throws; `undefined` when all required commands are registered.
 * @example await checkAntigravityWikiCommandsWithin({ getCommands, runKind: 'update', timeoutMs: 5_000 }) // => undefined
 */
export function checkAntigravityWikiCommandsWithin(
  options: PanelCommandsCheckOptions,
): Promise<string | undefined> {
  return checkPanelCommandsWithin({
    ...options,
    unavailableReason: (commands) =>
      antigravityWikiUnavailableReason(commands, options.runKind),
    formatListFailure: (outcome) => {
      const failed = failureBeforeSend(
        'list editor commands',
        outcome,
        options.timeoutMs,
        options.runKind,
      )
      return failed.outcome === 'failed' ? failed.reason : ''
    },
  })
}

/**
 * Hands a Wiki generate or update request to Antigravity's Agent panel in a brand-new conversation (`antigravity.startNewConversation` -> `antigravity.addContext` -> `antigravity.triggerSend`).
 *
 * Why: Antigravity IDE 2.10.0 has no `workbench.action.chat.open`, its `triggerSend` returns immediately without waiting for the agent reply, and its tools do not emit VS Code text-document or terminal-shell events. This helper enforces the exact Stop/Reload boundary at `triggerSend`: any failure or abort before `triggerSend` leaves nothing sent (`mayBeReplacedLater` absent, `wasSendInvoked: false`), whereas any abort, throw, or timeout once `triggerSend` is invoked marks delivery uncertain so the caller keeps the bounded reservation.
 * Trigger: called by `launchWikiRun` in `extension.ts` when `run.host === 'antigravity'`, inside the window-local Agent-panel guard.
 *
 * @param options - Prompt, run kind, command registry/executor, abort signal, per-command timeout, and context revalidation hook.
 * @returns `{ outcome: 'working' }` once `triggerSend` returned, `{ outcome: 'cancelled', wasSendInvoked }` on abort, or `{ outcome: 'failed', reason, mayBeReplacedLater? }`.
 *
 * @example
 * ```ts
 * const result = await handWikiRequestToAntigravity({ query, runKind: 'update', getCommands, runCommand, signal, commandTimeoutMs: 5_000 })
 * // => { outcome: 'working' }
 * ```
 */
export function handWikiRequestToAntigravity(
  options: PanelHandOverOptions,
): Promise<PanelWikiHandOver> {
  return runBoundedPanelHandOver({
    ...options,
    preSendSteps: [
      {
        command: ANTIGRAVITY_NEW_CONVERSATION_COMMAND,
        args: [],
        stepLabel: 'start a new conversation',
      },
      {
        command: ANTIGRAVITY_ADD_CONTEXT_COMMAND,
        args: [options.query],
        stepLabel: 'insert the request',
      },
    ],
    finalStep: { command: ANTIGRAVITY_TRIGGER_SEND_COMMAND, args: [] },
    unavailableReason: (commands) =>
      antigravityWikiUnavailableReason(commands, options.runKind),
    failBeforeSend: (stepLabel, outcome) =>
      failureBeforeSend(
        stepLabel,
        outcome,
        options.commandTimeoutMs,
        options.runKind,
      ),
    failAtSend: (outcome) =>
      failureAtSend(outcome, options.commandTimeoutMs, options.runKind),
  })
}
