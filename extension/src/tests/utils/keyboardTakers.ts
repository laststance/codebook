import type { WebviewPanel } from 'vscode'

import { NATIVE_DEBUG_FOCUS_SESSION_COMMAND } from '../../constants'
import type { recordedReaderHarness } from '../studyWorkspaceHarness'

type RecordedHarness = Awaited<ReturnType<typeof recordedReaderHarness>>

/** The names of the editor's commands that can move the keyboard: a focus, a list, the chat's input, and the two that give it to the editor area or a view on their way. */
const MOVING_COMMAND = /focus|^list\.|^composer\.|closePanel$|moveViews$/i

/** Says whether an option object leaves the keyboard where it is. @example keepsFocus({ preserveFocus: true }) // => true */
const keepsFocus = (options: unknown): boolean =>
  typeof options === 'object' &&
  options !== null &&
  'preserveFocus' in options &&
  options.preserveFocus === true

/**
 * Writes down every call that reaches the fake editor and can move the keyboard, whoever of Codebook sent it and by whichever way; the names are the test's own, not the list the product decides by.
 * @param harness - The window; its panes that stand already are watched too.
 * @returns The calls so far, in order.
 * @example const takers = watchKeyboardTakers(harness); openByChat(harness); takers() // => ['workbench.action.focusSecondEditorGroup']
 */
export function watchKeyboardTakers(harness: RecordedHarness): () => string[] {
  const takers: string[] = [],
    { commands, window } = harness.editor
  const executeCommand = commands.executeCommand.bind(commands)
  commands.executeCommand = (name: string, ...rest: unknown[]) => {
    if (
      MOVING_COMMAND.test(name) &&
      name !== NATIVE_DEBUG_FOCUS_SESSION_COMMAND &&
      !keepsFocus(rest[0])
    )
      takers.push(name)
    return executeCommand(name, ...rest)
  }
  const showTextDocument = window.showTextDocument.bind(window)
  window.showTextDocument = (document, options) => {
    if (!keepsFocus(options)) takers.push('showTextDocument')
    return showTextDocument(document, options)
  }
  const watched = new WeakSet<object>()
  const watchPane = (pane: Pick<WebviewPanel, 'reveal'> | undefined): void => {
    if (!pane || watched.has(pane)) return
    watched.add(pane)
    const reveal = pane.reveal.bind(pane)
    pane.reveal = (column, preserveFocus): void => {
      if (preserveFocus !== true) takers.push('reveal')
      reveal(column, preserveFocus)
    }
  }
  watchPane(harness.reader['app'])
  watchPane(harness.reader['contextPanel'])
  const createWebviewPanel = window.createWebviewPanel.bind(window)
  window.createWebviewPanel = (...args) => {
    if (!keepsFocus(args[2])) takers.push('createWebviewPanel')
    const pane = createWebviewPanel(...args)
    watchPane(pane)
    return pane
  }
  return () => [...takers]
}
