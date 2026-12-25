/** Whether a command can read a file into the running shell; `by-value` when the variable its text begins with decides, `trap` and `eval` for the two whose own commands come later, or under other line numbers. */
type BashCommandReading = 'never' | 'always' | 'by-value' | 'trap' | 'eval'

/** A longer text is not looked at: a report too many costs a moment. */
const TEXT_MAX_CHARS = 20_000

/** `$name`, `$1`, `$?`: the character behind the `$`; a name's other letters are plain ones. */
const VARIABLE = String.raw`\$[\w?#@*!$-]`
/** `${name%/*}` without a quote, an expansion or another bracket in it. */
const PARAMETER = String.raw`\$\{[^{}'"\`\\$]*\}`
/** `$((n + 1))` without brackets in it. */
const CALCULATION = String.raw`\$\(\([^()'"\`\\]*\)\)`
const SINGLE_QUOTED = String.raw`\\[\s\S]|'[^']*'`
/** How deep `$( … )` and quotes may stand in each other. */
const LEVELS = 3

/** `"…"`, with these expansions in it. */
const quotedWith = (expansions: string): string =>
  String.raw`"(?:[^"\\$\`]|\\[\s\S]|${expansions})*"`

/**
 * The expansions whose end is certain. A `$( … )` ends at the first `)` outside its quotes, because nothing in it can hold another one: no bracket, no comment, no here-document, and no `case` ({@link HOLDS_CASE}).
 * @param levels - How many `$( … )` may stand in each other.
 */
function expansionsOf(levels: number): string {
  const simple = `${VARIABLE}|${PARAMETER}|${CALCULATION}`
  if (levels === 0) return simple
  const inner = expansionsOf(levels - 1)
  const plain = String.raw`[^()'"\`\\$<#]|<<<|<(?!<)`
  return String.raw`${simple}|\$\((?!\()(?:${plain}|${SINGLE_QUOTED}|${quotedWith(inner)}|${inner})*\)`
}

const EXPANSION = expansionsOf(LEVELS)
/** `case` has a `)` behind every pattern. */
const HOLDS_CASE = /\$\([\s\S]*\bcase\b/
/** One piece of a word. No piece begins like another one, so no text is tried in two ways. */
const PIECE = String.raw`[^\s'"\`\\$()<>;&|#]|${SINGLE_QUOTED}|${quotedWith(EXPANSION)}|${EXPANSION}`
/** `name=value`, `name[1]+=value`, `name=(a "b c")`, up to the next word. */
const ASSIGNMENT = new RegExp(
  String.raw`^[A-Za-z_]\w*(?:\[[\w$]*\])?\+?=(?:\((?:\s|${PIECE})*\)|(?:${PIECE})*)(?:\s+|$)`,
)
/** `(( … ))`, `[[ … ]]`, and a redirection without a command: Bash prints a command's words before its redirections. */
const NO_NAME = /^(?:\(\(|\[\[\s|(?:\d*|&|\{\w+\})[<>])/
/** `builtin` and `command` with their options: the command's own name follows. */
const LEADER = /^(?:builtin|command)\s+(?:(?:-p|--)\s+)*(?=\S)/
/** `command -v name` only asks. */
const QUESTION = /^command\s+(?:-p\s+)*-p*[vV]/
/** `"$here/tool"`, `"${0%/*}/tool"`, `"$(dirname "$0")/tool"`: one word with a `/` in it, which is a program's path. A list (`"$@/x"`) is several words. */
const QUOTED_PATH = new RegExp(
  String.raw`^"(?!\$[@*]|\$\{[^}]*[@!])(?:\$[A-Za-z_]\w*|${EXPANSION})/`,
)
const PLAIN_NAME = /^[\w./:+-]+(?=\s|$)/
/** In any case of letters, because the shell compares known texts so while the script has `nocasematch` on. */
const MAY_READ = /^(?:\.|source|builtin|command)$/i
/** `$name`, `${name}`, `${name[@]}`, `${name:-word}`, `$1`, `$@`, in quotes or not. Only a `/` may follow: `"$1o"` is `$1` with an `o` behind it, another name than any variable tells. */
const VARIABLE_FIRST =
  /^"?\$(?:[A-Za-z_]\w*|\d(?!\w)|[@*]|\{(?:\w+(?:\[[@*0]\]|:-[\w./+-]*)?|[@*])\})(?:\/[^\s"'`\\$()]*)?"?(?=\s|$)/
/** Variables that change when they are read. */
const CHANGES_WHEN_READ = /^"?\$\{?S?RANDOM\b/

/** What stands behind the assignments a command begins with. */
function behindAssignments(command: string): string {
  let rest = command
  while (rest !== '') {
    const assignment = ASSIGNMENT.exec(rest)?.[0]
    if (assignment === undefined) break
    rest = rest.slice(assignment.length)
  }
  return rest
}

/** What stands behind `builtin` and `command`; empty when they only ask. */
function behindLeaders(command: string): string {
  let rest = command
  while (!QUESTION.test(rest)) {
    const leader = LEADER.exec(rest)?.[0]
    if (leader === undefined) return rest
    rest = rest.slice(leader.length)
  }
  return ''
}

/**
 * Decides from its text whether a command about to run can read a file into the shell, as `. lib.sh` does.
 *
 * Why it exists: Bash knows a function only by the name of the file it was read from, so a file that is read unseen makes an earlier proof of that name wrong. The shell asks once for each text whose first word is not plain (`"$load" x`, `'source' x`, `A=1 . x`) and reports after every command that may have read a file.
 * Called by {@link BashDebugServer} for the shell's question.
 *
 * It answers `never` only for texts these patterns match from the first character on, and each pattern matches only where quotes and brackets leave no choice. It does not use {@link readBashCommands}: a misread bracket there must not hide a read.
 *
 * @param command - The command as `BASH_COMMAND` holds it.
 * @returns In doubt `always`: a report too many costs a moment, one too few shows a wrong source.
 * @example bashCommandReading('total=$((total + 1))') // => 'never'
 * @example bashCommandReading('command source ./lib.sh -v') // => 'always'
 * @example bashCommandReading('"$tool" --help') // => 'by-value'
 */
export function bashCommandReading(command: string): BashCommandReading {
  if (command.length > TEXT_MAX_CHARS || HOLDS_CASE.test(command))
    return 'always'
  // Only assignments: nothing runs but what stands in a `$( … )`, in a shell of its own.
  const own = behindLeaders(behindAssignments(command))
  if (own === '' || NO_NAME.test(own) || QUOTED_PATH.test(own)) return 'never'
  const name = PLAIN_NAME.exec(own)?.[0]
  const plain = name?.toLowerCase()
  if (plain === 'trap' || plain === 'eval') return plain
  if (name !== undefined) return MAY_READ.test(name) ? 'always' : 'never'
  const isDecidable = own === command && VARIABLE_FIRST.test(own)
  return isDecidable && !CHANGES_WHEN_READ.test(own) ? 'by-value' : 'always'
}
