import { noticeWithSetupStep } from './noticeWithSetupStep'
import type { NoticeSeverity } from './showPlainNotice'
import { SET_UP_AI_CHAT_COMMAND } from './startOverBy'

/** What the learner reads about the setup of one chat that VS Code gets from an extension of its own. */
export interface SideChatWords {
  /** The start of the warning for a refused setup; the reason follows it. */
  setUpRefused: string
  /** The start of the warning for a setup that could not follow this installation at window load; the reason follows it. */
  refreshRefused: string
  /** The end of that warning in a window without the chat's extension, where the setup command skips the chat and the removal command is hidden. */
  extensionGone: string
  /** The modal question of the removal: what goes, who else uses it and what stays. */
  removalQuestion: string
  /** The button that confirms it. */
  removalAction: string
  /** The warning when a Wiki skill step that does not end keeps the removal from starting. */
  removalStepRunning: string
}

/** The steps of one chat's setup, each with what it reads from the window bound to it. */
interface SideChatSteps {
  /** Whether this window has the chat's extension. */
  isInstalled: () => boolean
  /** Sets the chat up; answers the message for the learner's next step and the warnings that follow it. */
  setUp: () => Promise<{ ready: string; warnings: readonly string[] }>
  /** Brings an earlier setup to this installation, without a program of the chat. */
  refresh: () => Promise<unknown>
  /** Takes the setup away; answers what the learner reads about it. */
  remove: () => Promise<string>
}

/** What the setups of every such chat share of the window. */
interface SideChatWindow {
  /** Whether the editor is VS Code: Cursor, Devin Desktop and Antigravity have a standard chat of their own. */
  isVsCode: boolean
  /** Shows a notification. */
  showNotice: (severity: NoticeSeverity, message: string) => unknown
  /** Asks a modal question with one button; answers the pressed button. */
  askModal: (
    question: string,
    action: string,
  ) => PromiseLike<string | undefined>
  /** Ends the Wiki skill steps of this window; `false` when one did not end in time. */
  endWikiSkillSteps: () => Promise<boolean>
  /** Settles once every Set Up AI Chat run of this window so far has settled. */
  setupRunsSettled: () => Promise<void>
}

/** The setup of one chat as the window runs it, and what its Wiki requests ask about a removal. */
interface SideChatSetup {
  setUpIfInstalled: () => Promise<void>
  refreshAtLoad: () => Promise<void>
  remove: () => Promise<void>
  /** How many removals the learner confirmed in this window; a Wiki request compares it with its own start, so its skill step never installs again what was just removed. */
  removalsBegun: () => number
  /** Whether a confirmed removal still runs. */
  isRemoving: () => boolean
}

/**
 * Makes the setup, the refresh at window load and the removal of one chat that VS Code gets from an extension of its own, in the order and with the notices that all such chats share.
 * Called by {@link activate} once for the Claude Code extension and once for the Codex extension.
 * @param words - See {@link SideChatWords}.
 * @param steps - See {@link SideChatSteps}.
 * @param window - See {@link SideChatWindow}.
 * @returns
 * - `setUpIfInstalled`: never rejects. A refusal is one warning, so it neither fails the setup of the chat before it nor stops the one after it
 * - `refreshAtLoad`: never rejects; does nothing outside VS Code. It also runs without the chat's extension, because the chat's command line program uses the same files
 * - `remove`: asks first; then ends the Wiki skill steps and waits for every running setup, so that the removal is the last step
 * @example
 * const codexSetup = createSideChatSetup(CODEX_WORDS, { isInstalled, setUp, refresh, remove }, window)
 * await codexSetup.setUpIfInstalled() // shows the ready message in a window with the Codex extension, and nothing in another
 */
export function createSideChatSetup(
  words: SideChatWords,
  steps: SideChatSteps,
  window: SideChatWindow,
): SideChatSetup {
  let removalsBegun = 0
  let removalsInFlight = 0
  const noticeOf = (whatHappened: string, error: unknown): string =>
    noticeWithSetupStep(
      whatHappened,
      error,
      `Run ${SET_UP_AI_CHAT_COMMAND} again.`,
    )
  return {
    removalsBegun: () => removalsBegun,
    isRemoving: () => removalsInFlight > 0,
    setUpIfInstalled: async (): Promise<void> => {
      if (!steps.isInstalled()) return
      try {
        const { ready, warnings } = await steps.setUp()
        void window.showNotice('information', ready)
        for (const warning of warnings)
          void window.showNotice('warning', warning)
      } catch (error) {
        void window.showNotice('warning', noticeOf(words.setUpRefused, error))
      }
    },
    refreshAtLoad: async (): Promise<void> => {
      if (!window.isVsCode) return
      try {
        await steps.refresh()
      } catch (error) {
        const notice = noticeOf(words.refreshRefused, error)
        void window.showNotice(
          'warning',
          steps.isInstalled() ? notice : `${notice} ${words.extensionGone}`,
        )
      }
    },
    remove: async (): Promise<void> => {
      if (!window.isVsCode)
        throw new Error('This command is available in VS Code only.')
      const choice = await window.askModal(
        words.removalQuestion,
        words.removalAction,
      )
      if (choice !== words.removalAction) return
      removalsInFlight += 1
      try {
        // A Wiki skill step that still runs holds the removal's place in the setup's order: it is ended first, and one that does not settle leaves everything in place.
        if (!(await window.endWikiSkillSteps())) {
          void window.showNotice('warning', words.removalStepRunning)
          return
        }
        removalsBegun += 1
        // An earlier setup queues this chat's step only after the steps of the chats before it; that step would then install again what this removal took away.
        await window.setupRunsSettled()
        void window.showNotice('information', await steps.remove())
      } finally {
        removalsInFlight -= 1
      }
    },
  }
}
