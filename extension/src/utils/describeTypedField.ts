/**
 * Tells what kind of field a text is about to go to; runs in the page, on the field itself, and only reads.
 *
 * Why it exists: a page can make a password field of a plain one as it gets the focus, and whether the text is a secret has to be known before a handler of the typing stands at a stop.
 * Serialized by the Chrome extension click executor right before `Input.insertText`.
 * @returns The field as {@link controlReadinessSchema} takes it; always `ready`, since what became of the field otherwise is told by the check after the text.
 * @example describeTypedField.call(field) // => { ready: true, control: { type: 'password', name: 'pin', … } }
 */
export function describeTypedField(
  this: HTMLInputElement | HTMLTextAreaElement,
) {
  return {
    ready: true,
    control: {
      type: this.type,
      name: this.name,
      id: this.id,
      autocomplete: this.autocomplete,
      isTransparent: getComputedStyle(this).opacity === '0',
    },
  }
}
