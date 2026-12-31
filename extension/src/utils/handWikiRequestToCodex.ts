import { CODEX_NEW_CHAT_COMMAND, CODEX_OPEN_COMMAND } from '../constants'

import { cutChatCause } from './cutChatCause'
import { failureBeforeDraft } from './draftHandOverFailures'
import {
  runBoundedPanelHandOver,
  type PanelHandOverOptions,
  type PanelWikiHandOver,
} from './runBoundedEditorCommand'
import { secondsText } from './secondsText'
import { thrownMessage } from './thrownMessage'
import { WIKI_RUN_KIND_WORDS } from './wikiRunKindWords'
import type { WikiRunKind } from './wikiUpdateRun'

/** Writes a text to the clipboard (`vscode.env.clipboard.writeText`). */
export type CopyText = (text: string) => PromiseLike<void>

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
 * Lists the two steps that bring a text to Codex: a new chat opens, then the text is copied.
 *
 * Why the clipboard: no command of the Codex extension takes a text, and its address `vscode://openai.chatgpt/?prompt=…` opens a chat with an empty box (Issue 559, seen with version 26.1218.102019). Why the chat first: a chat that does not open leaves the learner's clipboard as it was.
 * Called by the hand-over of a Wiki request ({@link handWikiRequestToCodex}) and of a page's question ({@link handWikiQuestionToCodex}).
 * @param text - The request or the question.
 * @param copyText - Writes the clipboard.
 * @returns The steps for {@link runBoundedPanelHandOver}; a Codex extension without the command for a new chat only opens its side bar.
 * @example await runBoundedPanelHandOver({ ...options, ...codexHandOverSteps(query, copyText) })
 */
export const codexHandOverSteps = (
  text: string,
  copyText: CopyText,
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
  finalStep: (): PromiseLike<void> => copyText(text),
})

/** Says whether this window's Codex extension offers a command that opens it; it offers none while it is still starting. @example canOpenCodex(['chatgpt.openSidebar']) // => true */
export const canOpenCodex = (commands: readonly string[]): boolean =>
  commands.includes(CODEX_NEW_CHAT_COMMAND) ||
  commands.includes(CODEX_OPEN_COMMAND)

/**
 * Opens a new Codex chat in this window and copies a Wiki generate or update request; the learner pastes and sends it.
 * Called by the extension's launch of a Wiki run whose host is `codex`, inside the window's guard over Codex.
 * @param options - See {@link PanelHandOverOptions}; `copyText` writes the clipboard, which is never read.
 * @returns `working` once the request is on the clipboard, `cancelled` on an abort, or `failed` with its sentence. A failure leaves no request that the learner could send, so none of them holds the next start back.
 * @example
 * await handWikiRequestToCodex({ query: '$codebook Update LLM Wiki …', runKind: 'update', getCommands, runCommand, copyText, signal, commandTimeoutMs: 5_000 })
 * // => { outcome: 'working' }
 */
export function handWikiRequestToCodex(
  options: PanelHandOverOptions & { copyText: CopyText },
): Promise<PanelWikiHandOver> {
  const { button } = WIKI_RUN_KIND_WORDS[options.runKind]
  return runBoundedPanelHandOver({
    ...options,
    ...codexHandOverSteps(options.query, options.copyText),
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
    failAtSend: (outcome) => ({
      outcome: 'failed',
      reason: `Codebook could not copy ${requestNameOf(options.runKind)} (${outcome.state === 'timed-out' ? `the clipboard did not answer within ${secondsText(options.commandTimeoutMs)}` : cutChatCause(thrownMessage(outcome.error))}), so Codex has no request to run. Press ${button} LLM Wiki again.`,
    }),
  })
}
