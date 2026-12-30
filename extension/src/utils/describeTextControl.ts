/**
 * Tells in the page what kind of text control an element is, by the names {@link isSecretControl} judges, and changes nothing there.
 *
 * Why it exists: the title of an operation is kept before its first input is sent, and may name what a field takes only when the field takes no secret. Serialized by {@link ChromeExtensionActionExecutor}, which calls it on the field before the focus.
 * @returns The control's own words; `undefined` for an element that takes no text.
 * @example describeTextControl.call(document.querySelector('#pw')) // => { type: 'password', name: 'pw', id: 'pw', autocomplete: 'current-password' }
 */
export function describeTextControl(this: Element) {
  if (!(
    this instanceof HTMLInputElement || this instanceof HTMLTextAreaElement
  ))
    return undefined
  const { type, name, id, autocomplete } = this
  return { type, name, id, autocomplete }
}
