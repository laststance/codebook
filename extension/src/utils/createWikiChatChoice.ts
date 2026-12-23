import type * as vscode from 'vscode'

import {
  CLAUDE_PROMPT_MIN_VERSION,
  WIKI_CHAT_SESSION_START_TIMEOUT_MS,
  WIKI_CHAT_SETTING_KEY,
} from '../constants'

import { isNewerExtensionVersion } from './isNewerExtensionVersion'
import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin } from './waitWithin'

/** The chat of a VS Code window that gets Codebook's LLM Wiki requests, as the setting `codebook.wikiChat` names it. */
type WikiChat = 'copilot' | 'claude-code'

/** Tells whether a value of the setting names a chat; `ask`, an unknown value and no value do not. @example isWikiChat('ask') // => false */
const isWikiChat = (setting: unknown): setting is WikiChat =>
  setting === 'copilot' || setting === 'claude-code'

/** What the choice asks of the window. */
interface WikiChatChoiceOptions {
  editor: Pick<typeof vscode, 'workspace' | 'window' | 'ConfigurationTarget'> &
    Partial<Pick<typeof vscode, 'lm'>>
  /** The system this window's extensions run on. */
  platform: NodeJS.Platform
  /** The version of the Claude Code extension in this window; `undefined` when it is not installed or turned off. */
  readClaudeVersion: () => string | undefined
  /** Whether Codebook already placed its skill for Claude Code ({@link hasInstalledClaudeSkill}): the sign that the learner uses Codebook there, too. */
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
 * The question comes once: the answer is kept in the setting `codebook.wikiChat`, in the settings (the user's or the workspace's) that asked for the question, where the learner can change it. Set Up AI Chat always prepares both chats in one run, so the chat set up last says nothing about the one they use.
 * Called once by {@link activate}.
 * @param options - The editor API and the two looks at the Claude Code setup.
 * @returns
 * - `choose`: the chat for one generation or update, asked for only when both are set up and none was chosen before; `undefined` when the learner dismissed the question. A chosen chat is named ready or not: the caller refuses with the reason instead of sending the request elsewhere
 * - `chooseWithoutModel`: the chat for a question of the reader page, whose caller found that the editor offers no model. Copilot Chat cannot answer then, so this never asks and lists no models again
 * - `claudeRefusal`: why Claude Code cannot take a request in this window now, with the next step; `undefined` when it can
 * @example
 * const wikiChatChoice = createWikiChatChoice({ editor: vscode, platform: process.platform, readClaudeVersion, isClaudeSkillInstalled })
 * await wikiChatChoice.choose() // => 'copilot' in a window without the Claude Code extension
 */
export function createWikiChatChoice(options: WikiChatChoiceOptions): {
  choose: () => Promise<WikiChat | undefined>
  chooseWithoutModel: () => WikiChat
  claudeRefusal: () => string | undefined
} {
  const { editor } = options
  const configuration = (): vscode.WorkspaceConfiguration =>
    editor.workspace.getConfiguration('codebook')
  // The learner's answers while the setting could not be written, so the window does not ask again.
  const unsavedPicks: WikiChat[] = []
  const claudeRefusal = (): string | undefined => {
    if (options.platform === 'win32')
      return `Codebook uses the Claude Code extension on macOS and Linux only in this version. Set codebook.${WIKI_CHAT_SETTING_KEY} to copilot.`
    const version = options.readClaudeVersion()
    if (version === undefined)
      return `Codebook sends LLM Wiki requests to Claude Code, but the Claude Code extension is not installed or is turned off in this window. Install it, ${OR_COPILOT}`
    // An older extension opens its side bar and leaves the prompt box empty.
    if (isNewerExtensionVersion(CLAUDE_PROMPT_MIN_VERSION, version))
      return `Codebook can fill the prompt box of the Claude Code extension from its version ${CLAUDE_PROMPT_MIN_VERSION} on, and this window has ${version}. Update that extension, ${OR_COPILOT}`
    return undefined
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
  /** Asks the learner and keeps the answer where the question came from: a workspace that sets `ask` would ask again at every request if its answer went to the user settings, and would change the chat of every other project. */
  const pick = async (): Promise<WikiChat | undefined> => {
    const isAskedByWorkspace =
      configuration().inspect(WIKI_CHAT_SETTING_KEY)?.workspaceValue !==
      undefined
    const picked = await editor.window.showQuickPick(CHAT_ITEMS, {
      title: 'Which chat writes the LLM Wiki?',
      placeHolder: `Codebook keeps your answer in the ${isAskedByWorkspace ? 'workspace' : 'user'} setting codebook.${WIKI_CHAT_SETTING_KEY}.`,
    })
    if (!picked) return undefined
    try {
      await configuration().update(
        WIKI_CHAT_SETTING_KEY,
        picked.chat,
        isAskedByWorkspace
          ? editor.ConfigurationTarget.Workspace
          : editor.ConfigurationTarget.Global,
      )
    } catch {
      // A settings file that cannot be written must not stop the run the learner asked for.
      unsavedPicks.push(picked.chat)
    }
    return picked.chat
  }
  /** The chat the learner chose before, by the setting or by an answer that could not be written there. */
  const chosenBefore = (): WikiChat | undefined => {
    const setting = configuration().get<unknown>(WIKI_CHAT_SETTING_KEY)
    return isWikiChat(setting) ? setting : unsavedPicks.at(-1)
  }
  const chooseWithoutModel = (): WikiChat =>
    chosenBefore() ??
    (claudeRefusal() === undefined ? 'claude-code' : 'copilot')
  return {
    claudeRefusal,
    chooseWithoutModel,
    choose: async () => {
      const chosen = chosenBefore()
      if (chosen) return chosen
      if (claudeRefusal() !== undefined) return 'copilot'
      if (!(await hasEditorModel())) return 'claude-code'
      // Copilot Chat can answer, and Codebook was never set up for Claude Code: nothing to ask. A receipt that cannot be read is no setup.
      return (await options.isClaudeSkillInstalled().catch(() => false))
        ? pick()
        : 'copilot'
    },
  }
}
