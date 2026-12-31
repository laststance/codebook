import type * as vscode from 'vscode'

import {
  WIKI_CHAT_SESSION_START_TIMEOUT_MS,
  WIKI_CHAT_SETTING_KEY,
} from '../constants'

import { sleepUntilAborted } from './sleepUntilAborted'
import { waitWithin } from './waitWithin'
import type { WikiUpdateHost } from './wikiUpdateRun'

/** Each chat of a VS Code window that can get Codebook's LLM Wiki requests, by its name in the setting `codebook.wikiChat`, with the host that a run in it has. */
export const WIKI_CHAT_HOSTS = {
  copilot: 'vscode',
  'claude-code': 'claude',
  codex: 'codex',
} as const satisfies Record<string, WikiUpdateHost>

/** A chat of a VS Code window, as the setting `codebook.wikiChat` names it. */
type WikiChat = keyof typeof WIKI_CHAT_HOSTS

/** Tells whether a value of the setting names a chat; `ask`, an unknown value and no value do not. @example isWikiChat('ask') // => false */
const isWikiChat = (setting: unknown): setting is WikiChat =>
  typeof setting === 'string' && Object.hasOwn(WIKI_CHAT_HOSTS, setting)

/** A chat of an extension of its own, beside Copilot Chat. */
export interface SideWikiChat {
  chat: Exclude<WikiChat, 'copilot'>
  /** The chat as the question lists it, with what Codebook does there. */
  item: vscode.QuickPickItem
  /** Says why the chat cannot take a request in this window now, with the next step; `undefined` when it can. */
  refusal: () => string | undefined
  /** Whether Codebook already placed its skill for the chat: the sign that the learner uses Codebook there, too. */
  isSkillInstalled: () => Promise<boolean>
}

/** What the choice asks of the window. */
interface WikiChatChoiceOptions {
  editor: Pick<typeof vscode, 'workspace' | 'window' | 'ConfigurationTarget'> &
    Partial<Pick<typeof vscode, 'lm'>>
  /** The chats beside Copilot Chat, in the order of the question. */
  sideChats: readonly SideWikiChat[]
}

/** The end of every refusal of a side chat: the way back to Copilot Chat. */
export const OR_COPILOT = `or set codebook.${WIKI_CHAT_SETTING_KEY} to copilot.`

/** Copilot Chat as the question lists it, after the side chats. */
const COPILOT_ITEM: vscode.QuickPickItem = {
  label: 'Copilot Chat',
  description: 'sends the request to a new chat',
}

/**
 * Makes the choice between Copilot Chat and the chats of other extensions for this window's LLM Wiki requests.
 * The question comes once: the answer is kept in the setting `codebook.wikiChat`, in the settings (the user's or the workspace's) that asked for the question, where the learner can change it. Set Up AI Chat always prepares every chat in one run, so the chat set up last says nothing about the one they use.
 * Called once by {@link activate}.
 * @param options - See {@link WikiChatChoiceOptions}.
 * @returns
 * - `choose`: the chat for one generation or update: the chosen one, else the one that is ready, and the answer to a question where several are; `undefined` when the learner dismissed it. A chosen chat is named ready or not: the caller refuses with the reason instead of sending the request elsewhere
 * - `chooseWithoutModel`: the chat for a question of the reader page, whose caller found that the editor offers no model. The learner looks at the browser then, so this never asks: `undecided` when several chats could take it. It lists no models again
 * - `expected`: the chat whose request a sentence quotes; it never asks. Where several chats could get the request it is Copilot Chat if that has a model, whose request the Claude Code extension knows too, else Codex, whose request names its chat
 * - `refusalOf`: why a chat cannot take a request in this window now, with the next step; `undefined` when it can
 * @example
 * const wikiChatChoice = createWikiChatChoice({ editor: vscode, sideChats: [claudeWikiChat(claude), codexWikiChat(codex)] })
 * await wikiChatChoice.choose() // => 'copilot' in a window without another chat
 */
export function createWikiChatChoice(options: WikiChatChoiceOptions): {
  choose: () => Promise<WikiChat | undefined>
  chooseWithoutModel: () => Promise<WikiChat | 'undecided'>
  expected: () => Promise<WikiChat>
  refusalOf: (chat: WikiChat) => string | undefined
} {
  const { editor, sideChats } = options
  const configuration = (): vscode.WorkspaceConfiguration =>
    editor.workspace.getConfiguration('codebook')
  // The learner's answers while the setting could not be written, so the window does not ask again.
  const unsavedPicks: WikiChat[] = []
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
  /**
   * Lists the chats that could get a request while none is chosen: those that are ready, which is Copilot Chat with a model and a side chat with Codebook's skill; without one, every side chat that could be made ready; and Copilot Chat where there is no side chat at all.
   * @param isCopilotReady - Looks for a model; asked only where a side chat stands beside Copilot Chat.
   */
  const candidates = async (
    isCopilotReady: () => Promise<boolean>,
  ): Promise<WikiChat[]> => {
    const usable = sideChats.filter((side) => side.refusal() === undefined)
    if (usable.length === 0) return ['copilot']
    const ready: WikiChat[] = []
    for (const side of usable) {
      // A receipt that cannot be read is no setup.
      if (await side.isSkillInstalled().catch(() => false))
        ready.push(side.chat)
    }
    if (await isCopilotReady()) ready.push('copilot')
    return ready.length > 0 ? ready : usable.map((side) => side.chat)
  }
  /** Asks the learner and keeps the answer where the question came from: a workspace that sets `ask` would ask again at every request if its answer went to the user settings, and would change the chat of every other project. */
  const pick = async (
    chats: readonly WikiChat[],
  ): Promise<WikiChat | undefined> => {
    const isAskedByWorkspace =
      configuration().inspect(WIKI_CHAT_SETTING_KEY)?.workspaceValue !==
      undefined
    const items = [
      ...sideChats.map(({ item, chat }) => ({ ...item, chat })),
      { ...COPILOT_ITEM, chat: 'copilot' as const },
    ].filter(({ chat }) => chats.includes(chat))
    const picked = await editor.window.showQuickPick(items, {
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
  /** The one chat that a list of candidates leaves; `undefined` where the learner has to say. */
  const onlyOne = (chats: readonly WikiChat[]): WikiChat | undefined =>
    chats.length === 1 ? chats[0] : undefined
  return {
    refusalOf: (chat) =>
      sideChats.find((side) => side.chat === chat)?.refusal(),
    chooseWithoutModel: async () =>
      chosenBefore() ??
      onlyOne(await candidates(async () => false)) ??
      'undecided',
    // The last candidate is Copilot Chat where it is ready, else the last side chat.
    expected: async () =>
      chosenBefore() ?? (await candidates(hasEditorModel)).at(-1) ?? 'copilot',
    choose: async () => {
      const chosen = chosenBefore()
      if (chosen) return chosen
      const chats = await candidates(hasEditorModel)
      return onlyOne(chats) ?? pick(chats)
    },
  }
}
