import type * as vscode from 'vscode'

import {
  CLAUDE_PROMPT_MIN_VERSION,
  WIKI_CHAT_SESSION_START_TIMEOUT_MS,
  WIKI_CHAT_SETTING_KEY,
} from '../constants'

import { isNewerExtensionVersion } from './isNewerExtensionVersion'
import { resolveWikiChat, type WikiChat } from './resolveWikiChat'
import { sleepUntilAborted } from './sleepUntilAborted'
import { SET_UP_AI_CHAT_COMMAND } from './startOverBy'
import { waitWithin } from './waitWithin'

/** What the choice asks of the window. */
interface WikiChatChoiceOptions {
  editor: Pick<typeof vscode, 'workspace' | 'window' | 'ConfigurationTarget'> &
    Partial<Pick<typeof vscode, 'lm'>>
  /** The version of the Claude Code extension in this window; `undefined` when it is not installed or turned off. */
  readClaudeVersion: () => string | undefined
  /** Whether Codebook's managed skill stands for Claude Code ({@link hasInstalledClaudeSkill}). */
  isClaudeSkillInstalled: () => Promise<boolean>
}

/** The end of every refusal: the way back to Copilot Chat. */
const OR_COPILOT = `or set codebook.${WIKI_CHAT_SETTING_KEY} to copilot.`

/** The two chats as the question lists them, each with what Codebook does there. */
const CHAT_ITEMS: ReadonlyArray<vscode.QuickPickItem & { chat: WikiChat }> = [
  {
    label: 'Claude Code',
    description: 'fills the prompt box of a new session; you press Enter',
    chat: 'claude-code',
  },
  {
    label: 'Copilot Chat',
    description: 'sends the request to a new chat',
    chat: 'copilot',
  },
]

/**
 * Makes the choice between Copilot Chat and the Claude Code extension for this window's LLM Wiki requests.
 * The question comes once: the answer is kept in the user setting `codebook.wikiChat`, where the learner can change it. Set Up AI Chat always prepares both chats in one run, so the chat set up last says nothing about the one they use.
 * Called once by {@link activate}.
 * @param options - The editor API and the two looks at the Claude Code setup.
 * @returns
 * - `choose`: the chat for one request ({@link resolveWikiChat}); `undefined` when the learner dismissed the question
 * - `claudeRefusal`: why Claude Code cannot take a request in this window now, with the next step; `undefined` when it can
 * @example
 * const wikiChatChoice = createWikiChatChoice({ editor: vscode, readClaudeVersion, isClaudeSkillInstalled })
 * await wikiChatChoice.choose() // => 'copilot' in a window without the Claude Code extension
 */
export function createWikiChatChoice(options: WikiChatChoiceOptions): {
  choose: () => Promise<WikiChat | undefined>
  claudeRefusal: () => Promise<string | undefined>
} {
  const { editor } = options
  // The learner's answers while the setting could not be written, so the window does not ask again.
  const unsavedPicks: WikiChat[] = []
  const claudeRefusal = async (): Promise<string | undefined> => {
    const version = options.readClaudeVersion()
    if (version === undefined)
      return `Codebook sends LLM Wiki requests to Claude Code, but the Claude Code extension is not installed or is turned off in this window. Install it, ${OR_COPILOT}`
    // An older extension opens its side bar and leaves the prompt box empty.
    if (isNewerExtensionVersion(CLAUDE_PROMPT_MIN_VERSION, version))
      return `Codebook can fill the prompt box of the Claude Code extension from its version ${CLAUDE_PROMPT_MIN_VERSION} on, and this window has ${version}. Update that extension, ${OR_COPILOT}`
    // A receipt that cannot be read is no usable setup; Set Up AI Chat names what is wrong with it.
    return (await options.isClaudeSkillInstalled().catch(() => false))
      ? undefined
      : `Codebook's skill is not set up for the Claude Code extension. Run ${SET_UP_AI_CHAT_COMMAND}, then try again, ${OR_COPILOT}`
  }
  /** Says whether the editor offers a model; a list that does not come in time counts as one, so the learner is asked. */
  const hasEditorModel = async (): Promise<boolean> => {
    if (!editor.lm?.selectChatModels) return false
    const models = await waitWithin(
      Promise.resolve(editor.lm.selectChatModels()).catch(() => []),
      {
        timeoutMs: WIKI_CHAT_SESSION_START_TIMEOUT_MS,
        signal: new AbortController().signal,
        sleep: sleepUntilAborted,
      },
    )
    return models === undefined || models.length > 0
  }
  const pick = async (): Promise<WikiChat | undefined> => {
    const unsavedPick = unsavedPicks.at(-1)
    if (unsavedPick) return unsavedPick
    const picked = await editor.window.showQuickPick(CHAT_ITEMS, {
      title: 'Which chat writes the LLM Wiki?',
      placeHolder: `Codebook keeps your answer in the setting codebook.${WIKI_CHAT_SETTING_KEY}.`,
    })
    if (!picked) return undefined
    try {
      await editor.workspace
        .getConfiguration('codebook')
        .update(
          WIKI_CHAT_SETTING_KEY,
          picked.chat,
          editor.ConfigurationTarget.Global,
        )
    } catch {
      // A settings file that cannot be written must not stop the run the learner asked for.
      unsavedPicks.push(picked.chat)
    }
    return picked.chat
  }
  return {
    claudeRefusal,
    choose: () =>
      resolveWikiChat({
        setting: editor.workspace
          .getConfiguration('codebook')
          .get<unknown>(WIKI_CHAT_SETTING_KEY),
        isClaudeReady: async () => (await claudeRefusal()) === undefined,
        hasEditorModel,
        pick,
      }),
  }
}
