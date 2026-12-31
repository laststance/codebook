/** The command and arguments of a stdio MCP entry, as Codebook asks a chat to run it. */
export interface StdioEntrySpec {
  command: string
  args: string[]
}

/**
 * Tells whether an entry read back is the one a spec describes: the same command and the same arguments, element by element, so one argument that holds two words never equals two arguments.
 * Called by the entries of the Claude Code extension and of the Codex extension.
 * @param entry - What a look at the chat's configuration found: an entry, a word for none that can be compared (`'missing'`, `'other'`), or no record (`undefined`).
 * @param spec - The entry Codebook added or wants to add, or its record.
 * @returns `true` when both are entries with an equal command and equal argument lists; `false` for a word and for `undefined`.
 * @example isSameStdioEntry({ command: 'node', args: ['a b'] }, { command: 'node', args: ['a', 'b'] }) // => false
 */
export const isSameStdioEntry = (
  entry: StdioEntrySpec | 'missing' | 'other' | undefined,
  spec: StdioEntrySpec | undefined,
): boolean =>
  typeof entry === 'object' &&
  spec !== undefined &&
  entry.command === spec.command &&
  entry.args.length === spec.args.length &&
  entry.args.every((argument, index) => argument === spec.args[index])

/**
 * Quotes one argument for a command that a sentence tells the learner to run by hand, so a path with a space or a shell character still pastes into a POSIX shell.
 * Called wherever such a command is worded.
 * @param value - One argument of the command.
 * @returns The value, in single quotes when it holds anything but letters, digits and `_@%+=:,./-`.
 * @example shellWord("/Library/Application Support/agent") // => "'/Library/Application Support/agent'"
 */
export const shellWord = (value: string): string =>
  /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", `'\\''`)}'`
