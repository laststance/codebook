import type { installShortcutKey } from './installShortcutKey'

/**
 * Lets the Application pane ask for the editor's own Keyboard shortcuts list and gives the keyboard back to the control that asked; called once by each of the pane's documents ({@link viewportHtml}, {@link capturedAppHtml}, {@link testOutputHtml}).
 * The editor takes the focus from the control as the list opens and gives it back to the document alone, so the document puts it on the control at its next focus event; a control the learner chose meanwhile keeps it.
 * Written into a page as its source text, so it uses only its parameters and the page's globals.
 * @param api - The webview's channel to the extension, which answers the message with the list ({@link answerShortcutListRequest}).
 * @param installKey - {@link installShortcutKey}, handed over as the page's script cannot import it.
 * @example installShortcutRequest(api, installShortcutKey)
 */
export function installShortcutRequest(
  api: { postMessage(message: { type: 'keyboard-shortcuts' }): unknown },
  installKey: typeof installShortcutKey,
): void {
  let askedAt: Element | null = null
  installKey(() => {
    askedAt = document.activeElement
    api.postMessage({ type: 'keyboard-shortcuts' })
  })
  window.addEventListener('focus', () => {
    const control = askedAt
    askedAt = null
    if (
      control instanceof HTMLElement &&
      document.activeElement === document.body
    )
      control.focus({ preventScroll: true })
  })
}
