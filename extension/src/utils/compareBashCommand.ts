import {
  type BashCommand,
  bashCommandForm,
  readBashCommands,
} from './readBashCommands'

/** Whether a command stands on a line: `same`, `other` when only other commands do, `unknown` when the two cannot be compared. */
type BashCommandComparison = 'same' | 'other' | 'unknown'

/** Commands with a grammar of their own, which versions of Bash print differently. */
const OWN_GRAMMAR = /^(?:\(\(|\[\[|for\b|select\b|case\b)/
/** Expansions that hold commands or a calculation of their own; Bash prints them its own way. */
const NESTED = /[$<>]\(|`/

/** Characters that a command with one of these grammars has in every spelling; a row without them cannot hold it. */
const MARKS = [
  /\$\(|`/,
  /\(\(/,
  /\[\[/,
  /[<>]/,
  /\bfor\b/,
  /\bselect\b/,
  /\bcase\b/,
]

/** Whether two spellings of the command always have the same form: one simple command of plain words. */
function isComparable(command: BashCommand): boolean {
  const form = bashCommandForm(command)
  return form !== '' && !OWN_GRAMMAR.test(form) && !NESTED.test(form)
}

/**
 * Compares a command, as Bash prints it, with the commands that stand on a line of a script.
 *
 * Why it exists: Bash numbers the code of an `eval`, and of a `$( … )` of several lines, by lines of the script on which other text stands. A pause there would show a line that did not run.
 * Called by {@link BashBreakpoints} for the first command that reaches a breakpoint's line.
 *
 * Whole commands are compared, each read into words: `echo b` is not `echo banana`. What Bash prints its own way (spacing, the place of a redirection, kinds of quotes) makes no difference. Measured on Bash 3.2 and 5.3: of 72,000 commands of 358 real scripts, each printed by Bash, 5 and 18 were not found again.
 *
 * @param command - The command as `BASH_COMMAND` holds it.
 * @param rows - The rows of the script the command would stand on.
 * @returns `unknown` also when only the redirections differ, and when the forms differ for a condition, a calculation, the head of a loop, a command with a `$( … )` in it, and for rows with a `$'…'` or that do not read as whole commands: the file and the line Bash names count then.
 * @example compareBashCommand('echo b', ['  echo banana']) // => 'other'
 * @example compareBashCommand('grep x f 2>&1', ['if grep x f 2>&1; then']) // => 'same'
 * @example compareBashCommand('((n+=2))', ['if ((n += 1)); then']) // => 'unknown'
 */
export function compareBashCommand(
  command: string,
  rows: readonly string[],
): BashCommandComparison {
  const text = rows.join('\n')
  const printed = readBashCommands(command)
  const written = readBashCommands(text)
  const [only, ...others] = printed.commands.filter(({ isNested }) => !isNested)
  const isOne = only && others.length === 0 && !printed.isBroken
  if (isOne) {
    const form = bashCommandForm(only)
    const alike = written.commands.filter(
      (candidate) => bashCommandForm(candidate) === form,
    )
    // `echo hi >other` is not `echo hi >target`; Bash prints some redirections its own way, so other ones prove nothing.
    if (alike.length > 0)
      return alike.some(
        ({ redirections }) => redirections === only.redirections,
      )
        ? 'same'
        : 'unknown'
    // Bash 3.2 does not know every escape newer versions replace in a `$'…'`.
    const isReadAlike = !written.isBroken && !text.includes("$'")
    if (isComparable(only)) return isReadAlike ? 'other' : 'unknown'
  }
  const isImpossible = MARKS.some(
    (mark) => mark.test(command) && !mark.test(text),
  )
  return isImpossible ? 'other' : 'unknown'
}
