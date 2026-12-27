/**
 * Opens the Keyboard shortcuts list for the ? key and for the page's own control of it; called once by every page of Codebook that is no text editor, with the page's one way to open the list: its dialog ({@link installShortcutHelp}) or a message to the extension ({@link installShortcutRequest}).
 * A ? that is typed stays typed: in a text field, a list box, an editable part, while an input method composes, and with a modifier. A slider, a check box and a button hold no text, so ? opens the list there too.
 * Written into a page as its source text, so it uses only its parameter and the page's globals.
 * @param open - Opens the list; it is the page's part that a second ? opens no second one.
 * @example installShortcutKey(() => api.postMessage({ type: 'keyboard-shortcuts' }))
 */
export function installShortcutKey(open: () => void): void {
  /** Says whether a key press is the plain ? that nothing else took. @example isHelpKey(event) // => false for Ctrl+? */
  const isHelpKey = (event: KeyboardEvent): boolean =>
    event.key === '?' &&
    ![
      event.defaultPrevented,
      event.isComposing,
      event.ctrlKey,
      event.metaKey,
      event.altKey,
    ].some(Boolean)
  /** Says whether a key press goes into text: editing, list boxes and nested editable elements keep their ordinary text handling. @example isTyped(event) // => true for a ? typed into the question field, false on the playback slider */
  const isTyped = (event: KeyboardEvent): boolean => {
    const target = event
      .composedPath()
      .find((value) => value instanceof HTMLElement)
    return (
      target instanceof HTMLElement &&
      (target.isContentEditable ||
        target.closest(
          'input:not([type=range],[type=checkbox],[type=radio],[type=button]),textarea,select,[contenteditable]:not([contenteditable="false"])',
        ) !== null)
    )
  }
  document.addEventListener('keydown', (event) => {
    if (!isHelpKey(event) || isTyped(event)) return
    event.preventDefault()
    open()
  })
  document.addEventListener('click', ({ target }) => {
    if (target instanceof Element && target.closest('[data-shortcut-help]'))
      open()
  })
}
