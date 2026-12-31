import { CODEX_NEW_CHAT_COMMAND, CODEX_SKILL_COMMAND } from '../constants'

import {
  canOpenCodex,
  codexHandOverSteps,
  describeFailedCopy,
} from './handWikiRequestToCodex'
import {
  runBoundedPanelHandOver,
  type PanelQuestionPrefillInput,
} from './runBoundedEditorCommand'

/** The next step after a hand-over that failed. */
const ASK_IN_CODEX = `Open Codex and ask your question there with ${CODEX_SKILL_COMMAND}.`

/**
 * Opens a new Codex chat and copies a question from the browser Wiki, for a VS Code window whose editor offers no model; the learner pastes and sends it.
 * Called by the reader's question callback in `extension.ts`, inside the window's guard over Codex.
 * @param options - See {@link PanelQuestionPrefillInput}; `pasteKeys` names the keys that paste ({@link pasteKeysOf}).
 * @returns The sentence for the reader page, which also says that the clipboard was replaced: a question has no confirmation that could say so before. It stays on the page as the question's turn, so it also says what to do once the clipboard holds something else.
 * @throws When the page closed the question, the opened repository changed, the skill cannot be readied, or Codex or the clipboard did not answer.
 * @example
 * await handWikiQuestionToCodex({ query: '$codebook Answer this …', getCommands, runCommand, verifyStillValid, pasteKeys: '⌘V', signal, commandTimeoutMs: 5_000 })
 * // => { handoff: 'Codebook copied your question, which replaced what was on the clipboard, and opened Codex in VS Code. Paste it into a new chat there (⌘V) and press Enter; if something else is on the clipboard by then, ask here again first. The answer appears in that chat, not on this page.' }
 */
export async function handWikiQuestionToCodex(
  options: PanelQuestionPrefillInput & { pasteKeys: string },
): Promise<{ handoff: string }> {
  await options.verifyStillValid()
  await options.prepareSkill?.()
  const handOver = await runBoundedPanelHandOver({
    ...options,
    ...codexHandOverSteps(options.query, options.runCommand),
    validateContext: options.verifyStillValid,
    unavailableReason: (commands) =>
      canOpenCodex(commands)
        ? undefined
        : `The Codex extension of this window does not offer its command ${CODEX_NEW_CHAT_COMMAND} yet. ${ASK_IN_CODEX}`,
    failBeforeSend: (stepLabel) => ({
      outcome: 'failed',
      reason: `Codebook could not ${stepLabel} in Codex, so your question was not copied. ${ASK_IN_CODEX}`,
    }),
    failAtSend: (outcome) => ({
      outcome: 'failed',
      reason: `${describeFailedCopy('your question', outcome, options.commandTimeoutMs)}. ${ASK_IN_CODEX}`,
    }),
  })
  if (handOver.outcome === 'working')
    return {
      handoff: `Codebook copied your question, which replaced what was on the clipboard, and opened Codex in VS Code. Paste it into a new chat there (${options.pasteKeys}) and press Enter; if something else is on the clipboard by then, ask here again first. The answer appears in that chat, not on this page.`,
    }
  if (handOver.outcome === 'failed') throw new Error(handOver.reason)
  options.signal.throwIfAborted()
  throw new Error('The question was cancelled.')
}
