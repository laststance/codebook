import {
  CODEX_COPY_STEP,
  CODEX_NEW_CHAT_COMMAND,
  CODEX_OPEN_COMMAND,
} from '../constants'

import { cutChatCause } from './cutChatCause'
import { failureBeforeDraft } from './draftHandOverFailures'
import {
  runBoundedEditorCommand,
  runBoundedPanelHandOver,
  type BoundedCommandOutcome,
  type EditorCommandFailureState,
  type PanelHandOverOptions,
  type PanelWikiHandOver,
} from './runBoundedEditorCommand'
import { secondsText } from './secondsText'
import { sleepUntilAborted } from './sleepUntilAborted'
import { thrownMessage } from './thrownMessage'
import { WIKI_RUN_KIND_WORDS } from './wikiRunKindWords'
import type { WikiRunKind } from './wikiUpdateRun'

/** Names a request as the sentences before and after the hand-over do. @example requestNameOf('generate') // => 'the generate request' */
const requestNameOf = (runKind: WikiRunKind): string =>
  runKind === 'generate' ? 'the generate request' : 'the update request'

/**
 * Words where a Wiki request goes when the learner chose Codex, before they confirm.
 * Called by the confirmations of Generate LLM Wiki and of the browser's Update LLM Wiki.
 * @param runKind - Whether the confirmation is for a generation or an update.
 * @param pasteKeys - The keys that paste on the learner's computer ({@link pasteKeysOf}).
 * @returns That the clipboard is replaced, that Codex opens, and the two steps that are the learner's.
 * @example
 * describeCodexWikiHandOver('update', '⌘V')
 * // => 'Codebook copies the update request for this project to the clipboard, which replaces what is there, and opens Codex. Paste it into a new chat there (⌘V) and press Enter to start it; your other Codex chats stay in the history.'
 */
export const describeCodexWikiHandOver = (
  runKind: WikiRunKind,
  pasteKeys: string,
): string =>
  `Codebook copies ${requestNameOf(runKind)} for this project to the clipboard, which replaces what is there, and opens Codex. Paste it into a new chat there (${pasteKeys}) and press Enter to start it; your other Codex chats stay in the history.`

/**
 * Words what the learner does once a Wiki request is on the clipboard and Codex is open.
 * Called by {@link activate} for the notice right after {@link handWikiRequestToCodex} ended as `working`.
 * @param runKind - Whether the request is for a generation or an update.
 * @param pasteKeys - The keys that paste on the learner's computer ({@link pasteKeysOf}).
 * @returns The sentence. It says that the clipboard was replaced, because an update from the Command Palette or the LLM Wiki view asks for no confirmation that could say so before.
 * @example codexPasteNotice('generate', 'Ctrl+V') // => 'Codebook copied the generate request, which replaced what was on the clipboard, and opened Codex. Paste it into a new chat there (Ctrl+V) and press Enter to start it.'
 */
export const codexPasteNotice = (
  runKind: WikiRunKind,
  pasteKeys: string,
): string =>
  `Codebook copied ${requestNameOf(runKind)}, which replaced what was on the clipboard, and opened Codex. Paste it into a new chat there (${pasteKeys}) and press Enter to start it.`

/**
 * Words what the learner does once the request of a run that goes on was copied once more.
 * Called by {@link copyCodexRequestAgain}.
 * @param runKind - Whether the request is for a generation or an update.
 * @param pasteKeys - The keys that paste on the learner's computer ({@link pasteKeysOf}).
 * @returns The sentence. It says that the clipboard was replaced, and keeps a learner who already sent the request from sending it twice.
 * @example codexCopiedAgainNotice('update', '⌘V') // => 'Codebook copied the update request again, which replaced what was on the clipboard. If you have not sent it yet, paste it into a new Codex chat (⌘V) and press Enter to start it.'
 */
const codexCopiedAgainNotice = (
  runKind: WikiRunKind,
  pasteKeys: string,
): string =>
  `Codebook copied ${requestNameOf(runKind)} again, which replaced what was on the clipboard. If you have not sent it yet, paste it into a new Codex chat (${pasteKeys}) and press Enter to start it.`

/** How a copy that did not end well ended. */
type FailedCopy = Extract<
  BoundedCommandOutcome,
  { state: EditorCommandFailureState }
>

/**
 * Says what became of a copy that did not end well, for the request of a run and for a page's question alike.
 * Why: a write of the clipboard cannot be taken back, so one that did not answer in time may still land and replace what the learner copied since.
 * @param textName - What was copied, as `the update request` or `your question`.
 * @param outcome - How the copy ended.
 * @param timeoutMs - The bound of the copy.
 * @returns A clause without its full stop.
 * @example describeFailedCopy('your question', { state: 'timed-out', wasInvoked: true }, 5_000) // => 'The clipboard did not answer within 5 seconds, so your question may still arrive there and replace what you copied since'
 */
export const describeFailedCopy = (
  textName: string,
  outcome: FailedCopy,
  timeoutMs: number,
): string =>
  outcome.state === 'timed-out'
    ? `The clipboard did not answer within ${secondsText(timeoutMs)}, so ${textName} may still arrive there and replace what you copied since`
    : `Codebook could not copy ${textName} (${cutChatCause(thrownMessage(outcome.error))})`

/**
 * Lists the two steps that bring a text to Codex: a new chat opens, then the text is copied.
 *
 * Why the clipboard: no command of the Codex extension takes a text, and its address `vscode://openai.chatgpt/?prompt=…` opens a chat with an empty box (Issue 559, seen with version 26.1218.102019). Why the chat first: a command that fails or does not answer leaves the learner's clipboard as it was. A command that answers is no proof that Codex is shown ({@link CODEX_NEW_CHAT_COMMAND}).
 * Called by the hand-over of a Wiki request ({@link handWikiRequestToCodex}) and of a page's question ({@link handWikiQuestionToCodex}).
 * @param text - The request or the question.
 * @param runCommand - Runs a step under the guard over Codex, the copy too ({@link CODEX_COPY_STEP}).
 * @returns The steps for {@link runBoundedPanelHandOver}; a Codex extension without the command for a new chat only opens its side bar.
 * @example await runBoundedPanelHandOver({ ...options, ...codexHandOverSteps(query, options.runCommand) })
 */
export const codexHandOverSteps = (
  text: string,
  runCommand: PanelHandOverOptions['runCommand'],
): Pick<
  Parameters<typeof runBoundedPanelHandOver>[0],
  'preSendSteps' | 'finalStep'
> => ({
  preSendSteps: (commands) => [
    {
      command: commands.includes(CODEX_NEW_CHAT_COMMAND)
        ? CODEX_NEW_CHAT_COMMAND
        : CODEX_OPEN_COMMAND,
      args: [],
      stepLabel: 'open a chat',
    },
  ],
  finalStep: () => runCommand(CODEX_COPY_STEP, text),
})

/** Says whether this window's Codex extension offers a command that opens it; it offers none while it is still starting. @example canOpenCodex(['chatgpt.openSidebar']) // => true */
export const canOpenCodex = (commands: readonly string[]): boolean =>
  commands.includes(CODEX_NEW_CHAT_COMMAND) ||
  commands.includes(CODEX_OPEN_COMMAND)

/**
 * Opens a new Codex chat in this window and copies a Wiki generate or update request; the learner pastes and sends it.
 * Called by the extension's launch of a Wiki run whose host is `codex`, inside the window's guard over Codex.
 * @param options - See {@link PanelHandOverOptions}; the clipboard is written, never read.
 * @returns `working` once the request is on the clipboard, `cancelled` on an abort, or `failed` with its sentence. Only a copy that did not answer in time can still give the learner a request to send, so it alone holds the next start back (`mayBeReplacedLater`).
 * @example
 * await handWikiRequestToCodex({ query: '$codebook Update LLM Wiki …', runKind: 'update', getCommands, runCommand, signal, commandTimeoutMs: 5_000 })
 * // => { outcome: 'working' }
 */
export function handWikiRequestToCodex(
  options: PanelHandOverOptions,
): Promise<PanelWikiHandOver> {
  const { button } = WIKI_RUN_KIND_WORDS[options.runKind]
  return runBoundedPanelHandOver({
    ...options,
    ...codexHandOverSteps(options.query, options.runCommand),
    unavailableReason: (commands) =>
      canOpenCodex(commands)
        ? undefined
        : `The Codex extension of this window does not offer its command ${CODEX_NEW_CHAT_COMMAND} yet, so nothing was copied for Codex. Open Codex once, then try again.`,
    failBeforeSend: (stepLabel, outcome) =>
      failureBeforeDraft(
        'Codex',
        stepLabel,
        outcome,
        options.commandTimeoutMs,
        options.runKind,
      ),
    failAtSend: (outcome) => {
      const copyEnd = describeFailedCopy(
        requestNameOf(options.runKind),
        outcome,
        options.commandTimeoutMs,
      )
      return outcome.state === 'timed-out'
        ? {
            outcome: 'failed',
            reason: `${copyEnd}. If it does, you can paste it into a new Codex chat; if not, press ${button} LLM Wiki again, then ${button} anyway if Codebook still waits for Codex.`,
            mayBeReplacedLater: true,
          }
        : {
            outcome: 'failed',
            reason: `${copyEnd}, so Codex has no request to run. Press ${button} LLM Wiki again.`,
          }
    },
  })
}

/**
 * Copies the request of a run that goes on once more, without opening a chat: the learner may have one open, or have copied something else before they pasted it.
 * Called by {@link activate} inside the window's guard over Codex, for a press of Generate, Update or Copy Request Again while the request waits to be pasted.
 * @param options - The request, the kind of its run, whether the skill that the request names was removed since the run began, the guard's executor, the bound of the copy and the keys that paste.
 * @returns The notice for the learner, and whether the request is on the clipboard now.
 * @example
 * await copyCodexRequestAgain({ query: '$codebook Update LLM Wiki …', runKind: 'update', isSkillRemoved: false, runCommand, commandTimeoutMs: 5_000, pasteKeys: '⌘V' })
 * // => { isCopied: true, message: 'Codebook copied the update request again, which replaced what was on the clipboard. …' }
 */
export async function copyCodexRequestAgain(
  options: Pick<
    PanelHandOverOptions,
    'query' | 'runKind' | 'runCommand' | 'commandTimeoutMs'
  > & { isSkillRemoved: boolean; pasteKeys: string },
): Promise<{ isCopied: boolean; message: string }> {
  // This run never copies again after a removal, so the way back is a new run, whose start places the skill.
  if (options.isSkillRemoved) {
    const { button } = WIKI_RUN_KIND_WORDS[options.runKind]
    return {
      isCopied: false,
      message: `Codebook did not copy ${requestNameOf(options.runKind)} again: it needs the Codex skill, whose removal you started in this window. Press Stop watching in the editor’s status bar, then ${button} LLM Wiki, and ${button} anyway if Codebook still waits for Codex: that places the skill again and makes a new request.`,
    }
  }
  const copied = await runBoundedEditorCommand(
    () => options.runCommand(CODEX_COPY_STEP, options.query),
    {
      timeoutMs: options.commandTimeoutMs,
      // The copy cannot be taken back, so a run that is stopped meanwhile does not end the wait for it.
      signal: new AbortController().signal,
      sleep: sleepUntilAborted,
    },
  )
  if (copied.state === 'timed-out' || copied.state === 'threw')
    return {
      isCopied: false,
      message: `${describeFailedCopy(requestNameOf(options.runKind), copied, options.commandTimeoutMs)}. Press Copy Request Again in a moment.`,
    }
  return {
    isCopied: true,
    message: codexCopiedAgainNotice(options.runKind, options.pasteKeys),
  }
}
