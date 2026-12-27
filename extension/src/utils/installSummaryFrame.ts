import type { SummaryFrameHost } from './installSummaryPart'

/**
 * Makes the frame of the Learning summary in the Application pane a page like any other of the editor; runs first in the frame, before the summary's own script.
 *
 * Why: the editor gives its API, its colors and its keyboard shortcuts to a webview's page and not to a frame inside it. So the frame takes the API from the page around it, copies the colors now and at each change of the theme, and sends its keys on to that page, where the editor hears them.
 * The edit commands are the frame's own: Cursor runs them on the page around it, which has no selection and no text field.
 * Written into the frame's page by {@link summaryFrameHtml}, so it uses only its parameters and the page's globals.
 *
 * @param pane - The window of the Application pane's page.
 * @param hostName - The global of that page under which {@link SummaryFrameHost} stands.
 * @param nonce - The frame's style nonce.
 * @example installSummaryFrame(window.parent, 'codebookSummaryHost', nonce)
 */
export function installSummaryFrame(
  pane: Window & typeof globalThis,
  hostName: string,
  nonce: string,
): void {
  const host = Reflect.get(pane, hostName) as SummaryFrameHost
  Reflect.set(globalThis, 'acquireVsCodeApi', () => host.api)

  const root = document.documentElement,
    paneRoot = pane.document.documentElement
  /** Copies the custom properties the editor set on the pane's page, and drops those it took away. @example copyColors() */
  const copyColors = (): void => {
    for (const name of [...root.style])
      if (
        name.startsWith('--vscode-') &&
        !paneRoot.style.getPropertyValue(name)
      )
        root.style.removeProperty(name)
    for (const name of paneRoot.style)
      root.style.setProperty(name, paneRoot.style.getPropertyValue(name))
  }
  /** Copies the classes and data attributes that name the theme, reduced motion and a screen reader. @example copyThemeNames() */
  const copyThemeNames = (): void => {
    const isThemeName = (name: string): boolean => name.startsWith('vscode-')
    document.body.classList.remove(
      ...[...document.body.classList].filter(isThemeName),
    )
    document.body.classList.add(
      ...[...pane.document.body.classList].filter(isThemeName),
    )
    for (const [name, value] of Object.entries(pane.document.body.dataset))
      if (name.startsWith('vscode')) document.body.dataset[name] = value
  }
  copyColors()
  const editorStyles = pane.document.getElementById('_defaultStyles')
  if (editorStyles) {
    const styles = document.createElement('style')
    styles.nonce = nonce
    styles.textContent = editorStyles.textContent
    document.head.prepend(styles)
  }
  document.addEventListener('DOMContentLoaded', copyThemeNames)
  new MutationObserver(copyColors).observe(paneRoot, {
    attributes: true,
    attributeFilter: ['style'],
  })
  new MutationObserver(copyThemeNames).observe(pane.document.body, {
    attributes: true,
  })

  /** On a Mac Ctrl moves inside a line (Ctrl+A goes to its start), and ⌘ edits. */
  const isMac = navigator.userAgent.includes('Mac')
  /**
   * Puts the clipboard's text into the field that has the keyboard, as one step of its undo.
   * Why not the browser's own paste: on a Mac the editor's Edit menu takes ⌘V and pastes into the page around this frame, which has no field (Cursor 3.36.4). The editor lets that page read the clipboard, and this frame reads it by that page.
   */
  const paste = async (): Promise<void> => {
    const text = await pane.navigator.clipboard.readText()
    document.execCommand('insertText', false, text)
  }
  /** Makes an edit command of the browser a press. @example command('copy') */
  const command = (name: string) => (): void => {
    document.execCommand(name)
  }
  /** The presses that edit text, by their key beside ⌘ or Ctrl, with what carries each out. */
  const editPresses = new Map([
    ['c', command('copy')],
    ['x', command('cut')],
    ['a', command('selectAll')],
    ['z', command('undo')],
    ['Shift+z', command('redo')],
    // A clipboard that holds no text, or that the editor keeps back, pastes nothing.
    ['v', (): void => void paste().catch(() => undefined)],
  ])
  // On a Mac ⌘Y is no redo, so the press stays the editor's.
  if (!isMac) editPresses.set('y', command('redo'))
  /** Names the edit press of a key event, as {@link editPresses} lists it. @example editPressOf(event) // => 'Shift+z' for ⌘⇧Z on a Mac */
  const editPressOf = (event: KeyboardEvent): string | undefined => {
    const isHeld = isMac ? event.metaKey : event.ctrlKey
    return isHeld && !event.altKey
      ? `${event.shiftKey ? 'Shift+' : ''}${event.key.toLowerCase()}`
      : undefined
  }
  /** Carries out a press the frame keeps for itself. @returns Whether the press stays here. @example keepsPress(event) // => true for ⌘C on a Mac */
  const keepsPress = (event: KeyboardEvent): boolean => {
    const edit = editPresses.get(editPressOf(event) ?? '')
    if (!edit) return false
    if (event.type === 'keyup') return true
    event.preventDefault()
    edit()
    return true
  }
  /** Sends a key press on to the pane's page, where the editor listens, and takes over whether the editor wants the browser to leave it alone. @example passOn(event) */
  const passOn = (event: KeyboardEvent): void => {
    // Only the learner's own presses go on; a script's would come back.
    if (!event.isTrusted || keepsPress(event)) return
    const { key, code, keyCode, location, repeat } = event
    const { shiftKey, altKey, ctrlKey, metaKey, isComposing } = event
    const copy = new pane.KeyboardEvent(event.type, {
      ...{ key, code, keyCode, location, repeat },
      ...{ shiftKey, altKey, ctrlKey, metaKey, isComposing },
      bubbles: true,
      cancelable: true,
    })
    if (!pane.dispatchEvent(copy)) event.preventDefault()
  }
  window.addEventListener('keydown', passOn)
  window.addEventListener('keyup', passOn)
  window.addEventListener('focus', () => host.frameEntered())
}
