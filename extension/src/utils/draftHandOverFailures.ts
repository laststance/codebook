import { cutChatCause } from './cutChatCause'
import type {
  BoundedCommandOutcome,
  EditorCommandFailureState,
  PanelWikiHandOver,
} from './runBoundedEditorCommand'
import { secondsText } from './secondsText'
import { thrownMessage } from './thrownMessage'
import type { WikiDraftChat } from './wikiDraftChatOf'
import { WIKI_RUN_KIND_WORDS } from './wikiRunKindWords'
import type { WikiRunKind } from './wikiUpdateRun'

/** How a command that did not do its work ended. */
type FailedCommand = Extract<
  BoundedCommandOutcome,
  { state: EditorCommandFailureState }
>

/**
 * Words a failure that came before the command that places the draft ran, so nothing was placed; called by the hand-overs to Devin Local ({@link handWikiRequestToDevin}) and Claude Code ({@link handWikiRequestToClaude}).
 * @param chat - The chat the request was meant for.
 * @param stepLabel - The step that failed, as it follows "did not".
 * @param outcome - How the step's command ended.
 * @param timeoutMs - The bound of one command.
 * @param runKind - The kind of the run, which names the button to press again.
 * @returns The failed hand-over.
 * @example
 * failureBeforeDraft('Claude Code', 'list editor commands', { state: 'timed-out', wasInvoked: true }, 5_000, 'update')
 * // => { outcome: 'failed', reason: 'Claude Code did not list editor commands within 5 seconds, so nothing was placed in Claude Code. Check Claude Code, then press Update LLM Wiki again.' }
 */
export function failureBeforeDraft(
  chat: WikiDraftChat,
  stepLabel: string,
  outcome: FailedCommand,
  timeoutMs: number,
  runKind: WikiRunKind,
): Extract<PanelWikiHandOver, { outcome: 'failed' }> {
  const { button } = WIKI_RUN_KIND_WORDS[runKind]
  const lead =
    outcome.state === 'timed-out'
      ? `${chat} did not ${stepLabel} within ${secondsText(timeoutMs)}`
      : `${chat} could not ${stepLabel} (${cutChatCause(thrownMessage(outcome.error))})`
  return {
    outcome: 'failed',
    reason: `${lead}, so nothing was placed in ${chat}. Check ${chat}, then press ${button} LLM Wiki again.`,
  }
}

/**
 * Words a failure of the command that places the draft, after which the chat may still hold the request; called as {@link failureBeforeDraft} is.
 * @param chat - The chat the request went to.
 * @param outcome - How the command ended.
 * @param timeoutMs - The bound of one command.
 * @param runKind - The kind of the run, which names the button and its override.
 * @returns The failed hand-over, marked `mayBeReplacedLater`, so the run keeps its bounded reservation.
 * @example
 * failureAtDraft('Claude Code', { state: 'timed-out', wasInvoked: true }, 5_000, 'update').mayBeReplacedLater // => true
 */
export function failureAtDraft(
  chat: WikiDraftChat,
  outcome: FailedCommand,
  timeoutMs: number,
  runKind: WikiRunKind,
): Extract<PanelWikiHandOver, { outcome: 'failed' }> {
  const { noun, button } = WIKI_RUN_KIND_WORDS[runKind]
  const lead =
    outcome.state === 'timed-out'
      ? `${chat} did not confirm placing the ${noun} request within ${secondsText(timeoutMs)}.`
      : `${chat} reported an error while placing the ${noun} request (${cutChatCause(thrownMessage(outcome.error))}).`
  return {
    outcome: 'failed',
    reason: `${lead} Check ${chat}: if the request is there and you want to run it, press Enter there; if not, clear or stop it there and press ${button} LLM Wiki with ${button} anyway if Codebook still waits for it.`,
    mayBeReplacedLater: true,
  }
}
