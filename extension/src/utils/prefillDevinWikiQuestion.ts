import {
  DEVIN_NEW_CONVERSATION_COMMAND,
  DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
  DEVIN_SKILL_COMMAND,
} from '../constants'

import {
  runBoundedPanelQuestionPrefill,
  type PanelQuestionPrefillInput,
} from './runBoundedEditorCommand'

/** Returned to the browser Wiki reader when a question is prefilled in Devin Local. */
const DEVIN_QA_HANDOFF_MESSAGE =
  'Devin Desktop exposes no model to the Wiki reader. Your question is ready in Devin Local. Send it there for a source-cited answer.'

/**
 * Prefills a browser Wiki repository question in a fresh Devin Local conversation without auto-sending it.
 *
 * Why: Devin Desktop 3.17.21 exposes no `vscode.lm` chat models and disables VS Code's built-in chat. Requiring both `devin.prioritized.chat.openNewConversation` and `devin.sendTextToChat` guarantees Codebook never appends a question onto an open conversation or user draft; preparing the Devin skill (when provided) after command discovery ensures first-use Browser Q&A on an existing Wiki has `~/.config/devin/skills/codebook/SKILL.md` ready without mutating disk when commands are absent; revalidating checkout ownership and abort state before each step guarantees a closed tab or switched workspace never injects text into Devin Local.
 * Trigger: called by the DeepWiki reader's question callback in `extension.ts` when running in Devin Desktop with no `vscode.lm` models, inside the window-local Devin Local guard.
 *
 * @param options.query - Grounded `/devin:codebook` repository question bound to the reader's manifest.
 * @param options.getCommands - Lists the editor's registered commands (`vscode.commands.getCommands(true)`).
 * @param options.runCommand - Executes an editor command (`vscode.commands.executeCommand`).
 * @param options.verifyStillValid - Revalidates that the browser request is not aborted and the window still owns the reader's repository root; throws otherwise.
 * @param options.prepareSkill - Optional Wiki-only skill readiness step run after confirming the Devin Local commands exist and before opening a conversation.
 * @param options.signal - Aborts the prefill if the browser tab closes or cancels.
 * @param options.commandTimeoutMs - Per-command timeout in milliseconds.
 * @param options.sleep - Abortable delay function; tests pass a manual clock.
 * @returns `{ handoff }` message displayed in the browser Wiki reader.
 * @throws When the required commands are absent, skill preparation fails, the request aborts, the opened workspace changed, or a Devin Local command fails/times out.
 *
 * @example
 * ```ts
 * await prefillDevinWikiQuestion({ query, getCommands, runCommand, verifyStillValid, signal, commandTimeoutMs: 5_000 })
 * // => { handoff: 'Devin Desktop exposes no model to the Wiki reader. Your question is ready in Devin Local. Send it there for a source-cited answer.' }
 * ```
 */
export function prefillDevinWikiQuestion(
  options: PanelQuestionPrefillInput,
): Promise<{ handoff: string }> {
  return runBoundedPanelQuestionPrefill({
    ...options,
    newConversationCommand: DEVIN_NEW_CONVERSATION_COMMAND,
    // Pass `false` so Devin Desktop does not attach the current editor selection into the repository question.
    newConversationArgs: [false],
    insertCommand: DEVIN_SEND_TEXT_TO_CHAT_COMMAND,
    missingCommandsMessage: `Devin Desktop exposes no model to the Wiki reader, and this version of Devin Desktop does not expose the Devin Local commands to prefill it. If ${DEVIN_SKILL_COMMAND} is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask your question there with ${DEVIN_SKILL_COMMAND}.`,
    timeoutMessageFor: (stepLabel) =>
      `Devin Local did not ${stepLabel} in time. If ${DEVIN_SKILL_COMMAND} is not installed in Devin Local yet, run Codebook: Set Up AI Chat first, then open Devin Local and ask your question there with ${DEVIN_SKILL_COMMAND}.`,
    newConversationTimeoutMessage: `Devin Local did not confirm starting a new conversation in time; a fresh conversation may still open there. Wait for it or reload this window (Developer: Reload Window) before typing, then ask your question in Devin Local with ${DEVIN_SKILL_COMMAND}.`,
    insertTimeoutMessage: `Devin Local did not confirm placing the question in time; the draft may still appear there. Check Devin Local before typing or pressing Enter, or ask your question there with ${DEVIN_SKILL_COMMAND}.`,
    handoffMessage: DEVIN_QA_HANDOFF_MESSAGE,
  })
}
