import {
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
  DEVIN_SKILL_COMMAND,
  WIKI_DEVIN_GENERATE_CHAT_REQUEST,
  WIKI_DEVIN_UPDATE_CHAT_REQUEST,
} from '../constants'

import { cutChatCause } from './cutChatCause'
import {
  checkPanelCommandsWithin,
  runBoundedPanelHandOver,
  type BoundedCommandOutcome,
  type PanelCommandsCheckOptions,
  type PanelHandOverOptions,
  type PanelWikiHandOver,
} from './runBoundedEditorCommand'
import { secondsText } from './secondsText'
import { thrownMessage } from './thrownMessage'
import { WIKI_RUN_KIND_WORDS } from './wikiRunKindWords'
import type { WikiRunKind } from './wikiUpdateRun'

/** The two Devin Desktop workbench commands required to open a clean Devin Local conversation and prefill a plain-text Wiki prompt without touching an existing conversation or user draft. */
const REQUIRED_DEVIN_WIKI_COMMANDS = [
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
] as const

/** The manual source-qualified prompt a learner can type in Devin Local when automated hand-over commands are absent. */
const MANUAL_DEVIN_REQUESTS: Record<WikiRunKind, string> = {
  generate: WIKI_DEVIN_GENERATE_CHAT_REQUEST,
  update: WIKI_DEVIN_UPDATE_CHAT_REQUEST,
}

/**
 * Checks whether the running Devin Desktop build exposes the two Devin Local commands needed for an isolated Wiki hand-over.
 *
 * Why: requiring `devin.prioritized.chat.openNewConversation` alongside `devin.sendTextToChat` guarantees Codebook never appends a Wiki request onto an open conversation or user draft. Calling this before modal confirmation avoids asking the learner to confirm a run whose editor build lacks those commands.
 * Trigger: called before confirmation and again at the start of {@link handWikiRequestToDevin}.
 *
 * @param editorCommands - Command IDs returned by `vscode.commands.getCommands(true)`.
 * @param runKind - Whether the run generates or updates the LLM Wiki.
 * @returns An actionable learner-facing refusal naming the missing command(s) and manual `/devin:codebook` prompt, or `undefined` when both commands exist.
 *
 * @example
 * ```ts
 * devinWikiUnavailableReason(['devin.prioritized.chat.openNewConversation', 'devin.sendTextToChat'], 'generate')
 * // => undefined
 * devinWikiUnavailableReason(['windsurf.cascadePanel.focus'], 'update')
 * // => 'This version of Devin Desktop does not expose the Devin Local commands Codebook needs (devin.prioritized.chat.openNewConversation, devin.sendTextToChat). If /devin:codebook is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask it: /devin:codebook Update LLM Wiki for this project'
 * ```
 */
export function devinWikiUnavailableReason(
  editorCommands: readonly string[],
  runKind: WikiRunKind,
): string | undefined {
  const missing = REQUIRED_DEVIN_WIKI_COMMANDS.filter(
    (command) => !editorCommands.includes(command),
  )
  if (missing.length === 0) return undefined
  return `This version of Devin Desktop does not expose the Devin Local commands Codebook needs (${missing.join(', ')}). If ${DEVIN_SKILL_COMMAND} is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask it: ${MANUAL_DEVIN_REQUESTS[runKind]}`
}

/**
 * Words where a Wiki generate or update request goes in Devin Desktop before the learner confirms.
 *
 * Why: Devin Desktop 3.17.21 exposes no arbitrary-prompt auto-send command, so confirmation copy must tell the learner truthfully that Codebook prefills a new Devin Local conversation and they press Enter there to start it.
 * Trigger: called by confirmation builders in `extension.ts` for Generate LLM Wiki and browser `/update` links in Devin Desktop.
 *
 * @param runKind - Whether the confirmation is for a generation or an update.
 * @returns Two concise sentences describing the fresh Devin Local conversation prefill and Enter step.
 *
 * @example
 * ```ts
 * describeDevinWikiHandOver('generate')
 * // => 'Codebook opens a new Devin Local conversation and prefills the generate request for this project (your existing conversations stay in history). Press Enter in Devin Local to start it.'
 * ```
 */
export function describeDevinWikiHandOver(runKind: WikiRunKind): string {
  const requestName =
    runKind === 'generate' ? 'the generate request' : 'the update request'
  return `Codebook opens a new Devin Local conversation and prefills ${requestName} for this project (your existing conversations stay in history). Press Enter in Devin Local to start it.`
}

/** Words a failure that occurred before `devin.sendTextToChat` was ever invoked, so nothing was placed in Devin Local. */
function failureBeforePrefill(
  stepLabel: string,
  outcome: Extract<BoundedCommandOutcome, { state: 'timed-out' | 'threw' }>,
  timeoutMs: number,
  runKind: WikiRunKind,
): PanelWikiHandOver {
  const { button } = WIKI_RUN_KIND_WORDS[runKind]
  if (outcome.state === 'timed-out')
    return {
      outcome: 'failed',
      reason: `Devin Local did not ${stepLabel} within ${secondsText(timeoutMs)}, so nothing was placed in Devin Local. Check Devin Local, then press ${button} LLM Wiki again.`,
    }
  return {
    outcome: 'failed',
    reason: `Devin Local could not ${stepLabel} (${cutChatCause(thrownMessage(outcome.error))}), so nothing was placed in Devin Local. Check Devin Local, then press ${button} LLM Wiki again.`,
  }
}

/** Words a failure after `devin.sendTextToChat` was already invoked, when Devin Local may still hold the prefilled request. */
function failureAtPrefill(
  outcome: Extract<BoundedCommandOutcome, { state: 'timed-out' | 'threw' }>,
  timeoutMs: number,
  runKind: WikiRunKind,
): PanelWikiHandOver {
  const { noun, button } = WIKI_RUN_KIND_WORDS[runKind]
  const override = runKind === 'generate' ? 'Generate anyway' : 'Update anyway'
  const lead =
    outcome.state === 'timed-out'
      ? `Devin Local did not confirm placing the ${noun} request within ${secondsText(timeoutMs)}.`
      : `Devin Local reported an error while placing the ${noun} request (${cutChatCause(thrownMessage(outcome.error))}).`
  return {
    outcome: 'failed',
    reason: `${lead} Check Devin Local: if the request is there and you want to run it, press Enter there; if not, clear or stop it there and press ${button} LLM Wiki with ${override} if Codebook still waits for it.`,
    mayBeReplacedLater: true,
  }
}

/**
 * Checks whether this Devin Desktop build registers its required Devin Local Wiki commands within a bounded wait so a stalled `getCommands(true)` lookup never blocks Generate, Update, or browser `/update` entry points.
 *
 * Trigger: called by `checkWikiPanelUnavailable` in `extension.ts` before modal confirmation or marker claim in Devin Desktop.
 *
 * @param options - Command list lookup, run kind, and bounded wait controls.
 * @returns A refusal sentence when required commands are missing, discovery times out, or discovery throws; `undefined` when both required commands are registered.
 *
 * @example
 * ```ts
 * await checkDevinWikiCommandsWithin({ getCommands, runKind: 'update', timeoutMs: 5_000 }) // => undefined
 * ```
 */
export function checkDevinWikiCommandsWithin(
  options: PanelCommandsCheckOptions,
): Promise<string | undefined> {
  return checkPanelCommandsWithin({
    ...options,
    unavailableReason: (commands) =>
      devinWikiUnavailableReason(commands, options.runKind),
    formatListFailure: (outcome) => {
      const failed = failureBeforePrefill(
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
 * Hands a Wiki generate or update request to Devin Local in a brand-new conversation (`devin.prioritized.chat.openNewConversation(false)` -> `devin.sendTextToChat(query)`).
 *
 * Why: Devin Desktop turns VS Code's built-in chat off by default and has no arbitrary-prompt auto-send command; `openNewConversation(false)` opens a fresh session without grabbing the active editor selection, and `sendTextToChat(query)` (strictly 1 argument, no label) inserts plain text with `/devin:codebook` highlighted so the learner presses Enter to start it. This helper enforces the exact Stop/Reload boundary at `devin.sendTextToChat`: any abort or failure before `sendTextToChat` leaves nothing placed (`wasSendInvoked: false`, `mayBeReplacedLater` absent), whereas any abort, throw, or timeout once `sendTextToChat` is invoked marks delivery uncertain so the caller keeps the bounded reservation.
 * Trigger: called by `launchWikiRun` in `extension.ts` when `isDevinHost` is true, inside the window-local Devin Local guard.
 *
 * @param options - Prompt, run kind, command registry/executor, abort signal, per-command timeout, and context revalidation hook.
 * @returns `{ outcome: 'working' }` once `sendTextToChat` returned, `{ outcome: 'cancelled', wasSendInvoked }` on abort, or `{ outcome: 'failed', reason, mayBeReplacedLater? }`.
 *
 * @example
 * ```ts
 * const result = await handWikiRequestToDevin({ query, runKind: 'update', getCommands, runCommand, signal, commandTimeoutMs: 5_000 })
 * // => { outcome: 'working' }
 * ```
 */
export function handWikiRequestToDevin(
  options: PanelHandOverOptions,
): Promise<PanelWikiHandOver> {
  return runBoundedPanelHandOver({
    ...options,
    preSendSteps: [
      // Pass `false` so Devin Desktop does not attach the current editor selection into the Wiki prompt.
      {
        command: DEVIN_NEW_CONVERSATION_COMMAND,
        args: [false],
        stepLabel: 'start a new conversation',
      },
    ],
    // Exact Stop/Reload boundary: pass only 1 arg (`query`) so Devin inserts plain text instead of a quote block.
    finalStep: {
      command: DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
      args: [options.query],
    },
    unavailableReason: (commands) =>
      devinWikiUnavailableReason(commands, options.runKind),
    failBeforeSend: (stepLabel, outcome) =>
      failureBeforePrefill(
        stepLabel,
        outcome,
        options.commandTimeoutMs,
        options.runKind,
      ),
    failAtSend: (outcome) =>
      failureAtPrefill(outcome, options.commandTimeoutMs, options.runKind),
  })
}
