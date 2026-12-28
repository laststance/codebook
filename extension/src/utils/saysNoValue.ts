/** What a debugger writes where there is no value (`uninitialized` for a typed property of PHP), an empty text, or a plain yes or no. A text stands in quotation marks there, so the text `undefined` is not taken for a missing value. */
const NO_VALUE =
  /^(?:undefined|uninitialized|null|nil|None|true|false|''|""|``)$/

/**
 * Says whether a debugger's text for a variable holds nothing that could be a secret, whatever the variable is called.
 *
 * Why it exists: a variable named `token` is hidden for its name, and that it holds nothing is often the very answer a learner asks for ("why was I sent away?").
 * Called by {@link withheldVariableValue}, {@link maskSavedDebugSnapshot}, {@link maskedPhpValue}, {@link redactInspectedDisplay} and {@link redactValuePreview} before a name hides a value.
 *
 * @param display - The value as the debugger writes it, from any of the languages Codebook stops in.
 * @returns `true` for a missing value, an empty text, `true` and `false`; a number may be a code somebody typed, so it is none.
 * @example
 * saysNoValue('undefined') // => true
 * saysNoValue("'undefined'") // => false
 * saysNoValue('4711') // => false
 */
export function saysNoValue(display: string): boolean {
  return NO_VALUE.test(display)
}

/**
 * Says the same of a value as the program holds it, or as JSON gives it, instead of a debugger's text.
 * Called by {@link redactInspectedValue} and {@link maskExtensionObservedRead}.
 * @param value - The value itself.
 * @returns `true` for `undefined`, `null`, a boolean and the empty text.
 * @example
 * isNoValue(false) // => true
 * isNoValue('false') // => false
 */
export function isNoValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    typeof value === 'boolean' ||
    value === ''
  )
}
