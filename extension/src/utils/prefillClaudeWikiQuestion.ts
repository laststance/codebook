import { CLAUDE_SIDE_BAR_OPEN_COMMAND } from '../constants'

import {
  runBoundedPanelHandOver,
  type PanelQuestionPrefillInput,
} from './runBoundedEditorCommand'

/** What the reader page shows once the question waits in Claude Code; it claims no answer. */
const CLAUDE_QUESTION_READY_SENTENCE =
  'Your question is ready in Claude Code. Press Enter there. The answer appears in that chat, not on this page.'

/** The next step after a hand-over that failed. */
const ASK_IN_CLAUDE_CODE =
  'Open Claude Code and ask your question there with /codebook.'

/**
 * Puts a question from the browser Wiki into the prompt box of a new Claude Code session, for a VS Code window whose editor offers no model; the learner sends it.
 * Called by the reader's question callback in `extension.ts`, inside the window's guard over Claude Code.
 * @param options - The grounded question, the command registry and executor, the check that the window still owns the Wiki, the skill step, the page's abort and the bound of a command.
 * @returns The sentence for the reader page.
 * @throws When the page closed the question, the opened repository changed, the skill cannot be readied, or the command is missing, failed or did not return in time.
 * @example
 * await prefillClaudeWikiQuestion({ query: '/codebook Answer this …', getCommands, runCommand, verifyStillValid, signal, commandTimeoutMs: 5_000 })
 * // => { handoff: 'Your question is ready in Claude Code. Press Enter there. The answer appears in that chat, not on this page.' }
 */
export async function prefillClaudeWikiQuestion(
  options: PanelQuestionPrefillInput,
): Promise<{ handoff: string }> {
  await options.verifyStillValid()
  await options.prepareSkill?.()
  const handOver = await runBoundedPanelHandOver({
    ...options,
    validateContext: options.verifyStillValid,
    preSendSteps: () => [],
    finalStep: () =>
      options.runCommand(CLAUDE_SIDE_BAR_OPEN_COMMAND, {
        prompt: options.query,
      }),
    unavailableReason: (commands) =>
      commands.includes(CLAUDE_SIDE_BAR_OPEN_COMMAND)
        ? undefined
        : `The Claude Code extension of this window does not offer its command ${CLAUDE_SIDE_BAR_OPEN_COMMAND} yet. ${ASK_IN_CLAUDE_CODE}`,
    failBeforeSend: (stepLabel) => ({
      outcome: 'failed',
      reason: `Codebook could not ${stepLabel} in time. ${ASK_IN_CLAUDE_CODE}`,
    }),
    failAtSend: () => ({
      outcome: 'failed',
      reason: `Claude Code did not confirm placing the question; the draft may still appear there. Check Claude Code before you type or press Enter. ${ASK_IN_CLAUDE_CODE}`,
    }),
  })
  if (handOver.outcome === 'working')
    return { handoff: CLAUDE_QUESTION_READY_SENTENCE }
  if (handOver.outcome === 'failed') throw new Error(handOver.reason)
  options.signal.throwIfAborted()
  throw new Error('The question was cancelled.')
}
