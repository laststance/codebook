import type { BashLine } from './scanBashLines'

/** Why a line without a command cannot hold a stop, and what to declare instead. */
const NO_COMMAND: Readonly<
  Record<Extract<BashLine, { kind: 'none' }>['reason'], string>
> = {
  blank: 'is empty. Use a line that holds a command',
  comment: 'is a comment. Use a line that holds a command',
  keyword:
    'holds only a keyword such as fi, done, else or a bracket, which Bash does not run as a command. Use a line that holds a command',
  'function-name':
    'only names a function. Use the first command inside the function',
  'case-pattern':
    'holds only a case pattern. Use the first command below the pattern',
}

/** Why a line inside another command cannot hold a stop; `{first}` is that command's line. */
const INSIDE: Readonly<
  Record<Extract<BashLine, { kind: 'inside' }>['part'], string>
> = {
  command:
    'is part of the command that begins on line {first}. Use line {first}',
  'here-document':
    'is text of the here-document that the command on line {first} reads. Use line {first}',
  substitution:
    'stands inside the $( … ) or <( … ) of several lines that begins with the command on line {first}, where Bash gives wrong line numbers. Use line {first}, or a line of a function that is called there',
}

/**
 * Says why Codebook cannot pause on a line of a Bash file, with the line to use instead.
 * Called by {@link planBashScriptExecution} for a declared stop, and by {@link BashDebugServer} for a breakpoint of the learner.
 * @param line - The line's number, from 1.
 * @param scanned - What {@link scanBashLines} says about it; `undefined` past the file's end.
 * @returns The end of a sentence that begins with the line, or `undefined` when a command begins there.
 * @example describeBashLine(3, { kind: 'none', reason: 'comment' }) // => 'line 3 is a comment. Use a line that holds a command'
 */
export function describeBashLine(
  line: number,
  scanned: BashLine | undefined,
): string | undefined {
  if (!scanned) return `line ${line} is past the end of the file`
  if (scanned.kind === 'command') return undefined
  if (scanned.kind === 'none')
    return `line ${line} ${NO_COMMAND[scanned.reason]}`
  return `line ${line} ${INSIDE[scanned.part].replaceAll('{first}', String(scanned.firstLine))}`
}
