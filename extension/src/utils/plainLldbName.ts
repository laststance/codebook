/** What `lldb-dap` adds to the name of a variable that a frame lists twice: where it was declared, or, without that, where it is stored. */
const DECLARED_AT = /^(.+?) @ (?:(.*):(\d+)|.*)$/s

/** A variable's name as the source writes it, with where it was declared when the debugger says so. */
type LldbName = {
  name: string
  file?: string
  line?: number
}

/**
 * Takes the place off a variable's name as `lldb-dap` lists it (`scale @ Glow.swift:148`), which it adds when two variables of a frame have one name.
 *
 * Why it exists: a binding that shadows another (`let password = password.trimmed()`) is listed under a name that is no name of the source. Whatever asks for a name, or asks whether a name is a secret's, must ask for the source's.
 * Called by {@link findShadowingVariable}, {@link findRustSecretSiblingIndexes} and {@link buildRustStopSnapshot}.
 *
 * @param listed - The name as the debugger lists it.
 * @returns The source's name; the file and line of its declaration when they were added.
 * @example plainLldbName('scale @ Glow.swift:148') // => { name: 'scale', file: 'Glow.swift', line: 148 }
 * @example plainLldbName('scale') // => { name: 'scale' }
 */
export function plainLldbName(listed: string): LldbName {
  const [, name, file, line] = DECLARED_AT.exec(listed) ?? []
  if (name === undefined) return { name: listed }
  return line === undefined || file === undefined
    ? { name }
    : { name, file, line: Number(line) }
}
