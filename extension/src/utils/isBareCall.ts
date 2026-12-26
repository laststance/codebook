/** What stands on a line of shell code before a word it runs: the line's begin, a sign or a word that begins a command, and values set for that command alone (`SIZE=1 work`). */
const BEFORE_COMMAND =
  /(?:^|[;&|!)`]|(?<!\$)\{|(?<!\()\(|(?:^|[\s;])(?:then|do|else|elif|if|while|until|time)\s)\s*(?:\w+\+?=(?:"[^"]*"|'[^']*'|\$\([^)]*\)|[^\s;&|()"'])*\s+)*$/
/** What can stand behind such a word; `work-all`, `work=1` and `work()` are other things. */
const BEHIND_COMMAND = /^(?:$|[\s;&|)<>`])/
/** What stands in Ruby before a name that is defined or only named: `def`, `alias`, a symbol, a variable of the object, the head of a method, or the parameters of a block. */
const BEFORE_RUBY_NAME =
  /(?:\b(?:undef|alias)\s+|\balias\s+\S+\s+|(?<![\w:]):|@|^\s*(?:\w+\s+)?def\s+[^=;:]*|(?:\{|\bdo)\s*\|[^|]*)$/
/** What stands in Ruby behind a key (`work: 1`) and a variable that is set. */
const BEHIND_RUBY_NAME = /^(?::(?!:)|\s*=(?![=~>]))/

/**
 * Whether a name is called where it stands, in a language that calls a function without brackets.
 *
 * Why: `work` alone runs a function of shell code or Ruby, but `echo work` and `:work` only name it; where a line of Ruby does not tell, the answer is yes, so no true tour is refused for it.
 * Called by the reader of a source's flow ({@link sourceFlowOf}) for each place of the name.
 *
 * @param before - The line up to the name.
 * @param behind - The line behind the name.
 * @param isRuby - Whether the source is Ruby; shell code otherwise.
 * @returns `true` for a call, and in Ruby for everything that is not certainly none.
 * @example
 * isBareCall('cd x && ', ' "$next"', false) // => true
 * isBareCall('echo ', '', false)            // => false
 * isBareCall('send(:', ')', true)           // => false
 */
export function isBareCall(
  before: string,
  behind: string,
  isRuby: boolean,
): boolean {
  return isRuby
    ? !BEFORE_RUBY_NAME.test(before) && !BEHIND_RUBY_NAME.test(behind)
    : BEFORE_COMMAND.test(before) && BEHIND_COMMAND.test(behind)
}
