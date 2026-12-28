import type { OneBasedLine } from '../domainTypes'

/** What `lldb-dap` adds to the name of a variable that a frame lists twice: where it was declared, or, without that, where it is stored. */
const DECLARED_AT = /^(.+?) @ (?:(.*):(\d+)|.*)$/s

/**
 * Gives the names under which a replay lists a frame's locals: a name bound twice with the line that made each binding.
 *
 * Why it exists: for a Swift program of several files the debugger names the first compiled file beside every such line (`next @ LayoutRules.swift:151` for a line of `ColorRules.swift`), and a replay must not record a wrong file. For Rust it names the right one, which can be a macro's and then says more than the line.
 * Called by {@link buildRustStopSnapshot}.
 *
 * @param listed - The names as the debugger lists them.
 * @param sourcePath - The stopped source, which tells the language.
 * @returns The names in the same order; those of a Rust source as listed.
 * @example recordedLocalNames(['scale @ Main.swift:147', 'scale @ Main.swift:148', 'side'], 'Sources/Chart.swift') // => ['scale (line 147)', 'scale (line 148)', 'side']
 */
export function recordedLocalNames(
  listed: readonly string[],
  sourcePath: string,
): string[] {
  if (!sourcePath.endsWith('.swift')) return [...listed]
  return listed.map((whole) => {
    const { name, line } = plainLldbName(whole)
    return line === undefined ? whole : `${name} (line ${line})`
  })
}

/** A variable's name as the source writes it, with where it was declared when the debugger says so. */
type LldbName = {
  name: string
  file?: string
  line?: OneBasedLine
}

/**
 * Takes the place off a variable's name as `lldb-dap` lists it (`scale @ Chart.swift:148`), which it adds when two variables of a frame have one name.
 *
 * Why it exists: a binding that shadows another (`let pin = pin.trimmed()`) is listed under a name that is no name of the source. Whatever asks for a name, or asks whether a name is a secret's, must ask for the source's.
 * Called by {@link findShadowingVariable}, {@link findRustSecretSiblingIndexes} and {@link buildRustStopSnapshot}.
 *
 * @param listed - The name as the debugger lists it.
 * @returns The source's name; the file and line of its declaration when they were added.
 * @example plainLldbName('scale @ Chart.swift:148') // => { name: 'scale', file: 'Chart.swift', line: 148 }
 * @example plainLldbName('scale') // => { name: 'scale' }
 */
export function plainLldbName(listed: string): LldbName {
  const [, name, file, line] = DECLARED_AT.exec(listed) ?? []
  if (name === undefined) return { name: listed }
  return line === undefined || file === undefined
    ? { name }
    : { name, file, line: Number(line) }
}
