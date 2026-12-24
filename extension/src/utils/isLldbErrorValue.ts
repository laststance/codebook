/**
 * Says whether a value's text is `lldb-dap`'s word that it could not read the value (`<error: variable not available>`), and no value of the program.
 *
 * Why it exists: such a text is not empty, so without this check a stop whose required value was never seen reads as captured in full. A program's own string stands in quotes and never begins this way.
 * Called by {@link inspectRustVariables} for a `swift-test` run, and by {@link readableSwiftValue}, which leaves the text as it is.
 * @param value - The value's text.
 * @returns `true` for an error of the debugger.
 * @example isLldbErrorValue('<error: variable not available>') // => true
 * @example isLldbErrorValue('"<error: no>"') // => false
 */
export function isLldbErrorValue(value: string): boolean {
  return value.startsWith('<error:')
}
