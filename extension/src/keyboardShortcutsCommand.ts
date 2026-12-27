import type * as vscode from 'vscode'

import { SET_CONTEXT_COMMAND, SHOW_OBSERVED_MOMENTS_COMMAND } from './constants'
import type { SavedStudyProfile } from './nodeHistoryRepository'
import {
  CLEAR_SEARCH_DESCRIPTION,
  itemsForQuery,
  KEYBOARD_SHORTCUTS_TITLE,
  keyboardShortcutItems,
  type ShortcutListItem,
} from './utils/keyboardShortcutItems'
import { showPlainNotice } from './utils/showPlainNotice'

/** The command id of the Keyboard shortcuts list; the keybinding, the title controls and the palette entry name it. */
export const SHOW_KEYBOARD_SHORTCUTS_COMMAND = 'codebook.showKeyboardShortcuts'
/** The command id of Escape in a list that gives the keyboard back itself; its keybinding holds only while {@link LIST_RETURNS_KEYBOARD_CONTEXT} is set. */
export const CLOSE_KEYBOARD_SHORTCUTS_COMMAND =
  'codebook.closeKeyboardShortcuts'
/** The editor's context key that is set while such a list is open. */
const LIST_RETURNS_KEYBOARD_CONTEXT = 'codebook.shortcutListReturnsKeyboard'
/** The focus commands of the two views whose **?** opens this list. The editor gives the keyboard back to an editor's page and to its own views, but not to the page of a view (VS Code 1.151.1): there it goes to the active editor. */
export const SHORTCUT_LIST_VIEWS = {
  strip: SHOW_OBSERVED_MOMENTS_COMMAND,
  summary: 'codebook.learningSummary.focus',
} as const
/** The placeholder of the list's search box. */
const SEARCH_PLACEHOLDER = 'Search shortcuts'
/** The tooltip of the title button that closes the list. */
const CLOSE_BUTTON_TOOLTIP = 'Close keyboard shortcuts'
/** The tooltip of the title button that opens the Keyboard Shortcuts editor on this command. */
const CURRENT_BINDINGS_BUTTON_TOOLTIP = 'Show current key bindings'
/** The editor command that opens the Keyboard Shortcuts editor, given a query. */
const OPEN_KEYBINDINGS_COMMAND = 'workbench.action.openGlobalKeybindings'

/** The members of the editor's QuickPick the list touches. */
export type KeyboardShortcutsQuickPick = Pick<
  vscode.QuickPick<vscode.QuickPickItem>,
  | 'title'
  | 'placeholder'
  | 'items'
  | 'buttons'
  | 'value'
  | 'selectedItems'
  | 'show'
  | 'hide'
  | 'dispose'
  | 'onDidChangeValue'
  | 'onDidAccept'
  | 'onDidTriggerButton'
  | 'onDidHide'
>

/** The slice of the editor API the list uses; the real `vscode` satisfies it and a test supplies a small stand-in. */
export interface KeyboardShortcutsEditor {
  window: Pick<
    typeof vscode.window,
    'showInformationMessage' | 'showWarningMessage' | 'showErrorMessage'
  > & { createQuickPick(): KeyboardShortcutsQuickPick }
  commands: {
    executeCommand(command: string, ...args: unknown[]): Thenable<unknown>
  }
  QuickPickItemKind: { Separator: number }
  ThemeIcon: new (id: string) => vscode.ThemeIcon
}

/** The list that is open now, so a second call shows it again instead of making another, with the learner's way to close it. */
let openList:
  | {
      pick: KeyboardShortcutsQuickPick
      returnsKeyboard: boolean
      closeByLearner: () => void
    }
  | undefined

/**
 * Closes the open list as its close button does; the command {@link CLOSE_KEYBOARD_SHORTCUTS_COMMAND} runs it for Escape.
 * Why not the editor's own Escape: the editor tells an extension that a list was hidden and not why, and a learner who closed it with a click elsewhere keeps the keyboard there.
 * @example registerCommand(CLOSE_KEYBOARD_SHORTCUTS_COMMAND, closeKeyboardShortcuts)
 */
export function closeKeyboardShortcuts(): void {
  openList?.closeByLearner()
}

/** Reads the view that gets the keyboard back from the arguments of the list's command: the editor's own menus pass others. @example keyboardReturnOf('codebook.observedMoments.focus') // => 'codebook.observedMoments.focus' */
function keyboardReturnOf(argument: unknown): string | undefined {
  return Object.values(SHORTCUT_LIST_VIEWS).find(
    (command) => command === argument,
  )
}

/**
 * Turns the list's items into the editor's, each kept on screen by Codebook's own filter.
 *
 * @param editor - The editor API, for the separator kind.
 * @param items - What {@link itemsForQuery} gave.
 * @returns QuickPick items; every one has `alwaysShow` so the editor's filter hides none.
 * @example
 * ```ts
 * toQuickPickItems(editor, [{ kind: 'separator', label: 'Codebook views' }])
 * // [{ label: 'Codebook views', kind: editor.QuickPickItemKind.Separator, alwaysShow: true }]
 * ```
 */
function toQuickPickItems(
  editor: KeyboardShortcutsEditor,
  items: readonly ShortcutListItem[],
): vscode.QuickPickItem[] {
  return items.map((item) => {
    if (item.kind === 'separator')
      return {
        label: item.label,
        kind: editor.QuickPickItemKind.Separator,
        alwaysShow: true,
      }
    return {
      label: item.label,
      description: item.description,
      detail: item.kind === 'shortcut' ? item.detail : undefined,
      alwaysShow: true,
    }
  })
}

/**
 * Opens the native Keyboard shortcuts list that Codebook's views, title controls, Command Palette entry and the panes without a list of their own ({@link answerShortcutListRequest}) share.
 *
 * Triggered by the command {@link SHOW_KEYBOARD_SHORTCUTS_COMMAND}, which {@link activate} registers. The list never runs a command of its own shortcuts; accepting an item closes it.
 *
 * @param editor - The editor API (the real `vscode` or a stand-in).
 * @param platform - The host's `process.platform`, for the key notation.
 * @param openReplay - The profile of the replay that is open; the list then names its keys and those of Codebook's views alone.
 * @param openedBy - One of {@link SHORTCUT_LIST_VIEWS} when the page of that view asked for the list: closing it in the list then gives that view the keyboard. Anything else is left out of account.
 * @example
 * ```ts
 * registerCommand(SHOW_KEYBOARD_SHORTCUTS_COMMAND, (openedBy) => showKeyboardShortcuts(vscode, process.platform, reader?.openReplayProfile(), openedBy))
 * ```
 */
export function showKeyboardShortcuts(
  editor: KeyboardShortcutsEditor,
  platform: NodeJS.Platform,
  openReplay?: SavedStudyProfile,
  openedBy?: unknown,
): void {
  // One list at a time: show the open one again.
  if (openList) {
    openList.pick.show()
    return
  }
  const keyboardReturn = keyboardReturnOf(openedBy)
  const allItems = keyboardShortcutItems(platform, openReplay)
  const closeButton = {
    iconPath: new editor.ThemeIcon('close'),
    tooltip: CLOSE_BUTTON_TOOLTIP,
  }
  const bindingsButton = {
    iconPath: new editor.ThemeIcon('gear'),
    tooltip: CURRENT_BINDINGS_BUTTON_TOOLTIP,
  }
  const list = editor.window.createQuickPick()
  /** Runs an editor command nobody waits for; one that fails leaves the keyboard where the editor put it. */
  const run = (command: string, ...args: unknown[]): void => {
    void Promise.resolve(
      editor.commands.executeCommand(command, ...args),
    ).catch(() => undefined)
  }
  let isClosedByLearner = false
  // Closing paths release the module's open list first, so a call right after a close makes a new list.
  const closeList = (): void => {
    if (openList?.pick === list) openList = undefined
    list.hide()
  }
  const closeByLearner = (): void => {
    isClosedByLearner = true
    closeList()
  }
  list.title = KEYBOARD_SHORTCUTS_TITLE
  list.placeholder = SEARCH_PLACEHOLDER
  list.buttons = [closeButton, bindingsButton]
  list.items = toQuickPickItems(editor, allItems)
  const showQuery = (query: string): void => {
    list.items = toQuickPickItems(editor, itemsForQuery(allItems, query))
  }
  list.onDidChangeValue(showQuery)
  list.onDidAccept(() => {
    // The no-match item clears the search and keeps the list open; a shortcut closes it.
    if (list.selectedItems[0]?.description === CLEAR_SEARCH_DESCRIPTION) {
      list.value = ''
      showQuery('')
      return
    }
    closeByLearner()
  })
  list.onDidTriggerButton(async (button) => {
    if (button !== bindingsButton) return closeByLearner()
    closeList()
    try {
      await editor.commands.executeCommand(
        OPEN_KEYBINDINGS_COMMAND,
        SHOW_KEYBOARD_SHORTCUTS_COMMAND,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await showPlainNotice(
        editor.window,
        'error',
        `Codebook could not open the Keyboard Shortcuts editor: ${message}`,
      )
    }
  })
  list.onDidHide(() => {
    // A late hide of a closed list must not clear a newer list.
    if (openList?.pick === list) openList = undefined
    list.dispose()
    if (!keyboardReturn) return
    // A list opened since then keeps its own Escape and the keyboard.
    const isListOpen = openList !== undefined
    run(
      SET_CONTEXT_COMMAND,
      LIST_RETURNS_KEYBOARD_CONTEXT,
      openList?.returnsKeyboard ?? false,
    )
    // The editor has given the keyboard to the active editor by now.
    if (isClosedByLearner && !isListOpen) run(keyboardReturn)
  })
  if (keyboardReturn)
    run(SET_CONTEXT_COMMAND, LIST_RETURNS_KEYBOARD_CONTEXT, true)
  list.show()
  openList = {
    pick: list,
    returnsKeyboard: keyboardReturn !== undefined,
    closeByLearner,
  }
}
